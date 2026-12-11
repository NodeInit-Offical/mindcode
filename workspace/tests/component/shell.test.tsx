// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "../../src/renderer/src/App";
import {
    type FakeMindCodeApi,
    installFakeMindCodeApi,
    makeWorkspaceSummary,
    removeFakeMindCodeApi,
} from "./support/fake-api";

let fake: FakeMindCodeApi | null = null;

function setup(options: Parameters<typeof installFakeMindCodeApi>[0] = {}): FakeMindCodeApi {
    fake = installFakeMindCodeApi(options);
    render(<App />);
    return fake;
}

afterEach(() => {
    cleanup();
    removeFakeMindCodeApi();
    fake = null;
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

async function waitForWelcome(): Promise<void> {
    expect(await screen.findByRole("heading", { name: "开始一个工作区" })).toBeInTheDocument();
}

describe("命令面板", () => {
    it("按关键词过滤并执行主题切换命令", async () => {
        const api = setup({ preferences: { theme: "dark" } });
        await waitForWelcome();

        fireEvent.click(screen.getByTestId("topbar-command"));
        expect(await screen.findByTestId("command-palette")).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText("搜索命令"), { target: { value: "主题" } });
        expect(screen.getByText(/切换主题/)).toBeInTheDocument();
        expect(screen.queryByText("打开设置")).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole("option", { name: /切换主题/ }));
        await waitFor(() => expect(api.preferenceCalls).toEqual([{ theme: "system" }]));
        expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
        expect(document.documentElement.dataset.theme).toBe("light");
    });

    it("没有匹配命令时展示空状态", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(screen.getByTestId("topbar-command"));
        fireEvent.change(screen.getByLabelText("搜索命令"), { target: { value: "不存在的命令" } });
        expect(screen.getByText(/没有匹配的命令/)).toBeInTheDocument();
    });

    it("命令打开新弹层时不会被关闭逻辑覆盖", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(screen.getByTestId("topbar-command"));
        fireEvent.change(screen.getByLabelText("搜索命令"), { target: { value: "设置" } });
        fireEvent.click(screen.getByRole("option", { name: /打开设置/ }));

        expect(await screen.findByTestId("settings-dialog")).toBeInTheDocument();
        expect(screen.queryByTestId("command-palette")).not.toBeInTheDocument();
    });
});

describe("原生菜单动作", () => {
    it("渲染进程消费帮助动作并可用 Esc 关闭", async () => {
        const api = setup();
        await waitForWelcome();

        act(() => api.emitMenuAction("help"));
        const dialog = await screen.findByTestId("help-dialog");
        expect(within(dialog).getByText("Ctrl/Cmd+Shift+O")).toBeInTheDocument();
        expect(within(dialog).getByText(/全图快捷键撤销\/重做与 Ctrl\/Cmd\+Shift\+R/)).toBeInTheDocument();

        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByTestId("help-dialog")).not.toBeInTheDocument();
    });
});

