import { redact } from "../../util/redact";
import type { SessionDetail, SessionMessage, SessionToolExecution, SessionUsageSummary } from "./schema";

export type SessionExportFormat = "markdown" | "json";

export interface SessionExportOptions {
    exportedAt?: Date;
    /** 主进程已知密钥；导出内容在序列化后整体替换，避免任何字段遗漏。 */
    knownSecrets?: readonly string[];
    appVersion?: string;
}

export interface SessionExportFile {
    format: SessionExportFormat;
    title: string;
    fileName: string;
    content: string;
}

const MAX_FILE_STEM = 64;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function pad(value: number): string {
    return String(value).padStart(2, "0");
}

function timestampSuffix(date: Date): string {
    return [
        date.getFullYear(),
        pad(date.getMonth() + 1),
        pad(date.getDate()),
        "-",
        pad(date.getHours()),
        pad(date.getMinutes()),
        pad(date.getSeconds()),
    ].join("");
}

/** 文件名校验目标为 Windows 保存对话框；去掉非法字符与结尾点/空格。 */
export function sanitizeExportTitle(title: string): string {
    let value = title
        .replace(/[<>:"/\\|?*]/g, " ")
        .replace(/\p{Cc}/gu, " ")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/[. ]+$/g, "");
    value = Array.from(value).slice(0, MAX_FILE_STEM).join("").trim();
    if (!value) {
        return "";
    }
    return WINDOWS_RESERVED.test(value) ? `会话-${value}` : value;
}

export function sessionExportFileName(
    title: string,
    sessionId: string,
    format: SessionExportFormat,
    exportedAt: Date = new Date(),
): string {
    const stem = sanitizeExportTitle(title) || `session-${sessionId.slice(-8)}`;
    const extension = format === "markdown" ? "md" : "json";
    return `${stem}-${timestampSuffix(exportedAt)}.${extension}`;
}

function formatMode(mode: SessionDetail["meta"]["mode"]): string {
    return mode === "plan" ? "plan（只出方案）" : "build";
}

function formatUsage(usage: SessionUsageSummary): string {
    const parts = [`${usage.requests} 次请求`, `${usage.inputTokens} 输入 tokens`, `${usage.outputTokens} 输出 tokens`];
    if (usage.cachedInputTokens > 0) {
        parts.push(`${usage.cachedInputTokens} 缓存 tokens`);
    }
    if (usage.costUsd !== undefined) {
        parts.push(`$${usage.costUsd.toFixed(4)}`);
    }
    return parts.join(" · ");
}

function codeBlock(value: string, language = ""): string {
    return `\`\`\`${language}\n${value}\n\`\`\``;
}

function toolInputText(tool: SessionToolExecution): string {
    if (tool.input === undefined) {
        return "";
    }
    if (typeof tool.input === "string") {
        return tool.input;
    }
    try {
        return JSON.stringify(tool.input, null, 2);
    } catch {
        return String(tool.input);
    }
}

function toolStatus(tool: SessionToolExecution): string {
    if (tool.ok === true) {
        return "成功";
    }
    if (tool.ok === false) {
        return "失败";
    }
    return "未执行（M2 只记录工具调用）";
}

function renderTool(tool: SessionToolExecution, index: number): string[] {
    const lines = [`### ${index + 1}. ${tool.name}`, "", `- 状态：${toolStatus(tool)}`];
    if (tool.callSeq !== undefined) {
        lines.push(`- 调用序号：${tool.callSeq}`);
    }
    if (tool.callAt) {
        lines.push(`- 调用时间：${tool.callAt}`);
    }
    if (tool.resultSeq !== undefined) {
        lines.push(`- 结果序号：${tool.resultSeq}`);
    }
    if (tool.resultAt) {
        lines.push(`- 结果时间：${tool.resultAt}`);
    }
    if (tool.artifact) {
        lines.push(`- 产物：\`${tool.artifact}\``);
    }
    lines.push("");
    const input = toolInputText(tool);
    if (input) {
        lines.push("参数：", "", codeBlock(input, "json"), "");
    }
    if (tool.summary) {
        lines.push("结果摘要：", "", tool.summary, "");
    }
    if (tool.truncated) {
        lines.push("> 工具结果已截断，完整内容请查看对应产物。", "");
    }
    return lines;
}

function renderReferences(message: SessionMessage): string[] {
    const references = message.references ?? [];
    if (references.length === 0) {
        return [];
    }
    const lines = ["", "引用："];
    for (const reference of references) {
        const detail = reference.detail ? ` · ${reference.detail}` : "";
        const note = reference.note ? `（${reference.note}）` : "";
        lines.push(`- [${reference.kind}] ${reference.label}${detail}${note}`);
    }
    return lines;
}

function renderMessage(message: SessionMessage, index: number): string[] {
    const role = message.role === "user" ? "用户" : "助手";
    const markers = [message.partial ? "部分内容" : null].filter((value): value is string => value !== null);
    const title = `### ${index + 1}. ${role} · ${message.at}${markers.length > 0 ? ` · ${markers.join(" · ")}` : ""}`;
    const lines = [title, "", message.text || "（无文本内容）", ...renderReferences(message)];
    if (message.toolCalls && message.toolCalls.length > 0) {
        lines.push("", "本轮工具调用：");
        for (const call of message.toolCalls) {
            lines.push(`- \`${call.name}\`（${call.id}）`);
        }
    }
    return [...lines, ""];
}

function buildMarkdown(detail: SessionDetail, exportedAt: Date, appVersion?: string): string {
    const { meta, usage } = detail;
    const userCount = detail.messages.filter((message) => message.role === "user").length;
    const assistantCount = detail.messages.length - userCount;
    const lines = [
        `# ${meta.title}`,
        "",
        "> 本文件由 MindCode 导出，已自动脱敏；工具调用记录只代表当时的请求与结果。",
        "",
        "## 会话信息",
        "",
        `- 会话 ID：\`${meta.id}\``,
        `- 创建时间：${meta.createdAt}`,
        `- 更新时间：${meta.updatedAt}`,
        `- 模式：${formatMode(meta.mode)}`,
        `- 模型：${meta.model ? `\`${meta.model.providerId} · ${meta.model.modelId}\`` : "未记录"}`,
        `- 消息：${detail.messages.length} 条（用户 ${userCount} / 助手 ${assistantCount}）`,
        `- 用量：${formatUsage(usage)}`,
        `- 导出时间：${exportedAt.toISOString()}`,
        ...(appVersion ? [`- 应用版本：${appVersion}`] : []),
        "",
    ];

    if (detail.compactions.length > 0) {
        lines.push("## 上下文压缩", "");
        for (const [index, compaction] of detail.compactions.entries()) {
            lines.push(
                `### 压缩 ${index + 1} · ${compaction.at}（已压缩 ${compaction.compactedMessages} 条消息）`,
                "",
                compaction.summary,
                "",
            );
        }
    }

    lines.push("## 工具调用", "");
    if (detail.tools.length === 0) {
        lines.push("（本会话没有工具调用）", "");
    } else {
        for (const [index, tool] of detail.tools.entries()) {
            lines.push(...renderTool(tool, index));
        }
    }

    lines.push("## 会话记录", "");
    if (detail.messages.length === 0) {
        lines.push("（尚无消息）", "");
    } else {
        for (const [index, message] of detail.messages.entries()) {
            lines.push(...renderMessage(message, index));
        }
    }

    if (detail.warnings.length > 0) {
        lines.push("## 恢复警告", "");
        for (const warning of detail.warnings) {
            lines.push(`- \`${warning.code}\` ${warning.message}`);
        }
        lines.push("");
    }

    return `${lines.join("\n").trimEnd()}\n`;
}

