// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App from "../../src/renderer/src/App";
import { resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import type { WorkspaceFileEntryView, WorkspaceNodeEntryView } from "../../src/shared/ipc";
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

const BRIEF_FILE: WorkspaceFileEntryView = {
    kind: "file",
    path: "docs/brief.md",
    name: "brief.md",
    size: 2_048,
    modifiedAt: "2026-02-01T10:00:00.000Z",
};

const DOCS_DIRECTORY: WorkspaceFileEntryView = {
    kind: "directory",
    path: "docs",
    name: "docs",
    size: null,
    modifiedAt: "2026-02-01T09:00:00.000Z",
};

const LOGIN_NODE: WorkspaceNodeEntryView = {
    id: "n_login",
    name: "登录流程",
    type: "functionModule",
    code: "F-01",
    path: "test / 功能模型 / 登录流程",
    description: "登录与令牌续期",
};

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

function newSession(title: string, idDigit = "1"): ReturnType<typeof makeSessionDetail> {
    return makeSessionDetail({
        meta: makeSessionSummary({
            id: `ses_${"0".repeat(25)}${idDigit}`,
            title,
            lastSeq: 1,
            model: MODEL,
        }),
    });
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

describe("对话输入区 · @ 文件引用", () => {
    it("输入 @ 搜索工作区文件，插入 chip 后可删除并随消息发送", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("引用测试")] },
            fileSearchResults: [BRIEF_FILE, DOCS_DIRECTORY],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("引用测试")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "请参考 @bri" } });

        const picker = await screen.findByRole("listbox", { name: "引用工作区文件" });
        await waitFor(() => expect(fake?.searchFilesCalls.at(-1)?.query).toBe("bri"));
        const option = await within(picker).findByRole("option", { name: /brief\.md/ });
        expect(option).toHaveTextContent("docs/brief.md");
        fireEvent.click(option);

        await waitFor(() => expect(composer).toHaveValue("请参考 "));
        expect(screen.getByTestId("chat-references")).toHaveTextContent("brief.md");

        // 删除 chip 后可以重新通过 @ 按钮加回。
        fireEvent.click(screen.getByRole("button", { name: "移除引用 brief.md" }));
        expect(screen.queryByTestId("chat-references")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "引用工作区文件" }));
        const reopened = await screen.findByRole("listbox", { name: "引用工作区文件" });
        const directory = await within(reopened).findByRole("option", { name: /^docs/ });
        expect(directory).toHaveTextContent("目录");
        fireEvent.click(await within(reopened).findByRole("option", { name: /brief\.md/ }));

        await waitFor(() => expect(screen.getByTestId("chat-references")).toHaveTextContent("brief.md"));
        fireEvent.change(composer, { target: { value: "请参考 帮我梳理登录流程" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        expect(fake?.chatSendCalls[0]).toMatchObject({
            text: "请参考 帮我梳理登录流程",
            references: [{ kind: "file", id: "docs/brief.md" }],
        });
        // 发送成功后草稿清空，引用 chip 仍展示在已发送的用户消息上。
        await waitFor(() => expect(composer).toHaveValue(""));
        expect(screen.getByTestId("chat-message-user")).toHaveTextContent("brief.md");
    });

    it("弹层搜索框输入关键词后过滤文件并插入引用", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("文件弹层搜索")] },
            fileSearchResults: [BRIEF_FILE, DOCS_DIRECTORY],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("文件弹层搜索")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "参考 @" } });

        const search = await screen.findByRole("textbox", { name: "搜索工作区文件" });
        await waitFor(() => expect(search).toHaveFocus());
        fireEvent.change(search, { target: { value: "bri" } });

        await waitFor(() => expect(composer).toHaveValue("参考 @bri"));
        await waitFor(() => expect(fake?.searchFilesCalls.at(-1)?.query).toBe("bri"));
        const picker = screen.getByRole("listbox", { name: "引用工作区文件" });
        const option = await within(picker).findByRole("option", { name: /brief\.md/ });

        fireEvent.click(option);
        await waitFor(() => expect(composer).toHaveValue("参考 "));
        expect(screen.getByTestId("chat-references")).toHaveTextContent("brief.md");
        await waitFor(() => expect(composer).toHaveFocus());
    });
});

