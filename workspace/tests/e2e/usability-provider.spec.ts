import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { type ElectronApplication, _electron as electron, expect, test } from "@playwright/test";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

async function getFreePort(): Promise<number> {
    return await new Promise((resolve, reject) => {
        const server = createServer();
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            if (!address || typeof address === "string") {
                reject(new Error("无法获取空闲端口"));
                return;
            }
            const port = address.port;
            server.close(() => resolve(port));
        });
    });
}

async function waitForProvider(port: number): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`http://127.0.0.1:${port}/v1/models`);
            if (response.ok) {
                return;
            }
        } catch {
            // 继续等待脚本 Provider 启动。
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("脚本 Provider 未启动");
}

test("可用性脚本 Provider：20 个节点补丁与 W-06 警告", async () => {
    test.setTimeout(120_000);
    const home = createTemporaryHome();
    const port = await getFreePort();
    const provider = spawn(process.execPath, ["scripts/usability-provider.mjs"], {
        cwd: process.cwd(),
        env: { ...process.env, MINDCODE_USABILITY_PORT: String(port) },
        stdio: "ignore",
    });
    let app: ElectronApplication | undefined;
    try {
        await waitForProvider(port);
        writeFileSync(
            join(home, "config.json"),
            JSON.stringify({
                version: 1,
                defaultProvider: "usability",
                defaultModel: "usability-scripted",
                providers: {
                    usability: {
                        type: "openai-compatible",
                        baseUrl: `http://127.0.0.1:${port}/v1`,
                        models: ["usability-scripted"],
                        apiKeyEnv: "HEDU_API_KEY",
                        enabled: true,
                    },
                },
            }),
            "utf8",
        );
        app = await electron.launch({
            args: [join(process.cwd(), "out/main/index.js")],
            env: { ...buildEnvironment(home), HEDU_API_KEY: "sk-e2e-usability" },
        });
        const page = await app.firstWindow();
        await page
            .getByTestId("welcome-page")
            .getByRole("button", { name: /^新建工作区/ })
            .click();
        await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
        await page.getByLabel("名称").fill("usability-check");
        await page.getByLabel("位置").fill(join(home, "projects"));
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "创建并进入" }).click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await page.getByTestId("tab-chat").click();

        const workspaceRoot = join(home, "projects", "usability-check");
        const countNodes = async (): Promise<number> =>
            await page.evaluate(async (path) => {
                const api = (window as unknown as { mindcode: MindCodeApi }).mindcode;
                const result = await api.map.load({ workspacePath: path });
                if (!result.ok) {
                    throw new Error(`${result.error.code}: ${result.error.message}`);
                }
                return Object.keys(result.data.document.nodes).length;
            }, workspaceRoot);
        const beforeCount = await countNodes();

        const input = page.getByLabel("对话输入框");
        await input.fill("请为订单管理生成功能结构");
        await page.getByRole("button", { name: "发送消息" }).click();

        const panel = page.getByTestId("map-patch-review");
        await expect(panel).toBeVisible();
        await expect(panel).toContainText("总图补丁 · 20 项变更");
        await expect(panel).toContainText("订单管理");
        await expect(panel).toContainText("订单处理");
        await panel.getByTestId("patch-review-apply").click();
        await expect(panel).toHaveCount(0);

        await expect.poll(async () => await countNodes()).toBe(beforeCount + 20);

        await page.getByTestId("tab-map").click();
        await expect(page.getByTestId("map-canvas")).toContainText("订单管理");
        await page.getByRole("button", { name: "校验总图" }).click();
        await expect(page.locator(".mc-mapcanvas__notice")).toContainText("校验通过 · 1 个警告");
        await expect(page.getByTestId("map-canvas")).toContainText("0 错误 · 1 警告");
        console.log(`[usability] 20 节点补丁与 W-06 警告验证通过（初始 ${beforeCount} 节点）`);
    } finally {
        await app?.close().catch(() => undefined);
        provider.kill();
        await new Promise((resolve) => setTimeout(resolve, 300));
        await removeTemporaryHome(home);
    }
});
