/// <reference lib="dom" />

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type ElectronApplication, type Page, _electron as electron, expect, test } from "@playwright/test";
import type { MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

interface MenuEntry {
    label: string;
    accelerator?: string | null;
}

interface MenuGroup {
    label: string;
    items: MenuEntry[];
}

async function clickMenuItem(app: ElectronApplication, label: string): Promise<void> {
    await app.evaluate(({ Menu }, target) => {
        const item = Menu.getApplicationMenu()
            ?.items.flatMap((menu) => menu.submenu?.items ?? [])
            .find((entry) => entry.label === target);
        if (!item) {
            throw new Error(`菜单项不存在：${target}`);
        }
        (item.click as unknown as () => void)();
    }, label);
}

async function clickNestedMenuItem(
    app: ElectronApplication,
    menuLabel: string,
    parentLabel: string,
    targetLabel: string,
): Promise<void> {
    await app.evaluate(
        ({ Menu }, target) => {
            const menu = Menu.getApplicationMenu()
                ?.items.find((item) => item.label === target.menuLabel)
                ?.submenu?.items.find((item) => item.label === target.parentLabel)
                ?.submenu?.items.find((item) => item.label === target.targetLabel);
            if (!menu) {
                throw new Error(`菜单项不存在：${target.menuLabel} > ${target.parentLabel} > ${target.targetLabel}`);
            }
            (menu.click as unknown as () => void)();
        },
        { menuLabel, parentLabel, targetLabel },
    );
}

async function readZoomFactor(app: ElectronApplication): Promise<number> {
    return app.evaluate(({ BrowserWindow }) => {
        return BrowserWindow.getAllWindows()[0]?.webContents.getZoomFactor() ?? 1;
    });
}

async function readMenu(app: ElectronApplication): Promise<MenuGroup[]> {
    return app.evaluate(({ Menu }) => {
        const menu = Menu.getApplicationMenu();
        return (menu?.items ?? []).map((item) => ({
            label: item.label,
            items: (item.submenu?.items ?? [])
                .filter((child) => child.type !== "separator")
                .map((child) => ({ label: child.label, accelerator: child.accelerator })),
        }));
    });
}

async function expectNoOverflow(app: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
    await app.evaluate(
        ({ BrowserWindow }, size) => {
            const window = BrowserWindow.getAllWindows()[0];
            window?.setContentSize(size.width, size.height);
        },
        { width, height },
    );
    await page.waitForFunction((size) => window.innerWidth === size.width && window.innerHeight === size.height, {
        width,
        height,
    });

    const metrics = await page.evaluate(() => {
        const shell = document.querySelector<HTMLElement>(".mc-shell");
        return {
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            documentScrollWidth: document.documentElement.scrollWidth,
            documentClientWidth: document.documentElement.clientWidth,
            documentScrollHeight: document.documentElement.scrollHeight,
            documentClientHeight: document.documentElement.clientHeight,
            shellScrollWidth: shell?.scrollWidth ?? 0,
            shellClientWidth: shell?.clientWidth ?? 0,
        };
    });

    expect(metrics.innerWidth).toBe(width);
    expect(metrics.innerHeight).toBe(height);
    expect(metrics.shellScrollWidth).toBeLessThanOrEqual(metrics.shellClientWidth + 1);
    expect(metrics.documentScrollWidth).toBeLessThanOrEqual(metrics.documentClientWidth + 1);
    expect(metrics.documentScrollHeight).toBeLessThanOrEqual(metrics.documentClientHeight + 1);
}

test("外壳：三栏、原生菜单、命令面板、主题与响应式", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();

        await expect(page.getByTestId("app-shell")).toBeVisible();
        await expect(page.getByTestId("sidebar")).toBeVisible();
        await expect(page.getByTestId("main-panel")).toBeVisible();
        await expect(page.getByTestId("inspector")).toBeVisible();
        await expect(page.getByTestId("status-bar")).toBeVisible();
        await expect(page.getByRole("heading", { name: "开始一个工作区" })).toBeVisible();

        const menu = await readMenu(app);
        const fileMenu = menu.find((group) => group.label === "文件");
        const viewMenu = menu.find((group) => group.label === "视图");
        const helpMenu = menu.find((group) => group.label === "帮助");
        expect(fileMenu?.items).toContainEqual({ label: "新建工作区…", accelerator: "CmdOrCtrl+N" });
        expect(viewMenu?.items).toContainEqual({ label: "命令面板…", accelerator: "CmdOrCtrl+K" });
        expect(viewMenu?.items).toContainEqual({ label: "显示/隐藏左侧栏", accelerator: "CmdOrCtrl+B" });
        expect(helpMenu?.items).toContainEqual({ label: "快捷键与帮助", accelerator: "F1" });

        // CDP 合成按键不会经过 Windows 原生菜单加速器，这里直接触发菜单项；
        // 加速器本身已在上面的菜单快照中断言。
        await clickMenuItem(app, "命令面板…");
        await expect(page.getByTestId("command-palette")).toBeVisible();
        await page.getByLabel("搜索命令").fill("设置");
        await expect(page.getByRole("option", { name: /打开设置/ })).toBeVisible();
        await page.getByRole("option", { name: /打开设置/ }).click();
        await expect(page.getByTestId("settings-dialog")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("settings-dialog")).toHaveCount(0);

        await clickMenuItem(app, "快捷键与帮助");
        await expect(page.getByTestId("help-dialog")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("help-dialog")).toHaveCount(0);

        await page.getByTestId("theme-toggle").click();
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("light");
        await page.getByTestId("theme-toggle").click();
        await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe("dark");

        const preferences = JSON.parse(readFileSync(join(home, "preferences.json"), "utf8")) as {
            version: number;
            preferences: { theme: string };
        };
        expect(preferences.version).toBe(2);
        expect(preferences.preferences.theme).toBe("dark");

        // 视图 > 界面缩放：覆盖 125%/150%/200% 预设，再恢复 100% 做布局断言。
        await clickNestedMenuItem(app, "视图", "界面缩放", "125%");
        await expect.poll(() => readZoomFactor(app)).toBeCloseTo(1.25);
        await clickNestedMenuItem(app, "视图", "界面缩放", "150%");
        await expect.poll(() => readZoomFactor(app)).toBeCloseTo(1.5);
        await clickNestedMenuItem(app, "视图", "界面缩放", "200%");
        await expect.poll(() => readZoomFactor(app)).toBeCloseTo(2);
        // 200% 缩放下弹窗主操作仍可见、可点。注意：应用内缩放会缩小 CSS 视口，
        // 与 Windows 200% 系统缩放（CSS 视口不变）不同；系统缩放仍需人工检查。
        expect(await page.evaluate(() => window.innerWidth)).toBeLessThan(900);
        await clickMenuItem(app, "快捷键与帮助");
        await expect(page.getByTestId("help-dialog")).toBeVisible();
        await expect(page.getByTestId("help-dialog").getByText("关闭", { exact: true })).toBeInViewport();
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("help-dialog")).toHaveCount(0);
        await clickNestedMenuItem(app, "视图", "界面缩放", "100%");
        await expect.poll(() => readZoomFactor(app)).toBeCloseTo(1);

        await expectNoOverflow(app, page, 1280, 800);
        await expectNoOverflow(app, page, 1100, 720);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("设置页读取 config.json 并只展示密钥来源与模型元数据", async () => {
    const home = createTemporaryHome();
    writeFileSync(
        join(home, "config.json"),
        JSON.stringify({
            version: 1,
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash"],
                    modelSettings: {
                        "deepseek-v4-flash": {
                            contextWindow: 1_000_000,
                            reasoningEffort: "max",
                            modalities: { input: ["text", "image"], output: ["text"] },
                        },
                    },
                    apiKeyEnv: "HEDU_API_KEY",
                },
            },
        }),
        "utf8",
    );
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), HEDU_API_KEY: "sk-e2e-test-only" },
    });

    try {
        const page = await app.firstWindow();
        await expect(page.getByTestId("status-bar")).toContainText("hedu · deepseek-v4-flash");
        await expect(page.getByTestId("status-bar")).not.toContainText("密钥未配置");

        await page.getByRole("button", { name: "打开设置" }).click();
        const dialog = page.getByTestId("settings-dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText("hedu · deepseek-v4-flash");
        await expect(dialog).toContainText("1,000,000 tokens");
        await expect(dialog).toContainText("推理 max");
        await expect(dialog).toContainText("输入 文本/图像");
        await expect(dialog).toContainText("密钥：环境变量");
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("设置页保存模型与权限后写入 config.json", async () => {
    const home = createTemporaryHome();
    const configPath = join(home, "config.json");
    writeFileSync(
        configPath,
        JSON.stringify({
            version: 1,
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash"],
                    apiKeyEnv: "HEDU_API_KEY",
                    enabled: true,
                },
            },
        }),
        "utf8",
    );
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });

    try {
        const page = await app.firstWindow();
        await page.getByRole("button", { name: "打开设置" }).click();
        const dialog = page.getByTestId("settings-dialog");
        await expect(dialog).toBeVisible();
        // 等设置页加载完初始配置再输入，避免迟到的载入 effect 覆盖/拼接草稿。
        await expect(dialog.getByLabel("Base URL")).toHaveValue("https://token.example.com/v1");
        await expect(dialog.getByLabel("模型（逗号或换行分隔）")).toHaveValue("deepseek-v4-flash");

        await dialog.getByLabel("Base URL").fill("https://api.changed.example/v1");
        await dialog.getByLabel("模型（逗号或换行分隔）").fill("deepseek-v4-flash, deepseek-chat");
        await dialog.getByRole("button", { name: "保存模型设置" }).click();
        await expect
            .poll(() => {
                const config = JSON.parse(readFileSync(configPath, "utf8")) as {
                    providers?: { hedu?: { baseUrl?: string; models?: string[] } };
                };
                return config.providers?.hedu;
            })
            .toMatchObject({
                baseUrl: "https://api.changed.example/v1",
                models: ["deepseek-v4-flash", "deepseek-chat"],
            });

        await dialog.getByRole("tab", { name: "权限" }).click();
        await dialog.getByRole("radio", { name: /自动允许安全操作/ }).check();
        await dialog.getByRole("button", { name: "保存权限" }).click();
        await expect
            .poll(() => {
                const config = JSON.parse(readFileSync(configPath, "utf8")) as {
                    permissions?: { mode?: string };
                };
                return config.permissions?.mode;
            })
            .toBe("auto");
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("顶部模型选择器切换会话模型且不写回配置", async () => {
    const home = createTemporaryHome();
    const configPath = join(home, "config.json");
    writeFileSync(
        configPath,
        JSON.stringify({
            version: 1,
            defaultProvider: "hedu",
            defaultModel: "deepseek-v4-flash",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash", "deepseek-v4-pro"],
                    modelSettings: {
                        "deepseek-v4-flash": { contextWindow: 1_000_000 },
                    },
                    apiKeyEnv: "HEDU_API_KEY",
                    enabled: true,
                },
            },
        }),
        "utf8",
    );
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: { ...buildEnvironment(home), HEDU_API_KEY: "sk-e2e-test-only" },
    });

    try {
        const page = await app.firstWindow();
        const statusBar = page.getByTestId("status-bar");
        await expect(statusBar).toContainText("hedu · deepseek-v4-flash");
        await expect(statusBar).not.toContainText("密钥未配置");

        await page.getByTestId("model-switcher").click();
        const menu = page.getByRole("menu", { name: "模型选择" });
        await expect(menu).toBeVisible();
        await expect(menu).toContainText("1M 上下文");
        await expect(menu).toContainText("32k 上下文（保守）");
        await expect(menu).toContainText("fast");
        await expect(menu).toContainText("smart");

        await menu.getByRole("menuitemradio", { name: /deepseek-v4-pro/ }).click();
        await expect(statusBar).toContainText("hedu · deepseek-v4-pro");
        await expect(page.getByTestId("shell-notice")).toContainText("历史消息不会重放");

        const saved = JSON.parse(readFileSync(configPath, "utf8")) as { defaultModel: string };
        expect(saved.defaultModel).toBe("deepseek-v4-flash");

        await expectNoOverflow(app, page, 1100, 720);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("欢迎页打开随包示例并复用用户副本", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const examplePath = join(home, "documents", "MindCode Examples", "cfuq-demo");

    try {
        const page = await app.firstWindow();
        await expect(page.getByTestId("welcome-page")).toBeVisible();

        // 首次复制先于打开发生：此时副本不应包含运行目录；打开后应用会自行创建这些目录。
        const prepared = await page.evaluate(async () => {
            const api = (window as unknown as { mindcode: MindCodeApi }).mindcode;
            return api.app.prepareExample({ name: "cfuq-demo" });
        });
        expect(prepared.ok).toBe(true);
        if (!prepared.ok) {
            throw new Error(`准备示例失败：${prepared.error.message}`);
        }
        expect(prepared.data).toEqual({ path: examplePath, created: true });
        expect(existsSync(join(examplePath, "workspace.json"))).toBe(true);
        expect(existsSync(join(examplePath, "design", "map.json"))).toBe(true);
        expect(existsSync(join(examplePath, "sessions"))).toBe(false);
        expect(existsSync(join(examplePath, "artifacts"))).toBe(false);
        expect(existsSync(join(examplePath, "design", "history"))).toBe(false);
        expect(existsSync(join(examplePath, ".mindcode"))).toBe(false);
        expect(existsSync(join(examplePath, "docs"))).toBe(false);

        // 用户修改副本后再次打开示例，不应覆盖。
        writeFileSync(join(examplePath, "user-note.txt"), "keep", "utf8");
        await page.getByTestId("open-example").click();
        await expect(page.getByTestId("tab-map")).toBeVisible({ timeout: 30_000 });
        await page.getByTestId("tab-map").click();
        await expect(page.getByTestId("map-canvas")).toContainText("功能模型", { timeout: 30_000 });
        expect(readFileSync(join(examplePath, "user-note.txt"), "utf8")).toBe("keep");

        await page.getByTestId("workspace-switcher").click();
        await page.getByRole("menuitem", { name: "关闭当前工作区" }).click();
        await expect(page.getByTestId("welcome-page")).toBeVisible({ timeout: 30_000 });
        await page.getByTestId("open-example").click();
        await expect(page.getByTestId("tab-map")).toBeVisible({ timeout: 30_000 });
        expect(readFileSync(join(examplePath, "user-note.txt"), "utf8")).toBe("keep");
    } finally {
        await app.close();
        await removeTemporaryHome(home);
    }
});

