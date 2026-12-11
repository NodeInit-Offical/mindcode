import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { resolveWorkspaceLayout } from "../../core/workspaces";
import { MapService, buildMapContextSummary, validateMapDocument } from "../../design";

/**
 * 主进程侧工作区上下文读取（T5-01）：
 * - AGENTS.md 只读取前 8 KB，超出部分截断并显式提示；
 * - design 工作区读取总图并生成 L0/L1 摘要，聚焦节点追加 L2；
 * - 读取失败不阻断对话，只返回空摘要与错误说明。
 */
export const AGENTS_MAX_BYTES = 8 * 1_024;
export const MAX_CONTEXT_FOCUS_NODES = 5;

export interface WorkspaceContextTarget {
    path: string;
    kind: "design" | "plain";
}

export interface WorkspaceContextFiles {
    agents: string;
    agentsBytes: number;
    agentsTruncated: boolean;
    mapSummary: string;
    mapRevision?: number;
    mapErrors: number;
    mapWarnings: number;
    mapError?: string;
}

interface PrefixRead {
    text: string;
    bytes: number;
    truncated: boolean;
}

function readPrefix(file: string, maxBytes: number): PrefixRead {
    const descriptor = openSync(file, "r");
    try {
        const stat = fstatSync(descriptor);
        if (!stat.isFile()) {
            return { text: "", bytes: 0, truncated: false };
        }
        const wanted = Math.min(stat.size, maxBytes + 1);
        const buffer = Buffer.alloc(wanted);
        const read = readSync(descriptor, buffer, 0, wanted, 0);
        const truncated = stat.size > maxBytes;
        let length = Math.min(read, maxBytes);
        // 避免在 UTF-8 多字节字符中间截断：回退到最后一个完整字符。
        let text = buffer.subarray(0, length).toString("utf8");
        while (text.endsWith("\uFFFD")) {
            text = text.slice(0, -1);
            length -= 1;
        }
        return { text, bytes: length, truncated };
    } finally {
        closeSync(descriptor);
    }
}

export function readAgentsFile(workspacePath: string): PrefixRead & { exists: boolean } {
    const file = resolveWorkspaceLayout(workspacePath).agentsFile;
    if (!existsSync(file)) {
        return { text: "", bytes: 0, truncated: false, exists: false };
    }
    try {
        const result = readPrefix(file, AGENTS_MAX_BYTES);
        const text = result.text.replace(/^\uFEFF/, "").trim();
        return {
            text:
                result.truncated && text
                    ? `${text}\n\n（AGENTS.md 超过 8 KB，已截断；仅使用前 ${AGENTS_MAX_BYTES} 字节。）`
                    : text,
            bytes: result.bytes,
            truncated: result.truncated,
            exists: true,
        };
    } catch {
        return { text: "", bytes: 0, truncated: false, exists: true };
    }
}

export function readWorkspaceContext(
    target: WorkspaceContextTarget,
    focusNodeIds: readonly string[] = [],
): WorkspaceContextFiles {
    const agents = readAgentsFile(target.path);
    const result: WorkspaceContextFiles = {
        agents: agents.text,
        agentsBytes: agents.bytes,
        agentsTruncated: agents.truncated,
        mapSummary: "",
        mapErrors: 0,
        mapWarnings: 0,
    };
    if (target.kind !== "design") {
        return result;
    }
    try {
        const service = new MapService(target.path);
        const snapshot = service.load();
        const report = validateMapDocument(snapshot.document);
        result.mapSummary = buildMapContextSummary(snapshot.document, {
            focusNodeIds: [...new Set(focusNodeIds)].slice(0, MAX_CONTEXT_FOCUS_NODES),
            validation: report,
        });
        result.mapRevision = snapshot.document.revision;
        result.mapErrors = report.errors.length;
        result.mapWarnings = report.warnings.length;
    } catch (error) {
        result.mapError = error instanceof Error ? error.message : "总图读取失败";
    }
    return result;
}
