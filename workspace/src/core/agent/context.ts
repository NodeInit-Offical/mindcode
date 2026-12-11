import type { ChatMessage } from "../providers/types";
import { estimateChatTokens, estimateMessageTokens, estimateTokens, truncateToTokens } from "./tokens";

/**
 * Agent 上下文预算（03 §14，T5-01）。
 *
 * 可用预算 = 模型上下文窗口 × 80%，其余 20% 作为输出预留。
 * 各段占比以可用预算为基准：系统提示+规则 10%、总图摘要 15%、
 * 会话摘要 10%、最近消息 45%、工具结果 20%。
 *
 * 阈值同样以可用预算为基准：
 * - ≥75%：建议压缩会话摘要；
 * - ≥90%：强制裁剪并提示用户。
 */
export const CONTEXT_OUTPUT_RESERVE_RATIO = 0.2;
export const CONTEXT_BUDGET_RATIO = 1 - CONTEXT_OUTPUT_RESERVE_RATIO;
export const COMPACT_TRIGGER_RATIO = 0.75;
export const FORCE_TRIM_RATIO = 0.9;

export const CONTEXT_SECTION_RATIOS = {
    system: 0.1,
    map: 0.15,
    session: 0.1,
    messages: 0.45,
    tools: 0.2,
} as const;

/** 单条工具结果注入上限（字符）。 */
export const TOOL_RESULT_MAX_CHARS = 4_000;
/** 较早工具结果折叠为一行摘要时的上限（字符）。 */
export const OLD_TOOL_RESULT_MAX_CHARS = 240;
/** 无论预算如何，最近两轮原文尽量保留。 */
export const KEEP_RECENT_ROUNDS = 2;

const TRUNCATED_MARK = "…（已按上下文预算截断）";
const FOLDED_MARK = "…（较早工具结果已折叠）";

export interface ContextWarning {
    code:
        | "rules-truncated"
        | "map-truncated"
        | "session-truncated"
        | "messages-trimmed"
        | "tool-results-trimmed"
        | "force-trimmed";
    message: string;
}

export interface AgentContextSectionUsage {
    system: number;
    rules: number;
    map: number;
    session: number;
    messages: number;
    tools: number;
}

export interface AgentContextUsage {
    contextWindow: number;
    budgetTokens: number;
    /** 按原始内容估算的请求 token，用于压缩阈值判断。 */
    requestedTokens: number;
    /** 裁剪后实际发送的估算 token。 */
    estimatedTokens: number;
    /** requestedTokens / budgetTokens，可能大于 1。 */
    ratio: number;
    /** estimatedTokens / budgetTokens。 */
    finalRatio: number;
    sections: AgentContextSectionUsage;
}

export interface AgentContextTrimmed {
    messages: number;
    toolResults: number;
    rules: boolean;
    map: boolean;
    session: boolean;
}

export interface AgentContextResult {
    /** 第一条固定为 system，其后为历史消息。 */
    messages: ChatMessage[];
    usage: AgentContextUsage;
    warnings: ContextWarning[];
    trimmed: AgentContextTrimmed;
    compactSuggested: boolean;
    forceTrimmed: boolean;
}

export interface BuildAgentContextInput {
    contextWindow: number;
    systemPrompt: string;
    /** 工作区 AGENTS.md 正文；已由读取层按 8 KB 截断。 */
    rules?: string;
    /** 总图分层摘要。 */
    mapSummary?: string;
    /** compaction 生成的五段摘要。 */
    sessionSummary?: string;
    /** 不含 system 的历史消息与当前输入。 */
    messages: readonly ChatMessage[];
}

function sectionBudget(budget: number, ratio: number): number {
    return Math.max(0, Math.floor(budget * ratio));
}

function recentRoundStart(messages: readonly ChatMessage[], rounds = KEEP_RECENT_ROUNDS): number {
    let seen = 0;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") {
            seen += 1;
            if (seen >= rounds) {
                return index;
            }
        }
    }
    return 0;
}

