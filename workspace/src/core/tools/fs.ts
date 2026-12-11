import { type Dirent, closeSync, existsSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { z } from "zod";
import { atomicWriteFile } from "../../util/atomic-write";
import { buildUnifiedDiff } from "./diff";
import { assertDirectory, assertFile, resolveSandboxPath, toPosix } from "./sandbox";
import { type ToolDef, type ToolResult, defineTool, throwIfAborted } from "./types";

const MAX_READ_BYTES = 256 * 1024;
const MAX_WRITE_CHARS = 1_000_000;
const MAX_LIST_ENTRIES = 500;
const MAX_GLOB_ENTRIES = 1_000;
const MAX_GREP_FILES = 2_000;
const MAX_GREP_BYTES = 1_000_000;
const MAX_GREP_MATCHES = 500;
const MAX_WALK_DEPTH = 16;
const DEFAULT_GLOB_LIMIT = 200;
const DEFAULT_GREP_LIMIT = 100;

/** 遍历时忽略的目录：版本库、依赖、构建产物与 MindCode 自己的数据目录。 */
const SKIPPED_DIRECTORIES = new Set([
    ".git",
    "node_modules",
    ".mindcode",
    "sessions",
    "artifacts",
    "out",
    "dist",
    "release",
    "test-results",
    "playwright-report",
    "coverage",
]);

interface TextFile {
    text: string;
    size: number;
    truncated: boolean;
    binary: boolean;
}

/** 只读取前 256 KB，避免大文件一次占满内存；二进制按 NUL 与控制字符比例判断。 */
function readTextFile(absolute: string): TextFile {
    const size = statSync(absolute).size;
    const length = Math.min(size, MAX_READ_BYTES + 1);
    const buffer = Buffer.alloc(length);
    const fd = openSync(absolute, "r");
    try {
        let read = 0;
        while (read < length) {
            const chunk = readSync(fd, buffer, read, length - read, read);
            if (chunk <= 0) {
                break;
            }
            read += chunk;
        }
    } finally {
        closeSync(fd);
    }
    const binary = looksBinary(buffer);
    return {
        text: buffer.subarray(0, Math.min(buffer.length, MAX_READ_BYTES)).toString("utf8"),
        size,
        truncated: size > MAX_READ_BYTES,
        binary,
    };
}

function looksBinary(buffer: Buffer): boolean {
    const sample = buffer.subarray(0, Math.min(buffer.length, 8 * 1024));
    if (sample.includes(0)) {
        return true;
    }
    let suspicious = 0;
    for (const byte of sample) {
        if (byte < 7 || (byte > 13 && byte < 32)) {
            suspicious += 1;
        }
    }
    return sample.length > 0 && suspicious / sample.length > 0.3;
}

function lineCount(text: string): number {
    if (text.length === 0) {
        return 0;
    }
    return text.split(/\r\n|\r|\n/).length;
}

function splitLines(text: string): string[] {
    const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (normalized.length === 0) {
        return [];
    }
    const lines = normalized.split("\n");
    if (lines.at(-1) === "") {
        lines.pop();
    }
    return lines;
}

function deniedResult(action: string, display: string, reason: string | undefined, code = "E_PERMISSION"): ToolResult {
    return {
        ok: false,
        denied: true,
        code,
        summary: `已拒绝${action} ${display}${reason ? `：${reason}` : ""}`,
    };
}

function failureResult(summary: string, code: string): ToolResult {
    return { ok: false, code, summary };
}

function isBinaryPath(absolute: string): boolean {
    try {
        if (!statSync(absolute).isFile()) {
            return false;
        }
        return readTextFile(absolute).binary;
    } catch {
        return false;
    }
}

function globToRegExp(pattern: string): RegExp {
    let body = "";
    for (let index = 0; index < pattern.length; index += 1) {
        const char = pattern[index] ?? "";
        if (char === "*") {
            if (pattern[index + 1] === "*") {
                if (pattern[index + 2] === "/") {
                    body += "(?:.*/)?";
                    index += 2;
                } else {
                    body += ".*";
                    index += 1;
                }
            } else {
                body += "[^/]*";
            }
            continue;
        }
        if (char === "?") {
            body += "[^/]";
            continue;
        }
        body += char.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    }
    return pattern.includes("/") ? new RegExp(`^${body}$`) : new RegExp(`(?:^|/)${body}$`);
}

interface WalkEntry {
    absolute: string;
    display: string;
}

/** 迭代遍历工作区文件；不跟随符号链接，跳过大型二进制目录。 */
function walkFiles(root: string, maxFiles: number): WalkEntry[] {
    const files: WalkEntry[] = [];
    const stack: Array<{ absolute: string; depth: number }> = [{ absolute: root, depth: 0 }];
    while (stack.length > 0 && files.length < maxFiles) {
        const current = stack.pop();
        if (!current) {
            break;
        }
        let entries: Dirent[];
        try {
            entries = readdirSync(current.absolute, { withFileTypes: true });
        } catch {
            continue;
        }
        for (const entry of entries) {
            if (files.length >= maxFiles) {
                break;
            }
            if (entry.isSymbolicLink()) {
                continue;
            }
            const absolute = join(current.absolute, entry.name);
            if (entry.isDirectory()) {
                if (current.depth < MAX_WALK_DEPTH && !SKIPPED_DIRECTORIES.has(entry.name)) {
                    stack.push({ absolute, depth: current.depth + 1 });
                }
                continue;
            }
            if (!entry.isFile()) {
                continue;
            }
            files.push({ absolute, display: toPosix(relative(root, absolute)) });
        }
    }
    return files;
}

function formatBytes(value: number): string {
    if (value >= 1024 * 1024) {
        return `${(value / (1024 * 1024)).toFixed(1)} MB`;
    }
    if (value >= 1024) {
        return `${(value / 1024).toFixed(1)} KB`;
    }
    return `${value} B`;
}

export const fsReadTool = defineTool({
    name: "fs_read",
    description: "读取工作区内的文本文件；支持按行偏移与行数限制，单次最多读取 256 KB，二进制文件会被拒绝。",
    parameters: z
        .object({
            path: z.string().trim().min(1).max(32_767).describe("工作区相对路径或绝对路径"),
            offset: z.number().int().min(1).optional().describe("起始行号，从 1 开始"),
            limit: z.number().int().min(1).max(5_000).optional().describe("最多读取的行数，默认 2000"),
        })
        .strict(),
    risk: "read",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        const sandbox = resolveSandboxPath(ctx.workspace.path, input.path, {
            ...(ctx.allowPaths ? { allowPaths: ctx.allowPaths } : {}),
            mustExist: true,
        });
        assertFile(sandbox);
        const file = readTextFile(sandbox.absolute);
        if (file.binary) {
            return failureResult(`文件看起来是二进制，已拒绝读取：${sandbox.display}`, "E_TOOL_BINARY");
        }
        const lines = splitLines(file.text);
        const offset = input.offset ?? 1;
        const limit = input.limit ?? 2_000;
        const start = Math.max(0, offset - 1);
        const end = Math.min(lines.length, start + limit);
        const content = lines.slice(start, end).join("\n");
        const truncated = file.truncated || end < lines.length;
        const summary =
            lines.length === 0
                ? `读取 ${sandbox.display}（空文件）`
                : `读取 ${sandbox.display}（第 ${start + 1}-${end} 行，共 ${lines.length} 行${truncated ? "，已截断" : ""}）`;
        return {
            ok: true,
            summary,
            content,
            ...(truncated ? { truncated: true } : {}),
            data: {
                path: sandbox.display,
                size: file.size,
                lines: lines.length,
                start: start + 1,
                end,
            },
        };
    },
});