describe("对话输入区 · # 节点引用", () => {
    it("输入 # 搜索总图节点并按节点 id 发送", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("节点引用")] },
            nodeSearchResults: [LOGIN_NODE],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("节点引用")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "扩展 #登录" } });

        const picker = await screen.findByRole("listbox", { name: "引用总图节点" });
        await waitFor(() => expect(fake?.searchNodesCalls.at(-1)?.query).toBe("登录"));
        const option = await within(picker).findByRole("option", { name: /登录流程/ });
        expect(option).toHaveTextContent("F-01");
        fireEvent.click(option);

        await waitFor(() => expect(composer).toHaveValue("扩展 "));
        const chip = screen.getByTestId("chat-reference-chip");
        expect(chip).toHaveTextContent("登录流程");
        expect(chip).toHaveTextContent("功能模块");
        expect(chip).toHaveAttribute("title", expect.stringContaining("test / 功能模型 / 登录流程"));

        fireEvent.change(composer, { target: { value: "扩展 登录流程" } });
        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));

        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        expect(fake?.chatSendCalls[0]?.references).toEqual([{ kind: "node", id: "n_login" }]);
    });

    it("弹层内搜索框自动聚焦，输入后同步草稿并按 Enter 插入", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("弹层搜索")] },
            nodeSearchResults: [LOGIN_NODE],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("弹层搜索")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "扩展 #" } });

        const search = await screen.findByRole("textbox", { name: "搜索总图节点" });
        await waitFor(() => expect(search).toHaveFocus());
        fireEvent.change(search, { target: { value: "登录" } });

        await waitFor(() => expect(composer).toHaveValue("扩展 #登录"));
        await waitFor(() => expect(fake?.searchNodesCalls.at(-1)?.query).toBe("登录"));
        const picker = screen.getByRole("listbox", { name: "引用总图节点" });
        await within(picker).findByRole("option", { name: /登录流程/ });

        fireEvent.keyDown(search, { key: "Enter" });
        await waitFor(() => expect(composer).toHaveValue("扩展 "));
        expect(screen.getByTestId("chat-references")).toHaveTextContent("登录流程");
        await waitFor(() => expect(composer).toHaveFocus());
    });

    it("按 Esc 关闭弹层并把焦点交回输入框", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("弹层关闭")] },
            nodeSearchResults: [LOGIN_NODE],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("弹层关闭")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框") as HTMLTextAreaElement;
        fireEvent.change(composer, { target: { value: "#登录" } });

        const search = await screen.findByRole("textbox", { name: "搜索总图节点" });
        await waitFor(() => expect(search).toHaveFocus());
        fireEvent.change(search, { target: { value: "订单" } });
        await waitFor(() => expect(composer).toHaveValue("#订单"));

        fireEvent.keyDown(search, { key: "Escape" });
        await waitFor(() => expect(screen.queryByRole("listbox", { name: "引用总图节点" })).not.toBeInTheDocument());
        await waitFor(() => expect(composer).toHaveFocus());
        expect(composer).toHaveValue("#订单");
        expect(composer.selectionStart).toBe(composer.value.length);
    });

    it("点击已发送消息中的节点 chip 跳转总图并选中节点", async () => {
        const session = newSession("节点跳转");
        session.messages = [
            {
                seq: 1,
                at: "2026-02-01T10:00:00.000Z",
                role: "user",
                text: "扩展 功能模型",
                references: [{ kind: "node", id: "n_func", label: "功能模型", nodeType: "functionModel" }],
            },
        ];
        setup({ sessions: { [WORKSPACE_PATH]: [session] } });
        await openChat();
        await waitFor(() => expect(screen.getByTestId("chat-message-user")).toBeInTheDocument());

        fireEvent.click(screen.getByTestId("chat-reference-open"));
        expect(await screen.findByTestId("map-canvas")).toBeInTheDocument();
        await waitFor(() => expect(window.__mindcodeMapCanvas?.snapshot().selectedId).toBe("n_func"));
    });
});

describe("对话输入区 · 键盘与粘贴", () => {
    it("输入法组合期间的 Enter 不发送，组合结束后 Enter 正常发送", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [newSession("输入法测试")] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("输入法测试")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "中文输入" } });

        fireEvent.compositionStart(composer);
        fireEvent.keyDown(composer, { key: "Enter" });
        fireEvent.keyDown(composer, { key: "Enter", keyCode: 229 });
        expect(fake?.chatSendCalls).toHaveLength(0);

        fireEvent.compositionEnd(composer);
        fireEvent.keyDown(composer, { key: "Enter", shiftKey: true });
        expect(fake?.chatSendCalls).toHaveLength(0);

        fireEvent.keyDown(composer, { key: "Enter" });
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        expect(fake?.chatSendCalls[0]?.text).toBe("中文输入");
    });

    it("粘贴超过 8000 字时给出提示，仍可点「仍然发送」", async () => {
        setup({ sessions: { [WORKSPACE_PATH]: [newSession("长文本测试")] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("长文本测试")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        const longText = "长".repeat(8_001);
        fireEvent.change(composer, { target: { value: longText } });
        fireEvent.paste(composer, { clipboardData: { getData: () => longText } });

        const notice = await screen.findByText(/内容较长/);
        expect(notice).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "仍然发送" }));

        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(1));
        expect(fake?.chatSendCalls[0]?.text).toHaveLength(8_001);
    });
});