function buildJson(detail: SessionDetail, exportedAt: Date, appVersion?: string): string {
    const payload = {
        format: "mindcode.session.v1",
        exportedAt: exportedAt.toISOString(),
        ...(appVersion ? { app: { name: "MindCode", version: appVersion } } : {}),
        session: {
            id: detail.meta.id,
            title: detail.meta.title,
            createdAt: detail.meta.createdAt,
            updatedAt: detail.meta.updatedAt,
            mode: detail.meta.mode,
            ...(detail.meta.model ? { model: { ...detail.meta.model } } : {}),
            messageCount: detail.meta.messageCount,
            lastSeq: detail.meta.lastSeq,
            skippedLines: detail.skippedLines,
            readOnly: detail.readOnly,
        },
        usage: { ...detail.usage },
        compactions: detail.compactions.map((compaction) => ({
            seq: compaction.seq,
            at: compaction.at,
            fromSeq: compaction.fromSeq,
            summary: compaction.summary,
            ...(compaction.keepSeqs ? { keepSeqs: [...compaction.keepSeqs] } : {}),
            compactedMessages: compaction.compactedMessages,
        })),
        tools: detail.tools.map((tool) => ({
            id: tool.id,
            name: tool.name,
            ...(tool.input !== undefined ? { input: tool.input } : {}),
            ...(tool.ok !== undefined ? { ok: tool.ok } : {}),
            ...(tool.summary !== undefined ? { summary: tool.summary } : {}),
            ...(tool.truncated ? { truncated: true } : {}),
            ...(tool.artifact !== undefined ? { artifact: tool.artifact } : {}),
            ...(tool.callSeq !== undefined ? { callSeq: tool.callSeq } : {}),
            ...(tool.resultSeq !== undefined ? { resultSeq: tool.resultSeq } : {}),
            ...(tool.callAt !== undefined ? { callAt: tool.callAt } : {}),
            ...(tool.resultAt !== undefined ? { resultAt: tool.resultAt } : {}),
        })),
        messages: detail.messages.map((message) => ({
            seq: message.seq,
            at: message.at,
            role: message.role,
            text: message.text,
            ...(message.partial ? { partial: true } : {}),
            ...(message.toolCalls && message.toolCalls.length > 0
                ? {
                      toolCalls: message.toolCalls.map((call) => ({
                          id: call.id,
                          name: call.name,
                          ...(call.input !== undefined ? { input: call.input } : {}),
                      })),
                  }
                : {}),
            ...(message.references && message.references.length > 0
                ? { references: message.references.map((reference) => ({ ...reference })) }
                : {}),
        })),
        warnings: detail.warnings.map((warning) => ({ ...warning })),
    };
    return `${JSON.stringify(payload, null, 2)}\n`;
}

/**
 * 生成会话导出内容；先序列化再整体脱敏，Markdown/JSON 使用同一份密钥列表。
 * 调用方只负责保存对话框与写盘，导出正文不进入渲染进程。
 */
export function buildSessionExport(
    detail: SessionDetail,
    format: SessionExportFormat,
    options: SessionExportOptions = {},
): SessionExportFile {
    const exportedAt = options.exportedAt ?? new Date();
    const raw =
        format === "markdown"
            ? buildMarkdown(detail, exportedAt, options.appVersion)
            : buildJson(detail, exportedAt, options.appVersion);
    return {
        format,
        title: detail.meta.title,
        fileName: sessionExportFileName(detail.meta.title, detail.meta.id, format, exportedAt),
        content: redact(raw, [...(options.knownSecrets ?? [])]),
    };
}