function firstLine(text: string, limit: number): string {
    const line = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
    return line.length <= limit ? line : `${line.slice(0, limit)}${FOLDED_MARK}`;
}

/**
 * 工具结果裁剪：
 * - 所有工具结果单条不超过 4000 字符；
 * - 最近两轮之外的旧结果折叠为一行摘要。
 */
function trimToolResults(messages: ChatMessage[]): { messages: ChatMessage[]; folded: number } {
    const start = recentRoundStart(messages);
    let folded = 0;
    const next = messages.map((message, index) => {
        if (message.role !== "tool") {
            return message;
        }
        if (index < start && message.content.length > OLD_TOOL_RESULT_MAX_CHARS) {
            folded += 1;
            return { ...message, content: firstLine(message.content, OLD_TOOL_RESULT_MAX_CHARS) };
        }
        if (message.content.length > TOOL_RESULT_MAX_CHARS) {
            folded += 1;
            return {
                ...message,
                content: `${message.content.slice(0, TOOL_RESULT_MAX_CHARS)}${TRUNCATED_MARK}`,
            };
        }
        return message;
    });
    return { messages: next, folded };
}

function totalTokens(messages: readonly ChatMessage[]): number {
    return estimateChatTokens(messages);
}

/**
 * 裁剪历史消息：
 * 1. 从最旧的整轮开始丢弃，始终优先保留最近两轮；
 * 2. 若最近两轮本身仍超预算，再从最旧的消息开始压缩正文；
 * 3. 以 user 消息为轮次边界，避免拆散 assistant.tool_calls 与 tool 结果。
 */
function trimHistory(
    input: readonly ChatMessage[],
    limitTokens: number,
): { messages: ChatMessage[]; dropped: number; truncated: number } {
    const messages = [...input];
    let dropped = 0;
    let truncated = 0;
    if (limitTokens <= 0) {
        return { messages: [], dropped: messages.length, truncated: 0 };
    }
    if (totalTokens(messages) <= limitTokens) {
        return { messages, dropped: 0, truncated: 0 };
    }

    let start = 0;
    let recentStart = recentRoundStart(messages);

    while (totalTokens(messages) > limitTokens && start < recentStart) {
        let nextUser = recentStart;
        for (let index = start + 1; index < recentStart; index += 1) {
            if (messages[index]?.role === "user") {
                nextUser = index;
                break;
            }
        }
        if (nextUser <= start) {
            break;
        }
        const dropCount = nextUser - start;
        dropped += dropCount;
        messages.splice(start, dropCount);
        recentStart = Math.max(0, recentStart - dropCount);
        start = 0;
    }

    // 最近两轮仍然超预算：从最旧的消息开始压缩正文，保留每条至少 40 token。
    let guard = 0;
    while (totalTokens(messages) > limitTokens && guard < 32) {
        guard += 1;
        const over = totalTokens(messages) - limitTokens;
        let changed = false;
        for (const message of messages) {
            const current = estimateMessageTokens(message);
            const reduced = Math.max(40, current - over);
            if (current > reduced + 8 && message.content.length > 0) {
                const content = truncateToTokens(message.content, Math.max(16, reduced), TRUNCATED_MARK);
                if (content !== message.content) {
                    message.content = content;
                    truncated += 1;
                    changed = true;
                    break;
                }
            }
        }
        if (!changed) {
            break;
        }
    }

    return { messages, dropped, truncated };
}

interface SummarySections {
    intro: string[];
    sections: Map<string, string[]>;
}

function splitSummary(summary: string): SummarySections {
    const lines = summary.split(/\r?\n/);
    const intro: string[] = [];
    const sections = new Map<string, string[]>();
    let current: string[] | null = null;
    for (const line of lines) {
        if (line.startsWith("## ")) {
            const name = line.slice(3).trim();
            current = [];
            sections.set(name, current);
            continue;
        }
        if (current) {
            current.push(line);
        } else {
            intro.push(line);
        }
    }
    return { intro, sections };
}

