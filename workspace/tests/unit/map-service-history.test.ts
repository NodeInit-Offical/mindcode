import { afterEach, describe, expect, it } from "vitest";
import { type MapDocument, MapError, type MapNode, MapService } from "../../src/design";
import { createTemporaryMap, makeValidDocument } from "./support/map-fixture";

const cleanups: Array<() => void> = [];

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
        now: () => new Date(Date.parse("2026-12-04T03:00:00.000Z") + tick++ * 1000),
        lock: { timeoutMs: 50, pollMs: 2, heartbeatMs: 0 },
        random: () => {
            tick += 1;
            return Uint8Array.from({ length: 10 }, (_, index) => (tick * 13 + index) % 256);
        },
    });
    return { temp, service };
}

describe("总图服务 · 节点历史", () => {
    it("按 revision 记录新增、字段更新、移动、链接与反链", () => {
        const { service } = createService();
        const group = service.addNode("n_func", { type: "functionGroup", name: "会员" }).node;
        service.updateNode(group.id, {
            name: "会员中心",
            props: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 },
            meta: {
                code: "member",
                status: "confirmed",
                version: "2.0",
                description: "会员说明",
                tags: ["会员", "P0"],
            },
        });
        const reports = service.addNode("n_func", { type: "functionGroup", name: "报表" }).node;
        service.moveNode(group.id, reports.id);
        const module = service.addNode("n_instances", {
            type: "functionModule",
            name: "会员模块",
            meta: { code: "MemberController" },
        }).node;
        const table = nodeByName(service.load().document, "订单表");
        const crud = service.createLink({ type: "crud", from: module.id, to: table.id }).link;
        service.removeLink(crud.id);

        const groupHistory = service.nodeHistory(group.id);
        expect(groupHistory.map((entry) => entry.revision)).toEqual([4, 2, 1]);
        expect(groupHistory[0]?.changes).toEqual([
            { kind: "moved", summary: "父级「功能模型」→「报表」" },
            { kind: "updated", summary: "排序 1 → 0" },
        ]);
        expect(groupHistory[1]?.changes).toEqual(
            expect.arrayContaining([
                { kind: "updated", summary: "名称「会员」→「会员中心」" },
                { kind: "updated", summary: "编码「未设置」→「member」" },
                { kind: "updated", summary: "状态「draft」→「confirmed」" },
                { kind: "updated", summary: "版本「未设置」→「2.0」" },
                { kind: "updated", summary: "更新说明" },
                { kind: "updated", summary: "更新标签" },
                { kind: "updated", summary: "更新属性 a、b、c、d、e 等 7 项" },
            ]),
        );
        expect(groupHistory[2]?.changes).toEqual([{ kind: "added", summary: "新增节点「会员」" }]);
        expect(service.nodeHistory(group.id, 4).map((entry) => entry.revision)).toEqual([4]);

        const moduleHistory = service.nodeHistory(module.id);
        expect(moduleHistory.map((entry) => entry.revision)).toEqual([7, 6, 5]);
        expect(moduleHistory[0]?.changes).toEqual([{ kind: "unlinked", summary: "移除增删改查链接 →「订单表」" }]);
        expect(moduleHistory[1]?.changes).toEqual([{ kind: "linked", summary: "新增增删改查链接 →「订单表」" }]);
        expect(moduleHistory[2]?.changes).toEqual([{ kind: "added", summary: "新增节点「会员模块」" }]);
    });

    it("对不存在的节点返回 E_MAP_OP", () => {
        const { service } = createService();
        expect(() => service.nodeHistory("n_00000000000000000000000000")).toThrow(MapError);
        try {
            service.nodeHistory("n_00000000000000000000000000");
        } catch (error) {
            expect((error as MapError).code).toBe("E_MAP_OP");
        }
    });

    it("聚焦摘要、空树、未知节点与子节点查询返回稳定结果", () => {
        const { service } = createService();
        const document = service.load().document;
        const group = nodeByName(document, "订单");
        const module = nodeByName(document, "订单管理");
        expect(service.getNode(group.id)?.name).toBe("订单");
        expect(service.getNode("n_00000000000000000000000000")).toBeUndefined();
        expect(service.childrenOf(group.id).map((node) => node.name)).toEqual(["订单管理", "订单列表"]);

        const focused = service.summary(2, group.id);
        expect(focused.recent.map((node) => node.name)).toEqual(["订单", "订单列表", "订单管理"]);
        const fallback = service.summary(2, "n_00000000000000000000000000");
        expect(fallback.recent.length).toBe(5);

        expect(service.tree("n_00000000000000000000000000")).toBeNull();
        expect(service.tree(group.id, 0)?.children).toEqual([]);
        expect(service.nodeDetail("n_00000000000000000000000000")).toBeNull();
        expect(service.searchNodes("订单", 1)).toHaveLength(1);

        const patch = service.applyPatch({
            ops: [{ op: "update", id: module.id, set: { meta: { code: "order-module" } } }],
            message: "补充模块编码",
        });
        expect(patch.message).toBe("补充模块编码");
        expect(patch.after.nodes[module.id]?.meta.code).toBe("order-module");
    });
});
