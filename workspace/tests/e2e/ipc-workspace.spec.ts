import { join } from "node:path";
import { _electron as electron, expect, test } from "@playwright/test";
import { IPC_VERSION, type MindCodeApi } from "../../src/shared/ipc";
import { buildEnvironment, createTemporaryHome, removeTemporaryHome } from "./support/environment";

test("工作区 IPC：创建/关闭、非法参数 E_IPC 与事件解绑", async () => {
    const home = createTemporaryHome();
    const app = await electron.launch({
        args: [join(process.cwd(), "out/main/index.js")],
        env: buildEnvironment(home),
    });
    const root = join(home, "projects", "e2e-workspace");

    try {
        const window = await app.firstWindow();

        const result = await window.evaluate(
            async ({ rootPath }) => {
                const api = (globalThis as unknown as { mindcode?: MindCodeApi }).mindcode;
                if (!api) {
                    throw new Error("window.mindcode 未暴露");
                }

                const info = await api.getInfo();
                const empty = await api.workspace.list();
                const invalid = await api.workspace.create({ path: "", kind: "design" });
                const created = await api.workspace.create({ path: rootPath, kind: "design" });

                let events = 0;
                const unsubscribe = api.workspace.onEvent(() => {
                    events += 1;
                });
                await api.workspace.close({ path: rootPath });
                await new Promise((resolve) => setTimeout(resolve, 100));
                const afterClose = events;

                unsubscribe();
                unsubscribe();
                const reopened = await api.workspace.open({ target: rootPath });
                await new Promise((resolve) => setTimeout(resolve, 100));
                const afterReopen = events;
                await api.workspace.close({ path: rootPath });

                return { info, empty, invalid, created, reopened, afterClose, afterReopen, events };
            },
            { rootPath: root },
        );

        expect(result.info.ok).toBe(true);
        if (!result.info.ok) {
            throw new Error(result.info.error.message);
        }
        expect(result.info.data.ipcVersion).toBe(IPC_VERSION);
        expect(result.info.data.dataDir).toBe(home);

        expect(result.empty).toEqual({ ok: true, data: [] });
        expect(result.invalid.ok).toBe(false);
        if (!result.invalid.ok) {
            expect(result.invalid.error.code).toBe("E_IPC");
        }

        expect(result.created.ok).toBe(true);
        if (!result.created.ok) {
            throw new Error(result.created.error.message);
        }
        expect(result.created.data.kind).toBe("design");
        expect(result.created.data.workspace?.id).toMatch(/^ws_/);
        expect(result.created.data.readOnly).toBe(false);

        expect(result.afterClose).toBeGreaterThanOrEqual(1);
        expect(result.afterReopen).toBe(result.afterClose);
        expect(result.events).toBe(result.afterClose);

        expect(result.reopened.ok).toBe(true);
        if (result.reopened.ok) {
            expect(result.reopened.data.readOnly).toBe(false);
        }
    } finally {
        await app.close().catch(() => undefined);
        await removeTemporaryHome(home);
    }
});
