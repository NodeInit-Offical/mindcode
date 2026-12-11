// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../../src/renderer/src/App";
import type { SessionDetailView, SessionMessageView } from "../../src/shared/ipc";
import {
    type FakeMindCodeApi,
    type FakeMindCodeApiOptions,
    installFakeMindCodeApi,
    makeSessionDetail,
    makeSessionSummary,
    makeWorkspaceSummary,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\test";
const MODEL = { providerId: "hedu", modelId: "deepseek-v4-flash" };

let fake: FakeMindCodeApi | null = null;

function setup(options: FakeMindCodeApiOptions = {}): FakeMindCodeApi {
    fake = installFakeMindCodeApi({ workspaces: [makeWorkspaceSummary()], ...options });
    render(<App />);
    return fake;
}

async function openChat(): Promise<HTMLElement> {
    await screen.findByRole("heading", { name: "开始一个设计工作区" });
    fireEvent.doubleClick(screen.getByRole("option", { name: /测试工作区/ }));
    return screen.findByTestId("chat-panel");
}

/** 生成交替的用户/助手消息；压缩服务端要求至少三轮用户消息。 */
function makeMessages(count: number): SessionMessageView[] {
    return Array.from({ length: count }, (_, index) => {
        const turn = Math.floor(index / 2) + 1;
        return {
            seq: index + 1,
            at: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
            role: index % 2 === 0 ? "user" : "assistant",
            text: index % 2 === 0 ? `第 ${turn} 轮用户消息` : `第 ${turn} 轮回复`,
        };
    });
}

function makeSession(
    idDigit: string,
    title: string,
    overrides: { messages?: SessionMessageView[]; updatedAt?: string } = {},
): SessionDetailView {
    const messages = overrides.messages ?? [];
    return makeSessionDetail({
        meta: makeSessionSummary({
            id: `ses_${"0".repeat(25)}${idDigit}`,
            title,
            messageCount: messages.length,
            lastSeq: messages.length > 0 ? messages[messages.length - 1].seq : 1,
            updatedAt: overrides.updatedAt ?? "2026-01-01T00:00:00.000Z",
            model: MODEL,
        }),
        messages,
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

describe("会话列表 · 重命名", () => {
    it("通过更多菜单重命名当前会话并同步侧栏与标题", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [makeSession("1", "旧标题")] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("旧标题")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "旧标题 的更多操作" }));
        const menu = await screen.findByTestId("session-context-menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /重命名会话/ }));

        const dialog = await screen.findByTestId("rename-session-dialog");
        const input = within(dialog).getByLabelText("会话标题");
        fireEvent.change(input, { target: { value: "登录流程评审" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "保存标题" }));

        await waitFor(() => expect(fake?.sessionRenameCalls).toHaveLength(1));
        expect(fake?.sessionRenameCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: `ses_${"0".repeat(25)}1`,
            title: "登录流程评审",
        });
        await waitFor(() => expect(within(panel).getByText("登录流程评审")).toBeInTheDocument());
        expect(within(screen.getByTestId("sidebar")).getByTitle("登录流程评审")).toBeInTheDocument();
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("会话已重命名");
        expect(screen.queryByTestId("rename-session-dialog")).not.toBeInTheDocument();
    });
});

describe("会话列表 · 删除", () => {
    it("删除当前会话后恢复下一个会话，并提示回收目录", async () => {
        const keep = makeSession("2", "保留会话", { updatedAt: "2026-01-02T00:00:00.000Z" });
        const remove = makeSession("1", "待删除会话", { updatedAt: "2026-01-01T00:00:00.000Z" });
        setup({ sessions: { [WORKSPACE_PATH]: [keep, remove] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("保留会话")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "保留会话 的更多操作" }));
        const menu = await screen.findByTestId("session-context-menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /删除会话/ }));

        const dialog = await screen.findByTestId("remove-session-dialog");
        expect(dialog).toHaveTextContent("sessions/.trash/");
        fireEvent.click(within(dialog).getByRole("button", { name: "移入回收目录" }));

        await waitFor(() => expect(fake?.sessionRemoveCalls).toHaveLength(1));
        expect(fake?.sessionRemoveCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: `ses_${"0".repeat(25)}2`,
        });
        await waitFor(() => expect(within(panel).getByText("待删除会话")).toBeInTheDocument());
        expect(within(screen.getByTestId("sidebar")).queryByText("保留会话")).not.toBeInTheDocument();
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("会话已移入回收目录");
        expect(screen.getByTestId("shell-notice")).toHaveTextContent(".trash");
    });
});

