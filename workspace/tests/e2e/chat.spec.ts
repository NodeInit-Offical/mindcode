/// <reference lib="dom" />

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:http";
import { join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron, expect, test } from "@playwright/test";
import type { MapDocument } from "../../src/design/types";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface ChatRequestPayload {
    model?: string;
    stream?: boolean;
    messages?: Array<{ role?: string; content?: unknown }>;
}

interface ScriptedReply {
    text?: string;
    usage?: { prompt: number; completion: number };
    toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
}

type ChatResponder = (body: ChatRequestPayload) => ScriptedReply;

interface ChatServer {
    baseUrl: string;
    requests: ChatRequestPayload[];
    setSlow: (slow: boolean) => void;
    close: () => Promise<void>;
}

function delay(milliseconds: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** 默认回复：Markdown 标题、加粗与代码块，供 M2 对话渲染断言。 */
function defaultReplyText(): string {
    const checklist = Array.from({ length: 30 }, (_, index) => `- 检查项 ${index + 1}：确认登录状态与权限边界。`).join(
        "\n",
    );
    return ["## 登录流程\n\n", `- 使用 **PKCE** 校验\n\n${checklist}\n\n`, "```ts\nconst ok = true;\n```\n"].join("");
}

/** 取最后一条用户消息，用于按轮次区分脚本化回复。 */
function lastUserPrompt(body: ChatRequestPayload): string {
    const messages = body.messages ?? [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role === "user") {
            return String(message.content ?? "");
        }
    }
    return "";
}

/** 统计最后一条用户消息之后的工具结果数量，判断 Agent 循环进行到哪一步。 */
function toolResultsAfterLastUser(body: ChatRequestPayload): number {
    const messages = body.messages ?? [];
    let index = messages.length - 1;
    for (; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") {
            break;
        }
    }
    return messages.slice(index + 1).filter((message) => message.role === "tool").length;
}

/**
 * 本地 OpenAI 兼容 SSE 服务：
 * - `slow` 时持续输出供停止；
 * - 提供 responder 时按请求脚本化返回文本/工具调用；
 * - 缺省返回纯文本，避免 M3 工具循环干扰对话渲染用例。
 */
async function createChatServer(responder?: ChatResponder): Promise<ChatServer> {
    const requests: ChatServer["requests"] = [];
    let slow = false;
    const sockets = new Set<import("node:net").Socket>();
    const server: Server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
                response.writeHead(404).end();
                return;
            }
            let body: ChatRequestPayload;
            try {
                body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatRequestPayload;
                requests.push(body);
            } catch {
                response.writeHead(400).end();
                return;
            }

            response.writeHead(200, {
                "content-type": "text/event-stream; charset=utf-8",
                "cache-control": "no-cache",
                connection: "keep-alive",
            });

            const send = (payload: unknown): void => {
                if (response.writableEnded || response.destroyed) {
                    return;
                }
                response.write(`data: ${JSON.stringify(payload)}\n\n`);
            };

            const finish = (): void => {
                if (!response.writableEnded && !response.destroyed) {
                    response.write("data: [DONE]\n\n");
                    response.end();
                }
            };

            const run = async (): Promise<void> => {
                if (!slow) {
                    const reply = responder ? responder(body) : { text: defaultReplyText() };
                    if (reply.text) {
                        send({ choices: [{ index: 0, delta: { content: reply.text } }] });
                    }
                    if (reply.usage) {
                        send({
                            choices: [],
                            usage: { prompt_tokens: reply.usage.prompt, completion_tokens: reply.usage.completion },
                        });
                    }
                    if (reply.toolCalls && reply.toolCalls.length > 0) {
                        send({
                            choices: [
                                {
                                    index: 0,
                                    delta: {
                                        tool_calls: reply.toolCalls.map((call, index) => ({
                                            index,
                                            id: call.id,
                                            type: "function",
                                            function: {
                                                name: call.name,
                                                arguments: JSON.stringify(call.arguments),
                                            },
                                        })),
                                    },
                                },
                            ],
                        });
                    }
                    send({
                        choices: [
                            {
                                index: 0,
                                delta: {},
                                finish_reason: reply.toolCalls && reply.toolCalls.length > 0 ? "tool_calls" : "stop",
                            },
                        ],
                    });
                    finish();
                    return;
                }

                let index = 0;
                while (!response.writableEnded && !response.destroyed) {
                    send({
                        choices: [
                            {
                                index: 0,
                                delta: {
                                    content: index === 0 ? "第一段已经生成。" : `继续输出第 ${index} 段。`,
                                },
                            },
                        ],
                    });
                    index += 1;
                    await delay(250);
                }
            };
            void run();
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
        requests,
        setSlow(value) {
            slow = value;
        },
        async close() {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise<void>((resolve) => server.close(() => resolve()));
        },
    };
}