export const fsListTool = defineTool({
    name: "fs_list",
    description: "列出工作区内目录的文件与子目录；默认深度 1，最多 3 层，忽略依赖与构建目录。",
    parameters: z
        .object({
            path: z.string().trim().min(1).max(32_767).default(".").describe("目录路径，默认工作区根"),
            depth: z.number().int().min(1).max(3).optional().describe("递归深度，默认 1"),
        })
        .strict(),
    risk: "read",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        const sandbox = resolveSandboxPath(ctx.workspace.path, input.path, {
            ...(ctx.allowPaths ? { allowPaths: ctx.allowPaths } : {}),
            mustExist: true,
        });
        assertDirectory(sandbox);
        const depth = input.depth ?? 1;
        const lines: string[] = [];
        const walk = (directory: string, prefix: string, level: number): void => {
            if (lines.length >= MAX_LIST_ENTRIES || level > depth) {
                return;
            }
            let entries: Dirent[];
            try {
                entries = readdirSync(directory, { withFileTypes: true });
            } catch {
                return;
            }
            const sorted = [...entries].sort((left, right) => {
                if (left.isDirectory() !== right.isDirectory()) {
                    return left.isDirectory() ? -1 : 1;
                }
                return left.name.localeCompare(right.name);
            });
            for (const entry of sorted) {
                if (lines.length >= MAX_LIST_ENTRIES) {
                    return;
                }
                if (entry.isSymbolicLink()) {
                    continue;
                }
                if (entry.isDirectory() && SKIPPED_DIRECTORIES.has(entry.name)) {
                    continue;
                }
                const display = prefix ? `${prefix}/${entry.name}` : entry.name;
                if (entry.isDirectory()) {
                    lines.push(`${display}/`);
                    walk(join(directory, entry.name), display, level + 1);
                } else if (entry.isFile()) {
                    let size = 0;
                    try {
                        size = statSync(join(directory, entry.name)).size;
                    } catch {
                        size = 0;
                    }
                    lines.push(`${display} (${formatBytes(size)})`);
                }
            }
        };
        walk(sandbox.absolute, "", 1);
        const truncated = lines.length >= MAX_LIST_ENTRIES;
        return {
            ok: true,
            summary: `列出 ${sandbox.display}（${lines.length} 项${truncated ? "，已截断" : ""}）`,
            content: lines.join("\n"),
            ...(truncated ? { truncated: true } : {}),
            data: { path: sandbox.display, entries: lines.length },
        };
    },
});

