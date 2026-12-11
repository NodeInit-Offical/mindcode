// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MapPatchReview as MapPatchReviewData } from "../../src/design/patch-review";
import App from "../../src/renderer/src/App";
import { resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import type { ChatEvent, SessionDetailView, SessionToolView, ToolPermissionView } from "../../src/shared/ipc";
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
const TURN_ID = "11111111-1111-4111-8111-111111111111";

let fake: FakeMindCodeApi | null = null;

function setup(options: Parameters<typeof installFakeMindCodeApi>[0] = {}): FakeMindCodeApi {
    fake = installFakeMindCodeApi({ workspaces: [makeWorkspaceSummary()], ...options });
    render(<App />);
    return fake;
}

async function openChat(): Promise<HTMLElement> {
    await screen.findByRole("heading", { name: "开始一个设计工作区" });
    fireEvent.doubleClick(screen.getByRole("option", { name: /测试工作区/ }));
    return screen.findByTestId("chat-panel");
}

async function emit(event: ChatEvent): Promise<void> {
    if (!fake) {
        throw new Error("fake API 未初始化");
    }
    await act(async () => {
        fake?.emitChatEvent(event);
        await new Promise((resolve) => setTimeout(resolve, 40));
    });
}

function makeSession(overrides: Partial<SessionDetailView> = {}): SessionDetailView {
    return makeSessionDetail({
        meta: makeSessionSummary({
            id: `ses_${"0".repeat(25)}9`,
            title: "工具验收",
            lastSeq: 1,
            model: MODEL,
        }),
        ...overrides,
    });
}

function permissionRequest(overrides: Partial<ToolPermissionView> = {}): ToolPermissionView {
    return {
        id: "perm-1",
        turnId: TURN_ID,
        sessionId: `ses_${"0".repeat(25)}9`,
        toolCallId: "call-write",
        tool: "fs_write",
        risk: "write",
        summary: "写入 README.md（+2 -1）",
        scopeKey: "fs_write:README.md",
        diff: "--- a/README.md\n+++ b/README.md\n@@ -1,2 +1,3 @@\n-old line\n+new line\n+second line\n context",
        expiresAt: "2026-12-03T00:05:00.000Z",
        ...overrides,
    };
}

function makePatchReview(): MapPatchReviewData {
    return {
        revision: 7,
        nextRevision: 8,
        counts: { add: 3, update: 0, move: 0, remove: 0, link: 0, unlink: 0, total: 3 },
        summary: "3 项变更",
        items: [
            {
                id: "op-0",
                opIndex: 0,
                group: "functions",
                kind: "add",
                title: "功能结构 订单管理",
                detail: "父级 功能模型",
                nodeIds: ["n_func"],
                linkIds: [],
                primaryNodeId: "n_func",
                dependsOn: [],
                children: ["op-1"],
                depth: 0,
                warning: false,
                warningMessages: [],
            },
            {
                id: "op-1",
                opIndex: 1,
                group: "functions",
                kind: "add",
                title: "功能模块 订单查询",
                detail: "父级 订单管理",
                nodeIds: ["n_func"],
                linkIds: [],
                primaryNodeId: "n_func",
                dependsOn: ["op-0"],
                children: [],
                depth: 1,
                warning: true,
                warningMessages: ["界面「订单列表」未被入口引用"],
            },
            {
                id: "op-2",
                opIndex: 2,
                group: "databases",
                kind: "add",
                title: "数据表 t_order",
                detail: "8 个字段",
                nodeIds: ["n_db"],
                linkIds: [],
                primaryNodeId: "n_db",
                dependsOn: [],
                children: [],
                depth: 0,
                warning: false,
                warningMessages: [],
            },
        ],
        groups: [
            { id: "functions", label: "功能模型", itemIds: ["op-0", "op-1"] },
            { id: "databases", label: "库表模型", itemIds: ["op-2"] },
        ],
        warnings: [
            {
                rule: "W-06",
                severity: "warning",
                message: "界面「订单列表」与同级节点名称近似",
                path: "nodes.n_func",
                itemIds: ["op-1"],
            },
        ],
        preview: {
            addedNodes: [],
            updatedNodes: [],
            removedNodes: [],
            addedLinks: [],
            updatedLinks: [],
            removedLinks: [],
        },
    };
}

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
    fake = null;
    vi.restoreAllMocks();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

describe("工具权限确认", () => {
    it("展示完整 diff 并在允许后提交 allow_once", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest(),
        });

        const dialog = await screen.findByTestId("tool-permission-dialog");
        expect(within(dialog).getByRole("heading", { name: "确认文件修改" })).toBeInTheDocument();
        expect(within(dialog).getByText("fs_write")).toBeInTheDocument();
        expect(within(dialog).getByText("写入")).toBeInTheDocument();
        expect(within(dialog).getByText("fs_write:README.md")).toBeInTheDocument();
        expect(within(dialog).getByText("写入 README.md（+2 -1）")).toBeInTheDocument();

        const diff = within(dialog).getByTestId("permission-diff");
        expect(diff).toHaveTextContent("-old line");
        expect(diff).toHaveTextContent("+new line");
        expect(diff).toHaveTextContent("+second line");
        expect(diff).toHaveTextContent("@@ -1,2 +1,3 @@");

        fireEvent.click(within(dialog).getByRole("button", { name: "允许写入" }));
        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({ requestId: "perm-1", decision: "allow_once" });
        await waitFor(() => expect(screen.queryByTestId("tool-permission-dialog")).not.toBeInTheDocument());
    });

    it("本会话授权提交 allow_session，危险命令展示原文与工作目录", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest({
                id: "perm-danger",
                tool: "shell_run",
                risk: "danger",
                danger: true,
                summary: "执行 npm test",
                scopeKey: "shell_run:.:npm test",
                diff: undefined,
                command: "npm test -- --runInBand",
                cwd: ".",
            }),
        });

        const dialog = await screen.findByTestId("tool-permission-dialog");
        expect(within(dialog).getByRole("heading", { name: "确认危险操作" })).toBeInTheDocument();
        expect(within(dialog).getByText("危险操作")).toBeInTheDocument();
        expect(within(dialog).getByText("npm test -- --runInBand")).toBeInTheDocument();
        expect(within(dialog).getByText("工作目录：.")).toBeInTheDocument();

        fireEvent.click(within(dialog).getByRole("button", { name: "本会话允许同类操作" }));
        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({ requestId: "perm-danger", decision: "allow_session" });
    });

    it("Esc 按拒绝处理并关闭弹窗", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest(),
        });
        await screen.findByTestId("tool-permission-dialog");

        fireEvent.keyDown(window, { key: "Escape" });
        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({
            requestId: "perm-1",
            decision: "deny",
            reason: "用户按 Esc 拒绝了操作",
        });
        await waitFor(() => expect(screen.queryByTestId("tool-permission-dialog")).not.toBeInTheDocument());
    });

    it("关闭按钮按拒绝处理并说明原因", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest(),
        });
        const dialog = await screen.findByTestId("tool-permission-dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));

        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({
            requestId: "perm-1",
            decision: "deny",
            reason: "用户关闭了确认窗口",
        });
    });
});

