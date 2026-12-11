import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    COMPACTION_KEEP_ROUNDS,
    COMPACTION_MIN_USER_TURNS,
    SessionError,
    SessionStore,
    buildCompaction,
    buildSessionExport,
    sanitizeExportTitle,
    sessionExportFileName,
} from "../../src/core/sessions";

const temporaryDirectories: string[] = [];

function createStore(label: string): SessionStore {
    const root = mkdtempSync(join(tmpdir(), `mindcode-${label}-`));
    temporaryDirectories.push(root);
    let tick = Date.parse("2026-12-03T08:00:00.000Z");
    let seed = 0;
    return new SessionStore(join(root, "sessions"), {
        now: () => {
            const value = new Date(tick);
            tick += 1_000;
            return value;
        },
        random: () => {
            seed += 1;
            return new Uint8Array(10).fill(seed);
        },
    });
}

function expectSessionError(action: () => unknown, code: SessionError["code"]): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

/** 写入三轮完整对话；每轮用户消息都包含决策、待办或文件线索。 */
function appendThreeRounds(store: SessionStore, sessionId: string): void {
    store.append(sessionId, "user.message", {
        text: "决定采用 PKCE；待办：补充刷新令牌测试；先看 src/login.ts",
        references: [{ kind: "file", id: "src/login.ts", label: "login.ts", detail: "src/login.ts" }],
    });
    store.append(sessionId, "assistant.message", { text: "收到，已确认使用 PKCE。" });
    store.append(sessionId, "user.message", { text: "第二轮：确认刷新令牌测试范围" });
    store.append(sessionId, "assistant.message", { text: "记下了。" });
    store.append(sessionId, "user.message", { text: "第三轮：确认登录页交互" });
    store.append(sessionId, "assistant.message", { text: "好的。" });
}

afterEach(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
    temporaryDirectories.length = 0;
});

describe("会话上下文压缩", () => {
    it("生成五段摘要并保留最近两轮原文", () => {
        const store = createStore("compaction");
        const created = store.create({ title: "登录改造" });
        appendThreeRounds(store, created.id);
        const detail = store.read(created.id);

        const draft = buildCompaction(detail, { mapRevision: 7 });
        const messages = detail.messages;

        expect(COMPACTION_MIN_USER_TURNS).toBe(3);
        expect(COMPACTION_KEEP_ROUNDS).toBe(2);
        expect(draft.compactedMessages).toBe(messages.length - 4);
        expect(draft.fromSeq).toBe(messages[messages.length - 5]?.seq);
        expect(draft.keepSeqs).toEqual(messages.slice(-4).map((message) => message.seq));
        expect(draft.summary).toContain("## 已确认事实");
        expect(draft.summary).toContain("## 关键决策");
        expect(draft.summary).toContain("## 未完成事项");
        expect(draft.summary).toContain("## 相关文件");
        expect(draft.summary).toContain("## 总图 revision");
        expect(draft.summary).toContain("决定采用 PKCE");
        expect(draft.summary).toContain("待办：补充刷新令牌测试");
        expect(draft.summary).toContain("src/login.ts");
        expect(draft.summary).toContain("- 7");
        expect(draft.summary).not.toContain("第三轮：确认登录页交互");
    });

    it("少于三轮用户消息时拒绝压缩", () => {
        const store = createStore("compaction-short");
        const created = store.create({ title: "两轮" });
        store.append(created.id, "user.message", { text: "第一轮" });
        store.append(created.id, "assistant.message", { text: "回复" });
        store.append(created.id, "user.message", { text: "第二轮" });
        store.append(created.id, "assistant.message", { text: "回复" });

        expectSessionError(() => buildCompaction(store.read(created.id)), "E_SESSION_INVALID");
    });

    it("compaction 事件恢复后计算已压缩消息数，并跳过 keepSeqs", () => {
        const store = createStore("compaction-restore");
        const created = store.create({ title: "恢复压缩" });
        appendThreeRounds(store, created.id);
        const draft = buildCompaction(store.read(created.id));
        const event = store.append(created.id, "compaction", {
            fromSeq: draft.fromSeq,
            summary: draft.summary,
            keepSeqs: draft.keepSeqs,
        });

        const detail = store.read(created.id);
        expect(detail.compactions).toHaveLength(1);
        expect(detail.compactions[0]).toMatchObject({
            seq: event.seq,
            fromSeq: draft.fromSeq,
            keepSeqs: draft.keepSeqs,
            compactedMessages: draft.compactedMessages,
        });
    });
});

