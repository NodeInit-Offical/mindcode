import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    SessionError,
    SessionStore,
    createSessionId,
    parseSessionEventLine,
    resolveSessionPaths,
    sessionLogFile,
    sessionMetaFile,
} from "../../src/core/sessions";

const temporaryDirectories: string[] = [];

function createSessionsDir(label: string): string {
    const root = mkdtempSync(join(tmpdir(), `mindcode-sessions-${label}-`));
    temporaryDirectories.push(root);
    return join(root, "sessions");
}

function createClock(start = "2026-12-03T08:00:00.000Z", stepMs = 1000): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += stepMs;
        return value;
    };
}

function createRandomSource(seed = 0): () => Uint8Array {
    let counter = seed;
    return () => {
        counter += 1;
        const bytes = new Uint8Array(10);
        bytes[0] = (counter >>> 24) & 0xff;
        bytes[1] = (counter >>> 16) & 0xff;
        bytes[2] = (counter >>> 8) & 0xff;
        bytes[3] = counter & 0xff;
        bytes[9] = counter & 0xff;
        return bytes;
    };
}

function createStore(sessionsDir: string, seed = 0): SessionStore {
    return new SessionStore(sessionsDir, {
        now: createClock(),
        random: createRandomSource(seed),
    });
}

function readJson(file: string): unknown {
    return JSON.parse(readFileSync(file, "utf8"));
}

function readEventLines(file: string): Array<Record<string, unknown>> {
    return readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function warningCodes(detail: { warnings: Array<{ code: string }> }): string[] {
    return detail.warnings.map((warning) => warning.code);
}

function expectSessionError(action: () => unknown, code: SessionError["code"]): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(code);
        return;
    }
    throw new Error(`未抛出预期的 SessionError(${code})`);
}

afterEach(() => {
    for (const directory of temporaryDirectories) {
        rmSync(directory, { recursive: true, force: true });
    }
    temporaryDirectories.length = 0;
});

