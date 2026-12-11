/// <reference lib="dom" />

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron, expect, test } from "@playwright/test";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

/** 只用于 E2E 的假密钥；必须能被「已知密钥」脱敏，且不匹配 sk- 规则。 */
const KNOWN_SECRET = "e2e-known-secret-value-12345";

interface ChatServer {
    baseUrl: string;
    close: () => Promise<void>;
}

/** 最小 OpenAI 兼容流式服务：每轮返回一句固定文本与用量。 */
async function createChatServer(): Promise<ChatServer> {
    const sockets = new Set<import("node:net").Socket>();
    const server: Server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
                response.writeHead(404).end();
                return;
            }
            response.writeHead(200, {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache",
                connection: "keep-alive",
            });
            const send = (payload: unknown): void => {
                if (!response.writableEnded && !response.destroyed) {
                    response.write(`data: ${JSON.stringify(payload)}\n\n`);
                }
            };
            send({ choices: [{ index: 0, delta: { content: "已记录这一轮需求。" } }] });
            send({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 8 } });
            send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
            response.write("data: [DONE]\n\n");
            response.end();
        });
    });
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") {
        throw new Error("本地对话服务未监听端口");
    }
    return {
        baseUrl: `http://127.0.0.1:${address.port}/v1`,
        async close() {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

function writeChatConfig(home: string, baseUrl: string): void {
    mkdirSync(home, { recursive: true });
    writeFileSync(
        join(home, "config.json"),
        JSON.stringify({
            version: 1,
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl,
                    models: ["deepseek-v4-flash"],
                    apiKeyEnv: "HEDU_API_KEY",
                    enabled: true,
                },
            },
        }),
        "utf8",
    );
}

async function createChatWorkspace(page: Page, home: string, name: string): Promise<string> {
    await page
        .getByTestId("welcome-page")
        .getByRole("button", { name: /^新建工作区/ })
        .click();
    await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
    await page.getByLabel("名称").fill(name);
    await page.getByLabel("位置").fill(join(home, "projects"));
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "下一步" }).click();
    await page.getByRole("button", { name: "创建并进入" }).click();
    await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
    await page.getByTestId("tab-chat").click();
    await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");
    return join(home, "projects", name);
}

async function launchApp(home: string): Promise<ElectronApplication> {
    return electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), HEDU_API_KEY: KNOWN_SECRET },
    });
}