describe("总图补丁审阅", () => {
    it("分组展示、依赖联动并只回传选中操作索引", async () => {
        setup();
        await screen.findByRole("heading", { name: "开始一个设计工作区" });
        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest({
                id: "perm-patch",
                tool: "map_patch",
                risk: "write",
                summary: "应用总图补丁 rev 7 → 8",
                scopeKey: "map_patch:C:\\design\\test",
                patchReview: makePatchReview(),
            }),
        });

        const panel = await screen.findByTestId("map-patch-review");
        expect(within(panel).getByText("总图补丁 · 3 项变更")).toBeInTheDocument();
        expect(within(panel).getByText("功能模型")).toBeInTheDocument();
        expect(within(panel).getByText("库表模型")).toBeInTheDocument();
        expect(within(panel).getByText("W-06")).toBeInTheDocument();
        const apply = within(panel).getByTestId("patch-review-apply");
        expect(apply).toHaveTextContent("应用全部变更（3 项）");

        fireEvent.click(within(panel).getByLabelText("功能结构 订单管理"));
        await waitFor(() => expect(apply).toHaveTextContent("应用选中 1 项"));
        expect(within(panel).getByText("已选 1/3 项")).toBeInTheDocument();
        expect(within(panel).getByLabelText("功能模块 订单查询")).not.toBeChecked();

        fireEvent.click(apply);
        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({
            requestId: "perm-patch",
            decision: "allow_once",
            selectedOpIndexes: [2],
        });
        await waitFor(() => expect(screen.queryByTestId("map-patch-review")).not.toBeInTheDocument());
    });

    it("支持反选、全选与带原因的拒绝", async () => {
        setup();
        await screen.findByRole("heading", { name: "开始一个设计工作区" });
        await emit({
            type: "permission-request",
            turnId: TURN_ID,
            sessionId: `ses_${"0".repeat(25)}9`,
            request: permissionRequest({
                id: "perm-patch",
                tool: "map_generate",
                risk: "write",
                summary: "生成总图草案",
                scopeKey: "map_generate:C:\\design\\test",
                patchReview: makePatchReview(),
            }),
        });

        const panel = await screen.findByTestId("map-patch-review");
        const apply = within(panel).getByTestId("patch-review-apply");
        fireEvent.click(within(panel).getByTestId("patch-review-invert"));
        await waitFor(() => expect(apply).toBeDisabled());
        expect(within(panel).getByText("已选 0/3 项")).toBeInTheDocument();

        fireEvent.click(within(panel).getByRole("button", { name: "全选" }));
        await waitFor(() => expect(apply).not.toBeDisabled());
        expect(apply).toHaveTextContent("应用全部变更（3 项）");

        fireEvent.change(within(panel).getByTestId("patch-review-reason"), {
            target: { value: "先只保留功能结构" },
        });
        fireEvent.click(within(panel).getByTestId("patch-review-reject"));
        await waitFor(() => expect(fake?.chatPermissionCalls).toHaveLength(1));
        expect(fake?.chatPermissionCalls[0]).toEqual({
            requestId: "perm-patch",
            decision: "deny",
            reason: "先只保留功能结构",
        });
    });
});