export const fsGlobTool = defineTool({
    name: "fs_glob",
    description: "按 glob 匹配工作区文件路径；支持 *、**、?，默认最多返回 200 条，不跟随符号链接。",
    parameters: z
        .object({
            pattern: z.string().trim().min(1).max(500).describe("glob 模式，例如 src/**/*.ts"),
            limit: z.number().int().min(1).max(MAX_GLOB_ENTRIES).optional(),
        })
        .strict(),
    risk: "read",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        const root = resolveSandboxPath(ctx.workspace.path, ".", { mustExist: true });
        assertDirectory(root);
        const matcher = globToRegExp(toPosix(input.pattern));
        const limit = input.limit ?? DEFAULT_GLOB_LIMIT;
        const files = walkFiles(root.absolute, MAX_GLOB_ENTRIES * 4);
        const matches: string[] = [];
        for (const file of files) {
            if (matcher.test(file.display)) {
                matches.push(file.display);
                if (matches.length >= limit) {
                    break;
                }
            }
        }
        const truncated = matches.length >= limit;
        return {
            ok: true,
            summary: `glob ${input.pattern} 匹配 ${matches.length} 个文件${truncated ? "（达到上限）" : ""}`,
            content: matches.length > 0 ? matches.join("\n") : "没有匹配的文件。",
            ...(truncated ? { truncated: true } : {}),
            data: { pattern: input.pattern, count: matches.length },
        };
    },
});

