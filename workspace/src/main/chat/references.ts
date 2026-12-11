import { closeSync, openSync, readSync, readdirSync, statSync } from "node:fs";
import { WorkspaceError } from "../../core/workspaces/errors";
import { resolveWorkspaceLayout } from "../../core/workspaces/layout";
import type { ChatReferenceInput, ChatReferenceView } from "../../shared/ipc";
import { mapNodePath, nodeChildren, nodeMetaText, readMapNodeIndex, resolveWorkspaceFile } from "../workspace/search";

const MAX_FILE_BYTES = 256 * 1024;
const MAX_FILE_CHARS = 30_000;
const MAX_TOTAL_CONTEXT_CHARS = 80_000;
const MAX_DIRECTORY_ENTRIES = 80;
const IMAGE_EXTENSION = /\.(?:avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i;

export interface ResolvedChatReference {
    view: ChatReferenceView;
    /** 仅供当前轮注入模型；不写入会话 JSONL。 */
    context: string;
}

interface ReadPrefixResult {
    text: string;
    truncated: boolean;
    binary: boolean;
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

function readPrefix(absolutePath: string, maxBytes: number): ReadPrefixResult {
    const buffer = Buffer.alloc(maxBytes);
    const descriptor = openSync(absolutePath, "r");
    let read = 0;
    try {
        read = readSync(descriptor, buffer, 0, maxBytes, 0);
    } finally {
        closeSync(descriptor);
    }
    const slice = buffer.subarray(0, read);
    if (slice.includes(0)) {
        return { text: "", truncated: false, binary: true };
    }
    const info = statSync(absolutePath);
    const text = slice.toString("utf8").replace(/^\uFEFF/, "");
    return {
        text,
        truncated: info.size > read,
        binary: false,
    };
}

function fileContext(relativePath: string, absolutePath: string, size: number): { context: string; note?: string } {
    const prefix = `【引用文件】${relativePath}（${formatBytes(size)}）`;
    const read = readPrefix(absolutePath, MAX_FILE_BYTES);
    if (read.binary) {
        return {
            context: `${prefix}\n（二进制文件，未注入正文内容）`,
            note: "二进制文件，仅记录引用",
        };
    }
    const note = read.truncated ? "文件较大，已截断注入" : undefined;
    const clipped =
        read.text.length > MAX_FILE_CHARS
            ? { text: read.text.slice(0, MAX_FILE_CHARS), note: "文件较长，已截断注入" }
            : { text: read.text, note };
    if (!clipped.text) {
        return {
            context: `${prefix}\n（空文件）`,
            ...(clipped.note ? { note: clipped.note } : {}),
        };
    }
    return {
        context: `${prefix}\n<<<文件内容开始\n${clipped.text}\n文件内容结束>>>`,
        ...(clipped.note ? { note: clipped.note } : {}),
    };
}

function directoryContext(relativePath: string, absolutePath: string): { context: string; note?: string } {
    let names: string[] = [];
    try {
        names = readdirSync(absolutePath, { withFileTypes: true })
            .filter((entry) => entry.isFile() || entry.isDirectory())
            .map((entry) => `${entry.name}${entry.isDirectory() ? "/" : ""}`)
            .sort((left, right) => left.localeCompare(right, "zh-CN"));
    } catch {
        names = [];
    }
    const visible = names.slice(0, MAX_DIRECTORY_ENTRIES);
    const note = names.length > visible.length ? "目录条目较多，已截断" : undefined;
    const body = visible.length > 0 ? visible.map((name) => `- ${name}`).join("\n") : "（空目录或无法读取目录内容）";
    return {
        context: `【引用目录】${relativePath}（${names.length} 个条目）\n${body}`,
        ...(note ? { note } : {}),
    };
}

function nodeContext(workspacePath: string, nodeId: string): ResolvedChatReference {
    const mapFile = resolveWorkspaceLayout(workspacePath).mapFile;
    const index = readMapNodeIndex(mapFile);
    if (index.size === 0) {
        throw new WorkspaceError("E_WS_INVALID", "总图不存在、为空或无法解析，不能引用节点");
    }
    const node = index.get(nodeId);
    if (!node) {
        throw new WorkspaceError("E_WS_NOT_FOUND", `找不到总图节点：${nodeId}`);
    }
    const path = mapNodePath(index, node.id);
    const children = nodeChildren(index, node.id);
    const details = nodeMetaText(node);
    const lines = [
        `【引用总图节点】${path.join(" / ")}`,
        `- id：${node.id}`,
        `- 类型：${node.type}`,
        ...(details ? details.split("\n").map((line) => `- ${line}`) : []),
        ...(children.length > 0 ? [`- 子节点：${children.map((child) => child.name).join("、")}`] : []),
    ];
    return {
        view: {
            kind: "node",
            id: node.id,
            label: node.name,
            detail: path.join(" / "),
            nodeType: node.type,
            ...(typeof node.meta.code === "string" && node.meta.code ? { code: node.meta.code } : {}),
        },
        context: lines.join("\n"),
    };
}

/**
 * 引用解析（T2-06）：路径校验始终以主进程持有的已打开工作区为根。
 * 文件正文只在本轮请求内注入，不写回会话；JSONL 只保存可展示的引用快照。
 */
export function resolveChatReferences(
    workspacePath: string,
    inputs: readonly ChatReferenceInput[],
): ResolvedChatReference[] {
    if (inputs.length === 0) {
        return [];
    }
    const resolved: ResolvedChatReference[] = [];
    const seen = new Set<string>();
    let usedChars = 0;

    for (const input of inputs) {
        const key = `${input.kind}:${input.id}`;
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);

        if (input.kind === "node") {
            const reference = nodeContext(workspacePath, input.id);
            const remaining = MAX_TOTAL_CONTEXT_CHARS - usedChars;
            const context =
                remaining <= 0
                    ? ""
                    : reference.context
                          .slice(0, remaining)
                          .concat(
                              reference.context.length > remaining ? "\n（引用上下文已达上限，后续内容已截断）" : "",
                          );
            usedChars += context.length;
            resolved.push({ view: reference.view, context });
            continue;
        }

        const file = resolveWorkspaceFile(workspacePath, input.id);
        const baseView: ChatReferenceView = {
            kind: input.kind,
            id: file.entry.path,
            label: file.entry.name,
            detail: file.entry.path,
            ...(file.entry.size !== null ? { size: file.entry.size } : {}),
            ...(file.entry.modifiedAt ? { modifiedAt: file.entry.modifiedAt } : {}),
        };

        if (input.kind === "image") {
            if (file.entry.kind !== "file" || !IMAGE_EXTENSION.test(file.entry.name)) {
                throw new WorkspaceError("E_WS_INVALID", `不是可识别的图片文件：${file.entry.path}`, file.entry.path);
            }
            const context = `【附件】${file.entry.path}（图片${file.entry.size !== null ? `，${formatBytes(file.entry.size)}` : ""}）`;
            resolved.push({ view: baseView, context });
            continue;
        }

        if (file.entry.kind === "directory") {
            const listing = directoryContext(file.entry.path, file.absolutePath);
            const remaining = MAX_TOTAL_CONTEXT_CHARS - usedChars;
            const context = remaining <= 0 ? "" : listing.context.slice(0, remaining);
            usedChars += context.length;
            resolved.push({
                view: { ...baseView, ...(listing.note ? { note: listing.note } : {}) },
                context,
            });
            continue;
        }

        const content = fileContext(file.entry.path, file.absolutePath, file.entry.size ?? 0);
        const remaining = MAX_TOTAL_CONTEXT_CHARS - usedChars;
        const context =
            remaining <= 0
                ? ""
                : content.context
                      .slice(0, remaining)
                      .concat(content.context.length > remaining ? "\n（引用上下文已达上限，后续内容已截断）" : "");
        usedChars += context.length;
        resolved.push({
            view: { ...baseView, ...(content.note ? { note: content.note } : {}) },
            context,
        });
    }

    return resolved;
}
