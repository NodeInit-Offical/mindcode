import { mkdirSync } from "node:fs";
import { join, relative } from "node:path";
import { atomicWriteFile } from "../../util/atomic-write";
import type { ToolContext, ToolResult } from "./types";

export const TOOL_SUMMARY_MAX = 200;
export const TOOL_CONTENT_MAX = 4_000;

function charLength(value: string): number {
    return Array.from(value).length;
}

export function clampToolSummary(summary: string, max = TOOL_SUMMARY_MAX): string {
    const normalized = summary.replace(/\s+/g, " ").trim();
    const characters = Array.from(normalized);
    if (characters.length <= max) {
        return normalized;
    }
    return `${characters.slice(0, Math.max(0, max - 1)).join("")}…`;
}

export function toolArtifactName(toolCallId: string, now: Date): string {
    const safe = toolCallId
        .replace(/[^A-Za-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 80);
    const suffix = safe || `call-${now.getTime()}`;
    return `tool-${suffix}.txt`;
}

/**
 * 统一收口工具结果：摘要 ≤200 字，正文 ≤4000 字；
 * 超出部分写入 `artifacts/tool-<id>.txt`，并只把截断正文与相对路径交给模型/UI。
 */
export function finalizeToolResult(result: ToolResult, ctx: ToolContext, toolCallId: string): ToolResult {
    const summary = clampToolSummary(ctx.redact(result.summary));
    const redactedContent = result.content === undefined ? undefined : ctx.redact(result.content);
    let content = redactedContent;
    let artifactPath = result.artifactPath;
    let truncated = result.truncated === true;

    if (content !== undefined && charLength(content) > TOOL_CONTENT_MAX) {
        const fileName = toolArtifactName(toolCallId, ctx.now());
        const absolute = join(ctx.artifactsDir, fileName);
        try {
            mkdirSync(ctx.artifactsDir, { recursive: true });
            atomicWriteFile(absolute, content);
            artifactPath = relative(ctx.workspace.path, absolute).replaceAll("\\", "/");
        } catch {
            // 写 artifact 失败不影响工具结果；仍截断正文并在 UI 提示。
        }
        content = Array.from(content).slice(0, TOOL_CONTENT_MAX).join("");
        truncated = true;
    }

    return {
        ...result,
        ok: result.ok,
        summary,
        ...(content !== undefined ? { content } : {}),
        ...(artifactPath !== undefined ? { artifactPath } : {}),
        ...(truncated ? { truncated: true } : {}),
    };
}

/** 回传给模型的工具消息；只包含安全字段，重放历史时同样使用。 */
export function serializeToolResult(result: ToolResult): string {
    return JSON.stringify({
        ok: result.ok,
        summary: result.summary,
        ...(result.content !== undefined ? { content: result.content } : {}),
        ...(result.artifactPath !== undefined ? { artifact: result.artifactPath } : {}),
        ...(result.truncated ? { truncated: true } : {}),
        ...(result.denied ? { denied: true } : {}),
        ...(result.cancelled ? { cancelled: true } : {}),
        ...(result.data !== undefined ? { data: result.data } : {}),
    });
}