/**
 * 压缩摘要超预算时优先保留：总图 revision、关键决策、未完成事项、
 * 已确认事实、相关文件。revision 预算在裁剪前预留，保证任何情况下不丢。
 */
function trimSummary(summary: string, maxTokens: number): string {
    if (estimateTokens(summary) <= maxTokens) {
        return summary;
    }
    const { intro, sections } = splitSummary(summary);
    if (sections.size === 0) {
        return truncateToTokens(summary, maxTokens, TRUNCATED_MARK);
    }

    const revisionName = "总图 revision";
    const revision = sections.get(revisionName);
    const revisionText = revision ? `## ${revisionName}\n${revision.join("\n").trim()}` : "";
    const revisionTokens = estimateTokens(revisionText);
    let remaining = Math.max(0, maxTokens - revisionTokens);
    const blocks: string[] = [];

    const introText = intro.join("\n").trim();
    if (introText) {
        const fitted = truncateToTokens(introText, Math.max(0, Math.min(remaining, 80)), TRUNCATED_MARK);
        if (fitted) {
            blocks.push(fitted);
            remaining = Math.max(0, remaining - estimateTokens(fitted));
        }
    }

    for (const name of ["关键决策", "未完成事项", "已确认事实", "相关文件"]) {
        const lines = sections.get(name);
        if (!lines) {
            continue;
        }
        const body = lines.join("\n").trim();
        if (!body) {
            continue;
        }
        const candidate = `## ${name}\n${body}`;
        if (estimateTokens(candidate) <= remaining) {
            blocks.push(candidate);
            remaining -= estimateTokens(candidate);
            continue;
        }
        if (remaining <= 8) {
            continue;
        }
        const fitted = truncateToTokens(candidate, remaining, TRUNCATED_MARK);
        if (fitted) {
            blocks.push(fitted);
            remaining = 0;
        }
        break;
    }

    if (revisionText) {
        blocks.push(revisionText);
    }
    return blocks.join("\n\n");
}

function assembleSystemPrompt(parts: readonly string[]): string {
    return parts.filter((part) => part.trim().length > 0).join("\n\n");
}

/**
 * 组装单条 system 消息 + 裁剪后的历史消息，并给出预算使用情况。
 */
