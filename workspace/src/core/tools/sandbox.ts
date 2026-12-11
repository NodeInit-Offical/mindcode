import { existsSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class SandboxError extends Error {
    readonly code: "E_TOOL_SANDBOX" | "E_TOOL_NOT_FOUND" | "E_TOOL_NOT_DIRECTORY" | "E_TOOL_NOT_FILE" | "E_TOOL_OUTPUT";

    constructor(code: SandboxError["code"], message: string) {
        super(message);
        this.name = "SandboxError";
        this.code = code;
    }
}

export interface SandboxPath {
    /** realpath 后的绝对路径；新建文件时解析最近的已存在祖先。 */
    absolute: string;
    /** 工作区相对路径（`/` 分隔）；工作区外为规范化绝对路径。 */
    display: string;
    insideWorkspace: boolean;
    /** 是否位于配置的额外允许目录内。 */
    insideAllowPath: boolean;
    /** 对外部目录的写入仍需按 danger 逐次确认。 */
    externalWrite: boolean;
}

export interface SandboxOptions {
    allowPaths?: readonly string[];
    mustExist?: boolean;
}

function normalizeRoot(root: string): string {
    try {
        return realpathSync.native(root);
    } catch {
        return resolve(root);
    }
}

export function toPosix(value: string): string {
    return value.replaceAll("\\", "/");
}

export function isInsideRoot(root: string, candidate: string): boolean {
    const rel = relative(root, candidate);
    if (rel === "") {
        return true;
    }
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/** 解析目标路径最近的已存在祖先，再拼回缺失部分；用于新建文件。 */
function resolveWithMissing(target: string): string {
    if (existsSync(target)) {
        return realpathSync.native(target);
    }
    const suffix: string[] = [];
    let current = target;
    while (!existsSync(current)) {
        const parent = dirname(current);
        if (parent === current) {
            return resolve(target);
        }
        suffix.unshift(relative(parent, current));
        current = parent;
    }
    const base = realpathSync.native(current);
    return join(base, ...suffix);
}

function displayPath(workspaceRoot: string, absolute: string, inside: boolean): string {
    if (inside) {
        const rel = relative(workspaceRoot, absolute);
        return rel ? toPosix(rel) : ".";
    }
    return toPosix(absolute);
}

/**
 * 工作区沙箱（03 §15.2）：
 * - 使用 realpath 解析符号链接、junction 与 Windows 短路径；
 * - `..` 逃逸和指向工作区外部的链接一律拒绝；
 * - 额外允许目录默认只读，写入由调用方标记为 danger 并逐次确认。
 */
export function resolveSandboxPath(workspaceRoot: string, input: string, options: SandboxOptions = {}): SandboxPath {
    if (!input || input.includes("\0")) {
        throw new SandboxError("E_TOOL_SANDBOX", "路径为空或包含非法字符");
    }
    if (options.mustExist && !existsSync(resolve(workspaceRoot, input))) {
        throw new SandboxError("E_TOOL_NOT_FOUND", `路径不存在：${input}`);
    }

    const root = normalizeRoot(workspaceRoot);
    const candidate = isAbsolute(input) ? resolve(input) : resolve(root, input);
    const absolute = resolveWithMissing(candidate);

    const insideWorkspace = isInsideRoot(root, absolute);
    const allowRoots = (options.allowPaths ?? [])
        .filter((value) => value.trim().length > 0)
        .map((value) => normalizeRoot(value));
    const insideAllowPath = allowRoots.some((allowRoot) => isInsideRoot(allowRoot, absolute));

    if (!insideWorkspace && !insideAllowPath) {
        throw new SandboxError("E_TOOL_SANDBOX", `路径不在工作区或允许目录内：${input}`);
    }

    return {
        absolute,
        display: displayPath(root, absolute, insideWorkspace),
        insideWorkspace,
        insideAllowPath,
        externalWrite: !insideWorkspace,
    };
}

export function assertDirectory(sandbox: SandboxPath): void {
    let isDirectory = false;
    try {
        isDirectory = statSync(sandbox.absolute).isDirectory();
    } catch {
        throw new SandboxError("E_TOOL_NOT_DIRECTORY", `目录不存在：${sandbox.display}`);
    }
    if (!isDirectory) {
        throw new SandboxError("E_TOOL_NOT_DIRECTORY", `不是目录：${sandbox.display}`);
    }
}

export function assertFile(sandbox: SandboxPath): void {
    let isFile = false;
    try {
        isFile = statSync(sandbox.absolute).isFile();
    } catch {
        throw new SandboxError("E_TOOL_NOT_FOUND", `文件不存在：${sandbox.display}`);
    }
    if (!isFile) {
        throw new SandboxError("E_TOOL_NOT_FILE", `不是文件：${sandbox.display}`);
    }
}

/** Shell cwd 必须位于工作区内（允许目录不作为命令工作目录）。 */
export function resolveWorkspaceDirectory(workspaceRoot: string, input: string): SandboxPath {
    const sandbox = resolveSandboxPath(workspaceRoot, input, { mustExist: true });
    if (!sandbox.insideWorkspace) {
        throw new SandboxError("E_TOOL_SANDBOX", "命令工作目录必须在工作区内");
    }
    assertDirectory(sandbox);
    return sandbox;
}
