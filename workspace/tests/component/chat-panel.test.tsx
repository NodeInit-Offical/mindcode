// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../../src/renderer/src/App";
import type { ChatEvent, ConfigSnapshot } from "../../src/shared/ipc";
import {
    type FakeMindCodeApi,
    installFakeMindCodeApi,
    makeSessionDetail,
    makeSessionSummary,
    makeWorkspaceSummary,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\test";
const MODEL = { providerId: "hedu", modelId: "deepseek-v4-flash" };

let fake: FakeMindCodeApi | null = null;

function setup(options: Parameters<typeof installFakeMindCodeApi>[0] = {}): FakeMindCodeApi {
    fake = installFakeMindCodeApi({ workspaces: [makeWorkspaceSummary()], ...options });
    render(<App />);
    return fake;
}

async function openChat(): Promise<HTMLElement> {
    await screen.findByRole("heading", { name: "开始一个工作区" });
    fireEvent.doubleClick(screen.getByRole("option", { name: /测试工作区/ }));
    return screen.findByTestId("chat-panel");
}

async function emit(event: ChatEvent): Promise<void> {
    if (!fake) {
        throw new Error("fake API 未初始化");
    }
    await act(async () => {
        fake?.emitChatEvent(event);
        // 等待 requestAnimationFrame / setTimeout 合并刷新。
        await new Promise((resolve) => setTimeout(resolve, 40));
    });
}

afterEach(() => {
    cleanup();
    removeFakeMindCodeApi();
    fake = null;
    vi.restoreAllMocks();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

describe("对话工作台 · 会话恢复", () => {
    it("打开工作区恢复最近会话并渲染 Markdown、代码高亮与工具卡片", async () => {
        const newest = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}2`,
                title: "登录流程评审",
                updatedAt: "2026-02-02T00:00:00.000Z",
                messageCount: 2,
                lastSeq: 4,
                model: MODEL,
            }),
            messages: [
                {
                    seq: 1,
                    at: "2026-02-01T10:00:00.000Z",
                    role: "user",
                    text: "帮我评审登录流程",
                },
                {
                    seq: 2,
                    at: "2026-02-01T10:00:01.000Z",
                    role: "assistant",
                    text: "## 评审结论\n\n- 使用 **PKCE**\n\n```ts\nconst ok = true;\n```",
                    toolCalls: [{ id: "call-1", name: "design.map.read", input: { nodeId: "n1" } }],
                },
            ],
            tools: [
                {
                    id: "call-1",
                    name: "design.map.read",
                    input: { nodeId: "n1" },
                    ok: true,
                    summary: "读取 3 个节点",
                    callSeq: 3,
                    resultSeq: 4,
                    callAt: "2026-02-01T10:00:01.500Z",
                    resultAt: "2026-02-01T10:00:02.700Z",
                },
            ],
            usage: {
                requests: 1,
                inputTokens: 1_200,
                outputTokens: 340,
                cachedInputTokens: 0,
                costUsd: 0.0012,
            },
        });
        const older = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}1`,
                title: "旧会话",
                updatedAt: "2026-01-01T00:00:00.000Z",
            }),
        });
        setup({
            sessions: {
                [WORKSPACE_PATH]: [older, newest],
            },
        });

        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("登录流程评审")).toBeInTheDocument());

        expect(fake?.sessionGetCalls).toHaveLength(1);
        expect(fake?.sessionGetCalls[0]?.sessionId).toBe(newest.meta.id);
        expect(fake?.sessionCreateCalls).toHaveLength(0);
        expect(within(screen.getByTestId("sidebar")).getByText("旧会话")).toBeInTheDocument();

        expect(within(panel).getByRole("heading", { level: 2, name: "评审结论" })).toBeInTheDocument();
        expect(within(panel).getByText("PKCE").tagName).toBe("STRONG");
        const highlighted = panel.querySelector(".mc-code .hljs");
        expect(highlighted).toBeInTheDocument();
        expect(highlighted?.textContent).toContain("const ok = true;");
        expect(within(panel).getByText("ts")).toBeInTheDocument();

        const tool = within(panel).getByTestId("tool-card");
        expect(tool).toHaveAttribute("data-status", "success");
        expect(within(tool).getByText("读取 3 个节点")).toBeInTheDocument();
        fireEvent.click(within(tool).getByRole("button", { name: /design\.map\.read/ }));
        expect(within(tool).getByText(/nodeId/)).toBeInTheDocument();
        expect(within(tool).getByText("1.2 s")).toBeInTheDocument();

        expect(panel.querySelector(".mc-chat__usage")?.textContent).toBe("1 次 · 1.2k in · 340 out · $0.0012");
    });

    it("没有会话时自动创建并写入当前模型", async () => {
        setup();
        const panel = await openChat();

        await waitFor(() => expect(fake?.sessionCreateCalls).toHaveLength(1));
        expect(fake?.sessionCreateCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            model: MODEL,
        });
        await waitFor(() => expect(within(panel).getByText("新会话")).toBeInTheDocument());
        expect(screen.getByLabelText("对话输入框")).toBeEnabled();
    });
});