export function buildAgentContext(input: BuildAgentContextInput): AgentContextResult {
    const contextWindow = Math.max(1, Math.floor(input.contextWindow));
    const budget = Math.max(1, Math.floor(contextWindow * CONTEXT_BUDGET_RATIO));
    const systemCap = sectionBudget(budget, CONTEXT_SECTION_RATIOS.system);
    const mapCap = sectionBudget(budget, CONTEXT_SECTION_RATIOS.map);
    const sessionCap = sectionBudget(budget, CONTEXT_SECTION_RATIOS.session);

    const warnings: ContextWarning[] = [];
    const trimmed: AgentContextTrimmed = {
        messages: 0,
        toolResults: 0,
        rules: false,
        map: false,
        session: false,
    };

    const systemPrompt = truncateToTokens(input.systemPrompt, systemCap, TRUNCATED_MARK);
    let rules = input.rules?.trim() ?? "";
    if (rules) {
        const rulesCap = Math.max(0, systemCap - estimateTokens(systemPrompt));
        const fitted = truncateToTokens(rules, rulesCap, "…（AGENTS.md 超出系统提示预算，已截断）");
        if (fitted !== rules) {
            rules = fitted;
            trimmed.rules = true;
            warnings.push({ code: "rules-truncated", message: "AGENTS.md 超出系统提示预算，已截断。" });
        }
    }

    let mapSummary = input.mapSummary?.trim() ?? "";
    if (mapSummary) {
        const fitted = truncateToTokens(mapSummary, mapCap, "…（总图摘要已降级）");
        if (fitted !== mapSummary) {
            mapSummary = fitted;
            trimmed.map = true;
            warnings.push({ code: "map-truncated", message: "总图摘要超出预算，已降级为较短大纲。" });
        }
    }

    let sessionSummary = input.sessionSummary?.trim() ?? "";
    if (sessionSummary) {
        const fitted = trimSummary(sessionSummary, sessionCap);
        if (fitted !== sessionSummary) {
            sessionSummary = fitted;
            trimmed.session = true;
            warnings.push({ code: "session-truncated", message: "会话摘要超出预算，已保留决策、待办与 revision。" });
        }
    }

    const requestedTokens =
        estimateTokens(systemPrompt) +
        estimateTokens(rules) +
        estimateTokens(mapSummary) +
        estimateTokens(sessionSummary) +
        totalTokens(input.messages);
    const ratio = requestedTokens / budget;

    const toolTrim = trimToolResults([...input.messages]);
    trimmed.toolResults += toolTrim.folded;
    if (toolTrim.folded > 0) {
        warnings.push({ code: "tool-results-trimmed", message: `已折叠或截断 ${toolTrim.folded} 条工具结果。` });
    }

    const fixedTokens =
        estimateTokens(systemPrompt) +
        estimateTokens(rules) +
        estimateTokens(mapSummary) +
        estimateTokens(sessionSummary);
    const requestedRatio = requestedTokens / budget;
    const historyLimit = Math.max(
        0,
        Math.floor(budget * (requestedRatio >= FORCE_TRIM_RATIO ? FORCE_TRIM_RATIO : 1)) - fixedTokens,
    );
    const history = trimHistory(toolTrim.messages, historyLimit);
    trimmed.messages += history.dropped + history.truncated;
    if (history.dropped > 0) {
        warnings.push({ code: "messages-trimmed", message: `已从最旧开始丢弃 ${history.dropped} 条历史消息。` });
    }
    if (history.truncated > 0) {
        warnings.push({ code: "messages-trimmed", message: `已压缩 ${history.truncated} 条超长消息。` });
    }

    const systemContent = assembleSystemPrompt([
        systemPrompt,
        rules ? `## 工作区规则（AGENTS.md）\n${rules}` : "",
        mapSummary ? `## 总图摘要\n${mapSummary}` : "",
        sessionSummary ? `## 较早对话摘要\n${sessionSummary}` : "",
    ]);

    const messages: ChatMessage[] = [{ role: "system", content: systemContent }, ...history.messages];
    const systemTokens = estimateTokens(systemContent);
    let messageTokens = 0;
    let toolTokens = 0;
    for (const message of history.messages) {
        if (message.role === "tool") {
            toolTokens += estimateMessageTokens(message);
        } else {
            messageTokens += estimateMessageTokens(message);
        }
    }
    const estimatedTokens = systemTokens + messageTokens + toolTokens;
    const forceTrimmed = ratio >= FORCE_TRIM_RATIO;
    if (forceTrimmed) {
        warnings.push({
            code: "force-trimmed",
            message: "上下文使用率已达 90%，已强制裁剪；建议压缩上下文或切换更大上下文模型。",
        });
    }

    return {
        messages,
        usage: {
            contextWindow,
            budgetTokens: budget,
            requestedTokens,
            estimatedTokens,
            ratio,
            finalRatio: estimatedTokens / budget,
            sections: {
                system: estimateTokens(systemPrompt),
                rules: estimateTokens(rules),
                map: estimateTokens(mapSummary),
                session: estimateTokens(sessionSummary),
                messages: messageTokens,
                tools: toolTokens,
            },
        },
        warnings,
        trimmed,
        compactSuggested: ratio >= COMPACT_TRIGGER_RATIO,
        forceTrimmed,
    };
}