describe("工具卡片状态", () => {
    const toolCalls = [
        { id: "call-denied", name: "fs_write", input: { path: "README.md" } },
        { id: "call-cancelled", name: "shell_run", input: { command: "npm test" } },
        { id: "call-failed", name: "fs_read", input: { path: "missing.md" } },
    ];

    const tools: SessionToolView[] = [
        {
            id: "call-denied",
            name: "fs_write",
            input: { path: "README.md" },
            ok: false,
            denied: true,
            code: "E_PERMISSION",
            summary: "用户拒绝了写入",
            content: "权限拒绝：用户拒绝覆盖 README.md",
            callSeq: 3,
            resultSeq: 4,
        },
        {
            id: "call-cancelled",
            name: "shell_run",
            input: { command: "npm test" },
            ok: false,
            cancelled: true,
            code: "E_CANCELLED",
            summary: "命令已取消",
            callSeq: 5,
            resultSeq: 6,
        },
        {
            id: "call-failed",
            name: "fs_read",
            input: { path: "missing.md" },
            ok: false,
            code: "E_TOOL_NOT_FOUND",
            summary: "文件不存在",
            content: "ENOENT: missing.md",
            truncated: true,
            artifact: "artifacts/tool-call-failed.txt",
            callSeq: 7,
            resultSeq: 8,
        },
    ];

    function toolSession(): SessionDetailView {
        return makeSession({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}9`,
                title: "工具验收",
                lastSeq: 8,
                messageCount: 2,
                model: MODEL,
            }),
            messages: [
                { seq: 1, at: "2026-12-03T00:00:00.000Z", role: "user", text: "处理文件" },
                {
                    seq: 2,
                    at: "2026-12-03T00:00:01.000Z",
                    role: "assistant",
                    text: "我先尝试处理。",
                    toolCalls,
                },
            ],
            tools,
        });
    }

    it("区分已拒绝、已取消与失败，并展示错误码和结果详情", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [toolSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        const cards = within(panel).getAllByTestId("tool-card");
        expect(cards.map((card) => card.getAttribute("data-status"))).toEqual(["denied", "cancelled", "failure"]);

        const [denied, cancelled, failed] = cards;
        expect(denied).toHaveTextContent("已拒绝");
        expect(denied).toHaveTextContent("E_PERMISSION");
        expect(cancelled).toHaveTextContent("已取消");
        expect(cancelled).toHaveTextContent("E_CANCELLED");
        expect(failed).toHaveTextContent("失败");
        expect(failed).toHaveTextContent("E_TOOL_NOT_FOUND");

        fireEvent.click(within(denied as HTMLElement).getByRole("button", { name: /fs_write/ }));
        expect(within(denied as HTMLElement).getByText("权限拒绝：用户拒绝覆盖 README.md")).toBeInTheDocument();
        expect(within(denied as HTMLElement).getByTestId("tool-next-step")).toHaveTextContent("请重新发起操作");

        fireEvent.click(within(cancelled as HTMLElement).getByRole("button", { name: /shell_run/ }));
        expect(within(cancelled as HTMLElement).getByTestId("tool-next-step")).toHaveTextContent("请重新发送");

        fireEvent.click(within(failed as HTMLElement).getByRole("button", { name: /fs_read/ }));
        expect(within(failed as HTMLElement).getByText("ENOENT: missing.md")).toBeInTheDocument();
        expect(within(failed as HTMLElement).getByText("artifacts/tool-call-failed.txt")).toBeInTheDocument();
        expect(within(failed as HTMLElement).getByText("结果已截断，完整内容请查看 artifact。")).toBeInTheDocument();
        expect(within(failed as HTMLElement).getByTestId("tool-next-step")).toHaveTextContent("再次发送让模型重试");
    });

    it("tool-call 事件先显示等待执行，tool-result 事件更新为成功", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "读取文件" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        const sessionId = `ses_${"0".repeat(25)}9`;
        const callAt = "2026-12-03T00:00:02.000Z";
        await emit({
            type: "tool-call",
            turnId: request.turnId,
            sessionId,
            tool: {
                id: "call-live",
                name: "fs_read",
                input: { path: "README.md" },
                callSeq: 3,
                callAt,
            },
        });
        expect(within(panel).getByTestId("tool-card")).toHaveAttribute("data-status", "waiting");
        expect(within(panel).getByText("等待执行")).toBeInTheDocument();

        await emit({
            type: "tool-result",
            turnId: request.turnId,
            sessionId,
            tool: {
                id: "call-live",
                name: "fs_read",
                input: { path: "README.md" },
                ok: true,
                summary: "读取 README.md（1 行）",
                content: "hello agent",
                callSeq: 3,
                resultSeq: 4,
                callAt,
                resultAt: "2026-12-03T00:00:02.320Z",
            },
        });
        const card = within(panel).getByTestId("tool-card");
        expect(card).toHaveAttribute("data-status", "success");
        expect(within(card).getByText("读取 README.md（1 行）")).toBeInTheDocument();
        expect(within(card).getByText("320 ms")).toBeInTheDocument();
    });

    it("总图工具调用联动选中节点，工具卡片可跳转总图", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        fireEvent.change(screen.getByLabelText("对话输入框"), { target: { value: "读取功能模型" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        const request = fake?.chatSendCalls[0];
        if (!request) {
            throw new Error("缺少发送请求");
        }

        await emit({
            type: "tool-call",
            turnId: request.turnId,
            sessionId: `ses_${"0".repeat(25)}9`,
            tool: {
                id: "call-map-read",
                name: "map_read",
                input: { view: "node", id: "n_func" },
                callSeq: 3,
                callAt: "2026-12-03T00:00:02.000Z",
            },
        });

        const card = within(panel).getByTestId("tool-card");
        fireEvent.click(within(card).getByRole("button", { name: /map_read/ }));
        fireEvent.click(within(card).getByTestId("tool-map-focus"));

        expect(await screen.findByTestId("map-canvas")).toBeInTheDocument();
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_func"));
    });
});

describe("状态栏 · 模式与撤销重做", () => {
    it("切换 Plan/Build 调用 session.setMode 并立即更新状态栏", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        const statusBar = screen.getByTestId("status-bar");
        const toggle = within(statusBar).getByTestId("mode-toggle");
        expect(toggle).toHaveTextContent("Build · 可写");

        fireEvent.click(toggle);
        await waitFor(() => expect(fake?.sessionSetModeCalls).toHaveLength(1));
        expect(fake?.sessionSetModeCalls[0]).toEqual({
            workspacePath: WORKSPACE_PATH,
            sessionId: `ses_${"0".repeat(25)}9`,
            mode: "plan",
        });
        await waitFor(() => expect(within(statusBar).getByTestId("mode-toggle")).toHaveTextContent("Plan · 只读"));
        expect(screen.getByTestId("chat-mode-toggle")).toHaveTextContent("Plan · 只读");
    });

    it("撤销/重做按钮调用历史接口并回显标签", async () => {
        const historyState = {
            canUndo: true,
            canRedo: true,
            undoLabel: "写入 README.md",
            redoLabel: "撤销 README.md",
            entries: [
                {
                    id: "hist-1",
                    kind: "file" as const,
                    label: "写入 README.md",
                    path: "README.md",
                    at: "2026-12-03T00:00:00.000Z",
                },
            ],
            redoEntries: [
                {
                    id: "hist-2",
                    kind: "file" as const,
                    label: "撤销 README.md",
                    path: "README.md",
                    at: "2026-12-03T00:00:01.000Z",
                },
            ],
        };
        setup({
            sessions: { [WORKSPACE_PATH]: [makeSession()] },
            historyState,
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());
        await waitFor(() => expect(fake?.historyStateCalls.length).toBeGreaterThan(0));

        const statusBar = screen.getByTestId("status-bar");
        const undo = within(statusBar).getByTestId("undo-change");
        const redo = within(statusBar).getByTestId("redo-change");
        expect(undo).toBeEnabled();
        expect(redo).toBeEnabled();
        expect(undo).toHaveAttribute("title", "写入 README.md");

        fireEvent.click(undo);
        await waitFor(() => expect(fake?.historyUndoCalls).toHaveLength(1));
        expect(fake?.historyUndoCalls[0]).toEqual({ workspacePath: WORKSPACE_PATH });
        expect(await screen.findByText("已撤销")).toBeInTheDocument();

        fireEvent.click(redo);
        await waitFor(() => expect(fake?.historyRedoCalls).toHaveLength(1));
        expect(fake?.historyRedoCalls[0]).toEqual({ workspacePath: WORKSPACE_PATH });
        expect(await screen.findByText("已重做")).toBeInTheDocument();
    });
});

describe("终态事件 · 助手消息逐条合并", () => {
    it("按 assistantMessages 逐条插入，并用相同 seq 覆盖而不是重复", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession()] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("工具验收")).toBeInTheDocument());

        const sessionId = `ses_${"0".repeat(25)}9`;
        const first = {
            seq: 4,
            at: "2026-12-03T00:00:03.000Z",
            role: "assistant" as const,
            text: "第一步：读取文件。",
        };
        const second = {
            seq: 6,
            at: "2026-12-03T00:00:05.000Z",
            role: "assistant" as const,
            text: "第二步：写入完成。",
        };
        await emit({
            type: "done",
            turnId: TURN_ID,
            sessionId,
            finishReason: "stop",
            assistantMessages: [first, second],
            tools: [],
            usage: { inputTokens: 100, outputTokens: 20 },
            meta: {
                ...makeSessionSummary({
                    id: sessionId,
                    title: "工具验收",
                    lastSeq: 6,
                    messageCount: 2,
                    model: MODEL,
                }),
            },
        });

        await waitFor(() => expect(within(panel).getByText("第一步：读取文件。")).toBeInTheDocument());
        expect(within(panel).getByText("第二步：写入完成。")).toBeInTheDocument();
        let messages = within(panel).getAllByTestId("chat-message-assistant");
        expect(messages).toHaveLength(2);
        expect(messages[0]).toHaveTextContent("第一步：读取文件。");
        expect(messages[1]).toHaveTextContent("第二步：写入完成。");

        await emit({
            type: "done",
            turnId: TURN_ID,
            sessionId,
            finishReason: "stop",
            assistantMessages: [{ ...second, text: "第二步：写入完成（已更新）。" }],
            tools: [],
            usage: null,
            meta: {
                ...makeSessionSummary({
                    id: sessionId,
                    title: "工具验收",
                    lastSeq: 6,
                    messageCount: 2,
                    model: MODEL,
                }),
            },
        });

        await waitFor(() => expect(within(panel).getByText("第二步：写入完成（已更新）。")).toBeInTheDocument());
        messages = within(panel).getAllByTestId("chat-message-assistant");
        expect(messages).toHaveLength(2);
        expect(within(panel).queryByText("第二步：写入完成。")).not.toBeInTheDocument();
    });
});