describe("会话存储", () => {
    it("创建会话写入 session.start、meta 与 index", () => {
        const sessionsDir = createSessionsDir("create");
        const store = createStore(sessionsDir);
        const meta = store.create({
            title: "  登录改造  ",
            mode: "plan",
            model: { providerId: "deepseek", modelId: "deepseek-chat" },
            workspace: "D:/projects/login",
        });

        expect(meta).toMatchObject({
            version: 1,
            title: "登录改造",
            mode: "plan",
            model: { providerId: "deepseek", modelId: "deepseek-chat" },
            messageCount: 0,
            lastSeq: 1,
        });
        expect(meta.id).toMatch(/^ses_[0-9A-HJKMNP-TV-Z]{26}$/);

        const paths = resolveSessionPaths(sessionsDir);
        const lines = readEventLines(sessionLogFile(paths, meta.id));
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({
            v: 1,
            seq: 1,
            type: "session.start",
            data: {
                title: "登录改造",
                mode: "plan",
                model: { providerId: "deepseek", modelId: "deepseek-chat" },
                workspace: "D:/projects/login",
            },
        });
        expect(existsSync(sessionMetaFile(paths, meta.id))).toBe(true);
        expect(existsSync(paths.indexFile)).toBe(true);

        const index = readJson(paths.indexFile) as { version: number; items: unknown[] };
        expect(index.version).toBe(1);
        expect(index.items).toHaveLength(1);
        expect(store.list()).toMatchObject({ status: "loaded", readOnly: false });
    });

    it("追加事件递增 seq、更新标题/模式/模型与消息数", () => {
        const sessionsDir = createSessionsDir("append");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "初稿", mode: "build" });

        const user = store.append(created.id, "user.message", { text: "你好" });
        const assistant = store.append(created.id, "assistant.message", {
            text: "收到",
            toolCalls: [{ id: "call-1", name: "read_file", input: { path: "a.txt" } }],
        });
        expect([user.seq, assistant.seq]).toEqual([2, 3]);

        store.append(created.id, "session.title", { title: "登录改造" });
        store.append(created.id, "session.mode", { mode: "plan" });
        store.append(created.id, "session.model", {
            model: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
        });

        const detail = store.read(created.id);
        expect(detail.meta).toMatchObject({
            title: "登录改造",
            mode: "plan",
            model: { providerId: "anthropic", modelId: "claude-sonnet-4-5" },
            messageCount: 2,
            lastSeq: 6,
        });
        expect(detail.events.map((event) => event.type)).toEqual([
            "session.start",
            "user.message",
            "assistant.message",
            "session.title",
            "session.mode",
            "session.model",
        ]);
        expect(detail.messages).toHaveLength(2);
        expect(detail.messages[1]?.toolCalls?.[0]).toMatchObject({ id: "call-1", name: "read_file" });

        // append 只写 JSONL + meta，index 由 list 对账并修复。
        const reconciled = store.list();
        expect(reconciled.status).toBe("repaired");
        expect(reconciled.items[0]?.title).toBe("登录改造");
        expect(store.list().status).toBe("loaded");
    });

    it("重新生成标记 replacesSeq 后过滤旧助手消息与工具，原始事件保留", () => {
        const sessionsDir = createSessionsDir("regenerate");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "重新生成" });
        store.append(created.id, "user.message", { text: "解释登录流程" });
        const oldAssistant = store.append(created.id, "assistant.message", {
            text: "旧回复",
            toolCalls: [{ id: "call-old", name: "design.map.read" }],
        });
        store.append(created.id, "tool.call", { id: "call-old", name: "design.map.read", input: { nodeId: "n1" } });
        store.append(created.id, "tool.result", { id: "call-old", ok: true, summary: "旧工具结果" });
        const replacement = store.append(created.id, "assistant.message", {
            text: "新回复",
            replacesSeq: oldAssistant.seq,
        });

        const firstRead = store.read(created.id);
        expect(
            firstRead.events.some((event) => event.type === "assistant.message" && event.data.text === "旧回复"),
        ).toBe(true);
        expect(firstRead.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "解释登录流程"],
            ["assistant", "新回复"],
        ]);
        expect(firstRead.messages[1]).toMatchObject({ seq: replacement.seq, replacesSeq: oldAssistant.seq });
        expect(firstRead.tools).toHaveLength(0);
        expect(firstRead.meta).toMatchObject({ messageCount: 2, lastSeq: replacement.seq });

        const latest = store.append(created.id, "assistant.message", {
            text: "再次更新的回复",
            replacesSeq: replacement.seq,
        });
        const secondRead = createStore(sessionsDir, 5).read(created.id);
        expect(secondRead.messages.map((message) => [message.role, message.text])).toEqual([
            ["user", "解释登录流程"],
            ["assistant", "再次更新的回复"],
        ]);
        expect(secondRead.messages[1]).toMatchObject({ seq: latest.seq, replacesSeq: replacement.seq });
        expect(secondRead.meta).toMatchObject({ messageCount: 2, lastSeq: latest.seq });
        expect(secondRead.events.filter((event) => event.type === "assistant.message")).toHaveLength(3);
    });

    it("恢复 500 条消息并在 10s 防退化上限内完成", () => {
        const sessionsDir = createSessionsDir("recover");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "长会话" });

        for (let index = 0; index < 250; index += 1) {
            store.append(created.id, "user.message", { text: `问题 ${index}` });
            store.append(created.id, "assistant.message", { text: `回答 ${index}` });
        }

        const reader = createStore(sessionsDir, 999);
        const startedAt = Date.now();
        const detail = reader.read(created.id);
        const elapsed = Date.now() - startedAt;

        expect(elapsed).toBeLessThan(10_000);
        expect(detail.warnings).toEqual([]);
        expect(detail.skippedLines).toBe(0);
        expect(detail.events).toHaveLength(501);
        expect(detail.meta.messageCount).toBe(500);
        expect(detail.meta.lastSeq).toBe(501);
        expect(detail.messages).toHaveLength(500);
        expect(detail.messages[0]).toMatchObject({ role: "user", text: "问题 0" });
        expect(detail.messages[499]).toMatchObject({ role: "assistant", text: "回答 249" });
    }, 20_000);

    it("损坏 JSON、无效事件与重复序号被跳过并告警", () => {
        const sessionsDir = createSessionsDir("corrupt-lines");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "损坏行" });
        const userEvent = store.append(created.id, "user.message", { text: "保留" });
        const paths = resolveSessionPaths(sessionsDir);
        const logFile = sessionLogFile(paths, created.id);

        const corruptLines = [
            "{不是 JSON",
            JSON.stringify({ v: 1, type: "user.message", data: { text: "缺字段" } }),
            JSON.stringify(userEvent),
            JSON.stringify({ ...userEvent, seq: 1 }),
        ].join("\n");
        appendFileSync(logFile, `${corruptLines}\n`, "utf8");

        const detail = createStore(sessionsDir, 77).read(created.id);
        expect(detail.skippedLines).toBe(4);
        expect(detail.events).toHaveLength(2);
        expect(detail.messages).toHaveLength(1);
        expect(detail.messages[0]?.text).toBe("保留");
        const codes = warningCodes(detail);
        expect(codes).toContain("SESSION_LINE_INVALID");
        expect(codes).toContain("SESSION_EVENT_INVALID");
        expect(codes).toContain("SESSION_SEQ_INVALID");
        expect(detail.meta.lastSeq).toBe(2);
    });

    it("meta 缺失或损坏时从 JSONL 重建并告警", () => {
        const sessionsDir = createSessionsDir("repair-meta");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "可恢复标题" });
        store.append(created.id, "user.message", { text: "还在吗" });
        store.append(created.id, "session.model", {
            model: { providerId: "deepseek", modelId: "deepseek-reasoner" },
        });
        const paths = resolveSessionPaths(sessionsDir);
        const metaFile = sessionMetaFile(paths, created.id);

        rmSync(metaFile, { force: true });
        const missingMeta = createStore(sessionsDir, 88).read(created.id);
        expect(missingMeta.meta).toMatchObject({
            title: "可恢复标题",
            messageCount: 1,
            lastSeq: 3,
            model: { providerId: "deepseek", modelId: "deepseek-reasoner" },
        });
        expect(missingMeta.messages).toHaveLength(1);
        expect(warningCodes(missingMeta)).toContain("SESSION_META_REPAIRED");
        expect(existsSync(metaFile)).toBe(true);

        writeFileSync(metaFile, "{坏掉的 meta", "utf8");
        const corruptMeta = createStore(sessionsDir, 89).read(created.id);
        expect(corruptMeta.meta.title).toBe("可恢复标题");
        expect(warningCodes(corruptMeta)).toContain("SESSION_META_REPAIRED");
        expect(() => readJson(metaFile)).not.toThrow();

        // index 缺失时 list 从 meta 重建。
        rmSync(paths.indexFile, { force: true });
        const rebuilt = createStore(sessionsDir, 90).list();
        expect(rebuilt.status).toBe("repaired");
        expect(rebuilt.items).toHaveLength(1);
        expect(existsSync(paths.indexFile)).toBe(true);
    });

    it("index 损坏、缺失或未来版本时可重建/只读", () => {
        const sessionsDir = createSessionsDir("repair-index");
        const store = createStore(sessionsDir);
        store.create({ title: "会话 A" });
        store.create({ title: "会话 B" });
        const paths = resolveSessionPaths(sessionsDir);

        writeFileSync(paths.indexFile, "{损坏的 index", "utf8");
        const corrupted = createStore(sessionsDir, 5).list();
        expect(corrupted.status).toBe("repaired");
        expect(corrupted.items).toHaveLength(2);
        expect(warningCodes({ warnings: corrupted.warnings })).toContain("SESSION_INDEX_CORRUPT");
        expect(existsSync(paths.indexBackupFile)).toBe(true);
        expect((readJson(paths.indexFile) as { version: number }).version).toBe(1);

        rmSync(paths.indexFile, { force: true });
        const missing = createStore(sessionsDir, 6).list();
        expect(missing.status).toBe("repaired");
        expect(missing.items).toHaveLength(2);

        // 损坏的 meta 不阻塞列表，只告警并忽略。
        writeFileSync(join(sessionsDir, "broken.meta.json"), "{坏", "utf8");
        const withBrokenMeta = createStore(sessionsDir, 7).list();
        expect(withBrokenMeta.items).toHaveLength(2);
        expect(withBrokenMeta.warnings.map((warning) => warning.code)).toContain("SESSION_META_CORRUPT");

        writeFileSync(paths.indexFile, `${JSON.stringify({ version: 99, items: [] })}\n`, "utf8");
        const future = createStore(sessionsDir, 8).list();
        expect(future).toMatchObject({ status: "future", readOnly: true });
        expect(future.items).toHaveLength(2);
        expect(future.warnings.map((warning) => warning.code)).toContain("SESSION_INDEX_FUTURE_VERSION");
        expect((readJson(paths.indexFile) as { version: number }).version).toBe(99);
    });

    it("重命名追加事件，删除移入 .trash 且不永久删除", () => {
        const sessionsDir = createSessionsDir("rename-remove");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "旧标题" });

        const renamed = store.rename(created.id, "  新标题  ");
        expect(renamed.title).toBe("新标题");
        const paths = resolveSessionPaths(sessionsDir);
        const lines = readEventLines(sessionLogFile(paths, created.id));
        expect(lines[0]).toMatchObject({ type: "session.start", data: { title: "旧标题" } });
        expect(lines.at(-1)).toMatchObject({ type: "session.title", data: { title: "新标题" } });
        expect(store.list().items[0]?.title).toBe("新标题");

        store.remove(created.id);
        expect(existsSync(sessionMetaFile(paths, created.id))).toBe(false);
        expect(existsSync(sessionLogFile(paths, created.id))).toBe(false);
        expect(store.list().items).toHaveLength(0);

        const trashEntries = readdirSync(paths.trashDir);
        expect(trashEntries).toHaveLength(1);
        const trashEntry = trashEntries[0];
        if (!trashEntry) {
            throw new Error("回收目录为空");
        }
        expect(trashEntry).toContain(created.id);
        const trashedFiles = readdirSync(join(paths.trashDir, trashEntry));
        expect(trashedFiles.sort()).toEqual([`${created.id}.jsonl`, `${created.id}.meta.json`]);

        expectSessionError(() => store.remove(created.id), "E_SESSION_NOT_FOUND");
    });

    it("工具调用与结果按顺序恢复为工具卡片", () => {
        const sessionsDir = createSessionsDir("tools");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "工具会话" });
        store.append(created.id, "user.message", { text: "读一下 a.txt" });
        store.append(created.id, "assistant.message", {
            text: "",
            toolCalls: [{ id: "call-1", name: "read_file", input: { path: "a.txt" } }],
        });
        store.append(created.id, "tool.call", {
            id: "call-1",
            name: "read_file",
            input: { path: "a.txt" },
        });
        store.append(created.id, "tool.result", {
            id: "call-1",
            ok: true,
            summary: "文件内容",
            truncated: false,
        });

        const detail = createStore(sessionsDir, 11).read(created.id);
        expect(detail.messages.map((message) => message.role)).toEqual(["user", "assistant"]);
        expect(detail.tools).toHaveLength(1);
        expect(detail.tools[0]).toMatchObject({
            id: "call-1",
            name: "read_file",
            input: { path: "a.txt" },
            ok: true,
            summary: "文件内容",
            callSeq: 4,
            resultSeq: 5,
        });
    });

    it("拒绝非法会话 id、标题与事件数据", () => {
        const sessionsDir = createSessionsDir("invalid");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "合法" });

        expect(createSessionId(Date.parse("2026-12-03T08:00:00.000Z"), new Uint8Array(10))).toMatch(
            /^ses_[0-9A-HJKMNP-TV-Z]{26}$/,
        );

        for (const id of ["", "../escape", "ses_short", created.id.replace("ses_", "ws_"), `ses_${"I".repeat(26)}`]) {
            expectSessionError(() => store.read(id), "E_SESSION_INVALID");
            expectSessionError(() => store.append(id, "user.message", { text: "x" }), "E_SESSION_INVALID");
            expectSessionError(() => store.rename(id, "新标题"), "E_SESSION_INVALID");
            expectSessionError(() => store.remove(id), "E_SESSION_INVALID");
        }

        expectSessionError(() => store.create({ title: "   " }), "E_SESSION_INVALID");
        expectSessionError(() => store.create({ title: "x".repeat(121) }), "E_SESSION_INVALID");
        expectSessionError(() => store.append(created.id, "user.message", {}), "E_SESSION_INVALID");
        expectSessionError(() => store.append(created.id, "session.title", { title: "" }), "E_SESSION_INVALID");
    });

    it("元数据版本过高时按只读拒绝，未知事件类型可前向兼容", () => {
        const sessionsDir = createSessionsDir("future");
        const store = createStore(sessionsDir);
        const created = store.create({ title: "未来" });
        store.append(created.id, "custom.event", { payload: 1 });

        const detail = createStore(sessionsDir, 12).read(created.id);
        expect(detail.events.at(-1)).toMatchObject({ type: "custom.event", data: { payload: 1 } });

        const paths = resolveSessionPaths(sessionsDir);
        const metaFile = sessionMetaFile(paths, created.id);
        const meta = readJson(metaFile) as Record<string, unknown>;
        writeFileSync(metaFile, `${JSON.stringify({ ...meta, version: 99 })}\n`, "utf8");
        expectSessionError(() => createStore(sessionsDir, 13).read(created.id), "E_SESSION_READ_ONLY");

        const line = parseSessionEventLine(
            '{"v":1,"seq":3,"ts":"2026-12-03T08:00:03.000Z","type":"custom.event","data":{}}',
        );
        expect(line.ok).toBe(true);
    });

    it("会话目录不可用时给出 E_SESSION_CORRUPT", () => {
        const root = mkdtempSync(join(tmpdir(), "mindcode-sessions-file-"));
        temporaryDirectories.push(root);
        const notADirectory = join(root, "sessions");
        writeFileSync(notADirectory, "不是目录", "utf8");
        const store = createStore(notADirectory);
        expectSessionError(() => store.list(), "E_SESSION_CORRUPT");
    });
});
