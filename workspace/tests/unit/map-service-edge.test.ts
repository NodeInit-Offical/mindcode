import { afterEach, describe, expect, it } from "vitest";
import { type MapDocument, MapError, type MapNode, MapService } from "../../src/design";
import { createTemporaryMap, makeNodeId, makeValidDocument } from "./support/map-fixture";

const cleanups: Array<() => void> = [];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

afterEach(() => {
    for (const cleanup of cleanups.splice(0)) {
        cleanup();
    }
});

function nodeByName(document: MapDocument, name: string): MapNode {
    const node = Object.values(document.nodes).find((item) => item.name === name);
    if (!node) {
        throw new Error(`测试夹具缺少节点：${name}`);
    }
    return node;
}

function createService(document: MapDocument = makeValidDocument()) {
    const temp = createTemporaryMap(document);
    cleanups.push(temp.cleanup);
    let tick = 0;
    const service = new MapService(temp.root, {
        now: () => new Date(Date.parse("2026-12-04T04:00:00.000Z") + tick++ * 1000),
        lock: { timeoutMs: 50, pollMs: 2, heartbeatMs: 0 },
        random: () => {
            tick += 1;
            return Uint8Array.from({ length: 10 }, (_, index) => (tick * 29 + index) % 256);
        },
    });
    return { temp, service };
}