export const fsGrepTool = defineTool({
    name: "fs_grep",
    description: "在工作区文本文件中按正则搜索内容，输出 文件:行号: 文本；可配合 glob 过滤，默认最多 100 条。",
    parameters: z
        .object({
            pattern: z.string().min(1).max(1_000).describe("JavaScript 正则表达式"),
            glob: z.string().trim().min(1).max(500).optional().describe("文件 glob，例如 src/**/*.ts"),
            limit: z.number().int().min(1).max(MAX_GREP_MATCHES).optional(),
            caseSensitive: z.boolean().optional().describe("是否区分大小写，默认 false"),
        })
        .strict(),
    risk: "read",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        let matcher: RegExp;
        try {
            matcher = new RegExp(input.pattern, input.caseSensitive ? "" : "i");
        } catch (error) {
            return failureResult(
                `正则表达式无效：${error instanceof Error ? error.message : "未知错误"}`,
                "E_TOOL_ARGS",
            );
        }
        const root = resolveSandboxPath(ctx.workspace.path, ".", { mustExist: true });
        assertDirectory(root);
        const fileMatcher = input.glob ? globToRegExp(toPosix(input.glob)) : null;
        const limit = input.limit ?? DEFAULT_GREP_LIMIT;
        const files = walkFiles(root.absolute, MAX_GREP_FILES);
        const matches: string[] = [];
        let scanned = 0;
        for (const file of files) {
            if (fileMatcher && !fileMatcher.test(file.display)) {
                continue;
            }
            scanned += 1;
            if (scanned > MAX_GREP_FILES || matches.length >= limit) {
                break;
            }
            let size = 0;
            try {
                size = statSync(file.absolute).size;
            } catch {
                continue;
            }
            if (size > MAX_GREP_BYTES || isBinaryPath(file.absolute)) {
                continue;
            }
            let text: string;
            try {
                text = readTextFile(file.absolute).text;
            } catch {
                continue;
            }
            const lines = text.split(/\r\n|\r|\n/);
            for (let index = 0; index < lines.length; index += 1) {
                const line = lines[index] ?? "";
                if (!matcher.test(line)) {
                    continue;
                }
                const preview = Array.from(line).slice(0, 300).join("");
                matches.push(`${file.display}:${index + 1}: ${preview}`);
                if (matches.length >= limit) {
                    break;
                }
            }
        }
        const truncated = matches.length >= limit;
        return {
            ok: true,
            summary: `搜索 ${input.pattern} 命中 ${matches.length} 行（扫描 ${scanned} 个文件${truncated ? "，达到上限" : ""}）`,
            content: matches.length > 0 ? matches.join("\n") : "没有匹配的内容。",
            ...(truncated ? { truncated: true } : {}),
            data: { pattern: input.pattern, matches: matches.length, scanned },
        };
    },
});

export const fsWriteTool = defineTool({
    name: "fs_write",
    description:
        "写入工作区文本文件；新文件或覆盖都会请求确认并展示 diff，写入前记录撤销快照。二进制或超大文件会被拒绝。",
    parameters: z
        .object({
            path: z.string().trim().min(1).max(32_767).describe("工作区相对路径或绝对路径"),
            content: z.string().max(MAX_WRITE_CHARS).describe("完整文件内容"),
        })
        .strict(),
    risk: "write",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        const sandbox = resolveSandboxPath(ctx.workspace.path, input.path, {
            ...(ctx.allowPaths ? { allowPaths: ctx.allowPaths } : {}),
        });
        if (existsSync(sandbox.absolute) && !statSync(sandbox.absolute).isFile()) {
            return failureResult(`目标不是文件，已拒绝写入：${sandbox.display}`, "E_TOOL_NOT_FILE");
        }
        const before = existsSync(sandbox.absolute) ? readTextFile(sandbox.absolute) : null;
        if (before?.binary) {
            return failureResult(`现有文件是二进制，已拒绝覆盖：${sandbox.display}`, "E_TOOL_BINARY");
        }
        if (before && before.size > MAX_WRITE_CHARS) {
            return failureResult(
                `现有文件超过 ${formatBytes(MAX_WRITE_CHARS)}，无法安全记录撤销快照：${sandbox.display}`,
                "E_TOOL_TOO_LARGE",
            );
        }
        const beforeText = before?.text ?? "";
        const diff = buildUnifiedDiff(sandbox.display, beforeText, input.content);
        const decision = await ctx.requestPermission({
            tool: "fs_write",
            risk: sandbox.externalWrite ? "danger" : "write",
            summary: `写入 ${sandbox.display}（+${diff.additions} -${diff.deletions}）`,
            scopeKey: `fs_write:${sandbox.display}`,
            diff: diff.patch,
            ...(sandbox.externalWrite ? { danger: true } : {}),
        });
        if (decision.decision === "deny") {
            return deniedResult(
                "写入",
                sandbox.display,
                decision.reason,
                decision.source === "plan" ? "E_PLAN_READONLY" : "E_PERMISSION",
            );
        }
        throwIfAborted(ctx.signal);
        ctx.recordChange({
            kind: "file",
            path: sandbox.absolute,
            label: `写入 ${sandbox.display}`,
            before: before ? beforeText : null,
            after: input.content,
        });
        atomicWriteFile(sandbox.absolute, input.content);
        return {
            ok: true,
            summary: `已写入 ${sandbox.display}（+${diff.additions} -${diff.deletions}）`,
            data: {
                path: sandbox.display,
                additions: diff.additions,
                deletions: diff.deletions,
                bytes: Buffer.byteLength(input.content, "utf8"),
            },
        };
    },
});