describe("对话输入区 · 拖入与失败恢复", () => {
    it("拖入图片作为附件、拖入总图节点作为 # 引用", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("拖入测试")] },
            describeFileResults: [
                {
                    kind: "file",
                    path: "assets/logo.png",
                    name: "logo.png",
                    size: 4_096,
                    modifiedAt: "2026-02-01T08:00:00.000Z",
                },
            ],
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("拖入测试")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        const image = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "logo.png", { type: "image/png" });
        Object.defineProperty(image, "path", { value: `${WORKSPACE_PATH}\\assets\\logo.png` });

        fireEvent.drop(composer, {
            dataTransfer: { files: [image], getData: () => "", types: ["Files"] },
        });

        await waitFor(() => expect(screen.getByTestId("chat-references")).toHaveTextContent("logo.png"));
        expect(screen.getByTestId("chat-reference-chip")).toHaveClass("mc-ref-chip--image");
        expect(fake?.describeFilesCalls.at(-1)?.paths).toEqual([`${WORKSPACE_PATH}\\assets\\logo.png`]);

        fireEvent.drop(composer, {
            dataTransfer: {
                files: [],
                getData: (type: string) =>
                    type === "application/x-mindcode-node"
                        ? JSON.stringify({ id: LOGIN_NODE.id, name: LOGIN_NODE.name, path: LOGIN_NODE.path })
                        : "",
                types: ["application/x-mindcode-node"],
            },
        });

        await waitFor(() => expect(screen.getAllByTestId("chat-reference-chip")).toHaveLength(2));
        expect(screen.getByTestId("chat-references")).toHaveTextContent("登录流程");
    });

    it("发送失败时保留草稿与引用，重试时再次发送同一引用", async () => {
        setup({
            sessions: { [WORKSPACE_PATH]: [newSession("失败恢复")] },
            fileSearchResults: [BRIEF_FILE],
            chatSendFailures: 1,
        });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("失败恢复")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.click(screen.getByRole("button", { name: "引用工作区文件" }));
        const picker = await screen.findByRole("listbox", { name: "引用工作区文件" });
        fireEvent.click(await within(picker).findByRole("option", { name: /brief\.md/ }));
        await waitFor(() => expect(screen.getByTestId("chat-references")).toHaveTextContent("brief.md"));
        fireEvent.change(composer, { target: { value: "读取需求后再试" } });

        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        const error = await screen.findByTestId("chat-error");
        expect(error).toHaveTextContent("E_CHAT_FAILED");
        expect(composer).toHaveValue("读取需求后再试");
        expect(screen.getByTestId("chat-references")).toHaveTextContent("brief.md");

        fireEvent.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(fake?.chatSendCalls).toHaveLength(2));
        expect(fake?.chatSendCalls[1]).toMatchObject({
            text: "读取需求后再试",
            references: [{ kind: "file", id: "docs/brief.md" }],
        });
        await waitFor(() => expect(composer).toHaveValue(""));
    });
});

describe("对话输入区 · 草稿", () => {
    it("按会话保存草稿，切换会话后恢复各自内容", async () => {
        const newest = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}2`,
                title: "登录流程评审",
                updatedAt: "2026-02-02T00:00:00.000Z",
                model: MODEL,
            }),
        });
        const older = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}1`,
                title: "旧会话",
                updatedAt: "2026-01-01T00:00:00.000Z",
                model: MODEL,
            }),
        });
        setup({ sessions: { [WORKSPACE_PATH]: [older, newest] } });
        const panel = await openChat();
        await waitFor(() => expect(within(panel).getByText("登录流程评审")).toBeInTheDocument());

        const composer = screen.getByLabelText("对话输入框");
        fireEvent.change(composer, { target: { value: "草稿 A" } });

        fireEvent.click(within(screen.getByTestId("sidebar")).getByTitle("旧会话"));
        await waitFor(() => expect(screen.getByTestId("chat-panel")).toHaveTextContent("旧会话"));
        await waitFor(() => expect(composer).toHaveValue(""));

        fireEvent.change(composer, { target: { value: "草稿 B" } });
        fireEvent.click(within(screen.getByTestId("sidebar")).getByTitle("登录流程评审"));
        await waitFor(() => expect(screen.getByTestId("chat-panel")).toHaveTextContent("登录流程评审"));
        await waitFor(() => expect(composer).toHaveValue("草稿 A"));

        fireEvent.click(within(screen.getByTestId("sidebar")).getByTitle("旧会话"));
        await waitFor(() => expect(composer).toHaveValue("草稿 B"));
    });
});