describe("会话导出", () => {
    it("Markdown 含时间戳、引用、工具调用与用量，并整体脱敏", () => {
        const store = createStore("export-markdown");
        const secret = "unit-test-only-secret-value";
        const created = store.create({
            title: "登录/流程: v1",
            model: { providerId: "hedu", modelId: "deepseek-v4-flash" },
        });
        store.append(created.id, "user.message", {
            text: `决定采用 PKCE；密钥 ${secret}`,
            references: [{ kind: "file", id: "src/login.ts", label: "login.ts", detail: "src/login.ts" }],
        });
        store.append(created.id, "assistant.message", {
            text: "已更新登录流程。",
            toolCalls: [{ id: "call-1", name: "read_file", input: { path: "src/login.ts" } }],
        });
        store.append(created.id, "tool.call", {
            id: "call-1",
            name: "read_file",
            input: { path: "src/login.ts" },
        });
        store.append(created.id, "tool.result", {
            id: "call-1",
            ok: true,
            summary: "读取完成",
            artifact: "artifacts/login.txt",
        });
        store.append(created.id, "usage", { inputTokens: 1_200, outputTokens: 300, costUsd: 0.004 });

        const detail = store.read(created.id);
        const exportedAt = new Date(2026, 11, 3, 9, 30, 0);
        const file = buildSessionExport(detail, "markdown", {
            exportedAt,
            knownSecrets: [secret],
            appVersion: "0.1.0-test",
        });

        expect(file.fileName).toMatch(/^登录 流程 v1-20261203-093000\.md$/);
        expect(file.content).toContain("# 登录/流程: v1");
        expect(file.content).toContain(`导出时间：${exportedAt.toISOString()}`);
        expect(file.content).toContain("应用版本：0.1.0-test");
        expect(file.content).toContain("[REDACTED]");
        expect(file.content).not.toContain(secret);
        expect(file.content).toContain("- [file] login.ts · src/login.ts");
        expect(file.content).toContain("### 1. read_file");
        expect(file.content).toContain("调用时间：");
        expect(file.content).toContain("artifacts/login.txt");
        expect(file.content).toContain("$0.0040");
    });

    it("JSON 保留结构、压缩摘要与工具结果，且不泄漏密钥", () => {
        const store = createStore("export-json");
        const secret = "unit-test-only-secret-value";
        const created = store.create({ title: "导出 JSON" });
        appendThreeRounds(store, created.id);
        const draft = buildCompaction(store.read(created.id));
        store.append(created.id, "compaction", {
            fromSeq: draft.fromSeq,
            summary: draft.summary,
            keepSeqs: draft.keepSeqs,
        });
        store.append(created.id, "user.message", { text: `最后一条带密钥 ${secret}` });

        const file = buildSessionExport(store.read(created.id), "json", {
            exportedAt: new Date(2026, 11, 3, 10, 0, 0),
            knownSecrets: [secret],
        });
        const payload = JSON.parse(file.content) as {
            format: string;
            exportedAt: string;
            session: { title: string; id: string };
            compactions: Array<{ summary: string; compactedMessages: number }>;
            messages: Array<{ role: string; text: string; references?: unknown[] }>;
        };

        expect(file.fileName).toMatch(/^导出 JSON-20261203-100000\.json$/);
        expect(payload.format).toBe("mindcode.session.v1");
        expect(payload.exportedAt).toBe(new Date(2026, 11, 3, 10, 0, 0).toISOString());
        expect(payload.session.title).toBe("导出 JSON");
        expect(payload.compactions).toHaveLength(1);
        expect(payload.compactions[0]?.compactedMessages).toBe(2);
        expect(payload.messages[0]?.references).toHaveLength(1);
        expect(file.content).not.toContain(secret);
        expect(file.content).toContain("[REDACTED]");
    });

    it("导出只包含当前有效的重新生成回复", () => {
        const store = createStore("export-regenerate");
        const created = store.create({ title: "重新生成导出" });
        store.append(created.id, "user.message", { text: "解释登录流程" });
        const oldAssistant = store.append(created.id, "assistant.message", { text: "旧回复内容" });
        store.append(created.id, "assistant.message", {
            text: "新回复内容",
            replacesSeq: oldAssistant.seq,
        });

        const detail = store.read(created.id);
        const exportedAt = new Date(2026, 11, 3, 11, 0, 0);
        const markdown = buildSessionExport(detail, "markdown", { exportedAt });
        expect(markdown.content).toContain("新回复内容");
        expect(markdown.content).not.toContain("旧回复内容");

        const json = buildSessionExport(detail, "json", { exportedAt });
        const payload = JSON.parse(json.content) as { messages: Array<{ role: string; text: string }> };
        expect(payload.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "解释登录流程"],
            ["assistant", "新回复内容"],
        ]);
    });

    it("文件名清洗 Windows 非法字符、保留名与空标题", () => {
        expect(sanitizeExportTitle('  a<b>c:d"e/f\\g|h?i*  ')).toBe("a b c d e f g h i");
        expect(sanitizeExportTitle("CON")).toBe("会话-CON");
        expect(sanitizeExportTitle("... ")).toBe("");
        expect(sessionExportFileName("...", "ses_01JABCDEFGHJKMNPQRSTVWXYZ0", "markdown")).toMatch(
            /^session-STVWXYZ0-\d{8}-\d{6}\.md$/,
        );
        expect(sessionExportFileName("发布说明", "ses_x", "json", new Date("2026-01-02T03:04:05"))).toBe(
            "发布说明-20260102-030405.json",
        );
    });
});
