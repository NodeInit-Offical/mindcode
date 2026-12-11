import { SessionError } from "./errors";
import type { SessionDetail, SessionMessage } from "./schema";

/** 默认保留最近两轮原文；更早的消息进入摘要。 */
export const COMPACTION_KEEP_ROUNDS = 2;
/** 至少需要 3 轮用户消息，压缩才会有实际效果。 */
export const COMPACTION_MIN_USER_TURNS = COMPACTION_KEEP_ROUNDS + 1;
export const COMPACTION_SUMMARY_MAX_CHARS = 50_000;

const BULLET_MAX_CHARS = 240;
const FACTS_LIMIT = 8;
const DECISIONS_LIMIT = 8;
const TODOS_LIMIT = 8;
const FILES_LIMIT = 12;

const DECISION_PATTERN = /(决定|采用|选择|改为|统一|确定|结论|方案|约定|规则|必须|禁止|保留|优先)/;
const TODO_PATTERN = /(待办|待确认|待定|待补|待实现|下一步|后续|尚未|未完成|还需|需要继续|继续完成|todo|fixme)/i;
const FILE_PATTERN =
    /(?:^|[\s`"'([{])((?:[\w.-]+\/)+[\w.-]+|[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|json|md|ya?ml|toml|css|html|java|py|rs|go|sql|sh|ps1|txt|pdf|docx?))(?=$|[\s`"'\])},:;])/gi;

const SECTION_FACTS = "已确认事实";
const SECTION_DECISIONS = "关键决策";
const SECTION_TODOS = "未完成事项";
const SECTION_FILES = "相关文件";
const SECTION_MAP = "总图 revision";

export interface CompactionDraft {
    /** 已被摘要覆盖的最后一条消息序号。 */
    fromSeq: number;
    summary: string;
    /** 保留原文的消息序号，默认最近两轮。 */
    keepSeqs: number[];
    /** 被摘要覆盖的消息数（用户/助手）。 */
    compactedMessages: number;
}

export interface CompactionOptions {
    /** design/map.json 当前 revision；缺省时使用会话内最新的 map.patch。 */
    mapRevision?: number;
}

function truncate(value: string, limit = BULLET_MAX_CHARS): string {
    const characters = Array.from(value);
    if (characters.length <= limit) {
        return characters.join("");
    }
    return `${characters.slice(0, limit - 1).join("")}…`;
}

/** 去掉 Markdown 列表符与多余空白，摘要保持纯文本条目。 */
function cleanLine(value: string): string {
    return value
        .replace(/^\s{0,6}(?:[-*+]|\d+[.)])\s+/, "")
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>\s?/, "")
        .replace(/\s+/g, " ")
        .trim();
}

function messageLines(message: SessionMessage): string[] {
    return message.text
        .split(/\r?\n/)
        .map(cleanLine)
        .filter((line) => line.length > 0);
}

function pushUnique(target: string[], seen: Set<string>, value: string, limit: number): void {
    if (target.length >= limit) {
        return;
    }
    const normalized = truncate(value);
    const key = normalized.toLocaleLowerCase();
    if (!normalized || seen.has(key)) {
        return;
    }
    seen.add(key);
    target.push(normalized);
}

function bullets(items: readonly string[]): string[] {
    if (items.length === 0) {
        return ["- （无）"];
    }
    return items.map((item) => `- ${item}`);
}

function latestMapRevision(detail: SessionDetail, override?: number): number | undefined {
    let revision = override;
    for (const event of detail.events) {
        if (event.type !== "map.patch") {
            continue;
        }
        const value = event.data.revision;
        if (typeof value === "number" && Number.isFinite(value)) {
            revision = revision === undefined ? value : Math.max(revision, value);
        }
    }
    return revision;
}

function collectFiles(messages: readonly SessionMessage[]): string[] {
    const files: string[] = [];
    const seen = new Set<string>();
    const add = (value: string | undefined): void => {
        const trimmed = value?.trim();
        if (trimmed) {
            pushUnique(files, seen, trimmed, FILES_LIMIT);
        }
    };

    for (const message of messages) {
        for (const reference of message.references ?? []) {
            if (reference.kind === "file" || reference.kind === "image") {
                add(reference.detail ?? reference.label);
                if (reference.detail && reference.label !== reference.detail) {
                    add(reference.label);
                }
            } else if (reference.kind === "node") {
                add(reference.label);
            }
        }
        for (const line of messageLines(message)) {
            for (const match of line.matchAll(FILE_PATTERN)) {
                add(match[1]);
            }
        }
    }
    return files;
}

/**
 * 生成确定性的本地压缩摘要（T2-07）：
 * - 固定五段结构，保留决策、待办、事实、文件与总图 revision；
 * - 摘要只覆盖最近两轮之前的消息，最近两轮原文由 keepSeqs 保留；
 * - 不调用模型；模型生成摘要仍后置，T5-01 负责预算与自动触发。
 */
export function buildCompaction(detail: SessionDetail, options: CompactionOptions = {}): CompactionDraft {
    const userIndexes = detail.messages
        .map((message, index) => (message.role === "user" ? index : -1))
        .filter((index) => index >= 0);
    if (userIndexes.length < COMPACTION_MIN_USER_TURNS) {
        throw new SessionError("E_SESSION_INVALID", `至少需要 ${COMPACTION_MIN_USER_TURNS} 轮对话才能压缩上下文`);
    }

    const keepStart = userIndexes[userIndexes.length - COMPACTION_KEEP_ROUNDS] ?? 0;
    const oldMessages = detail.messages.slice(0, keepStart);
    const keepMessages = detail.messages.slice(keepStart);
    const fromSeq = oldMessages.at(-1)?.seq ?? 0;
    if (fromSeq <= 0 || oldMessages.length === 0) {
        throw new SessionError("E_SESSION_INVALID", "没有可压缩的历史消息");
    }

    const facts: string[] = [];
    const decisions: string[] = [];
    const todos: string[] = [];
    const factSeen = new Set<string>();
    const decisionSeen = new Set<string>();
    const todoSeen = new Set<string>();

    for (const message of oldMessages) {
        for (const line of messageLines(message)) {
            if (message.role === "user" && line.length >= 2) {
                pushUnique(facts, factSeen, line, FACTS_LIMIT);
            }
            if (DECISION_PATTERN.test(line)) {
                pushUnique(decisions, decisionSeen, line, DECISIONS_LIMIT);
            }
            if (TODO_PATTERN.test(line)) {
                pushUnique(todos, todoSeen, line, TODOS_LIMIT);
            }
        }
    }

    const files = collectFiles(oldMessages);
    const revision = latestMapRevision(detail, options.mapRevision);
    const lines = [
        "较早对话的压缩摘要（原始消息仍保留在会话文件中，可随时导出）。",
        "",
        `## ${SECTION_FACTS}`,
        ...bullets(facts),
        "",
        `## ${SECTION_DECISIONS}`,
        ...bullets(decisions),
        "",
        `## ${SECTION_TODOS}`,
        ...bullets(todos),
        "",
        `## ${SECTION_FILES}`,
        ...bullets(files),
        "",
        `## ${SECTION_MAP}`,
        revision === undefined ? "- 未记录" : `- ${revision}`,
    ];

    return {
        fromSeq,
        summary: lines.join("\n").slice(0, COMPACTION_SUMMARY_MAX_CHARS),
        keepSeqs: keepMessages.map((message) => message.seq),
        compactedMessages: oldMessages.length,
    };
}