describe("会话列表 · 压缩上下文", () => {
    it("不足三轮时菜单项禁用，达到三轮后压缩并展示摘要卡片", async () => {
        setup({
            sessions: {
                [WORKSPACE_PATH]: [
                    makeSession("1", "长会话", { messages: makeMessages(6) }),
                    makeSession("2", "短会话", {
                        messages: makeMessages(2),
                        updatedAt: "2026-01-02T00:00:00.000Z",
                    }),
                ],
            },
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("短会话")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "短会话 的更多操作" }));
        let menu = await screen.findByTestId("session-context-menu");
        expect(within(menu).getByRole("menuitem", { name: /压缩上下文/ })).toBeDisabled();
        fireEvent.keyDown(document, { key: "Escape" });

        fireEvent.click(screen.getByRole("button", { name: "长会话 的更多操作" }));
        menu = await screen.findByTestId("session-context-menu");
        const compact = within(menu).getByRole("menuitem", { name: /压缩上下文/ });
        expect(compact).toBeEnabled();
        fireEvent.keyDown(document, { key: "Escape" });

        fireEvent.click(within(screen.getByTestId("sidebar")).getByTitle("长会话"));
        await waitFor(() => expect(within(panel).getByText("长会话")).toBeInTheDocument());
        fireEvent.click(within(panel).getByRole("button", { name: "压缩" }));

        await waitFor(() => expect(fake?.sessionCompactCalls).toHaveLength(1));
        expect(fake?.sessionCompactCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: `ses_${"0".repeat(25)}1`,
        });
        const card = await screen.findByTestId("chat-compaction");
        expect(card).toHaveTextContent("上下文已压缩");
        expect(card).toHaveTextContent("2 条较早消息已折叠为摘要");
        expect(within(card).getByText("查看摘要")).toBeInTheDocument();
        expect(card).toHaveTextContent("已确认事实");
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("上下文已压缩");
    });
});

describe("会话列表 · 导出", () => {
    it("菜单预选格式并通过保存对话框写盘", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [makeSession("1", "登录流程评审")] },
            exportPathResults: ["C:\\Users\\test\\Documents\\login.json", "C:\\Users\\test\\Documents\\login.md"],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("登录流程评审")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "登录流程评审 的更多操作" }));
        let menu = await screen.findByTestId("session-context-menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /导出为 JSON/ }));

        let dialog = await screen.findByTestId("export-session-dialog");
        expect(within(dialog).getByRole("radio", { name: /JSON（\.json）/ })).toBeChecked();
        fireEvent.click(within(dialog).getByRole("button", { name: "选择保存位置…" }));

        await waitFor(() => expect(fake?.sessionExportCalls).toHaveLength(1));
        expect(fake?.sessionExportCalls[0]).toMatchObject({
            workspacePath: WORKSPACE_PATH,
            sessionId: `ses_${"0".repeat(25)}1`,
            format: "json",
        });
        await waitFor(() => expect(screen.getByTestId("shell-notice")).toHaveTextContent("login.json"));

        fireEvent.click(screen.getByRole("button", { name: "登录流程评审 的更多操作" }));
        menu = await screen.findByTestId("session-context-menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /导出为 Markdown/ }));

        dialog = await screen.findByTestId("export-session-dialog");
        expect(within(dialog).getByRole("radio", { name: /Markdown（\.md）/ })).toBeChecked();
        fireEvent.click(within(dialog).getByRole("button", { name: "选择保存位置…" }));

        await waitFor(() => expect(fake?.sessionExportCalls).toHaveLength(2));
        expect(fake?.sessionExportCalls[1]?.format).toBe("markdown");
        await waitFor(() => expect(screen.getByTestId("shell-notice")).toHaveTextContent("login.md"));
    });

    it("取消保存对话框时不提示导出成功", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [makeSession("1", "取消导出")] },
            exportPathResults: [null],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("取消导出")).toBeInTheDocument());

        fireEvent.click(screen.getByRole("button", { name: "取消导出 的更多操作" }));
        const menu = await screen.findByTestId("session-context-menu");
        fireEvent.click(within(menu).getByRole("menuitem", { name: /导出为 Markdown/ }));
        const dialog = await screen.findByTestId("export-session-dialog");
        fireEvent.click(within(dialog).getByRole("button", { name: "选择保存位置…" }));

        await waitFor(() => expect(fake?.sessionExportCalls).toHaveLength(1));
        await waitFor(() => expect(screen.getByTestId("shell-notice")).toHaveTextContent("已取消导出"));
        expect(screen.queryByTestId("export-session-dialog")).not.toBeInTheDocument();
    });
});
