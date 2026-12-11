import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createInitialMapDocument } from "../../src/core/workspaces";
import { MapStore, readMapStorage, resolveMapPaths, validateMapDocument, writeMapStorage } from "../../src/design";
import type { MapDocument } from "../../src/design";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

function temporaryRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "mindcode-storage-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

function templateDocument(template: "blank" | "web-admin" = "web-admin"): MapDocument {
    return createInitialMapDocument({
        name: "存储测试",
        now: new Date("2026-12-03T00:00:00.000Z"),
        template,
    }) as MapDocument;
}

describe("三图存储", () => {
    it("清单 + 三图 + 模块/界面/表明细可往返", () => {
        const root = temporaryRoot();
        const paths = resolveMapPaths(root);
        const document = templateDocument();
        writeMapStorage(paths, document);

        expect(statSync(paths.mapFile).isFile()).toBe(true);
        expect(statSync(paths.modelFile).isFile()).toBe(true);
        expect(statSync(paths.entryFile).isFile()).toBe(true);
        expect(statSync(paths.dbFile).isFile()).toBe(true);
        expect(statSync(join(paths.modelDir, "用户与权限模块UserController", "module.json")).isFile()).toBe(true);
        expect(statSync(join(paths.uisDir, "用户与权限页UserAdmin.json")).isFile()).toBe(true);
        expect(statSync(join(paths.dbDir, "业务库main", "用户表sys_user.json")).isFile()).toBe(true);

        const manifest = JSON.parse(readFileSync(paths.mapFile, "utf8")) as {
            storageVersion: number;
            nodes?: unknown;
            graphs: Record<string, string>;
        };
        expect(manifest.storageVersion).toBe(2);
        expect(manifest.nodes).toBeUndefined();
        expect(manifest.graphs).toEqual({
            function: "model/model.json",
            entry: "entry/entry.json",
            database: "db/db.json",
        });

        const snapshot = readMapStorage(paths);
        expect(snapshot.document.revision).toBe(0);
        expect(Object.keys(snapshot.document.nodes).sort()).toEqual(Object.keys(document.nodes).sort());
        expect(Object.keys(snapshot.document.links).sort()).toEqual(Object.keys(document.links).sort());
        expect(snapshot.document.nodes.n_entry).toEqual(document.nodes.n_entry);
        expect(snapshot.document.nodes.t_web_ui_users).toEqual(document.nodes.t_web_ui_users);
    });

    it("模板总图通过校验（CODE、UI 归属、实例引用）", () => {
        const document = templateDocument();
        const report = validateMapDocument(document);
        expect(report.errors).toEqual([]);
    });

    it("加载拒绝旧版单文件总图", () => {
        const root = temporaryRoot();
        const paths = resolveMapPaths(root);
        const document = templateDocument("blank");
        writeMapStorage(paths, document);
        // 把清单替换为旧格式，模拟旧数据。
        const legacy = JSON.stringify({ ...document, schemaVersion: 2 });
        writeFileSync(paths.mapFile, legacy);
        expect(() => readMapStorage(paths)).toThrow(/旧版单文件总图/);
    });

    it("提交时先写明细再写清单，并清理旧明细", () => {
        const root = temporaryRoot();
        const paths = resolveMapPaths(root);
        writeMapStorage(paths, templateDocument());
        const store = new MapStore(root, { now: () => new Date("2026-12-03T01:00:00.000Z") });
        const result = store.commit(
            (document) => {
                document.nodes.t_web_module_users = {
                    ...document.nodes.t_web_module_users,
                    name: "账号模块",
                };
                return document;
            },
            { actor: "user", label: "重命名模块" },
        );
        expect(result.after.revision).toBe(1);
        const oldModule = join(paths.modelDir, "用户与权限模块UserController", "module.json");
        expect(existsSync(oldModule)).toBe(false);
        expect(statSync(join(paths.modelDir, "账号模块UserController", "module.json")).isFile()).toBe(true);
        expect(readMapStorage(paths).document.nodes.t_web_module_users?.name).toBe("账号模块");
    });
});
