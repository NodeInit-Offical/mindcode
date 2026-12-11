import type { ChatMessage } from "../providers/types";

/**
 * 轻量 token 估算（T5-01）。
 *
 * 目标是在不引入 tokenizer 依赖的前提下，稳定地做预算与阈值判断：
 * - CJK 字符按 1 token/字估算；
 * - 其余字符（英文、数字、空白、代码符号）按 4 字符/token 估算；
 * - 每条消息附加固定协议开销。
 *
 * 估算值只用于上下文裁剪与压缩触发，不作为计费依据；真实用量仍以 Provider
 * 返回的 `usage` 为准。
 */
const CJK_PATTERN =
    /[\u1100-\u11ff\u2e80-\u2fdf\u3000-\u303f\u3040-\u30ff\u3100-\u312f\u3190-\u31ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;

const MESSAGE_OVERHEAD_TOKENS = 4;
const TOOL_CALL_OVERHEAD_TOKENS = 8;

export function estimateTokens(text: string): number {
    if (!text) {
        return 0;
    }
    let cjk = 0;
    let other = 0;
    for (const char of text) {
        if (CJK_PATTERN.test(char)) {
            cjk += 1;
        } else {
            other += 1;
        }
    }
    return cjk + Math.ceil(other / 4);
}

export function estimateMessageTokens(message: ChatMessage): number {
    let tokens = MESSAGE_OVERHEAD_TOKENS + estimateTokens(message.content);
    for (const call of message.toolCalls ?? []) {
        tokens += TOOL_CALL_OVERHEAD_TOKENS + estimateTokens(call.name) + estimateTokens(call.arguments);
    }
    return tokens;
}

export function estimateChatTokens(messages: readonly ChatMessage[]): number {
    let total = 0;
    for (const message of messages) {
        total += estimateMessageTokens(message);
    }
    return total;
}

/** 按 token 上限截断文本；保留省略提示，避免悄悄丢内容。 */
export function truncateToTokens(text: string, maxTokens: number, note = "…（已按上下文预算截断）"): string {
    if (maxTokens <= 0) {
        return "";
    }
    if (estimateTokens(text) <= maxTokens) {
        return text;
    }
    const characters = Array.from(text);
    let low = 0;
    let high = characters.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const candidate = characters.slice(0, middle).join("");
        if (estimateTokens(candidate + note) <= maxTokens) {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    return `${characters.slice(0, low).join("")}${low < characters.length ? note : ""}`;
}
