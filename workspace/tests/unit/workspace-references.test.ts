import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChatBridge, ChatError } from "../../src/main/chat";
import { SessionBridge } from "../../src/main/sessions";
import { WorkspaceBridge } from "../../src/main/workspace";
import { resolveWorkspaceFile } from "../../src/main/workspace/search";
import type { WorkspaceFileEntryView } from "../../src/shared/ipc";

const cleanups: Array<() => void> = [];

function createClock(start = "2026-12-03T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 60_000;
        return value;
    };
}

function createFixture() {
    const home = mkdtempSync(join(tmpdir(), "mindcode-references-"));
    let counter = 0;
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", "reference-lab");
    workspace.create({ path: root, template: "web-admin" });
    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-03T01:00:00.000Z"),
        random: () => {
            counter += 1;
            return new Uint8Array(10).fill(counter);
        },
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

function expectInvalid(action: () => unknown): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(Error);
        expect((error as { code?: string }).code).toBe("E_WS_INVALID");
        return;
    }
    throw new Error("应当拒绝越界引用");
}

describe("工作区文件与节点搜索", () => {
    it("按名称/路径搜索文件并返回大小与修改时间", () => {
        const { root, workspace } = createFixture();
        mkdirSync(join(root, "docs"), { recursive: true });
        writeFileSync(join(root, "docs", "需求说明.md"), "# 登录流程\n", "utf8");
        writeFileSync(join(root, "docs", "notes.txt"), "notes", "utf8");
        mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
        writeFileSync(join(root, "node_modules", "pkg", "ignored.md"), "ignored", "utf8");

        const files = workspace.searchFiles({ workspacePath: root, query: "需求", limit: 20 });
        expect(files).toHaveLength(1);
        expect(files[0]).toMatchObject({
            kind: "file",
            path: "docs/需求说明.md",
            name: "需求说明.md",
            size: Buffer.byteLength("# 登录流程\n"),
        });
        expect(files[0]?.modifiedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        const directories = workspace.searchFiles({ workspacePath: root, query: "docs", limit: 20 });
        expect(directories.some((entry) => entry.kind === "directory" && entry.path === "docs")).toBe(true);
        expect(workspace.searchFiles({ workspacePath: root, query: "ignored", limit: 20 })).toEqual([]);
        expect(workspace.searchFiles({ workspacePath: root, query: "sessions", limit: 20 })).toEqual([]);

        const rootEntries = workspace.searchFiles({ workspacePath: root, limit: 50 });
        expect(rootEntries.some((entry) => entry.path === "docs")).toBe(true);
        expect(rootEntries.some((entry) => entry.path === "node_modules")).toBe(false);
    });

    it("按名称/编码/路径搜索总图节点", () => {
        const { root, workspace } = createFixture();
        const nodes = workspace.searchNodes({ workspacePath: root, query: "功能", limit: 20 });
        expect(nodes.length).toBeGreaterThan(1);
        expect(nodes[0]).toMatchObject({
            id: "n_func",
            name: "功能模型",
            type: "functionModel",
            path: "reference-lab / 功能模型",
        });
        expect(nodes.some((node) => node.name === "用户与权限")).toBe(true);

        expect(workspace.searchNodes({ workspacePath: root, query: "n_entry", limit: 20 })[0]?.name).toBe("入口模型");
        expect(workspace.searchNodes({ workspacePath: root, query: "用户与权限", limit: 20 })[0]?.name).toBe(
            "用户与权限",
        );
    });

    it("把拖入绝对路径解析为相对条目，并拒绝工作区外的路径", () => {
        const { home, root, workspace } = createFixture();
        mkdirSync(join(root, "assets"), { recursive: true });
        const absolute = join(root, "assets", "logo.png");
        writeFileSync(absolute, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

        const [entry] = workspace.describeFiles({ workspacePath: root, paths: [absolute] });
        expect(entry).toMatchObject<Partial<WorkspaceFileEntryView>>({
            kind: "file",
            path: "assets/logo.png",
            name: "logo.png",
            size: 4,
        });

        const outside = join(home, "outside.txt");
        writeFileSync(outside, "secret", "utf8");
        expectInvalid(() => workspace.describeFiles({ workspacePath: root, paths: [outside] }));
        expectInvalid(() => workspace.describeFiles({ workspacePath: root, paths: ["../outside.txt"] }));
    });

    it("接受经 junction 进入工作区的绝对引用", () => {
        const { home, root } = createFixture();
        mkdirSync(join(root, "assets"), { recursive: true });
        writeFileSync(join(root, "assets", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
        const alias = join(home, "workspace-alias");
        try {
            symlinkSync(root, alias, "junction");
        } catch {
            // 某些 Windows 环境不允许创建链接；此时跳过该用例。
            return;
        }

        const resolved = resolveWorkspaceFile(alias, join(alias, "assets", "logo.png"));
        expect(resolved.entry).toMatchObject({ kind: "file", path: "assets/logo.png", name: "logo.png", size: 4 });
    });
});

describe("对话引用上下文", () => {
    it("解析正常文件与总图节点并在请求中注入内容", async () => {
        const { root, sessions } = createFixture();
        mkdirSync(join(root, "docs"), { recursive: true });
        writeFileSync(join(root, "docs", "brief.md"), "使用 PKCE 保护登录回调。", "utf8");

        const seen: Array<Array<{ role: string; content: string }>> = [];
        const chat = new ChatBridge({
            sessions,
            stream: async function* ({ messages }) {
                seen.push(messages);
                yield { type: "text-delta", text: "收到" };
                yield { type: "done", finishReason: "stop" };
            },
            emit: () => undefined,
        });
        cleanups.push(() => chat.dispose());

        const session = sessions.create({ workspacePath: root, model: { providerId: "hedu", modelId: "m" } });
        const response = chat.send({
            workspacePath: root,
            sessionId: session.meta.id,
            text: "看看这些引用",
            model: { providerId: "hedu", modelId: "m" },
            turnId: "99999999-9999-4999-8999-999999999999",
            references: [
                { kind: "file", id: "docs/brief.md" },
                { kind: "node", id: "n_func" },
                { kind: "file", id: "docs/brief.md" },
            ],
        });

        expect(response.userMessage.references).toHaveLength(2);
        expect(response.userMessage.references?.[0]).toMatchObject({
            kind: "file",
            id: "docs/brief.md",
            label: "brief.md",
        });
        expect(response.userMessage.references?.[1]).toMatchObject({
            kind: "node",
            id: "n_func",
            label: "功能模型",
            detail: "reference-lab / 功能模型",
        });

        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(seen).toHaveLength(1);
        const latest = seen[0]?.at(-1);
        expect(latest?.role).toBe("user");
        expect(latest?.content).toContain("使用 PKCE 保护登录回调。");
        expect(latest?.content).toContain("【引用总图节点】reference-lab / 功能模型");

        const detail = sessions.get({ workspacePath: root, sessionId: session.meta.id });
        expect(detail.messages[0]?.references).toHaveLength(2);
    });

    it("拒绝越界路径且不落用户消息", () => {
        const { root, sessions } = createFixture();
        const chat = new ChatBridge({
            sessions,
            stream: async function* () {
                yield { type: "done", finishReason: "stop" };
            },
            emit: () => undefined,
        });
        cleanups.push(() => chat.dispose());
        const session = sessions.create({ workspacePath: root });

        expect(() =>
            chat.send({
                workspacePath: root,
                sessionId: session.meta.id,
                text: "读取",
                model: { providerId: "hedu", modelId: "m" },
                turnId: "88888888-8888-4888-8888-888888888888",
                references: [{ kind: "file", id: "../../secret.md" }],
            }),
        ).toThrowError(ChatError);
        expect(sessions.get({ workspacePath: root, sessionId: session.meta.id }).messages).toEqual([]);
    });
});
