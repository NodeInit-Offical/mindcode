import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SessionError } from "../../src/core/sessions";
import { SessionBridge } from "../../src/main/sessions";
import { WorkspaceBridge } from "../../src/main/workspace";

const cleanups: Array<() => void> = [];

function expectSessionError(action: () => unknown, code: string): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(SessionError);
        expect((error as SessionError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

function createClock(start = "2026-12-02T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 60_000;
        return value;
    };
}

function createFixture(kind: "design" | "plain" = "plain") {
    const home = mkdtempSync(join(tmpdir(), "mindcode-session-bridge-"));
    let counter = 0;
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", "chat-session");
    workspace.create({ path: root, kind });
    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-02T01:00:00.000Z"),
        random: () => {
            counter += 1;
            return new Uint8Array(10).fill(counter);
        },
        knownSecrets: () => ["unit-test-only-secret-value"],
    });
    cleanups.push(() => {
        workspace.dispose();
        rmSync(home, { recursive: true, force: true });
    });
    return { home, root, workspace, sessions };
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

describe("会话服务桥", () => {
    it("创建、列出、读取并持久化会话模型", () => {
        const { root, sessions } = createFixture();
        const model = { providerId: "hedu", modelId: "deepseek-v4-flash" };

        const created = sessions.create({
            workspacePath: root,
            title: "登录流程设计",
            mode: "plan",
            model,
        });

        expect(created.meta.id).toMatch(/^ses_/);
        expect(created.meta.title).toBe("登录流程设计");
        expect(created.meta.mode).toBe("plan");
        expect(created.meta.model).toEqual(model);
        expect(created.meta.messageCount).toBe(0);
        expect(created.messages).toEqual([]);
        expect(created.readOnly).toBe(false);

        const listed = sessions.list({ workspacePath: root });
        expect(listed.items).toHaveLength(1);
        expect(listed.items[0]?.id).toBe(created.meta.id);
        expect(listed.readOnly).toBe(false);

        const nextModel = { providerId: "hedu", modelId: "deepseek-v4-pro" };
        const saved = sessions.setModel({
            workspacePath: root,
            sessionId: created.meta.id,
            model: nextModel,
        });
        expect(saved.model).toEqual(nextModel);
        expect(saved.lastSeq).toBeGreaterThan(created.meta.lastSeq);

        const repeated = sessions.setModel({
            workspacePath: root,
            sessionId: created.meta.id,
            model: nextModel,
        });
        expect(repeated.lastSeq).toBe(saved.lastSeq);

        const detail = sessions.get({ workspacePath: root, sessionId: created.meta.id });
        expect(detail.meta.model).toEqual(nextModel);
        expect(detail.messages).toEqual([]);
        expect(detail.tools).toEqual([]);
        expect(detail.usage).toEqual({
            requests: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedInputTokens: 0,
        });
    });

    it("列目录与新建在只读工作区被拒绝，但读取仍可用", () => {
        const { root, workspace, sessions } = createFixture();
        const created = sessions.create({ workspacePath: root });

        workspace.close(root);
        writeFileSync(join(root, "AGENTS.md"), "# 本地规则\n");
        const opened = workspace.open(root, { trust: "read-only" });
        expect(opened.readOnly).toBe(true);
        expect(opened.needsTrust).toBe(true);

        const listed = sessions.list({ workspacePath: root });
        expect(listed.readOnly).toBe(true);
        expect(listed.items.map((item) => item.id)).toEqual([created.meta.id]);

        expectSessionError(() => sessions.create({ workspacePath: root }), "E_SESSION_READ_ONLY");
        expect(sessions.get({ workspacePath: root, sessionId: created.meta.id }).readOnly).toBe(true);
    });

    it("未打开的工作区与未初始化工作区拒绝读写", () => {
        const { root, workspace, sessions } = createFixture();

        expectSessionError(() => sessions.list({ workspacePath: join(root, "..", "other") }), "E_SESSION_NOT_FOUND");

        const uninitialized = join(workspace.lifecycle.home, "existing");
        mkdirSync(uninitialized, { recursive: true });
        const opened = workspace.open(uninitialized);
        expect(opened.needsInitialize).toBe(true);
        expectSessionError(() => sessions.create({ workspacePath: uninitialized }), "E_SESSION_INVALID");
    });

    it("forget 丢弃缓存后可重新从 JSONL 恢复", () => {
        const { root, sessions } = createFixture();
        const created = sessions.create({ workspacePath: root, title: "持久化会话" });

        sessions.forget(root);

        const detail = sessions.get({ workspacePath: root, sessionId: created.meta.id });
        expect(detail.meta.title).toBe("持久化会话");
        expect(sessions.list({ workspacePath: root }).items).toHaveLength(1);
    });

    it("重命名、压缩、脱敏导出并移入回收目录", () => {
        const { root, sessions } = createFixture("design");
        const created = sessions.create({ workspacePath: root, title: "登录改造" });
        const { store } = sessions.access(root, { write: true });
        const secret = "unit-test-only-secret-value";

        store.append(created.meta.id, "user.message", {
            text: `决定采用 PKCE；待办：补测试；密钥 ${secret}；相关文件 src/login.ts`,
        });
        store.append(created.meta.id, "assistant.message", { text: "收到一" });
        store.append(created.meta.id, "user.message", { text: "第二轮" });
        store.append(created.meta.id, "assistant.message", { text: "收到二" });
        store.append(created.meta.id, "user.message", { text: "第三轮" });
        store.append(created.meta.id, "assistant.message", { text: "收到三" });

        const renamed = sessions.rename({ workspacePath: root, sessionId: created.meta.id, title: "登录改造 v2" });
        expect(renamed.title).toBe("登录改造 v2");

        const compacted = sessions.compact({ workspacePath: root, sessionId: created.meta.id });
        expect(compacted.compaction.compactedMessages).toBe(2);
        expect(compacted.compaction.summary).toContain("## 关键决策");
        expect(compacted.compaction.summary).toContain("## 未完成事项");
        expect(compacted.meta.lastSeq).toBe(compacted.compaction.seq);

        const detail = sessions.get({ workspacePath: root, sessionId: created.meta.id });
        expect(detail.meta.title).toBe("登录改造 v2");
        expect(detail.compactions).toHaveLength(1);
        expect(detail.compactions[0]?.summary).toContain("决定采用 PKCE");

        const exported = sessions.buildExport({
            workspacePath: root,
            sessionId: created.meta.id,
            format: "markdown",
        });
        expect(exported.fileName).toMatch(/^登录改造 v2-\d{8}-\d{6}\.md$/);
        expect(exported.content).toContain("# 登录改造 v2");
        expect(exported.content).toContain("## 上下文压缩");
        expect(exported.content).not.toContain(secret);
        expect(exported.content).toContain("[REDACTED]");

        const removed = sessions.remove({ workspacePath: root, sessionId: created.meta.id });
        expect(removed.trashPath).toContain(".trash");
        expect(existsSync(removed.trashPath)).toBe(true);
        expectSessionError(
            () => sessions.get({ workspacePath: root, sessionId: created.meta.id }),
            "E_SESSION_NOT_FOUND",
        );
        expect(sessions.list({ workspacePath: root }).items).toHaveLength(0);
    });
});