function sessionIds(workspaceRoot: string): string[] {
    return readdirSync(join(workspaceRoot, "sessions"))
        .filter((name) => /^ses_[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/.test(name))
        .map((name) => name.replace(/\.jsonl$/, ""));
}

async function patchSaveDialog(app: ElectronApplication, filePath: string): Promise<void> {
    await app.evaluate(({ dialog }, target) => {
        dialog.showSaveDialog = (async () => ({ canceled: false, filePath: target })) as typeof dialog.showSaveDialog;
    }, filePath);
}

test("会话操作：重命名、压缩、Markdown/JSON 脱敏导出与删除回收", async () => {
    test.setTimeout(120_000);
    const home = createTemporaryHome();
    const server = await createChatServer();
    writeChatConfig(home, server.baseUrl);
    const exportDir = join(home, "exports");
    mkdirSync(exportDir, { recursive: true });
    const markdownPath = join(exportDir, "session-export.md");
    const jsonPath = join(exportDir, "session-export.json");
    const app = await launchApp(home);

    try {
        const page = await app.firstWindow();
        const workspaceRoot = await createChatWorkspace(page, home, "session-lab");
        const input = page.getByLabel("对话输入框");
        await expect(input).toBeEnabled();

        const rounds = [
            `第一轮：决定采用 PKCE，密钥 ${KNOWN_SECRET}`,
            "第二轮：待办补充刷新令牌测试",
            "第三轮：相关文件 src/login.ts",
        ];
        for (const [index, text] of rounds.entries()) {
            await input.fill(text);
            await page.getByRole("button", { name: "发送消息" }).click();
            await expect(page.getByTestId("chat-message-user")).toHaveCount(index + 1);
            await expect(page.getByTestId("chat-message-user").nth(index)).toContainText(text);
            await expect(page.getByTestId("chat-message-assistant")).toHaveCount(index + 1);
            await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);
        }

        // 重命名：只追加 session.title，侧栏与标题同步。
        await page
            .getByTestId("sidebar")
            .getByRole("button", { name: /的更多操作/ })
            .first()
            .click();
        const menu = page.getByTestId("session-context-menu");
        await expect(menu).toBeVisible();
        await menu.getByRole("menuitem", { name: /重命名会话/ }).click();
        const renameDialog = page.getByTestId("rename-session-dialog");
        await expect(renameDialog).toBeVisible();
        await renameDialog.getByLabel("会话标题").fill("登录流程评审");
        await renameDialog.getByRole("button", { name: "保存标题" }).click();
        await expect(page.getByTestId("sidebar").getByTitle("登录流程评审")).toBeVisible();
        await expect(page.getByTestId("shell-notice")).toContainText("会话已重命名");

        // 压缩：写入 compaction 事件，卡片展示摘要，后续请求由 ChatBridge 使用摘要。
        await page.getByTestId("chat-panel").getByRole("button", { name: "压缩" }).click();
        const card = page.getByTestId("chat-compaction");
        await expect(card).toBeVisible();
        await expect(card).toContainText("上下文已压缩");
        await expect(card).toContainText("2 条较早消息已折叠为摘要");
        await expect(card.getByText("查看摘要")).toBeVisible();
        await expect(card).toContainText("已确认事实");

        const sessionId = sessionIds(workspaceRoot)[0];
        if (!sessionId) {
            throw new Error("未找到会话文件");
        }
        const logFile = join(workspaceRoot, "sessions", `${sessionId}.jsonl`);
        const events = readFileSync(logFile, "utf8")
            .split(/\r?\n/)
            .filter((line) => line.trim().length > 0)
            .map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> });
        expect(events.some((event) => event.type === "session.title")).toBe(true);
        const compactionEvent = events.find((event) => event.type === "compaction");
        expect(compactionEvent?.data).toMatchObject({ fromSeq: expect.any(Number), keepSeqs: expect.any(Array) });

        // Markdown 导出：主进程生成并脱敏，保存对话框被替换为固定路径。
        await patchSaveDialog(app, markdownPath);
        await page
            .getByTestId("sidebar")
            .getByRole("button", { name: /的更多操作/ })
            .first()
            .click();
        await page
            .getByTestId("session-context-menu")
            .getByRole("menuitem", { name: /导出为 Markdown/ })
            .click();
        const exportDialog = page.getByTestId("export-session-dialog");
        await expect(exportDialog).toBeVisible();
        await expect(exportDialog.getByRole("radio", { name: /Markdown（\.md）/ })).toBeChecked();
        await exportDialog.getByRole("button", { name: "选择保存位置…" }).click();
        await expect(page.getByTestId("shell-notice")).toContainText(markdownPath);

        expect(existsSync(markdownPath)).toBe(true);
        const markdown = readFileSync(markdownPath, "utf8");
        expect(markdown).toContain("# 登录流程评审");
        expect(markdown).toContain("已确认事实");
        expect(markdown).toContain("## 上下文压缩");
        expect(markdown).toContain("导出时间：");
        expect(markdown).toContain("[REDACTED]");
        expect(markdown).not.toContain(KNOWN_SECRET);
        expect(markdown).toContain("第一轮：决定采用 PKCE");

        // JSON 导出：保留结构、时间戳与压缩摘要，同样整体脱敏。
        await patchSaveDialog(app, jsonPath);
        await page
            .getByTestId("sidebar")
            .getByRole("button", { name: /的更多操作/ })
            .first()
            .click();
        await page
            .getByTestId("session-context-menu")
            .getByRole("menuitem", { name: /导出为 JSON/ })
            .click();
        await expect(
            page.getByTestId("export-session-dialog").getByRole("radio", { name: /JSON（\.json）/ }),
        ).toBeChecked();
        await page.getByTestId("export-session-dialog").getByRole("button", { name: "选择保存位置…" }).click();
        await expect(page.getByTestId("shell-notice")).toContainText(jsonPath);

        expect(existsSync(jsonPath)).toBe(true);
        const payload = JSON.parse(readFileSync(jsonPath, "utf8")) as {
            format: string;
            exportedAt: string;
            session: { id: string; title: string };
            messages: Array<{ role: string; text: string; at: string }>;
            compactions: Array<{ summary: string }>;
        };
        expect(payload.format).toBe("mindcode.session.v1");
        expect(payload.exportedAt).toEqual(expect.any(String));
        expect(payload.session).toMatchObject({ id: sessionId, title: "登录流程评审" });
        expect(payload.messages.map((message) => message.role)).toEqual([
            "user",
            "assistant",
            "user",
            "assistant",
            "user",
            "assistant",
        ]);
        expect(payload.messages.every((message) => message.at.length > 0)).toBe(true);
        expect(payload.compactions).toHaveLength(1);
        expect(payload.compactions[0]?.summary).toContain("已确认事实");
        expect(readFileSync(jsonPath, "utf8")).not.toContain(KNOWN_SECRET);

        // 删除：移入 sessions/.trash/，没有剩余会话时自动新建。
        await page
            .getByTestId("sidebar")
            .getByRole("button", { name: /的更多操作/ })
            .first()
            .click();
        await page
            .getByTestId("session-context-menu")
            .getByRole("menuitem", { name: /删除会话/ })
            .click();
        const removeDialog = page.getByTestId("remove-session-dialog");
        await expect(removeDialog).toContainText("sessions/.trash/");
        await removeDialog.getByRole("button", { name: "移入回收目录" }).click();
        await expect(page.getByTestId("shell-notice")).toContainText("会话已移入回收目录");
        await expect(page.getByTestId("sidebar").getByText("新会话")).toBeVisible();

        const trashDir = join(workspaceRoot, "sessions", ".trash");
        expect(existsSync(trashDir)).toBe(true);
        const trashEntries = readdirSync(trashDir);
        expect(trashEntries.some((name) => name.includes(sessionId))).toBe(true);
        expect(existsSync(logFile)).toBe(false);
        expect(sessionIds(workspaceRoot)).not.toContain(sessionId);
    } finally {
        await app.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});