describe("对话工作台 · 发送与流式合并", () => {
    it("发送消息后按帧合并文本，完成后写入 Markdown 消息与工具卡片", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}3`,
                title: "新会话",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });

        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("新会话")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "帮我设计登录流程" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        expect(request).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: session.meta.id,
            text: "帮我设计登录流程",
            model: MODEL,
        });
        if (!request) {
            throw new Error("缺少发送请求");
        }

        for (const text of ["登录流程", "已经", "梳理", "完成。"]) {
            await emit({
                type: "text-delta",
                turnId: request.turnId,
                sessionId: session.meta.id,
                text,
            });
        }

        expect(screen.getByTestId("chat-message-user")).toHaveTextContent("帮我设计登录流程");
        const streaming = screen.getAllByTestId("chat-message-assistant");
        expect(streaming).toHaveLength(1);
        expect(streaming[0]).toHaveTextContent("登录流程已经梳理完成。");
        expect(screen.getByRole("button", { name: "停止生成" })).toBeInTheDocument();

        const callAt = "2026-02-01T10:00:03.000Z";
        await emit({
            type: "tool-call",
            turnId: request.turnId,
            sessionId: session.meta.id,
            tool: {
                id: "call-2",
                name: "design.map.update",
                input: { nodeId: "n2" },
                callSeq: 4,
                callAt,
            },
        });
        const waiting = screen.getByTestId("tool-card");
        expect(waiting).toHaveAttribute("data-status", "waiting");
        expect(within(waiting).getByText("等待执行")).toBeInTheDocument();

        const assistant = {
            seq: 6,
            at: "2026-02-01T10:00:04.000Z",
            role: "assistant" as const,
            text: "登录流程已经梳理完成。\n\n**下一步**：生成入口清单。",
            toolCalls: [{ id: "call-2", name: "design.map.update", input: { nodeId: "n2" } }],
        };
        const usage = {
            inputTokens: 2_000,
            outputTokens: 600,
            cachedInputTokens: 0,
            costUsd: 0.0016,
        };
        await emit({
            type: "done",
            turnId: request.turnId,
            sessionId: session.meta.id,
            finishReason: "stop",
            assistant,
            tools: [
                {
                    id: "call-2",
                    name: "design.map.update",
                    input: { nodeId: "n2" },
                    ok: true,
                    summary: "已更新 1 个节点",
                    callSeq: 4,
                    resultSeq: 5,
                    callAt,
                    resultAt: "2026-02-01T10:00:03.200Z",
                },
            ],
            usage,
            meta: {
                ...session.meta,
                title: "帮我设计登录流程",
                updatedAt: "2026-02-01T10:00:04.000Z",
                messageCount: 2,
                lastSeq: 6,
                model: MODEL,
            },
        });

        await waitFor(() => expect(screen.getByText("下一步")).toBeInTheDocument());
        expect(screen.getByText("下一步").tagName).toBe("STRONG");
        expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument();
        expect(screen.getAllByTestId("chat-message-assistant")).toHaveLength(1);
        expect(screen.getByTestId("tool-card")).toHaveAttribute("data-status", "success");
        expect(screen.getByTestId("tool-card")).toHaveTextContent("已更新 1 个节点");
        expect(screen.getByLabelText("对话输入框")).toHaveValue("");
    });

    it("同一帧内多个流式增量只合并一次渲染", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}8`,
                title: "帧合并测试",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("帧合并测试")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "一次发很多增量" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        const frames: FrameRequestCallback[] = [];
        const originalRaf = window.requestAnimationFrame;
        const originalCancel = window.cancelAnimationFrame;
        window.requestAnimationFrame = (callback) => {
            frames.push(callback);
            return frames.length;
        };
        window.cancelAnimationFrame = () => undefined;
        try {
            await act(async () => {
                for (let index = 0; index < 60; index += 1) {
                    fake?.emitChatEvent({
                        type: "text-delta",
                        turnId: request.turnId,
                        sessionId: session.meta.id,
                        text: `片段${index}`,
                    });
                }
            });
            expect(frames).toHaveLength(1);

            await act(async () => {
                frames[0]?.(16);
            });
            const expected = Array.from({ length: 60 }, (_, index) => `片段${index}`).join("");
            expect(screen.getAllByTestId("chat-message-assistant")).toHaveLength(1);
            expect(screen.getByTestId("chat-message-assistant")).toHaveTextContent(expected);
        } finally {
            window.requestAnimationFrame = originalRaf;
            window.cancelAnimationFrame = originalCancel;
        }
    });

    it("停止生成时保留已生成内容并调用 chat.stop", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}4`,
                title: "停止测试",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });

        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("停止测试")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "写一段长回复" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        await emit({
            type: "text-delta",
            turnId: request.turnId,
            sessionId: session.meta.id,
            text: "已经生成的内容",
        });
        expect(screen.getByText("已经生成的内容")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "停止生成" }));
        await waitFor(() => expect(fake?.chatStopCalls).toHaveLength(1));
        expect(fake?.chatStopCalls[0]?.turnId).toBe(request.turnId);
        expect(screen.getAllByText("正在停止…").length).toBeGreaterThan(0);

        const assistant = {
            seq: 4,
            at: "2026-02-01T10:00:05.000Z",
            role: "assistant" as const,
            text: "已经生成的内容",
            partial: true,
        };
        await emit({
            type: "stopped",
            turnId: request.turnId,
            sessionId: session.meta.id,
            assistant,
            tools: [],
            usage: null,
            meta: {
                ...session.meta,
                updatedAt: "2026-02-01T10:00:05.000Z",
                messageCount: 2,
                lastSeq: 4,
                model: MODEL,
            },
        });

        await waitFor(() => expect(screen.getByText("已停止 · 保留已生成内容")).toBeInTheDocument());
        expect(screen.getAllByTestId("chat-message-assistant")).toHaveLength(1);
        expect(screen.getByText("已经生成的内容")).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: "停止生成" })).not.toBeInTheDocument();
    });

    it("生成失败展示错误条并可关闭", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}5`,
                title: "错误测试",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("错误测试")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "触发错误" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        await emit({
            type: "error",
            turnId: request.turnId,
            sessionId: session.meta.id,
            code: "E_AUTH",
            message: "密钥无效，请重新配置。",
            retryable: true,
            tools: [],
            usage: null,
            meta: {
                ...session.meta,
                updatedAt: "2026-02-01T10:00:06.000Z",
                messageCount: 1,
                lastSeq: 2,
                model: MODEL,
            },
        });

        const error = await screen.findByTestId("chat-error");
        expect(error).toHaveTextContent("E_AUTH");
        expect(error).toHaveTextContent("密钥无效，请重新配置。");
        expect(error).toHaveTextContent("这是可重试错误");
        expect(within(error).getByRole("button", { name: "关闭错误提示" })).toBeInTheDocument();
        fireEvent.click(within(error).getByRole("button", { name: "打开设置检查模型配置" }));
        expect(await screen.findByTestId("settings-dialog")).toBeInTheDocument();
        expect(screen.queryByTestId("chat-error")).not.toBeInTheDocument();
    });

    it("上下文超限错误可直接压缩上下文", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}7`,
                title: "上下文错误测试",
                messageCount: 6,
                lastSeq: 6,
                model: MODEL,
            }),
            messages: [1, 2, 3].flatMap((turn) => [
                {
                    seq: turn * 2 - 1,
                    at: `2026-02-01T10:00:0${turn}.000Z`,
                    role: "user" as const,
                    text: `第 ${turn} 轮需求`,
                },
                {
                    seq: turn * 2,
                    at: `2026-02-01T10:00:1${turn}.000Z`,
                    role: "assistant" as const,
                    text: `第 ${turn} 轮回复`,
                },
            ]),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("上下文错误测试")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "继续生成" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        await emit({
            type: "error",
            turnId: request.turnId,
            sessionId: session.meta.id,
            code: "E_CONTEXT",
            message: "上下文超出模型窗口，请缩短对话或减少工具结果。",
            retryable: false,
            tools: [],
            usage: null,
            meta: { ...session.meta, lastSeq: 7, messageCount: 7 },
        });

        const error = await screen.findByTestId("chat-error");
        fireEvent.click(within(error).getByRole("button", { name: "压缩上下文后重试" }));
        await waitFor(() => expect(fake?.sessionCompactCalls).toHaveLength(1));
        expect(fake?.sessionCompactCalls[0]?.sessionId).toBe(session.meta.id);
    });

    it("自动压缩事件追加压缩卡片并提示，强制裁剪显示警告", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}6`,
                title: "自动压缩测试",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("自动压缩测试")).toBeInTheDocument());

        await emit({
            type: "context",
            turnId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
            sessionId: session.meta.id,
            action: "compacted",
            usage: { contextWindow: 128_000, budgetTokens: 102_400, estimatedTokens: 80_000, ratio: 0.78 },
            warnings: [],
            compaction: {
                seq: 10,
                at: "2026-02-01T10:00:05.000Z",
                fromSeq: 5,
                summary: "## 关键决策\n- 采用 PKCE\n\n## 总图 revision\n- 3",
                compactedMessages: 4,
            },
        });

        const card = await screen.findByTestId("chat-compaction");
        expect(card).toHaveTextContent("4 条较早消息已折叠为摘要");
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("上下文已自动压缩");

        await emit({
            type: "context",
            turnId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
            sessionId: session.meta.id,
            action: "trimmed",
            usage: { contextWindow: 128_000, budgetTokens: 102_400, estimatedTokens: 95_000, ratio: 0.93 },
            warnings: ["上下文使用率已达 90%，已强制裁剪；建议压缩上下文或切换更大上下文模型。"],
        });
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("上下文接近上限");
    });

    it("未配置模型时提示先到设置配置，并禁用发送", async () => {
        const config: ConfigSnapshot = {
            config: {
                version: 1,
                defaultProvider: "",
                defaultModel: "",
                providers: {},
                permissions: { mode: "ask", allowPaths: [], allow: [], deny: [] },
                context: { compactAt: 0.75, toolResultMaxChars: 4000 },
                ui: { theme: "system", density: "comfortable", zoom: 1 },
                updates: { enabled: false, channel: "stable" },
                telemetry: false,
            },
            models: { entries: [], aliases: {}, pricingUpdatedAt: "2025-10-01" },
            status: "loaded",
            readOnly: false,
            warnings: [],
        };
        setup({
            config,
            sessions: { [WORKSPACE_PATH]: [makeSessionDetail()] },
        });
        const panel = await openChat();

        expect((await within(panel).findAllByText("请先在设置中配置模型，再开始对话。")).length).toBeGreaterThan(0);
        expect(within(panel).getByRole("button", { name: "发送消息" })).toBeDisabled();
    });

    it("快捷键：Ctrl/Cmd+L 聚焦输入、Alt+↑/↓ 浏览发送历史", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}9`,
                title: "快捷键测试",
                lastSeq: 1,
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("快捷键测试")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        composer.blur();
        fireEvent.keyDown(window, { key: "l", ctrlKey: true });
        expect(composer).toHaveFocus();

        fireEvent.change(composer, { target: { value: "第一条消息" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        await waitFor(() => expect(composer).toHaveValue(""));

        fireEvent.change(composer, { target: { value: "尚未发送的草稿" } });
        fireEvent.keyDown(composer, { key: "ArrowUp", altKey: true });
        expect(composer).toHaveValue("第一条消息");
        fireEvent.keyDown(composer, { key: "ArrowDown", altKey: true });
        expect(composer).toHaveValue("尚未发送的草稿");
    });

    it("快捷键：Ctrl/Cmd+Shift+O 展开最近工具卡片", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}A`,
                title: "工具卡快捷键",
                lastSeq: 3,
                model: MODEL,
            }),
            messages: [
                {
                    seq: 2,
                    at: "2026-02-01T10:00:00.000Z",
                    role: "assistant",
                    text: "读取完成。",
                    toolCalls: [{ id: "call-read", name: "fs_read", input: { path: "a.md" } }],
                },
            ],
            tools: [
                {
                    id: "call-read",
                    name: "fs_read",
                    input: { path: "a.md" },
                    ok: true,
                    summary: "已读取 a.md",
                    callSeq: 2,
                    resultSeq: 3,
                },
            ],
        });
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具卡快捷键")).toBeInTheDocument());

        const card = screen.getByTestId("tool-card");
        const head = card.querySelector(".mc-tool__head");
        expect(head).toHaveAttribute("aria-expanded", "false");

        fireEvent.keyDown(window, { key: "O", ctrlKey: true, shiftKey: true });
        expect(head).toHaveAttribute("aria-expanded", "true");
    });
});

