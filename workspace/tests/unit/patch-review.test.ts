import { afterEach, describe, expect, it } from "vitest";
import {
    MapService,
    buildMapPatchReview,
    completeMapPatchOpIndexes,
    invertMapPatchSelection,
    mapPatchSelectionToOpIndexes,
    mapPatchSelectionWithDependencies,
    mapPatchSelectionWithoutDependents,
} from "../../src/design";
import type { MapOp } from "../../src/design";
import { createTemporaryMap, makeLinkId, makeNodeId, makeValidDocument } from "./support/map-fixture";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function createPreview(ops: MapOp[]) {
    const temp = createTemporaryMap(makeValidDocument());
    cleanups.push(temp.cleanup);
    const service = new MapService(temp.root);
    return service.preview(ops);
}

const groupId = makeNodeId(101);
const moduleId = makeNodeId(102);
const moduleRefId = makeNodeId(103);
const uiId = makeNodeId(104);
const entryGroupId = makeNodeId(105);
const entryUiRefId = makeNodeId(106);
const tableId = makeNodeId(107);
const linkId = makeLinkId(101);

const ops: MapOp[] = [
    { op: "add", parentId: "n_func", node: { id: groupId, type: "functionGroup", name: "库存管理" } },
    {
        op: "add",
        parentId: "n_instances",
        node: { id: moduleId, type: "functionModule", name: "库存查询", meta: { code: "StockController" } },
    },
    {
        op: "add",
        parentId: groupId,
        node: { id: moduleRefId, type: "functionModuleRef", name: "库存查询", props: { instanceId: moduleId } },
    },
    {
        op: "add",
        parentId: "n_instances",
        node: { id: uiId, type: "ui", name: "库存列表", props: { route: "/stock" } },
    },
    { op: "add", parentId: "n_entry", node: { id: entryGroupId, type: "entryGroup", name: "库存入口" } },
    {
        op: "add",
        parentId: entryGroupId,
        node: { id: entryUiRefId, type: "uiRef", name: "库存列表", props: { instanceId: uiId } },
    },
    {
        op: "add",
        parentId: makeNodeId(5),
        node: { id: tableId, type: "table", name: "库存表", props: { physicalName: "t_stock" } },
    },
    { op: "link", link: { id: linkId, type: "reads", from: uiId, to: tableId } },
];

function buildReview() {
    const preview = createPreview(ops);
    return buildMapPatchReview({
        before: preview.before,
        after: preview.after,
        ops,
        warnings: preview.warnings,
    });
}