test("通过对话框创建工作区并展示真实总图树形结构", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const workspaceRoot = join(home, "projects", "cfuq-design");

    try {
        const page = await app.firstWindow();

        await page
            .getByTestId("welcome-page")
            .getByRole("button", { name: /^新建工作区/ })
            .click();
        await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
        await page.getByLabel("名称").fill("cfuq-design");
        await page.getByLabel("位置").fill(join(home, "projects"));
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "创建并进入" }).click();

        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("map-canvas")).toContainText("cfuq-design", { timeout: 30_000 });
        await expect(page.getByTestId("map-canvas")).toContainText("功能模型");
        await expect(page.getByTestId("map-canvas")).toContainText("入口模型");
        await expect(page.getByTestId("map-canvas")).toContainText("库表模型");
        await expect(page.getByTestId("map-canvas")).toContainText("4 个节点 · 树形布局");
        await expect(page.getByTestId("map-view-overview")).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByTestId("map-view-function")).toBeEnabled();
        await expect(page.getByTestId("trust-dialog")).toHaveCount(0);
        await expect(page.getByTestId("status-bar")).toContainText("总图");

        // 层级边必须真实渲染：根到三个固定分支共 3 条，且为直角折线。
        await expect.poll(() => page.locator(".react-flow__edge-path").count()).toBeGreaterThan(0);
        const firstEdgePath = await page.locator(".react-flow__edge-path").first().getAttribute("d");
        expect(firstEdgePath).toBeTruthy();
        expect(firstEdgePath).toContain("L");
        expect(firstEdgePath).not.toContain("C");

        // 统一标准：父右缘 —17px— 交点/折叠钮圆心 —17px— 子左缘，合计 34px。
        // 直接量 DOM，防止 Handle 被卡片边框推离节点外缘后连线缩进 1–2px。
        const geometry = await page.evaluate(() => {
            const nodes = new Map<string, { left: number; width: number }>();
            for (const node of Array.from(document.querySelectorAll<HTMLElement>(".react-flow__node"))) {
                const id = node.getAttribute("data-id");
                const translate = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(node.style.transform);
                if (id && translate) {
                    nodes.set(id, { left: Number(translate[1]), width: Number.parseFloat(node.style.width) });
                }
            }
            const junctions = new Map<string, number>();
            for (const button of Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="map-junction-"]'))) {
                const id = button.getAttribute("data-testid")?.replace("map-junction-", "");
                if (id) {
                    junctions.set(id, Number.parseFloat(button.style.left));
                }
            }
            const edges: { source: string; target: string; first: number; last: number; interior: number[] }[] = [];
            for (const edge of Array.from(document.querySelectorAll<HTMLElement>(".react-flow__edge"))) {
                const [, source, target] = (edge.getAttribute("data-id") ?? "").split(":");
                const path = edge.querySelector<SVGPathElement>(".react-flow__edge-path")?.getAttribute("d") ?? "";
                const xs = (path.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? []).filter((_, index) => index % 2 === 0);
                if (source && target && xs.length >= 3) {
                    edges.push({
                        source,
                        target,
                        first: xs[0] ?? 0,
                        last: xs[xs.length - 1] ?? 0,
                        interior: xs.slice(1, -1),
                    });
                }
            }
            return { nodes: [...nodes], junctions: [...junctions], edges };
        });
        expect(geometry.edges.length).toBeGreaterThan(0);
        const geometryNodes = new Map(geometry.nodes);
        for (const edge of geometry.edges) {
            const source = geometryNodes.get(edge.source);
            const target = geometryNodes.get(edge.target);
            expect(source).toBeDefined();
            expect(target).toBeDefined();
            if (!source || !target) {
                continue;
            }
            expect(edge.first).toBeCloseTo(source.left + source.width, 3);
            expect(edge.last).toBeCloseTo(target.left, 3);
            expect(edge.last - edge.first).toBeCloseTo(34, 3);
            for (const x of edge.interior) {
                expect(x).toBeCloseTo(edge.first + 17, 3);
            }
            const junctionX = geometry.junctions.find(([id]) => id === edge.source)?.[1];
            expect(junctionX).toBeDefined();
            expect(junctionX).toBeCloseTo(edge.first + 17, 3);
            expect(junctionX).toBeCloseTo(edge.last - 17, 3);
        }

        expect(existsSync(join(workspaceRoot, "workspace.json"))).toBe(true);
        expect(existsSync(join(workspaceRoot, "design", "map.json"))).toBe(true);
        const map = JSON.parse(readFileSync(join(workspaceRoot, "design", "map.json"), "utf8")) as {
            revision: number;
        };
        expect(map.revision).toBe(0);

        await expectNoOverflow(app, page, 1100, 720);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("通过模板创建工作区并保留模板节点结构", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const templateRoot = join(home, "projects", "mobile-design");

    try {
        const page = await app.firstWindow();

        await page
            .getByTestId("welcome-page")
            .getByRole("button", { name: /^新建工作区/ })
            .click();
        await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
        await page.getByLabel("名称").fill("mobile-design");
        await page.getByLabel("位置").fill(join(home, "projects"));
        await page.getByRole("button", { name: "下一步" }).click();

        await page.getByRole("radio", { name: /从模板创建/ }).check();
        await page.getByLabel("总图模板").selectOption("mobile-app");
        await expect(page.getByText(/预置首页导航/)).toBeVisible();
        await page.getByRole("button", { name: "下一步" }).click();
        await expect(page.getByText("模板：移动应用（3 功能 · 3 入口 · 3 表）")).toBeVisible();
        await page.getByRole("button", { name: "创建并进入" }).click();

        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("map-canvas")).toContainText("21 个节点 · 树形布局", { timeout: 30_000 });
        await expect(page.getByTestId("map-canvas")).toContainText("首页与导航");
        await expect(page.getByTestId("map-canvas")).toContainText("本地库");

        const map = JSON.parse(readFileSync(join(templateRoot, "design", "map.json"), "utf8")) as {
            schemaVersion: number;
            root: { id: string };
            graphs: Record<string, string>;
            instances: { branch: { id: string }; items: unknown[] };
        };
        expect(map.schemaVersion).toBe(3);
        expect(map.root.id).toBe("n_root");
        expect(map.graphs).toMatchObject({
            function: "model/model.json",
            entry: "entry/entry.json",
            database: "db/db.json",
        });
        expect(map.instances.branch.id).toBe("n_instances");
        expect(map.instances.items).toHaveLength(6);

        const templateDocument = await page.evaluate(async (path) => {
            const api = (window as unknown as { mindcode: MindCodeApi }).mindcode;
            const result = await api.map.load({ workspacePath: path });
            if (!result.ok) {
                throw new Error(`${result.error.code}: ${result.error.message}`);
            }
            return result.data.document;
        }, templateRoot);
        expect(Object.keys(templateDocument.nodes)).toHaveLength(28);
        expect(templateDocument.nodes.t_mobile_module_home?.parentId).toBe("n_instances");
        expect(templateDocument.nodes.t_mobile_ui_home?.parentId).toBe("n_instances");
        expect(templateDocument.nodes.t_mobile_ref_module_home).toMatchObject({
            type: "functionModuleRef",
            parentId: "t_mobile_group_home",
            props: { instanceId: "t_mobile_module_home" },
        });
        expect(templateDocument.nodes.t_mobile_ref_entry_ui_home).toMatchObject({
            type: "uiRef",
            parentId: "t_mobile_entry_group_app",
            props: { instanceId: "t_mobile_ui_home" },
        });
        expect(templateDocument.nodes.t_mobile_db_notify?.parentId).toBe("t_mobile_db_local");
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});