describe("设置弹层", () => {
    it("切换主题会写入偏好并立即应用", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.click(within(dialog).getByRole("tab", { name: "外观" }));

        fireEvent.click(within(dialog).getByRole("button", { name: "浅色" }));
        await waitFor(() => expect(api.preferenceCalls).toEqual([{ theme: "light" }]));
        expect(document.documentElement.dataset.theme).toBe("light");

        fireEvent.click(within(dialog).getByRole("button", { name: "紧凑" }));
        await waitFor(() => expect(api.preferenceCalls).toContainEqual({ density: "compact" }));
        expect(document.documentElement.dataset.density).toBe("compact");

        fireEvent.click(within(dialog).getByTestId("settings-map-view-table"));
        await waitFor(() => expect(api.preferenceCalls).toContainEqual({ mapView: "table" }));
        expect(api.preferences.mapView).toBe("table");
    });

    it("保存模型配置时保留未知字段并提交完整 Provider 补丁", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.change(within(dialog).getByLabelText("Base URL"), {
            target: { value: "https://api.changed.example/v1" },
        });
        fireEvent.change(within(dialog).getByLabelText("模型（逗号或换行分隔）"), {
            target: { value: "deepseek-v4-flash, deepseek-chat" },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "保存模型设置" }));

        await waitFor(() => expect(api.configUpdateCalls).toHaveLength(1));
        expect(api.configUpdateCalls[0]).toEqual({
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://api.changed.example/v1",
                    models: ["deepseek-v4-flash", "deepseek-chat"],
                    apiKeyEnv: "HEDU_API_KEY",
                    enabled: true,
                },
            },
        });
        expect(api.config.config.providers.hedu.baseUrl).toBe("https://api.changed.example/v1");
        expect(api.config.config.providers.hedu.modelSettings["deepseek-v4-flash"]).toBeDefined();
    });

    it("保存前校验 Base URL 与模型列表", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.change(within(dialog).getByLabelText("Base URL"), {
            target: { value: "not-a-url" },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "保存模型设置" }));
        expect(await within(dialog).findByText("Base URL 必须是 http/https 地址")).toBeInTheDocument();

        fireEvent.change(within(dialog).getByLabelText("Base URL"), {
            target: { value: "https://api.example.com/v1" },
        });
        fireEvent.change(within(dialog).getByLabelText("模型（逗号或换行分隔）"), {
            target: { value: "  " },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "保存模型设置" }));
        expect(await within(dialog).findByText("至少保留一个模型")).toBeInTheDocument();
        expect(api.configUpdateCalls).toHaveLength(0);
    });

    it("可设置与清除安全存储密钥且不回传明文", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.change(within(dialog).getByLabelText("API Key"), {
            target: { value: "sk-new-secret" },
        });
        fireEvent.click(within(dialog).getByRole("button", { name: "保存模型设置" }));

        await waitFor(() => expect(api.configUpdateCalls).toHaveLength(1));
        expect(api.configUpdateCalls[0]?.apiKey).toEqual({
            providerId: "hedu",
            action: "set",
            value: "sk-new-secret",
        });
        expect(within(dialog).queryByDisplayValue("sk-new-secret")).not.toBeInTheDocument();
        expect(api.config.config.providers.hedu.apiKeyMasked).toBe("sk-****test");

        fireEvent.click(within(dialog).getByLabelText("清除安全存储中的密钥（环境变量仍优先）"));
        fireEvent.click(within(dialog).getByRole("button", { name: "保存模型设置" }));
        await waitFor(() => expect(api.configUpdateCalls).toHaveLength(2));
        expect(api.configUpdateCalls[1]?.apiKey).toEqual({ providerId: "hedu", action: "clear" });
        expect(api.config.config.providers.hedu.apiKeySource).toBe("none");
    });

    it("保存其他分组不会覆盖模型草稿", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.change(within(dialog).getByLabelText("Base URL"), {
            target: { value: "https://api.draft.example/v1" },
        });

        fireEvent.click(within(dialog).getByRole("tab", { name: "权限" }));
        fireEvent.click(within(dialog).getByRole("radio", { name: /自动允许安全操作/ }));
        fireEvent.click(within(dialog).getByRole("button", { name: "保存权限" }));
        await waitFor(() => expect(api.configUpdateCalls).toHaveLength(1));

        fireEvent.click(within(dialog).getByRole("tab", { name: "模型" }));
        expect(within(dialog).getByLabelText("Base URL")).toHaveValue("https://api.draft.example/v1");
    });

    it("启用全部自动权限前需要二次确认", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.click(within(dialog).getByRole("tab", { name: "权限" }));
        fireEvent.click(within(dialog).getByRole("radio", { name: /全部自动/ }));
        fireEvent.click(within(dialog).getByRole("button", { name: "保存权限" }));
        expect(await within(dialog).findByText("启用「全部自动」前请先勾选确认")).toBeInTheDocument();
        expect(api.configUpdateCalls).toHaveLength(0);

        fireEvent.click(within(dialog).getByRole("checkbox", { name: /我了解「全部自动」/ }));
        fireEvent.click(within(dialog).getByRole("button", { name: "保存权限" }));
        await waitFor(() => expect(api.configUpdateCalls).toHaveLength(1));
        expect(api.configUpdateCalls[0]).toEqual({
            permissions: { mode: "yolo", allowPaths: [], allow: [], deny: [] },
        });
        expect(api.config.config.permissions.mode).toBe("yolo");
    });

    it("导出诊断包前需要确认并可打开数据目录", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.click(within(dialog).getByRole("tab", { name: "数据与日志" }));

        fireEvent.click(within(dialog).getByRole("button", { name: "在文件管理器中显示" }));
        await waitFor(() => expect(api.showItemCalls).toEqual(["C:\\Users\\test\\.mindcode"]));

        fireEvent.click(within(dialog).getByRole("button", { name: "导出诊断包…" }));
        expect(await within(dialog).findByText(/diagnostics.json/)).toBeInTheDocument();
        expect(api.diagnosticsCalls).toBe(0);

        fireEvent.click(within(dialog).getByRole("button", { name: "确认导出" }));
        await waitFor(() => expect(api.diagnosticsCalls).toBe(1));
        expect(within(dialog).queryByRole("button", { name: "确认导出" })).not.toBeInTheDocument();
    });

    it("关于页展示运行时版本与配置状态", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        fireEvent.click(within(dialog).getByRole("tab", { name: "关于" }));

        expect(within(dialog).getByText("33.4.11")).toBeInTheDocument();
        expect(within(dialog).getByText("130.0.6723.191")).toBeInTheDocument();
        expect(within(dialog).getByText("20.18.0")).toBeInTheDocument();
        expect(within(dialog).getByText("没有配置告警。")).toBeInTheDocument();
    });

    it("展示已接入模型的元数据并可测试连接", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByRole("button", { name: "打开设置" }));
        const dialog = await screen.findByTestId("settings-dialog");
        expect(within(dialog).getByText("hedu · deepseek-v4-flash")).toBeInTheDocument();
        expect(within(dialog).getByText(/1,000,000 tokens/)).toBeInTheDocument();
        expect(within(dialog).getByText(/输入 文本\/图像/)).toBeInTheDocument();
        expect(within(dialog).getByText(/密钥：安全存储（sk-\*\*\*\*test）/)).toBeInTheDocument();

        fireEvent.click(within(dialog).getByRole("button", { name: "测试连接" }));
        await waitFor(() => expect(api.providerTestCalls).toEqual([{ providerId: "hedu" }]));
        expect(await within(dialog).findByText(/连接正常/)).toBeInTheDocument();
    });
});

