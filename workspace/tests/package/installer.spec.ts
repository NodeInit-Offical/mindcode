import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { type Browser, type Page, chromium, expect, test } from "@playwright/test";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, removeTemporaryHome } from "../e2e/support/environment";

interface PackageReport {
    variant: "signed" | "unsigned";
    app: { version: string; appId: string };
    artifact: { name: string; path: string };
    signing: { checks: Array<{ label: string; status: string; ok: boolean }>; ok: boolean };
    asar: { ok: boolean; forbidden: string[]; devPackages: string[] };
    fuses: { ok: boolean };
    update: { enabled: boolean; ok: boolean };
    ok: boolean;
}

const workspace = process.cwd();
const distDir = join(workspace, "dist");
const reportPath = join(distDir, "package-report.json");
const shortcutName = "MindCode";
const startMenuShortcut = join(
    process.env.APPDATA ?? "",
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    `${shortcutName}.lnk`,
);

function readPackageReport(): PackageReport {
    if (!existsSync(reportPath)) {
        throw new Error("缺少 dist/package-report.json，请先运行 npm run dist:win:unsigned");
    }
    return JSON.parse(readFileSync(reportPath, "utf8")) as PackageReport;
}

async function waitFor(predicate: () => boolean, timeoutMs: number, message: string): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate()) {
            return;
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    throw new Error(message);
}

async function removeTempRoot(path: string): Promise<void> {
    const absolute = resolve(path);
    if (!absolute.startsWith(`${resolve(tmpdir())}${sep}`) || !basename(absolute).startsWith("mindcode-package-")) {
        throw new Error(`拒绝清理非 package 临时目录：${absolute}`);
    }
    // 卸载器或安全软件可能短暂持有文件句柄；重试后仍失败只告警，避免掩盖真实用例结果。
    for (let attempt = 0; attempt < 30; attempt += 1) {
        try {
            rmSync(absolute, { recursive: true, force: true });
            return;
        } catch (error) {
            if (attempt === 29) {
                console.warn(`[package] 临时目录清理失败，请手动删除：${absolute}`, error);
                return;
            }
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 500));
        }
    }
}

function hashFile(filePath: string): string {
    return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

async function getFreePort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolvePromise, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolvePromise());
    });
    const address = server.address();
    await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
    if (address == null || typeof address === "string") {
        throw new Error("无法分配本地调试端口");
    }
    return address.port;
}

async function waitForCdp(port: number, child: ChildProcess, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (child.exitCode != null) {
            throw new Error(`应用在远程调试就绪前退出，退出码 ${child.exitCode}`);
        }
        try {
            const response = await fetch(`http://127.0.0.1:${port}/json/version`);
            if (response.ok) {
                return;
            }
        } catch {
            // 应用尚未开始监听，继续轮询。
        }
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
    throw new Error(`等待应用远程调试端口超时：${port}`);
}

async function waitForExit(child: ChildProcess, timeoutMs: number): Promise<void> {
    if (child.exitCode != null) {
        return;
    }
    await new Promise<void>((resolvePromise, reject) => {
        const timer = setTimeout(() => {
            child.off("exit", onExit);
            reject(new Error("等待应用退出超时"));
        }, timeoutMs);
        const onExit = () => {
            clearTimeout(timer);
            resolvePromise();
        };
        child.once("exit", onExit);
    });
}

async function stopApp(child: ChildProcess): Promise<void> {
    if (child.pid == null) {
        return;
    }
    try {
        await waitForExit(child, 30_000);
        return;
    } catch {
        spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
        await waitForExit(child, 10_000).catch(() => undefined);
    }
}

interface PackagedSession {
    browser: Browser;
    page: Page;
    process: ChildProcess;
}