function expectMapError(action: () => void, code: MapError["code"] = "E_MAP_OP"): MapError {
    let caught: unknown;
    try {
        action();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(MapError);
    expect((caught as MapError).code).toBe(code);
    return caught as MapError;
}

function pngBase64(width = 1, height = 1, prefix = false): string {
    const data = Buffer.alloc(24);
    PNG_SIGNATURE.copy(data, 0);
    data.writeUInt32BE(width, 16);
    data.writeUInt32BE(height, 20);
    const base64 = data.toString("base64");
    return prefix ? `data:image/png;base64,${base64}` : base64;
}

describe("总图服务 · 补丁与更新边界", () => {
    it("拒绝空补丁、超大补丁与固定节点/根节点非法更新", () => {
        const { temp, service } = createService();
        const before = service.load().document;
        const addOp = {
            op: "add" as const,
            parentId: "n_func",
            node: { type: "functionGroup" as const, name: "边界" },
        };
        expectMapError(() => service.apply([]));
        expectMapError(() => service.apply(Array.from({ length: 201 }, () => structuredClone(addOp))));
        expectMapError(() => service.preview([]));
        expectMapError(() => service.preview(Array.from({ length: 201 }, () => structuredClone(addOp))));

        const group = nodeByName(before, "订单");
        const module = nodeByName(before, "订单管理");
        expectMapError(() => service.updateNode(module.id, { type: "bogus" as never }));
        expectMapError(() => service.updateNode("n_func", { type: "functionModule" }));
        expectMapError(() => service.updateNode("n_func", { order: 2 }));
        expectMapError(() => service.updateNode("n_root", { order: 1 }));
        expectMapError(() => service.updateNode("n_00000000000000000000000000", { name: "缺失" }));
        expectMapError(() => service.updateNode(group.id, { meta: { description: "非法\u0001说明" } }));

        service.updateNode(group.id, { meta: { tags: ["核心"] } });
        expect(service.load().document.nodes[group.id]?.meta.tags).toEqual(["核心"]);
        expect(service.load().document.revision).toBe(1);
        expect(temp.mapFile.length).toBeGreaterThan(0);
    });

    it("新增节点拒绝非法 id、重复 id、保留类型与非法元数据", () => {
        const { service } = createService();
        const group = nodeByName(service.load().document, "订单");
        expectMapError(() => service.addNode("n_func", { type: "bogus" as never, name: "未知" }));
        expectMapError(() => service.addNode("n_func", { type: "functionGroup", name: "非法", id: "bad-id" }));
        expectMapError(() => service.addNode("n_func", { type: "functionGroup", name: "重复", id: group.id }));
        expectMapError(() =>
            service.addNode("n_func", { type: "functionGroup", name: "固定", fixed: true, id: "n_root" }),
        );
        expectMapError(() =>
            service.addNode("n_func", {
                type: "functionGroup",
                name: "元数据",
                meta: { tags: ["x".repeat(41)] },
            }),
        );
        expect(service.load().document.revision).toBe(0);
    });

    it("移动与删除拒绝缺失节点/目标，并支持同父级排序", () => {
        const { service } = createService();
        const document = service.load().document;
        const table = document.nodes[makeNodeId(7)];
        const ui = document.nodes[makeNodeId(3)];
        const module = nodeByName(document, "订单管理");
        if (!table || !ui) {
            throw new Error("测试夹具缺少界面或数据表");
        }
        const moduleRef = document.nodes[makeNodeId(9)];
        if (!moduleRef) {
            throw new Error("测试夹具缺少模块引用");
        }
        expectMapError(() => service.moveNode("n_00000000000000000000000000", "n_func"));
        expectMapError(() => service.moveNode(module.id, "n_00000000000000000000000000"));
        expectMapError(() => service.removeNode("n_00000000000000000000000000"));

        service.moveNode(moduleRef.id, makeNodeId(1), 1);
        expect(service.load().document.nodes[moduleRef.id]?.parentId).toBe(makeNodeId(1));
        expect(service.load().document.nodes[moduleRef.id]?.order).toBe(1);
        const invalid = expectMapError(() =>
            service.createLink({ type: "writes", from: ui.id, to: table.id, id: "l_bad" }),
        );
        expect(invalid.message).toContain("链接 id");
    });
});

describe("总图服务 · PNG 与导出边界", () => {
    it("校验 Base64、签名、尺寸、扩展名与工作区路径", () => {
        const { service } = createService();
        expectMapError(() => service.exportPngToFile("@@@"), "E_MAP_EXPORT");
        expectMapError(() => service.exportPngToFile(Buffer.alloc(24).toString("base64")), "E_MAP_EXPORT");
        expectMapError(() => service.exportPngToFile(pngBase64(20_000, 1)), "E_MAP_EXPORT");
        expectMapError(() => service.exportPngToFile(pngBase64(), { outPath: "shot.jpg" }), "E_MAP_EXPORT");

        const exported = service.exportPngToFile(pngBase64(2, 3, true), { outPath: "shot.png" });
        expect(exported.format).toBe("png");
        expect(exported.bytes).toBe(24);
        expect(exported.path.endsWith("shot.png")).toBe(true);

        expectMapError(() => service.exportToFile("json", { scope: "function" }), "E_MAP_EXPORT");
        expectMapError(() => service.exportToFile("ddl", { tableId: "n_func" }), "E_MAP_EXPORT");
        expectMapError(() => service.exportToFile("ddl", { tableId: "n_00000000000000000000000000" }), "E_MAP_EXPORT");
        expectMapError(() => service.exportToFile("markdown", { outPath: "../../../../escape.md" }), "E_MAP_EXPORT");
        expectMapError(() => service.exportToFile("markdown", { outPath: service.paths.mapFile }), "E_MAP_EXPORT");
        expectMapError(
            () => service.exportToFile("markdown", { outPath: `${service.paths.historyDir}/snapshot.md` }),
            "E_MAP_EXPORT",
        );
    });

    it("存在校验错误时拒绝评审稿导出，但 JSON 备份仍可写", () => {
        const invalid = makeValidDocument();
        const entry = invalid.nodes[makeNodeId(11)];
        if (!entry) {
            throw new Error("测试夹具缺少入口界面引用");
        }
        Reflect.deleteProperty(entry.props, "instanceId");
        const { service } = createService(invalid);
        expectMapError(() => service.exportToFile("markdown"), "E_MAP_VALIDATION");
        expectMapError(() => service.exportPngToFile(pngBase64()), "E_MAP_VALIDATION");

        const backup = service.exportToFile("json", { outPath: "backup.json" });
        expect(backup.format).toBe("json");
        expect(backup.bytes).toBeGreaterThan(0);
    });

    it("完整文档替换保留 revision 单调并在冲突时拒绝", () => {
        const { service } = createService();
        const current = service.load().document;
        const replaced = service.replaceDocument(current, "agent", { message: "导入恢复", expectedRevision: 0 });
        expect(replaced.revision).toBe(1);
        expect(replaced.message).toBe("导入恢复");
        expectMapError(() => service.replaceDocument(current, "agent", { expectedRevision: 0 }), "E_MAP_CONFLICT");
    });
});