describe("状态栏模型状态", () => {
    it("密钥无法解密时提示不可用", async () => {
        fake = installFakeMindCodeApi();
        fake.config.config.providers.hedu.apiKeySource = "unavailable";
        fake.config.config.providers.hedu.apiKeyMasked = null;
        render(<App />);
        await waitForWelcome();

        expect(screen.getByTestId("status-bar")).toHaveTextContent("hedu · deepseek-v4-flash · 密钥不可用");
    });
});

describe("工作区入口", () => {
    it("从欢迎页三步创建空白工作区后进入总图", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        expect(await screen.findByTestId("create-workspace-dialog")).toBeInTheDocument();

        fireEvent.change(screen.getByLabelText("名称"), { target: { value: "cfuq-design" } });
        fireEvent.change(screen.getByLabelText("位置"), { target: { value: "D:\\design" } });
        fireEvent.change(screen.getByLabelText("说明（可选）"), { target: { value: "晨风面料仓库系统" } });

        fireEvent.change(screen.getByLabelText("标签"), { target: { value: "cfuq" } });
        fireEvent.click(screen.getByRole("button", { name: "添加" }));
        expect(screen.getByText("cfuq")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "下一步" }));

        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        expect(screen.getByText("空白总图（根节点 + 三固定分支）")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));

        await waitFor(() => expect(screen.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true"));
        expect(api.createCalls).toHaveLength(1);
        expect(api.createCalls[0]).toMatchObject({
            path: "D:\\design\\cfuq-design",
            name: "cfuq-design",
            description: "晨风面料仓库系统",
            tags: ["cfuq"],
            template: "blank",
        });
        expect(screen.getAllByText("功能模型").length).toBeGreaterThan(0);
        expect(screen.getAllByText("入口模型").length).toBeGreaterThan(0);
        expect(screen.getAllByText("库表模型").length).toBeGreaterThan(0);
        expect(screen.queryByTestId("create-workspace-dialog")).not.toBeInTheDocument();
    });

    it("基本信息未填完整时停留在当前步骤并提示", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        await screen.findByTestId("create-workspace-dialog");

        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        expect(screen.getByRole("alert")).toHaveTextContent("请输入工作区名称");

        fireEvent.change(screen.getByLabelText("名称"), { target: { value: "cfuq-design" } });
        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        expect(screen.getByRole("alert")).toHaveTextContent("请选择工作区位置");
    });

    it("标签支持 Enter 添加、去重与移除", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        await screen.findByTestId("create-workspace-dialog");

        const tagInput = screen.getByLabelText("标签");
        fireEvent.change(tagInput, { target: { value: "仓库" } });
        fireEvent.keyDown(tagInput, { key: "Enter" });
        expect(screen.getByText("仓库")).toBeInTheDocument();

        fireEvent.change(tagInput, { target: { value: "仓库" } });
        fireEvent.click(screen.getByRole("button", { name: "添加" }));
        expect(screen.getByRole("alert")).toHaveTextContent("标签已存在");

        fireEvent.click(screen.getByRole("button", { name: "移除标签 仓库" }));
        expect(screen.queryByText("仓库")).not.toBeInTheDocument();
    });

    it("从模板创建时写入模板标识并展示模板节点统计", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        await screen.findByTestId("create-workspace-dialog");
        fireEvent.change(screen.getByLabelText("名称"), { target: { value: "mobile-design" } });
        fireEvent.change(screen.getByLabelText("位置"), { target: { value: "D:\\design" } });
        fireEvent.click(screen.getByRole("button", { name: "下一步" }));

        fireEvent.click(screen.getByRole("radio", { name: /从模板创建/ }));
        fireEvent.change(screen.getByLabelText("总图模板"), { target: { value: "mobile-app" } });
        expect(screen.getByText(/预置首页导航/)).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        expect(screen.getByText("模板：移动应用（3 功能 · 3 入口 · 3 表）")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));

        await waitFor(() => expect(screen.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true"));
        expect(api.createCalls[0]?.template).toBe("mobile-app");
        expect(screen.getByText(/20 个节点/)).toBeInTheDocument();
    });

    it("功能模块与用户界面目录双击打开以节点为根的详情图", async () => {
        setup();
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        await screen.findByTestId("create-workspace-dialog");
        fireEvent.change(screen.getByLabelText("名称"), { target: { value: "catalog-design" } });
        fireEvent.change(screen.getByLabelText("位置"), { target: { value: "D:\\design" } });
        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        fireEvent.click(screen.getByRole("radio", { name: /从模板创建/ }));
        fireEvent.change(screen.getByLabelText("总图模板"), { target: { value: "mobile-app" } });
        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));
        await waitFor(() => expect(screen.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true"));

        // 功能模块目录：双击模块行切回总图并打开该模块详情页签。
        fireEvent.click(screen.getByTestId("tab-modules"));
        await waitFor(() => expect(screen.getByTestId("tab-modules")).toHaveAttribute("aria-selected", "true"));
        const moduleRow = await screen.findByTestId("catalog-row-n_module_order");
        expect(moduleRow).toHaveTextContent("订单模块");
        fireEvent.doubleClick(moduleRow);
        await waitFor(() => expect(screen.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true"));
        await waitFor(() =>
            expect(screen.getByTestId("map-tab-n_module_order")).toHaveAttribute("aria-selected", "true"),
        );
        expect(screen.getByTestId("map-detail-crumb")).toHaveTextContent("订单模块");

        // 用户界面目录：同样打开以界面为根的详情图。
        fireEvent.click(screen.getByTestId("tab-uis"));
        await waitFor(() => expect(screen.getByTestId("tab-uis")).toHaveAttribute("aria-selected", "true"));
        const uiRow = await screen.findByTestId("catalog-row-n_ui_profile");
        fireEvent.doubleClick(uiRow);
        await waitFor(() => expect(screen.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true"));
        await waitFor(() =>
            expect(screen.getByTestId("map-tab-n_ui_profile")).toHaveAttribute("aria-selected", "true"),
        );
        expect(screen.getByTestId("map-detail-crumb")).toHaveTextContent("我的");
    });

    it("导入需求文档后进入对话并保留待发送引用", async () => {
        const api = setup({ filePickResults: ["D:\\requirements\\draft.md"] });
        await waitForWelcome();

        fireEvent.click(within(screen.getByTestId("welcome-page")).getByRole("button", { name: /^新建工作区/ }));
        await screen.findByTestId("create-workspace-dialog");
        fireEvent.change(screen.getByLabelText("名称"), { target: { value: "import-design" } });
        fireEvent.change(screen.getByLabelText("位置"), { target: { value: "D:\\design" } });
        fireEvent.click(screen.getByRole("button", { name: "下一步" }));

        fireEvent.click(screen.getByRole("radio", { name: /导入需求文档/ }));
        fireEvent.click(screen.getByRole("button", { name: "选择文件…" }));
        await waitFor(() => expect(screen.getByLabelText("需求文档")).toHaveValue("D:\\requirements\\draft.md"));
        expect(api.filePickCalls).toHaveLength(1);

        fireEvent.click(screen.getByRole("button", { name: "下一步" }));
        expect(screen.getByText("导入需求文档：@draft.md")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "创建并进入" }));

        await waitFor(() => expect(screen.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true"));
        expect(api.createCalls[0]?.template).toBe("blank");
        const seed = screen.getByTestId("chat-seed");
        expect(seed).toHaveTextContent("plan");
        expect(seed).toHaveTextContent("@draft.md");
    });

    it("单击选中、双击最近工作区后显示三栏工作区状态", async () => {
        setup({ workspaces: [makeWorkspaceSummary()] });
        await waitForWelcome();

        const row = screen.getByRole("option", { name: /测试工作区/ });
        fireEvent.click(row);
        expect(row).toHaveAttribute("aria-selected", "true");
        expect(screen.queryByRole("tab", { name: /对话/ })).not.toBeInTheDocument();

        fireEvent.doubleClick(row);
        await waitFor(() => expect(screen.getAllByText("已加载").length).toBeGreaterThan(0));
        expect(screen.getByRole("tab", { name: /对话/ })).toHaveAttribute("aria-selected", "true");
        expect(screen.getByRole("tab", { name: /总图/ })).toBeInTheDocument();
    });

    it("从欢迎页打开随包示例并复用文档目录副本", async () => {
        const api = setup();
        await waitForWelcome();

        fireEvent.click(screen.getByTestId("open-example"));
        await waitFor(() => expect(api.prepareExampleCalls).toEqual([{ name: "cfuq-demo" }]));
        await waitFor(() => expect(screen.getAllByText("已加载").length).toBeGreaterThan(0));
        expect(screen.getByRole("tab", { name: /对话/ })).toBeInTheDocument();
        expect(screen.queryByTestId("welcome-page")).not.toBeInTheDocument();
    });

    it("打开工作区后按偏好恢复默认总图视图，切换视图写回偏好", async () => {
        const api = setup({
            workspaces: [makeWorkspaceSummary()],
            preferences: { mapView: "table" },
        });
        await waitForWelcome();

        fireEvent.doubleClick(screen.getByRole("option", { name: /测试工作区/ }));
        await waitFor(() => expect(screen.getAllByText("已加载").length).toBeGreaterThan(0));
        fireEvent.click(screen.getByRole("tab", { name: /总图/ }));

        await waitFor(() => expect(screen.getByTestId("map-view-table")).toHaveAttribute("aria-pressed", "true"));
        fireEvent.click(screen.getByTestId("map-view-function"));
        await waitFor(() => expect(api.preferenceCalls).toContainEqual({ mapView: "function" }));
        expect(screen.getByTestId("map-view-function")).toHaveAttribute("aria-pressed", "true");
    });

    it("切换工作区时侧栏保持稳定顺序", async () => {
        const workspaces = ["a", "b", "c"].map((suffix, index) =>
            makeWorkspaceSummary({
                id: `ws_${suffix}`,
                name: `工作区 ${suffix.toUpperCase()}`,
                path: `C:\\design\\${suffix}`,
                pathHint: `design/${suffix}`,
                lastOpenedAt: `2026-01-0${3 - index}T00:00:00.000Z`,
            }),
        );
        setup({ workspaces });
        await waitForWelcome();

        const sidebar = screen.getByTestId("sidebar");
        const order = () =>
            within(sidebar)
                .getAllByTestId("sidebar-workspace")
                .map((item) => item.getAttribute("data-workspace-id"));
        expect(order()).toEqual(["ws_a", "ws_b", "ws_c"]);

        fireEvent.doubleClick(screen.getByRole("option", { name: /工作区 B/ }));
        await waitFor(() => expect(order()).toEqual(["ws_a", "ws_b", "ws_c"]));

        fireEvent.click(within(sidebar).getByTitle("C:\\design\\c"));
        await waitFor(() => expect(order()).toEqual(["ws_a", "ws_b", "ws_c"]));
    });

    it("搜索、排序与查看全部共享最近工作区数据", async () => {
        const workspaces = Array.from({ length: 8 }, (_, index) =>
            makeWorkspaceSummary({
                id: `ws_test${index}`,
                name: index === 0 ? "alpha-design" : `workspace-${index}`,
                path: `C:\\design\\workspace-${index}`,
                pathHint: `design/workspace-${index}`,
            }),
        );
        setup({ workspaces });
        await waitForWelcome();

        expect(screen.getAllByTestId("welcome-workspace")).toHaveLength(6);
        fireEvent.click(screen.getByRole("button", { name: "查看全部 8 个" }));
        expect(screen.getAllByTestId("welcome-workspace")).toHaveLength(8);

        fireEvent.change(screen.getByLabelText("搜索工作区"), { target: { value: "alpha" } });
        expect(screen.getAllByTestId("welcome-workspace")).toHaveLength(1);
        const welcome = screen.getByTestId("welcome-page");
        expect(within(welcome).getByText("alpha-design")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
        expect(screen.getAllByTestId("welcome-workspace")).toHaveLength(8);
        fireEvent.change(screen.getByLabelText("排序方式"), { target: { value: "created" } });
        expect(screen.getAllByTestId("welcome-workspace")).toHaveLength(8);
    });

    it("工作区下拉提供两种删除方式，删除后不再出现在最近列表", async () => {
        const api = setup({
            workspaces: [
                makeWorkspaceSummary({ id: "ws_a", name: "工作区 A", path: "C:\\design\\a" }),
                makeWorkspaceSummary({ id: "ws_b", name: "工作区 B", path: "C:\\design\\b" }),
            ],
        });
        await waitForWelcome();

        fireEvent.click(screen.getByTestId("workspace-switcher"));
        fireEvent.click(screen.getByRole("menuitem", { name: "删除工作区 工作区 A" }));
        const dialog = await screen.findByTestId("remove-dialog");
        expect(within(dialog).getByRole("button", { name: "删除项目" })).toBeInTheDocument();
        expect(within(dialog).getByRole("button", { name: "同时删除磁盘文件" })).toBeInTheDocument();

        fireEvent.click(within(dialog).getByRole("button", { name: "删除项目" }));
        await waitFor(() => expect(api.workspaceRemoveCalls).toEqual([{ id: "ws_a", moveToTrash: false }]));
        await waitFor(() => expect(screen.queryByRole("option", { name: /工作区 A/ })).not.toBeInTheDocument());
        expect(screen.queryByTestId("remove-dialog")).not.toBeInTheDocument();

        fireEvent.click(screen.getByTestId("workspace-switcher"));
        fireEvent.click(screen.getByRole("menuitem", { name: "删除工作区 工作区 B" }));
        fireEvent.click(await screen.findByRole("button", { name: "同时删除磁盘文件" }));
        await waitFor(() =>
            expect(api.workspaceRemoveCalls).toEqual([
                { id: "ws_a", moveToTrash: false },
                { id: "ws_b", moveToTrash: true },
            ]),
        );
        await waitFor(() => expect(screen.queryByRole("option", { name: /工作区 B/ })).not.toBeInTheDocument());
        expect(screen.queryAllByTestId("welcome-workspace")).toHaveLength(0);
    });

    it("右键菜单可重命名显示名并删除工作区", async () => {
        const api = setup({ workspaces: [makeWorkspaceSummary()] });
        await waitForWelcome();

        fireEvent.contextMenu(screen.getByRole("option", { name: /测试工作区/ }));
        expect(await screen.findByTestId("workspace-context-menu")).toBeInTheDocument();
        expect(screen.getByRole("menuitem", { name: "在文件管理器中显示" })).toBeInTheDocument();

        fireEvent.click(screen.getByRole("menuitem", { name: /重命名显示名/ }));
        const renameDialog = await screen.findByTestId("rename-workspace-dialog");
        expect(renameDialog).toBeInTheDocument();
        fireEvent.change(screen.getByLabelText("显示名"), { target: { value: "新的显示名" } });
        fireEvent.click(screen.getByRole("button", { name: "保存名称" }));

        await waitFor(() =>
            expect(within(screen.getByTestId("welcome-page")).getByText("新的显示名")).toBeInTheDocument(),
        );
        expect(api.workspaces[0]?.name).toBe("新的显示名");

        fireEvent.contextMenu(screen.getByRole("option", { name: /新的显示名/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: /删除工作区/ }));
        expect(await screen.findByTestId("remove-dialog")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "同时删除磁盘文件" }));

        await waitFor(() => expect(screen.queryAllByTestId("welcome-workspace")).toHaveLength(0));
        expect(api.workspaceRemoveCalls).toEqual([{ id: "ws_test0001", moveToTrash: true }]);
        expect(api.workspaces).toHaveLength(0);
        expect(within(screen.getByTestId("welcome-page")).getByText(/还没有工作区/)).toBeInTheDocument();
    });

    it("右键菜单可请求在文件管理器中显示", async () => {
        const api = setup({ workspaces: [makeWorkspaceSummary()] });
        await waitForWelcome();

        fireEvent.contextMenu(screen.getByRole("option", { name: /测试工作区/ }));
        fireEvent.click(await screen.findByRole("menuitem", { name: "在文件管理器中显示" }));
        await waitFor(() => expect(api.showItemCalls).toEqual(["C:\\design\\test"]));
    });
});

describe("启动失败", () => {
    it("preload 缺失时给出重新加载入口", async () => {
        removeFakeMindCodeApi();
        render(<App />);

        expect(await screen.findByText("主进程连接不可用")).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "重新加载" })).toBeInTheDocument();
    });
});