describe("对话工作台 · 重新生成", () => {
    function regenerateSession() {
        return makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}B`,
                title: "重新生成测试",
                messageCount: 2,
                lastSeq: 2,
                model: MODEL,
            }),
            messages: [
                {
                    seq: 1,
                    at: "2026-02-01T10:00:00.000Z",
                    role: "user",
                    text: "解释登录流程",
                },
                {
                    seq: 2,
                    at: "2026-02-01T10:00:01.000Z",
                    role: "assistant",
                    text: "旧回复内容",
                },
            ],
        });
    }

    it("按钮触发重新生成：流式期间隐藏旧回复，完成后按 replacesSeq 合并", async () => {
        const session = regenerateSession();
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("重新生成测试")).toBeInTheDocument());
        expect(within(panel).getByText("旧回复内容")).toBeInTheDocument();

        fireEvent.click(within(panel).getByTestId("chat-regenerate"));
        await waitFor(() => expect(fake?.chatRegenerateCalls).toHaveLength(1));
        const request = fake?.chatRegenerateCalls[0];
        expect(request).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: session.meta.id,
            model: MODEL,
        });
        if (!request) {
            throw new Error("缺少重新生成请求");
        }
        expect(fake?.chatSendCalls).toHaveLength(0);
        // 新流开始前先隐藏旧回复，避免同时展示两条回复。
        expect(within(panel).queryByText("旧回复内容")).not.toBeInTheDocument();

        await emit({
            type: "text-delta",
            turnId: request.turnId,
            sessionId: session.meta.id,
            text: "新回复内容",
        });
        expect(within(panel).queryByText("旧回复内容")).not.toBeInTheDocument();
        expect(within(panel).getByText("新回复内容")).toBeInTheDocument();

        await emit({
            type: "done",
            turnId: request.turnId,
            sessionId: session.meta.id,
            finishReason: "stop",
            assistantMessages: [
                {
                    seq: 4,
                    at: "2026-02-01T10:00:02.000Z",
                    role: "assistant",
                    text: "新回复内容",
                    replacesSeq: 2,
                },
            ],
            tools: [],
            usage: null,
            meta: {
                ...session.meta,
                updatedAt: "2026-02-01T10:00:02.000Z",
                messageCount: 2,
                lastSeq: 4,
            },
        });

        await waitFor(() => expect(within(panel).getByText("新回复内容")).toBeInTheDocument());
        expect(within(panel).queryByText("旧回复内容")).not.toBeInTheDocument();
        expect(within(panel).getAllByTestId("chat-message-assistant")).toHaveLength(1);
        expect(within(panel).getByTestId("chat-regenerate")).toBeInTheDocument();
    });

    it("Ctrl/Cmd+Shift+R 触发；失败后恢复旧回复展示", async () => {
        const session = regenerateSession();
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("重新生成测试")).toBeInTheDocument());

        fireEvent.keyDown(window, { key: "r", ctrlKey: true, shiftKey: true });
        await waitFor(() => expect(fake?.chatRegenerateCalls).toHaveLength(1));
        const request = fake?.chatRegenerateCalls[0];
        if (!request) {
            throw new Error("缺少重新生成请求");
        }
        expect(within(panel).queryByText("旧回复内容")).not.toBeInTheDocument();

        await emit({
            type: "error",
            turnId: request.turnId,
            sessionId: session.meta.id,
            code: "E_CHAT_FAILED",
            message: "模型请求失败，请重试。",
            retryable: true,
            tools: [],
            usage: null,
            meta: session.meta,
        });

        await waitFor(() => expect(within(panel).getByText("旧回复内容")).toBeInTheDocument());
        expect(within(panel).getAllByTestId("chat-message-assistant")).toHaveLength(1);
        expect(within(panel).getByTestId("chat-error")).toHaveTextContent("E_CHAT_FAILED");
    });
});