describe("补丁审阅引擎（T5-04）", () => {
    it("按功能 / 入口 / 库表 / 实例分组，并生成树形缩进与操作计数", () => {
        const review = buildReview();
        expect(review.counts).toMatchObject({ add: 7, link: 1, total: 8 });
        expect(review.groups.map((group) => group.id)).toEqual(["functions", "entries", "databases", "other"]);
        expect(review.items.map((item) => item.id)).toEqual([
            "op-0",
            "op-1",
            "op-2",
            "op-3",
            "op-4",
            "op-5",
            "op-6",
            "op-7",
        ]);

        const byIndex = new Map(review.items.map((item) => [item.opIndex, item]));
        expect(byIndex.get(0)).toMatchObject({
            group: "functions",
            kind: "add",
            title: "功能结构 库存管理",
            depth: 0,
            primaryNodeId: "n_func",
        });
        expect(byIndex.get(1)).toMatchObject({
            group: "other",
            title: "功能模块 库存查询",
            depth: 0,
            detail: "父级 设计实例",
        });
        expect(byIndex.get(2)).toMatchObject({
            group: "functions",
            title: "模块引用 库存查询",
            depth: 1,
            dependsOn: ["op-0", "op-1"],
        });
        expect(byIndex.get(2)?.detail).toContain("引用");
        expect(byIndex.get(2)?.detail).toContain("→ 库存查询");
        expect(byIndex.get(3)).toMatchObject({
            group: "other",
            title: "用户界面 库存列表",
            detail: "路由 /stock · 父级 设计实例",
        });
        expect(byIndex.get(4)).toMatchObject({
            group: "entries",
            title: "入口分组 库存入口",
            detail: "1 个界面引用 · 父级 入口模型",
        });
        expect(byIndex.get(5)).toMatchObject({
            group: "entries",
            title: "界面引用 库存列表",
            depth: 1,
            dependsOn: ["op-3", "op-4"],
        });
        expect(byIndex.get(6)).toMatchObject({
            group: "databases",
            title: "数据表 库存表",
            detail: "t_stock · 0 个字段 · 父级 主库",
        });
        expect(byIndex.get(7)).toMatchObject({
            group: "other",
            kind: "link",
            title: "读取 库存列表 → 库存表",
            dependsOn: ["op-3", "op-6"],
        });
    });

    it("引用依赖目标实例，链接依赖两端新增节点，勾选子项自动补齐依赖", () => {
        const review = buildReview();
        expect(review.items[2]?.dependsOn).toEqual(["op-0", "op-1"]);
        expect(review.items[5]?.dependsOn).toEqual(["op-3", "op-4"]);
        expect(review.items[7]?.dependsOn).toEqual(["op-3", "op-6"]);
        expect(mapPatchSelectionWithDependencies(review, ["op-7"])).toEqual(["op-3", "op-6", "op-7"]);
        expect(mapPatchSelectionToOpIndexes(review, ["op-7"])).toEqual([3, 6, 7]);
        expect(completeMapPatchOpIndexes(review, [7])).toEqual([3, 6, 7]);
    });

    it("取消父项会移除依赖它的子项、引用与链接", () => {
        const review = buildReview();
        const all = review.items.map((item) => item.id);
        const withoutGroup = mapPatchSelectionWithoutDependents(review, all, "op-0");
        expect(withoutGroup).toEqual(["op-1", "op-3", "op-4", "op-5", "op-6", "op-7"]);
        expect(mapPatchSelectionToOpIndexes(review, withoutGroup)).toEqual([1, 3, 4, 5, 6, 7]);

        const withoutUi = mapPatchSelectionWithoutDependents(review, all, "op-3");
        expect(withoutUi).toEqual(["op-0", "op-1", "op-2", "op-4", "op-6"]);
        expect(mapPatchSelectionToOpIndexes(review, withoutUi)).toEqual([0, 1, 2, 4, 6]);
    });

    it("反选后重新补全依赖，全选时反选为空", () => {
        const review = buildReview();
        const all = review.items.map((item) => item.id);
        expect(invertMapPatchSelection(review, all)).toEqual([]);
        expect(invertMapPatchSelection(review, [])).toEqual(all);
        expect(invertMapPatchSelection(review, ["op-0"])).toEqual(all);
    });

    it("警告映射到相关项并保留规则与路径", () => {
        const preview = createPreview(ops);
        const warning = {
            rule: "W-07" as const,
            severity: "warning" as const,
            message: "引用名称与目标实例不一致",
            path: `nodes.${entryUiRefId}.name`,
            nodeId: entryUiRefId,
        };
        const review = buildMapPatchReview({
            before: preview.before,
            after: preview.after,
            ops,
            warnings: [warning],
        });
        expect(review.warnings).toEqual([
            {
                rule: "W-07",
                severity: "warning",
                message: warning.message,
                path: warning.path,
                itemIds: ["op-5"],
            },
        ]);
        expect(review.items[5]).toMatchObject({ warning: true, warningMessages: [warning.message] });
        expect(review.items[3]?.warning).toBe(false);
        expect(review.items[7]?.warning).toBe(false);
        expect(review.items[0]?.warning).toBe(false);
    });

    it("对已有节点的修改按所在分支分组", () => {
        const updateOps: MapOp[] = [
            { op: "update", id: makeNodeId(3), set: { name: "订单列表 V2" } },
            { op: "update", id: makeNodeId(1), set: { name: "订单中心" } },
        ];
        const updatePreview = createPreview(updateOps);
        const review = buildMapPatchReview({
            before: updatePreview.before,
            after: updatePreview.after,
            ops: updateOps,
        });
        expect(review.groups.map((group) => group.id)).toEqual(["functions", "other"]);
        expect(review.items[0]).toMatchObject({
            kind: "update",
            group: "other",
            title: "用户界面 订单列表 V2",
            detail: expect.stringContaining("名称 订单列表 → 订单列表 V2"),
            primaryNodeId: makeNodeId(3),
        });
        expect(review.items[1]).toMatchObject({
            kind: "update",
            group: "functions",
            title: "功能结构 订单中心",
            primaryNodeId: makeNodeId(1),
        });
        expect(updatePreview.before.revision).toBe(0);
    });

    it("移动、删除、更新、链接与取消链接都有逐项说明", () => {
        const mixedOps: MapOp[] = [
            { op: "move", id: makeNodeId(3), parentId: "n_instances", index: 1 },
            { op: "unlink", id: makeLinkId(1) },
            { op: "remove", id: makeNodeId(8) },
            { op: "update", id: makeNodeId(9), set: { name: "订单管理 V2" } },
            { op: "link", link: { id: makeLinkId(102), type: "writes", from: makeNodeId(3), to: makeNodeId(7) } },
        ];
        const mixedPreview = createPreview(mixedOps);
        const review = buildMapPatchReview({
            before: mixedPreview.before,
            after: mixedPreview.after,
            ops: mixedOps,
        });
        expect(review.counts).toMatchObject({
            update: 1,
            move: 1,
            remove: 1,
            link: 1,
            unlink: 1,
            total: 5,
        });
        expect(review.items[0]).toMatchObject({
            kind: "move",
            group: "other",
            detail: "移动到「设计实例」",
            primaryNodeId: makeNodeId(3),
        });
        expect(review.items[1]).toMatchObject({
            kind: "unlink",
            group: "other",
            title: "读取 订单列表 → 订单表",
        });
        expect(review.items[2]).toMatchObject({ kind: "remove", group: "databases", title: "字段 id" });
        // 引用名称始终跟随目标实例，直接改引用名的操作不会生效。
        expect(review.items[3]).toMatchObject({ kind: "update", group: "functions", title: "模块引用 订单管理" });
        expect(review.items[4]).toMatchObject({
            kind: "link",
            title: "写入 订单列表 → 订单表",
            group: "other",
        });
    });
});