function writeChatConfig(home: string, baseUrl: string): void {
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
                    models: ["deepseek-v4-flash", "deepseek-v4-pro"],
                    modelSettings: {
                        "deepseek-v4-flash": {
                            contextWindow: 1_000_000,
                            pricing: { inputPerMTokens: 2, outputPerMTokens: 4 },
                        },
                    },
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

async function createDesignWorkspace(page: Page, home: string, name: string): Promise<string> {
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

function sessionLog(workspaceRoot: string): { id: string; file: string; lines: () => string[] } {
    const sessionsDir = join(workspaceRoot, "sessions");
    const id = readdirSync(sessionsDir)
        .filter((name) => /^ses_[0-9A-HJKMNP-TV-Z]{26}\.jsonl$/.test(name))
        .map((name) => name.replace(/\.jsonl$/, ""))[0];
    if (!id) {
        throw new Error("未找到会话 JSONL");
    }
    const file = join(sessionsDir, `${id}.jsonl`);
    return {
        id,
        file,
        lines: () =>
            readFileSync(file, "utf8")
                .split(/\r?\n/)
                .filter((line) => line.trim().length > 0),
    };
}

function findEvent(lines: string[], type: string): Array<Record<string, unknown>> {
    return lines
        .map((line) => JSON.parse(line) as { type: string; data: Record<string, unknown> })
        .filter((event) => event.type === type)
        .map((event) => event.data);
}

async function launchApp(home: string): Promise<ElectronApplication> {
    return electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), HEDU_API_KEY: "sk-e2e-chat-only" },
    });
}