export const fsEditTool = defineTool({
    name: "fs_edit",
    description:
        "精确替换文件中的文本；默认要求 oldString 唯一匹配，replaceAll 可替换全部。失败时不修改文件，并记录撤销快照。",
    parameters: z
        .object({
            path: z.string().trim().min(1).max(32_767).describe("工作区相对路径或绝对路径"),
            oldString: z.string().min(1).max(200_000).describe("要替换的原文，必须精确匹配"),
            newString: z.string().max(500_000).describe("替换后的文本，可为空字符串"),
            replaceAll: z.boolean().optional().describe("是否替换全部匹配，默认 false"),
        })
        .strict(),
    risk: "write",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        const sandbox = resolveSandboxPath(ctx.workspace.path, input.path, {
            ...(ctx.allowPaths ? { allowPaths: ctx.allowPaths } : {}),
            mustExist: true,
        });
        assertFile(sandbox);
        const before = readTextFile(sandbox.absolute);
        if (before.binary) {
            return failureResult(`文件是二进制，已拒绝编辑：${sandbox.display}`, "E_TOOL_BINARY");
        }
        if (before.size > MAX_WRITE_CHARS) {
            return failureResult(
                `文件超过 ${formatBytes(MAX_WRITE_CHARS)}，无法安全编辑：${sandbox.display}`,
                "E_TOOL_TOO_LARGE",
            );
        }
        const occurrences = before.text.split(input.oldString).length - 1;
        if (occurrences === 0) {
            return failureResult(`oldString 在文件中不存在，未修改：${sandbox.display}`, "E_TOOL_EDIT_NOT_FOUND");
        }
        if (occurrences > 1 && input.replaceAll !== true) {
            return failureResult(
                `oldString 匹配 ${occurrences} 处，未修改；请提供更精确的上下文或设置 replaceAll=true`,
                "E_TOOL_EDIT_MULTIPLE",
            );
        }
        const afterText =
            input.replaceAll === true
                ? before.text.split(input.oldString).join(input.newString)
                : before.text.replace(input.oldString, () => input.newString);
        if (afterText === before.text) {
            return { ok: true, summary: `内容未变化：${sandbox.display}`, data: { path: sandbox.display } };
        }
        const diff = buildUnifiedDiff(sandbox.display, before.text, afterText);
        const decision = await ctx.requestPermission({
            tool: "fs_edit",
            risk: sandbox.externalWrite ? "danger" : "write",
            summary: `编辑 ${sandbox.display}（${occurrences} 处，+${diff.additions} -${diff.deletions}）`,
            scopeKey: `fs_edit:${sandbox.display}`,
            diff: diff.patch,
            ...(sandbox.externalWrite ? { danger: true } : {}),
        });
        if (decision.decision === "deny") {
            return deniedResult(
                "编辑",
                sandbox.display,
                decision.reason,
                decision.source === "plan" ? "E_PLAN_READONLY" : "E_PERMISSION",
            );
        }
        throwIfAborted(ctx.signal);
        ctx.recordChange({
            kind: "file",
            path: sandbox.absolute,
            label: `编辑 ${sandbox.display}`,
            before: before.text,
            after: afterText,
        });
        atomicWriteFile(sandbox.absolute, afterText);
        return {
            ok: true,
            summary: `已编辑 ${sandbox.display}（${occurrences} 处，+${diff.additions} -${diff.deletions}）`,
            data: {
                path: sandbox.display,
                occurrences,
                additions: diff.additions,
                deletions: diff.deletions,
            },
        };
    },
});

export const FILE_TOOLS: readonly ToolDef[] = [fsReadTool, fsListTool, fsGlobTool, fsGrepTool, fsWriteTool, fsEditTool];

export function countFileLines(text: string): number {
    return lineCount(text);
}
