// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "../../src/renderer/src/App";
import type { ConfigSnapshot } from "../../src/shared/ipc";
import {
    buildFakeModelCatalog,
    installFakeMindCodeApi,
    makeSessionDetail,
    makeSessionSummary,
    makeWorkspaceSummary,
    removeFakeMindCodeApi,
} from "./support/fake-api";

afterEach(() => {
    cleanup();
    removeFakeMindCodeApi();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

function snapshotWithTwoModels(): ConfigSnapshot {
    const config: ConfigSnapshot["config"] = {
        version: 1,
        defaultProvider: "hedu",
        defaultModel: "deepseek-v4-flash",
        providers: {
            hedu: {
                type: "openai-compatible",
                baseUrl: "https://token.example.com/v1",
                models: ["deepseek-v4-flash", "deepseek-v4-pro"],
                modelSettings: {
                    "deepseek-v4-flash": {
                        contextWindow: 1_000_000,
                        modalities: { input: ["text"], output: ["text"] },
                    },
                },
                apiKeyEnv: "HEDU_API_KEY",
                enabled: true,
                apiKeyMasked: "sk-****test",
                apiKeySource: "keychain",
            },
        },
        permissions: { mode: "ask", allowPaths: [], allow: [], deny: [] },
        context: { compactAt: 0.75, toolResultMaxChars: 4000 },
        ui: { theme: "system", density: "comfortable", zoom: 1 },
        updates: { enabled: false, channel: "stable" },
        telemetry: false,
    };
    return { config, models: buildFakeModelCatalog(config), status: "loaded", readOnly: false, warnings: [] };
}

describe("顶部模型选择器", () => {
    it("切换会话模型但不清空历史、不写配置", async () => {
        const fake = installFakeMindCodeApi({ config: snapshotWithTwoModels() });
        render(<App />);

        const statusBar = await screen.findByTestId("status-bar");
        expect(within(statusBar).getByText(/hedu · deepseek-v4-flash/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("model-switcher"));
        const menu = screen.getByRole("menu", { name: "模型选择" });
        expect(within(menu).getByText(/1M 上下文/)).toBeInTheDocument();
        expect(within(menu).getByText(/32k 上下文（保守）/)).toBeInTheDocument();
        expect(within(menu).getAllByText(/价格未知/).length).toBeGreaterThan(0);

        fireEvent.click(within(menu).getByRole("menuitemradio", { name: /deepseek-v4-pro/ }));

        expect(within(screen.getByTestId("status-bar")).getByText(/hedu · deepseek-v4-pro/)).toBeInTheDocument();
        expect(screen.getByTestId("shell-notice")).toHaveTextContent("历史消息不会重放");
        expect(fake.configUpdateCalls).toHaveLength(0);
    });

    it("工作区内的模型切换写入 session.model 并同步会话列表", async () => {
        const session = makeSessionDetail({
            meta: makeSessionSummary({
                id: `ses_${"0".repeat(25)}7`,
                title: "模型持久化",
            }),
        });
        const fake = installFakeMindCodeApi({
            config: snapshotWithTwoModels(),
            workspaces: [makeWorkspaceSummary()],
            sessions: { "C:\\design\\test": [session] },
        });
        render(<App />);

        await screen.findByRole("heading", { name: "开始一个设计工作区" });
        fireEvent.doubleClick(screen.getByRole("option", { name: /测试工作区/ }));
        const panel = await screen.findByTestId("chat-panel");
        await waitFor(() => expect(within(panel).getByText("模型持久化")).toBeInTheDocument());

        fireEvent.click(screen.getByTestId("model-switcher"));
        fireEvent.click(
            within(screen.getByRole("menu", { name: "模型选择" })).getByRole("menuitemradio", {
                name: /deepseek-v4-pro/,
            }),
        );

        await waitFor(() => expect(fake.sessionSetModelCalls).toHaveLength(1));
        expect(fake.sessionSetModelCalls[0]).toMatchObject({
            workspacePath: "C:\\design\\test",
            sessionId: session.meta.id,
            model: { providerId: "hedu", modelId: "deepseek-v4-pro" },
        });
        expect(within(screen.getByTestId("status-bar")).getByText(/hedu · deepseek-v4-pro/)).toBeInTheDocument();
        expect(fake.configUpdateCalls).toHaveLength(0);
    });
});