test("对话工作台：流式回复、工具卡片、停止保留、模型与会话恢复", async () => {
    const home = createTemporaryHome();
    const server = await createChatServer((body) =>
        toolResultsAfterLastUser(body) > 0
            ? { text: "已读取 notes.md。" }
            : {
                  text: defaultReplyText(),
                  usage: { prompt: 1_200, completion: 340 },
                  toolCalls: [{ id: "call_read_notes", name: "fs_read", arguments: { path: "notes.md" } }],
              },
    );
    writeChatConfig(home, server.baseUrl);
    const workspaceRoot = join(home, "projects", "chat-lab");
    let app = await launchApp(home);

    try {
        let page = await app.firstWindow();
        await createChatWorkspace(page, home, "chat-lab");
        writeFileSync(join(workspaceRoot, "notes.md"), "登录使用 PKCE。\n", "utf8");
        const input = page.getByLabel("对话输入框");
        await expect(input).toBeEnabled();

        // 第一轮：文本、Markdown/代码、工具卡片、用量。
        await input.fill("帮我梳理登录流程");
        await page.getByRole("button", { name: "发送消息" }).click();
        await expect(page.getByTestId("chat-message-user")).toContainText("帮我梳理登录流程");
        await expect(page.getByRole("heading", { level: 2, name: "登录流程" })).toBeVisible();
        await expect(page.getByText("PKCE")).toHaveCSS("font-weight", "700");
        const highlighted = page.locator(".mc-code .hljs");
        await expect(highlighted).toContainText("const ok = true;");
        await expect(page.getByText("已读取 notes.md。")).toBeVisible();
        const tool = page.getByTestId("tool-card");
        await expect(tool).toHaveAttribute("data-status", "success");
        await expect(tool).toContainText("读取 notes.md");
        await expect(page.locator(".mc-chat__usage")).toContainText("1 次");
        await expect(page.locator(".mc-chat__usage")).toContainText("1.2k in");
        await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);

        // 上滚暂停自动跟随，点击“回到最新”后回到底部。
        const scroller = page.getByTestId("chat-scroll");
        await scroller.evaluate((element) => {
            element.scrollTop = 0;
            element.dispatchEvent(new Event("scroll"));
        });
        const jump = page.getByRole("button", { name: "回到最新" });
        await expect(jump).toBeVisible();
        await jump.click();
        await expect
            .poll(() => scroller.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight))
            .toBeLessThanOrEqual(8);

        const session = sessionLog(workspaceRoot);
        const firstLines = session.lines();
        expect(findEvent(firstLines, "user.message")[0]).toMatchObject({ text: "帮我梳理登录流程" });
        expect(findEvent(firstLines, "assistant.message")[0]).toMatchObject({ text: expect.any(String) });
        expect(String(findEvent(firstLines, "assistant.message")[0]?.text)).toContain("const ok = true;");
        expect(findEvent(firstLines, "tool.call")[0]).toMatchObject({ name: "fs_read", input: { path: "notes.md" } });
        expect(findEvent(firstLines, "tool.result")[0]).toMatchObject({ ok: true });
        expect(findEvent(firstLines, "usage")[0]).toMatchObject({ inputTokens: 1_200, outputTokens: 340 });
        expect(server.requests[0]?.stream).toBe(true);

        // 切换模型并写入 session.model，随后用于第二轮。
        await page.getByTestId("model-switcher").click();
        await page
            .getByRole("menu", { name: "模型选择" })
            .getByRole("menuitemradio", { name: /deepseek-v4-pro/ })
            .click();
        await expect(page.getByTestId("status-bar")).toContainText("hedu · deepseek-v4-pro");
        await expect
            .poll(() => findEvent(session.lines(), "session.model").at(-1))
            .toMatchObject({ model: { providerId: "hedu", modelId: "deepseek-v4-pro" } });

        // 第二轮：慢速流式，点击停止后保留已生成内容。
        server.setSlow(true);
        await input.fill("写一段长回复");
        await page.getByRole("button", { name: "发送消息" }).click();
        await expect(page.getByText("第一段已经生成。")).toBeVisible();
        // 在页面内测量“点击停止 → 已停止状态可见”的时延，避免 Playwright 轮询开销混入。
        const stopLatency = await page.evaluate(async () => {
            const button = document.querySelector<HTMLButtonElement>('button[aria-label="停止生成"]');
            if (!button) {
                return -1;
            }
            return await new Promise<number>((resolve) => {
                const started = performance.now();
                const observer = new MutationObserver(() => {
                    if (document.body.innerText.includes("已停止 · 保留已生成内容")) {
                        observer.disconnect();
                        resolve(performance.now() - started);
                    }
                });
                observer.observe(document.body, { childList: true, subtree: true, characterData: true });
                button.click();
                setTimeout(() => {
                    observer.disconnect();
                    resolve(-1);
                }, 2_000);
            });
        });
        console.log(`[chat] 停止生效耗时 ${stopLatency.toFixed(1)}ms`);
        expect(stopLatency, "停止生成未在 2s 内进入已停止状态").toBeGreaterThanOrEqual(0);
        expect(stopLatency, `停止生效耗时 ${stopLatency}ms，应 ≤200ms`).toBeLessThanOrEqual(200);
        await expect(page.getByText("已停止 · 保留已生成内容")).toBeVisible();
        await expect(page.getByRole("button", { name: "停止生成" })).toHaveCount(0);

        const stoppedLines = session.lines();
        const assistants = findEvent(stoppedLines, "assistant.message");
        const partial = assistants.at(-1);
        expect(partial?.partial).toBe(true);
        expect(String(partial?.text)).toContain("第一段已经生成。");
        expect(server.requests.at(-1)?.model).toBe("deepseek-v4-pro");

        // 重启应用：最近会话、消息、工具卡片与模型都应恢复。
        await app.close();
        app = await launchApp(home);
        page = await app.firstWindow();
        const row = page.getByTestId("welcome-workspace").filter({ hasText: "chat-lab" });
        await expect(row).toBeVisible();
        await row.dblclick();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("heading", { level: 2, name: "登录流程" })).toBeVisible();
        await expect(page.getByText("第一段已经生成。")).toBeVisible();
        const restoredTool = page.getByTestId("tool-card");
        await expect(restoredTool).toHaveAttribute("data-status", "success");
        await expect(restoredTool).toContainText("读取 notes.md");
        await expect(page.locator(".mc-chat__usage")).toContainText("1 次");
        await expect(page.getByTestId("status-bar")).toContainText("hedu · deepseek-v4-pro");
        await expect(page.getByTestId("sidebar").getByText("帮我梳理登录流程")).toBeVisible();
    } finally {
        await app.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("对话输入区：@ 文件与 # 节点进入上下文、落盘引用并随会话恢复", async () => {
    const home = createTemporaryHome();
    const server = await createChatServer();
    writeChatConfig(home, server.baseUrl);
    let app = await launchApp(home);

    try {
        let page = await app.firstWindow();
        const workspaceRoot = await createDesignWorkspace(page, home, "chat-ref-lab");
        mkdirSync(join(workspaceRoot, "docs"), { recursive: true });
        writeFileSync(join(workspaceRoot, "docs", "brief.md"), "# 登录需求\n\n必须使用 PKCE 保护回调。\n", "utf8");

        const input = page.getByLabel("对话输入框");
        await expect(input).toBeEnabled();

        // @ 引用文件：选择后文本中的触发词被移除，chip 留在输入区上方。
        await input.fill("@brief");
        await expect(page.getByRole("listbox", { name: "引用工作区文件" })).toBeVisible();
        await page.getByRole("option", { name: /brief\.md/ }).click();
        await expect(input).toHaveValue("");
        await expect(page.getByTestId("chat-references")).toContainText("brief.md");

        // # 引用总图节点：空白总图包含功能、入口与库表三个固定分支。
        await input.fill("#功能");
        await expect(page.getByRole("listbox", { name: "引用总图节点" })).toBeVisible();
        await page.getByRole("option", { name: /功能模型/ }).click();
        await expect(page.getByTestId("chat-references")).toContainText("功能模型");
        await expect(page.getByTestId("chat-references").getByTestId("chat-reference-chip")).toHaveCount(2);

        await input.fill("请结合引用梳理登录流程并补充入口");
        await page.getByRole("button", { name: "发送消息" }).click();
        await expect(page.getByTestId("chat-message-user")).toContainText("请结合引用梳理登录流程并补充入口");
        await expect(page.getByTestId("chat-message-user").getByTestId("chat-reference-chip")).toHaveCount(2);
        await expect(page.getByRole("heading", { level: 2, name: "登录流程" })).toBeVisible();

        // 引用正文只进入本轮模型上下文，不写回 JSONL。
        const firstRequest = JSON.stringify(server.requests[0]?.messages ?? []);
        expect(firstRequest).toContain("必须使用 PKCE 保护回调。");
        expect(firstRequest).toContain("【引用总图节点】chat-ref-lab / 功能模型");
        expect(firstRequest).toContain("请结合引用梳理登录流程并补充入口");

        const session = sessionLog(workspaceRoot);
        const userMessage = findEvent(session.lines(), "user.message")[0];
        expect(userMessage).toMatchObject({ text: "请结合引用梳理登录流程并补充入口" });
        const references = userMessage?.references as Array<{ kind: string; id: string }>;
        expect(references).toHaveLength(2);
        expect(references).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ kind: "file", id: "docs/brief.md" }),
                expect.objectContaining({ kind: "node", id: "n_func" }),
            ]),
        );
        expect(session.lines().join("\n")).not.toContain("必须使用 PKCE 保护回调。");

        // 点击消息中的节点 chip 跳到总图并选中对应节点。
        const nodeChip = page.getByTestId("chat-message-user").getByTestId("chat-reference-open");
        await expect(nodeChip).toHaveText("功能模型");
        await nodeChip.click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("map-canvas")).toContainText("已选择 功能模型");
        await page.getByTestId("tab-chat").click();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");

        // 重启并重新打开工作区：引用 chip 随会话消息恢复。
        await app.close();
        app = await launchApp(home);
        page = await app.firstWindow();
        const row = page.getByTestId("welcome-workspace").filter({ hasText: "chat-ref-lab" });
        await expect(row).toBeVisible();
        await row.dblclick();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("chat-message-user")).toContainText("请结合引用梳理登录流程并补充入口");
        const restored = page.getByTestId("chat-message-user").getByTestId("chat-reference-chip");
        await expect(restored).toHaveCount(2);
        await expect(page.getByTestId("chat-message-user")).toContainText("brief.md");
        await expect(page.getByTestId("chat-message-user")).toContainText("功能模型");
    } finally {
        await app.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("Agent 闭环：读取、diff 确认写入、撤销重做与 Plan 只读拦截", async () => {
    const home = createTemporaryHome();
    const server = await createChatServer((body) => {
        const prompt = lastUserPrompt(body);
        const results = toolResultsAfterLastUser(body);
        if (prompt.includes("只读验证")) {
            return results === 0
                ? {
                      toolCalls: [
                          {
                              id: "call_plan_write",
                              name: "fs_write",
                              arguments: { path: "notes.md", content: "不应写入\n" },
                          },
                      ],
                  }
                : { text: "Plan 模式只读，没有写入文件。" };
        }
        if (results === 0) {
            return {
                toolCalls: [{ id: "call_read_notes", name: "fs_read", arguments: { path: "notes.md" } }],
            };
        }
        if (results === 1) {
            return {
                toolCalls: [
                    {
                        id: "call_write_notes",
                        name: "fs_write",
                        arguments: { path: "notes.md", content: "新版内容\n" },
                    },
                ],
            };
        }
        return { text: "已更新 notes.md。" };
    });
    writeChatConfig(home, server.baseUrl);
    const app = await launchApp(home);

    try {
        const page = await app.firstWindow();
        const workspaceRoot = await createChatWorkspace(page, home, "agent-lab");
        const notesFile = join(workspaceRoot, "notes.md");
        writeFileSync(notesFile, "登录使用 PKCE。\n", "utf8");

        const input = page.getByLabel("对话输入框");
        await expect(input).toBeEnabled();
        await input.fill("请读取并更新 notes.md");
        await page.getByRole("button", { name: "发送消息" }).click();

        // 写入前必须展示完整 diff；允许后才落盘。
        const permission = page.getByTestId("tool-permission-dialog");
        await expect(permission).toBeVisible();
        await expect(permission.getByRole("heading", { name: "确认文件修改" })).toBeVisible();
        await expect(permission).toContainText("fs_write");
        await expect(permission).toContainText("写入 notes.md");
        const diff = permission.getByTestId("permission-diff");
        await expect(diff).toContainText("-登录使用 PKCE。");
        await expect(diff).toContainText("+新版内容");
        await permission.getByRole("button", { name: "允许写入" }).click();
        await expect(permission).toHaveCount(0);

        await expect(page.getByText("已更新 notes.md。")).toBeVisible();
        const cards = page.getByTestId("tool-card");
        await expect(cards).toHaveCount(2);
        await expect(cards.nth(0)).toHaveAttribute("data-status", "success");
        await expect(cards.nth(0)).toContainText("读取 notes.md");
        await expect(cards.nth(1)).toHaveAttribute("data-status", "success");
        await expect(cards.nth(1)).toContainText("已写入 notes.md");
        expect(readFileSync(notesFile, "utf8")).toBe("新版内容\n");

        // 终止事件后历史栈刷新：撤销恢复原文，重做再次写入。
        const statusBar = page.getByTestId("status-bar");
        const undo = statusBar.getByTestId("undo-change");
        const redo = statusBar.getByTestId("redo-change");
        await expect(undo).toBeEnabled();
        await undo.click();
        await expect(page.getByText("已撤销")).toBeVisible();
        expect(readFileSync(notesFile, "utf8")).toBe("登录使用 PKCE。\n");

        await expect(redo).toBeEnabled();
        await redo.click();
        await expect(page.getByText("已重做")).toBeVisible();
        expect(readFileSync(notesFile, "utf8")).toBe("新版内容\n");

        // Plan 模式在权限检查前拦截写工具：不弹确认，文件保持不变。
        await statusBar.getByTestId("mode-toggle").click();
        await expect(statusBar.getByTestId("mode-toggle")).toHaveText(/Plan · 只读/);
        await input.fill("只读验证：尝试写入 notes.md");
        await page.getByRole("button", { name: "发送消息" }).click();
        await expect(page.getByText("Plan 模式只读，没有写入文件。")).toBeVisible();

        const denied = page.getByTestId("tool-card").last();
        await expect(denied).toHaveAttribute("data-status", "denied");
        await expect(denied).toContainText("E_PLAN_READONLY");
        await expect(page.getByTestId("tool-permission-dialog")).toHaveCount(0);
        expect(readFileSync(notesFile, "utf8")).toBe("新版内容\n");
    } finally {
        await app.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("总图补丁审阅：分组勾选、部分应用与落盘", async () => {
    const home = createTemporaryHome();
    const server = await createChatServer((body) => {
        if (toolResultsAfterLastUser(body) === 0) {
            return {
                toolCalls: [
                    {
                        id: "call_map_patch",
                        name: "map_patch",
                        arguments: {
                            ops: [
                                {
                                    op: "add",
                                    parentId: "n_func",
                                    node: { type: "functionGroup", name: "库存管理" },
                                },
                                {
                                    op: "add",
                                    parentId: "n_func",
                                    node: { type: "functionGroup", name: "采购管理" },
                                },
                            ],
                            message: "审阅测试补丁",
                            scope: "function",
                        },
                    },
                ],
            };
        }
        return { text: "补丁已审阅。" };
    });
    writeChatConfig(home, server.baseUrl);
    const app = await launchApp(home);

    try {
        const page = await app.firstWindow();
        const workspaceRoot = await createDesignWorkspace(page, home, "patch-lab");
        const loadMap = async (): Promise<MapDocument> =>
            await page.evaluate(async (path) => {
                const api = (window as unknown as { mindcode: MindCodeApi }).mindcode;
                const result = await api.map.load({ workspacePath: path });
                if (!result.ok) {
                    throw new Error(`${result.error.code}: ${result.error.message}`);
                }
                return result.data.document;
            }, workspaceRoot);
        const input = page.getByLabel("对话输入框");
        await input.fill("请新增库存管理和采购管理两个功能分组");
        await page.getByRole("button", { name: "发送消息" }).click();

        const panel = page.getByTestId("map-patch-review");
        await expect(panel).toBeVisible();
        await expect(panel).toContainText("总图补丁 · 2 项变更");
        await expect(panel).toContainText("库存管理");
        await expect(panel).toContainText("采购管理");

        // 应用前不落盘。
        const before = await loadMap();
        expect(before.revision).toBe(0);
        expect(Object.values(before.nodes).map((node) => node.name)).not.toContain("库存管理");

        // 定位到画布：补丁预览叠加新增节点，勾选变化即时淡化，但不落盘。
        await panel.getByTestId("patch-review-locate-op-1").click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("map-patch-preview")).toBeVisible();
        const previewNodes = page.locator(".mc-map-node--patch-add");
        await expect(previewNodes).toHaveCount(2);
        await expect(previewNodes.filter({ hasText: "库存管理" })).toBeVisible();
        await expect(previewNodes.filter({ hasText: "采购管理" })).toBeVisible();

        await panel.getByTestId("patch-review-item-op-0").getByRole("checkbox").uncheck();
        await expect(previewNodes.filter({ hasText: "库存管理" })).toHaveClass(/is-patch-off/);
        await expect(panel.getByTestId("patch-review-apply")).toHaveText("应用选中 1 项");

        await panel.getByTestId("patch-review-apply").click();
        await expect(panel).toHaveCount(0);

        // 回到对话查看审阅结果；再次进入画布时补丁预览已清除。
        await page.getByTestId("tab-chat").click();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByText("补丁已审阅。")).toBeVisible();

        await expect
            .poll(async () => {
                const map = await loadMap();
                return {
                    revision: map.revision,
                    names: Object.values(map.nodes).map((node) => node.name),
                };
            })
            .toMatchObject({ revision: 1, names: expect.arrayContaining(["采购管理"]) });
        const after = await loadMap();
        const names = Object.values(after.nodes).map((node) => node.name);
        expect(names).not.toContain("库存管理");
        expect(names).toContain("采购管理");

        await page.getByTestId("tab-map").click();
        await expect(page.getByTestId("map-canvas")).toContainText("采购管理");
        await expect(page.getByTestId("map-patch-preview")).toHaveCount(0);
        await expect(page.locator(".mc-map-node--patch-add")).toHaveCount(0);

        // 仅用鼠标走完校验与 Mermaid 导出，覆盖 04 §15 第 2 条的闭环后半段。
        await page.getByRole("button", { name: "校验总图" }).click();
        await expect(page.getByTestId("map-canvas")).toContainText("校验通过");
        await page.getByTestId("map-export-open").click();
        await page.getByTestId("map-export-format-mermaid").click();
        await page.getByTestId("map-export-submit").click();
        await expect(page.getByTestId("map-export-reveal")).toBeVisible({ timeout: 30_000 });
        const mermaidPath = join(workspaceRoot, "design", "exports", "map-rev1.mmd");
        expect(existsSync(mermaidPath), `未找到 Mermaid 导出：${mermaidPath}`).toBe(true);
        expect(readFileSync(mermaidPath, "utf8")).toContain("flowchart TD");
    } finally {
        await app.close().catch(() => undefined);
        await server.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});