test("欢迎页：搜索、单击选中、双击打开、右键重命名与下拉删除", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const workspaceRoot = join(home, "projects", "welcome-lab");

    try {
        const page = await app.firstWindow();

        await page
            .getByTestId("welcome-page")
            .getByRole("button", { name: /^新建工作区/ })
            .click();
        await expect(page.getByTestId("create-workspace-dialog")).toBeVisible();
        await page.getByLabel("名称").fill("welcome-lab");
        await page.getByLabel("位置").fill(join(home, "projects"));
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "下一步" }).click();
        await page.getByRole("button", { name: "创建并进入" }).click();
        await expect(page.getByTestId("tab-map")).toHaveAttribute("aria-selected", "true");

        // 关闭工作区回到欢迎页，验证最近列表的鼠标交互。
        await page.getByTestId("topbar-command").click();
        await page.getByLabel("搜索命令").fill("关闭当前工作区");
        await page.getByRole("option", { name: /关闭当前工作区/ }).click();
        await expect(page.getByTestId("welcome-page")).toBeVisible();

        await page.getByLabel("搜索工作区").fill("welcome-lab");
        const row = page.getByTestId("welcome-workspace");
        await expect(row).toHaveCount(1);
        await row.click();
        await expect(row).toHaveAttribute("aria-selected", "true");
        await expect(page.getByTestId("tab-chat")).toHaveCount(0);

        await row.dblclick();
        await expect(page.getByTestId("tab-chat")).toHaveAttribute("aria-selected", "true");

        await page.getByTestId("topbar-command").click();
        await page.getByLabel("搜索命令").fill("关闭当前工作区");
        await page.getByRole("option", { name: /关闭当前工作区/ }).click();
        await expect(page.getByTestId("welcome-page")).toBeVisible();

        const card = page.getByTestId("welcome-workspace").filter({ hasText: "welcome-lab" });
        await card.click({ button: "right" });
        await expect(page.getByTestId("workspace-context-menu")).toBeVisible();
        await expect(page.getByRole("menuitem", { name: "在文件管理器中显示" })).toBeVisible();
        await page.getByRole("menuitem", { name: /重命名显示名/ }).click();
        await expect(page.getByTestId("rename-workspace-dialog")).toBeVisible();
        await page.getByRole("textbox", { name: "显示名" }).fill("欢迎页实验");
        await page.getByRole("button", { name: "保存名称" }).click();
        await expect(page.getByTestId("welcome-workspace").filter({ hasText: "欢迎页实验" })).toBeVisible();

        const registry = JSON.parse(readFileSync(join(home, "workspaces.json"), "utf8")) as {
            items: Array<{ id: string; name: string; path: string }>;
        };
        expect(registry.items).toHaveLength(1);
        expect(registry.items[0]?.name).toBe("欢迎页实验");
        expect(registry.items[0]?.path).toBe(workspaceRoot);

        const renamed = page.getByTestId("welcome-workspace").filter({ hasText: "欢迎页实验" });
        await expect(renamed).toBeVisible();
        await page.getByTestId("workspace-switcher").click();
        await page.getByRole("menuitem", { name: "删除工作区 欢迎页实验" }).click();
        await expect(page.getByTestId("remove-dialog")).toBeVisible();
        await page.getByRole("button", { name: "同时删除磁盘文件" }).click();
        await expect(page.getByTestId("welcome-workspace")).toHaveCount(0);
        await expect(page.getByText("还没有工作区。上面的两个按钮都可以开始", { exact: false })).toBeVisible();

        const after = JSON.parse(readFileSync(join(home, "workspaces.json"), "utf8")) as {
            items: unknown[];
        };
        expect(after.items).toHaveLength(0);
        expect(existsSync(workspaceRoot)).toBe(false);
        expect(existsSync(join(home, "trash", "index.json"))).toBe(true);
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});