/** 打包后的应用关闭了 Node inspector，只能通过 Chromium CDP 连接。 */
async function launchPackaged(executablePath: string, home: string): Promise<PackagedSession> {
    const port = await getFreePort();
    const appProcess = spawn(executablePath, [`--remote-debugging-port=${port}`], {
        env: buildEnvironment(home),
        stdio: "ignore",
        windowsHide: true,
    });
    try {
        await waitForCdp(port, appProcess, 60_000);
        const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
        const context = browser.contexts()[0];
        const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 30_000 }));
        return { browser, page, process: appProcess };
    } catch (error) {
        await stopApp(appProcess);
        throw error;
    }
}

async function closePackaged(session: PackagedSession): Promise<void> {
    await session.page.evaluate("window.close()").catch(() => undefined);
    await session.browser.close().catch(() => undefined);
    await stopApp(session.process);
}

test.describe("Windows NSIS 安装包", () => {
    test.skip(process.platform !== "win32", "T6-02 仅验收 Windows x64");

    test("报告确认未签名标注、asar 与 Fuses", () => {
        const report = readPackageReport();
        expect(report.ok).toBe(true);
        expect(report.app.appId).toBe("com.mindcode.desktop");
        expect(report.artifact.name).toMatch(/-unsigned\.exe$/);
        expect(report.signing.ok).toBe(true);
        expect(report.signing.checks.every((check) => check.status === "NotSigned")).toBe(true);
        expect(report.asar.ok).toBe(true);
        expect(report.asar.forbidden).toEqual([]);
        expect(report.asar.devPackages).toEqual([]);
        expect(report.fuses.ok).toBe(true);
        expect(report.update.enabled).toBe(false);
    });

    test("静默安装、启动、功能冒烟、重启恢复与卸载，且不删除用户数据", async () => {
        test.setTimeout(300_000);
        const report = readPackageReport();
        const installer = join(distDir, report.artifact.name);
        expect(existsSync(installer), `安装包不存在：${installer}`).toBe(true);
        const existingShortcut = existsSync(startMenuShortcut);
        const existingPerUser = existsSync(join(process.env.LOCALAPPDATA ?? "", "Programs", shortcutName));
        const existingPerMachine = existsSync(join(process.env.ProgramFiles ?? "", shortcutName));
        test.skip(
            existingShortcut || existingPerUser || existingPerMachine,
            "检测到已有 MindCode 安装，跳过自动化安装测试以避免覆盖",
        );

        const tempRoot = mkdtempSync(join(tmpdir(), "mindcode-package-"));
        const installDir = join(tempRoot, "app");
        const home = join(tempRoot, "home");
        const executablePath = join(installDir, `${shortcutName}.exe`);
        const uninstallerPath = join(installDir, `Uninstall ${shortcutName}.exe`);
        const userDataSentinel = join(home, "keep.txt");
        let installed = false;
        try {
            mkdirSync(home, { recursive: true });
            writeFileSync(userDataSentinel, "keep", "utf8");
            const install = spawnSync(installer, ["/S", `/D=${installDir}`], {
                timeout: 180_000,
                windowsHide: true,
                encoding: "utf8",
            });
            expect(install.status, `${install.stdout ?? ""}\n${install.stderr ?? ""}`).toBe(0);
            installed = true;
            await waitFor(() => existsSync(executablePath), 30_000, "安装后未找到 MindCode.exe");
            expect(existsSync(uninstallerPath), `未找到卸载器：${uninstallerPath}`).toBe(true);
            await waitFor(() => existsSync(startMenuShortcut), 30_000, "安装后未创建开始菜单快捷方式");

            expect(hashFile(join(installDir, "resources", "app.asar"))).toBe(
                hashFile(join(distDir, "win-unpacked", "resources", "app.asar")),
            );

            const workspaceRoot = join(home, "projects", "smoke-design");
            const mermaidExport = join(workspaceRoot, "design", "exports", "map-rev1-function.mmd");
            let session: PackagedSession | undefined;
            try {
                session = await launchPackaged(executablePath, home);
                const page = session.page;
                await expect(page).toHaveTitle("MindCode");
                await expect(page.getByRole("heading", { name: "开始一个工作区" })).toBeVisible({
                    timeout: 30_000,
                });
                await expect(page.getByTestId("status-bar")).toContainText("在线");
                expect(page.url().replace(/\\/g, "/")).toContain("/app/resources/app.asar/out/renderer/index.html");
                const userAgent = (await page.evaluate("navigator.userAgent")) as string;
                expect(userAgent).toContain(`mindcode/${report.app.version}`);

                // 安装后功能冒烟：建工作区 → 新增节点 → 校验 → 导出 Mermaid → 切换主题。
                await page
                    .getByTestId("welcome-page")
                    .getByRole("button", { name: /^新建工作区/ })
                    .click();
                await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
                await page.getByLabel("名称").fill("smoke-design");
                await page.getByLabel("位置").fill(join(home, "projects"));
                await page.getByRole("button", { name: "下一步" }).click();
                await page.getByRole("button", { name: "下一步" }).click();
                await page.getByRole("button", { name: "创建并进入" }).click();
                await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
                await expect(page.getByTestId("map-canvas")).toContainText("4 个节点 · 树形布局");
                await expect(page.getByTestId("map-canvas")).toContainText("功能模型");

                // A5 后默认进入只读总览；新增节点前切到可编辑的功能视图。
                await page.getByTestId("map-view-function").click();
                await expect(page.getByTestId("map-view-function")).toHaveAttribute("aria-pressed", "true");
                await page.getByTestId("map-tree-node-n_func").focus();
                await page.keyboard.press("Tab");
                await expect(page.getByTestId("map-add-dialog")).toBeVisible();
                await page.getByTestId("map-add-name").fill("订单查询");
                await page.getByTestId("map-add-submit").click();
                await expect(page.getByTestId("map-canvas")).toContainText("订单查询");
                await expect(page.getByTestId("map-canvas")).toContainText("rev 1");

                await page.getByRole("button", { name: "校验总图" }).click();
                await expect(page.getByTestId("map-canvas")).toContainText(/校验通过/);

                await page.getByTestId("map-export-open").click();
                await expect(page.getByTestId("map-export-center")).toBeVisible();
                await page.getByTestId("map-export-format-mermaid").click();
                await page.getByTestId("map-export-submit").click();
                await expect(page.getByTestId("map-export-reveal")).toBeVisible({ timeout: 30_000 });
                await expect(page.getByTestId("map-export-center")).toContainText("map-rev1-function.mmd");
                expect(existsSync(mermaidExport), `未找到 Mermaid 导出：${mermaidExport}`).toBe(true);
                expect(readFileSync(mermaidExport, "utf8")).toContain("flowchart TD");
                await page.getByRole("button", { name: "完成" }).click();
                await expect(page.getByTestId("map-export-center")).toHaveCount(0);

                await page.getByTestId("theme-toggle").click();
                await page.getByTestId("theme-toggle").click();
                await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
                await closePackaged(session);
                session = undefined;

                const map = JSON.parse(readFileSync(join(workspaceRoot, "design", "map.json"), "utf8")) as {
                    revision: number;
                    graphs: Record<string, string>;
                };
                expect(map.revision).toBe(1);
                const functionGraph = JSON.parse(
                    readFileSync(join(workspaceRoot, "design", map.graphs.function ?? "model/model.json"), "utf8"),
                ) as { nodes: Record<string, { name: string }> };
                expect(Object.values(functionGraph.nodes).some((node) => node.name === "订单查询")).toBe(true);

                // 重启后主题、最近工作区与总图内容恢复。
                session = await launchPackaged(executablePath, home);
                const reopened = session.page;
                await expect(reopened.getByTestId("welcome-page")).toBeVisible({ timeout: 30_000 });
                await expect.poll(() => reopened.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");
                await reopened.getByTestId("welcome-workspace").filter({ hasText: "smoke-design" }).dblclick();
                await expect(reopened.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");
                await reopened.getByTestId("tab-map").click();
                await expect(reopened.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
                await reopened.getByTestId("map-view-function").click();
                await expect(reopened.getByTestId("map-canvas")).toContainText("订单查询");
                await expect(reopened.getByTestId("map-canvas")).toContainText("rev 1");

                // 关闭当前工作区后从欢迎页打开随包示例；测试环境复制到临时 MINDCODE_HOME。
                const exampleCopy = join(home, "documents", "MindCode Examples", "cfuq-demo");
                await reopened.getByTestId("workspace-switcher").click();
                await reopened.getByRole("menuitem", { name: "关闭当前工作区" }).click();
                await expect(reopened.getByTestId("welcome-page")).toBeVisible({ timeout: 30_000 });

                // 先准备副本并校验内容；打开工作区后应用会自行创建 sessions/ 与 .mindcode/。
                const prepared = await reopened.evaluate(async () => {
                    const api = (window as unknown as { mindcode: MindCodeApi }).mindcode;
                    return api.app.prepareExample({ name: "cfuq-demo" });
                });
                expect(prepared.ok).toBe(true);
                if (!prepared.ok) {
                    throw new Error(`准备示例失败：${prepared.error.message}`);
                }
                expect(prepared.data).toEqual({ path: exampleCopy, created: true });
                expect(existsSync(join(exampleCopy, "workspace.json")), "示例应复制到用户文档目录").toBe(true);
                expect(existsSync(join(exampleCopy, "design", "map.json")), "示例应包含 design/map.json").toBe(true);
                expect(existsSync(join(exampleCopy, "sessions")), "示例不应包含 sessions/").toBe(false);
                expect(existsSync(join(exampleCopy, "artifacts")), "示例不应包含 artifacts/").toBe(false);
                expect(existsSync(join(exampleCopy, "design", "history")), "示例不应包含 design/history/").toBe(false);
                expect(existsSync(join(exampleCopy, ".mindcode")), "示例不应包含 .mindcode/").toBe(false);
                expect(existsSync(join(exampleCopy, "docs")), "示例不应包含 docs/").toBe(false);

                await reopened.getByTestId("open-example").click();
                await expect(reopened.getByTestId("tab-map")).toBeVisible({ timeout: 30_000 });
                await reopened.getByTestId("tab-map").click();
                await expect(reopened.getByTestId("map-canvas")).toContainText("功能模型", { timeout: 30_000 });

                await closePackaged(session);
                session = undefined;
            } finally {
                if (session != null) {
                    await closePackaged(session).catch(() => undefined);
                }
            }

            const uninstall = spawnSync(uninstallerPath, ["/S"], {
                timeout: 180_000,
                windowsHide: true,
                encoding: "utf8",
            });
            expect(uninstall.status, `${uninstall.stdout ?? ""}\n${uninstall.stderr ?? ""}`).toBe(0);
            installed = false;
            await waitFor(
                () => !existsSync(executablePath) && !existsSync(uninstallerPath),
                60_000,
                "卸载后仍存在安装目录中的可执行文件",
            );
            await waitFor(() => !existsSync(startMenuShortcut), 30_000, "卸载后开始菜单快捷方式仍存在");
            expect(existsSync(userDataSentinel), "卸载不应删除 ~/.mindcode 用户数据").toBe(true);
            expect(existsSync(join(workspaceRoot, "design", "map.json")), "卸载不应删除工作区总图").toBe(true);
            expect(existsSync(mermaidExport), "卸载不应删除工作区导出文件").toBe(true);
            expect(
                existsSync(join(home, "documents", "MindCode Examples", "cfuq-demo", "workspace.json")),
                "卸载不应删除示例副本",
            ).toBe(true);
        } finally {
            if (installed && existsSync(uninstallerPath)) {
                spawnSync(uninstallerPath, ["/S"], { timeout: 120_000, windowsHide: true });
            }
            await removeTemporaryHome(home);
            await removeTempRoot(tempRoot);
        }
    });
});
