import { existsSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { type MapDocument, MapError, type MapNode, MapService, mapSnapshotFile } from "../../src/design";
import { createTemporaryMap, makeLinkId, makeNodeId, makeValidDocument, readMapFile } from "./support/map-fixture";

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
        now: () => new Date(Date.parse("2026-12-03T02:00:00.000Z") + tick++ * 1000),
        lock: { timeoutMs: 50, pollMs: 2, heartbeatMs: 0 },
        random: () => {
            tick += 1;
            return Uint8Array.from({ length: 10 }, (_, index) => (tick * 17 + index) % 256);
        },
    });
    return { temp, service };
}

function expectMapError(action: () => void, code?: MapError["code"]): MapError {
    let caught: unknown;
    try {
        action();
    } catch (error) {
        caught = error;
    }
    expect(caught).toBeInstanceOf(MapError);
    const error = caught as MapError;
    if (code) {
        expect(error.code).toBe(code);
    }
    return error;
}

describe("总图服务 · 新增节点", () => {
    it("生成 ULID、追加排序并写入 revision", () => {
        const { temp, service } = createService();
        const { node, result } = service.addNode("n_func", { type: "functionGroup", name: "  会员  " });
        expect(node.id).toMatch(/^n_[0-9A-HJKMNP-TV-Z]{26}$/);
        expect(node.name).toBe("会员");
        expect(node.parentId).toBe("n_func");
        expect(node.order).toBe(1);
        expect(node.fixed).toBe(false);
        expect(node.meta).toMatchObject({ code: "", status: "draft", version: "", tags: [] });
        expect(result.revision).toBe(1);
        expect(result.diff.addedNodes).toHaveLength(1);

        const written = readMapFile(temp.mapFile);
        expect(written.revision).toBe(1);
        expect(written.nodes[node.id]).toMatchObject({ name: "会员", parentId: "n_func" });
        expect(existsSync(mapSnapshotFile(service.paths.historyDir, 1))).toBe(true);
    });

    it("按 index 插入并重新编号同级 order", () => {
        const { service } = createService();
        const { node } = service.addNode("n_func", { type: "functionGroup", name: "会员" }, "user");
        const first = nodeByName(service.load().document, "订单");
        service.addNode("n_func", { type: "functionGroup", name: "报表", order: 0 }, "user");
        const document = service.load().document;
        expect(document.nodes[first.id]?.order).toBe(1);
        expect(document.nodes[node.id]?.order).toBe(2);
    });

    it("拒绝非法父级、重名、固定节点与保留类型且不落盘", () => {
        const { temp, service } = createService();
        const before = readMapFile(temp.mapFile);

        expectMapError(() => service.addNode("n_db", { type: "table", name: "越级表" }), "E_MAP_OP");
        expectMapError(() => service.addNode(makeNodeId(90), { type: "functionGroup", name: "孤儿" }), "E_MAP_OP");
        expectMapError(() => service.addNode("n_func", { type: "functionGroup", name: "订单" }), "E_MAP_OP");
        expectMapError(
            () => service.addNode("n_func", { type: "functionGroup", name: "固定", fixed: true }),
            "E_MAP_OP",
        );
        expectMapError(() => service.addNode("n_func", { type: "bogus" as never, name: "知识" }), "E_MAP_OP");
        expectMapError(() => service.addNode("n_func", { type: "functionGroup", name: "   " }), "E_MAP_OP");

        expect(readMapFile(temp.mapFile)).toEqual(before);
    });
});

describe("总图服务 · 更新节点", () => {
    it("更新名称、props 与 meta，并规范化标签", () => {
        const { service } = createService();
        const group = nodeByName(service.load().document, "订单");
        const { node } = service.updateNode(group.id, {
            name: "交易",
            props: { note: "核心" },
            meta: { code: "trade", tags: [" 核心 ", "核心", "P0"] },
        });
        expect(node.name).toBe("交易");
        expect(node.props).toEqual({ note: "核心" });
        expect(node.meta.code).toBe("trade");
        expect(node.meta.tags).toEqual(["核心", "P0"]);
        expect(node.updatedAt).not.toBe(group.updatedAt);
        expect(service.load().document.revision).toBe(1);
    });

    it("固定节点与根节点不可改名，同级重名被拒绝", () => {
        const { service } = createService();
        const group = nodeByName(service.load().document, "订单");
        expectMapError(() => service.updateNode("n_root", { name: "新项目名" }), "E_MAP_OP");
        expectMapError(() => service.updateNode("n_func", { name: "功能" }), "E_MAP_OP");
        const member = service.addNode("n_func", { type: "functionGroup", name: "会员" }).node;
        expectMapError(() => service.updateNode(member.id, { name: group.name }), "E_MAP_OP");
    });

    it("非法类型变更被校验器阻断并回滚", () => {
        const { temp, service } = createService();
        const before = readMapFile(temp.mapFile);
        const moduleId = makeNodeId(2);
        const error = expectMapError(() => service.updateNode(moduleId, { type: "functionPoint" }), "E_MAP_VALIDATION");
        expect(error.issues.some((issue) => issue.rule === "E-03")).toBe(true);
        expect(readMapFile(temp.mapFile)).toEqual(before);
    });

    it("可在已有错误的草案上修复并保留剩余错误", () => {
        const invalid = makeValidDocument();
        const entryRef = invalid.nodes[makeNodeId(11)];
        if (!entryRef) {
            throw new Error("测试夹具缺少入口界面引用");
        }
        Reflect.deleteProperty(entryRef.props, "instanceId");
        const { service } = createService(invalid);
        const before = service.validate();
        expect(before.errors.length).toBeGreaterThan(0);

        const result = service.addNode("n_instances", {
            type: "ui",
            name: "订单看板",
            props: { route: "/orders/board" },
            meta: { code: "OrderBoard" },
        });
        expect(result.result.revision).toBe(1);
        expect(result.result.errors.length).toBe(before.errors.length);
    });

    it("在已有错误的草案上引入新错误仍被阻断", () => {
        const invalid = makeValidDocument();
        const entryRef = invalid.nodes[makeNodeId(11)];
        if (!entryRef) {
            throw new Error("测试夹具缺少入口界面引用");
        }
        Reflect.deleteProperty(entryRef.props, "instanceId");
        const { service } = createService(invalid);
        expectMapError(() => service.addNode("n_db", { type: "table", name: "越级表" }), "E_MAP_OP");
        expect(service.load().document.revision).toBe(0);
    });
});

describe("总图服务 · 功能点结构", () => {
    function addFunctionPoint(service: MapService, moduleId: string): Record<string, string> {
        const ids = {
            point: makeNodeId(130),
            brief: makeNodeId(131),
            criteria: makeNodeId(132),
            logic: makeNodeId(133),
            input: makeNodeId(134),
            output: makeNodeId(135),
            step: makeNodeId(136),
        };
        service.apply([
            {
                op: "add",
                parentId: moduleId,
                node: { id: ids.point, type: "functionPoint", name: "查询订单", meta: { code: "QueryOrder" } },
            },
            { op: "add", parentId: ids.point, node: { id: ids.brief, type: "functionBrief", name: "简述" } },
            {
                op: "add",
                parentId: ids.point,
                node: { id: ids.criteria, type: "acceptanceCriteria", name: "验收标准" },
            },
            {
                op: "add",
                parentId: ids.point,
                node: { id: ids.logic, type: "processingLogic", name: "处理逻辑" },
            },
            { op: "add", parentId: ids.logic, node: { id: ids.input, type: "processingInput", name: "输入参数" } },
            { op: "add", parentId: ids.logic, node: { id: ids.output, type: "processingOutput", name: "返回参数" } },
            { op: "add", parentId: ids.logic, node: { id: ids.step, type: "processingStep", name: "处理步骤" } },
        ]);
        return ids;
    }

    it("固定结构可由一次补丁创建，固定节点内容可更新", () => {
        const { service } = createService();
        const moduleId = makeNodeId(2);
        const ids = addFunctionPoint(service, moduleId);
        expect(
            service
                .childrenOf(ids.point)
                .map((node) => node.type)
                .sort(),
        ).toEqual(["acceptanceCriteria", "functionBrief", "processingLogic"]);
        const brief = service.getNode(ids.brief);
        const updated = service.updateNode(ids.brief, { meta: { description: "按条件查询订单。" } });
        expect(updated.node.meta.description).toBe("按条件查询订单。");
        expect(brief?.name).toBe("简述");
        const renamed = service.updateNode(ids.point, { name: "查询订单列表" });
        expect(renamed.node.name).toBe("查询订单列表");
    });

    it("固定节点不可改名、改类型、移动或删除，功能点可级联删除", () => {
        const { service } = createService();
        const moduleId = makeNodeId(2);
        const ids = addFunctionPoint(service, moduleId);

        expectMapError(() => service.updateNode(ids.brief, { name: "说明" }), "E_MAP_OP");
        expectMapError(() => service.updateNode(ids.brief, { type: "processingStep" }), "E_MAP_OP");
        expectMapError(() => service.moveNode(ids.brief, ids.point), "E_MAP_OP");
        expectMapError(() => service.removeNode(ids.brief, true), "E_MAP_OP");
        expectMapError(() => service.moveNode(ids.point, ids.brief), "E_MAP_OP");

        const removed = service.removeNode(ids.point, true);
        expect(removed.removed).toHaveLength(7);
    });
});

describe("总图服务 · 用户界面结构", () => {
    function addUi(service: MapService, parentId: string): Record<string, string> {
        const ids = {
            ui: makeNodeId(150),
            params: makeNodeId(151),
            input: makeNodeId(152),
            output: makeNodeId(153),
            variable: makeNodeId(154),
            text: makeNodeId(155),
            events: makeNodeId(156),
            method: makeNodeId(157),
            rules: makeNodeId(158),
        };
        service.apply([
            {
                op: "add",
                parentId,
                node: {
                    id: ids.ui,
                    type: "ui",
                    name: "订单看板",
                    props: { route: "/orders/board" },
                    meta: { code: "OrderBoard" },
                },
            },
            { op: "add", parentId: ids.ui, node: { id: ids.params, type: "uiParams", name: "参数变量" } },
            { op: "add", parentId: ids.params, node: { id: ids.input, type: "uiInputParam", name: "输入参数" } },
            { op: "add", parentId: ids.params, node: { id: ids.output, type: "uiOutputParam", name: "返回参数" } },
            { op: "add", parentId: ids.params, node: { id: ids.variable, type: "uiVariable", name: "界面变量" } },
            { op: "add", parentId: ids.output, node: { id: ids.text, type: "uiText", name: "新文本" } },
            { op: "add", parentId: ids.ui, node: { id: ids.events, type: "uiEvents", name: "界面事件" } },
            { op: "add", parentId: ids.events, node: { id: ids.method, type: "uiMethod", name: "提交查询" } },
            { op: "add", parentId: ids.ui, node: { id: ids.rules, type: "uiRules", name: "界面规则" } },
        ]);
        return ids;
    }

    it("固定结构可由一次补丁创建，文本正文、界面方法与页面结构可编辑", () => {
        const { service } = createService();
        const ids = addUi(service, "n_instances");
        expect(
            service
                .childrenOf(ids.ui)
                .map((node) => node.type)
                .sort(),
        ).toEqual(["uiEvents", "uiParams", "uiRules"]);
        expect(
            service
                .childrenOf(ids.params)
                .map((node) => node.type)
                .sort(),
        ).toEqual(["uiInputParam", "uiOutputParam", "uiVariable"]);
        expect(
            service
                .childrenOf(ids.events)
                .map((node) => node.type)
                .sort(),
        ).toEqual(["uiMethod"]);

        const text = service.updateNode(ids.text, { name: "orders: Order[]" });
        expect(text.node.name).toBe("orders: Order[]");
        const text2 = service.addNode(ids.input, { type: "uiText", name: "orderId: string" });
        expect(text2.node.parentId).toBe(ids.input);
        const renamedUi = service.updateNode(ids.ui, { name: "订单看板页" });
        expect(renamedUi.node.name).toBe("订单看板页");
        const renamedMethod = service.updateNode(ids.method, { name: "重置筛选" });
        expect(renamedMethod.node.name).toBe("重置筛选");
        const layout = service.addNode(ids.rules, { type: "uiLayout", name: "查询栏" });
        expect(service.updateNode(layout.node.id, { name: "查询条件" }).node.name).toBe("查询条件");
    });

    it("固定结构不可改名、改类型、移动或删除，用户界面可级联删除", () => {
        const { service } = createService();
        const ids = addUi(service, "n_instances");

        expectMapError(() => service.updateNode(ids.params, { name: "参数" }), "E_MAP_OP");
        expectMapError(() => service.updateNode(ids.events, { name: "事件" }), "E_MAP_OP");
        expectMapError(() => service.updateNode(ids.input, { type: "uiVariable" }), "E_MAP_OP");
        expectMapError(() => service.moveNode(ids.rules, ids.params), "E_MAP_OP");
        expectMapError(() => service.removeNode(ids.output, true), "E_MAP_OP");

        const removed = service.removeNode(ids.ui, true);
        expect(removed.removed).toHaveLength(9);
    });
});

describe("总图服务 · 移动节点", () => {
    it("移动后更新父级与同级顺序", () => {
        const { service } = createService();
        service.addNode("n_func", { type: "functionGroup", name: "会员" });
        const document = service.load().document;
        const module = nodeByName(document, "订单管理");
        const target = nodeByName(document, "会员");
        const { node } = service.moveNode(module.id, target.id);
        expect(node.parentId).toBe(target.id);
        expect(node.order).toBe(0);
        expect(service.load().document.nodes[module.id]?.parentId).toBe(target.id);
    });

    it("拒绝移动到自身、后代、固定节点与非法类型父级", () => {
        const { service } = createService();
        const document = service.load().document;
        const group = nodeByName(document, "订单");
        const module = nodeByName(document, "订单管理");
        expectMapError(() => service.moveNode(group.id, group.id), "E_MAP_OP");
        expectMapError(() => service.moveNode(group.id, module.id), "E_MAP_OP");
        expectMapError(() => service.moveNode("n_func", "n_db"), "E_MAP_OP");
        expectMapError(() => service.moveNode(module.id, "n_func"), "E_MAP_OP");
        expect(service.load().document.revision).toBe(0);
    });
});

describe("总图服务 · 删除与 E-13", () => {
    it("删除叶子节点并重排同级顺序", () => {
        const { service } = createService();
        const document = service.load().document;
        const column = nodeByName(document, "id");
        const { removed } = service.removeNode(column.id);
        expect(removed.map((node) => node.id)).toEqual([column.id]);
        expect(service.load().document.nodes[column.id]).toBeUndefined();
    });

    it("未确认级联时拒绝删除子树并返回 E-13", () => {
        const { temp, service } = createService();
        const before = readMapFile(temp.mapFile);
        const table = nodeByName(before, "订单表");
        const error = expectMapError(() => service.removeNode(table.id), "E_MAP_OP");
        expect(error.issues.some((issue) => issue.rule === "E-13")).toBe(true);
        expect(readMapFile(temp.mapFile)).toEqual(before);
    });

    it("确认级联后删除子树与相关链接", () => {
        const { service } = createService();
        const table = nodeByName(service.load().document, "订单表");
        const { removed } = service.removeNode(table.id, true);
        expect(removed.some((node) => node.type === "table")).toBe(true);
        expect(removed.some((node) => node.type === "column")).toBe(true);
        const document = service.load().document;
        expect(document.nodes[table.id]).toBeUndefined();
        expect(Object.values(document.links).some((link) => link.to === table.id)).toBe(false);
    });

    it("固定节点不可删除", () => {
        const { service } = createService();
        expectMapError(() => service.removeNode("n_entry", true), "E_MAP_OP");
    });
});

describe("总图服务 · 链接", () => {
    function addSecondUi(service: MapService): string {
        const { node: instance } = service.addNode("n_instances", {
            type: "ui",
            name: "订单看板",
            props: { route: "/orders/board" },
            meta: { code: "OrderBoard" },
        });
        const { node: ref } = service.addNode(makeNodeId(4), {
            type: "uiRef",
            name: instance.name,
            props: { instanceId: instance.id },
        });
        return ref.id;
    }

    it("创建、重复创建与删除链接", () => {
        const { service } = createService();
        const document = service.load().document;
        const ui = document.nodes[makeNodeId(11)];
        if (!ui) {
            throw new Error("测试夹具缺少入口界面引用");
        }
        const otherUi = addSecondUi(service);
        const created = service.createLink({
            type: "navigates",
            from: ui.id,
            to: otherUi,
            props: { trigger: "click" },
        });
        expect(created.link.id).toMatch(/^l_[0-9A-HJKMNP-TV-Z]{26}$/);
        const linkCount = Object.keys(service.load().document.links).length;

        const repeated = service.createLink({
            type: "navigates",
            from: ui.id,
            to: otherUi,
            props: { trigger: "dblclick" },
        });
        expect(repeated.link.id).toBe(created.link.id);
        expect(Object.keys(service.load().document.links)).toHaveLength(linkCount);
        expect(service.load().document.links[created.link.id]?.props.trigger).toBe("dblclick");

        service.removeLink(created.link.id);
        expect(service.load().document.links[created.link.id]).toBeUndefined();
    });

    it("拒绝不存在的端点、非法类型组合与不存在的链接", () => {
        const { service } = createService();
        const document = service.load().document;
        const table = document.nodes[makeNodeId(7)];
        const ui = document.nodes[makeNodeId(3)];
        if (!table || !ui) {
            throw new Error("测试夹具缺少数据表或界面");
        }
        expectMapError(() => service.createLink({ type: "navigates", from: ui.id, to: makeNodeId(95) }), "E_MAP_OP");
        expectMapError(() => service.createLink({ type: "reads", from: table.id, to: ui.id }), "E_MAP_OP");
        expectMapError(() => service.removeLink(makeLinkId(96)), "E_MAP_OP");
    });
});

describe("总图服务 · 事务与并发", () => {
    it("补丁中任一操作失败时全部回滚", () => {
        const { temp, service } = createService();
        const before = readMapFile(temp.mapFile);
        expectMapError(
            () =>
                service.apply([
                    { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "临时分组" } },
                    { op: "add", parentId: "n_func", node: { type: "table", name: "非法表" } },
                ]),
            "E_MAP_OP",
        );
        expect(readMapFile(temp.mapFile)).toEqual(before);
        expect(service.load().document.revision).toBe(0);
    });

    it("expectedRevision 不匹配时拒绝写入", () => {
        const { service } = createService();
        expectMapError(
            () =>
                service.apply(
                    [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "会员" } }],
                    "user",
                    { expectedRevision: 3 },
                ),
            "E_MAP_CONFLICT",
        );
        expect(service.load().document.revision).toBe(0);
    });

    it("sortChildren 重排完整列表并拒绝不完整列表", () => {
        const { service } = createService();
        const first = service.addNode("n_func", { type: "functionGroup", name: "会员" }).node;
        const second = service.addNode("n_func", { type: "functionGroup", name: "报表" }).node;
        const original = nodeByName(service.load().document, "订单");
        service.sortChildren("n_func", [second.id, first.id, original.id]);
        const document = service.load().document;
        expect(document.nodes[second.id]?.order).toBe(0);
        expect(document.nodes[original.id]?.order).toBe(2);
        expectMapError(() => service.sortChildren("n_func", [second.id]), "E_MAP_OP");
    });

    it("级联删除表及其链接后不影响入口引用", () => {
        const { service } = createService();
        const document = service.load().document;
        const table = nodeByName(document, "订单表");
        const ui = document.nodes[makeNodeId(3)];
        const entry = document.nodes[makeNodeId(11)];
        if (!ui || !entry) {
            throw new Error("测试夹具缺少界面或入口引用");
        }
        service.removeNode(table.id, true);
        expect(service.load().document.nodes[entry.id]?.props.instanceId).toBe(ui.id);
        expect(service.load().document.revision).toBe(1);
    });
});

describe("总图服务 · 摘要与详情", () => {
    it("summary、tree、nodeDetail 与搜索使用同一索引", () => {
        const { service } = createService();
        const summary = service.summary(1);
        expect(summary.revision).toBe(0);
        expect(summary.nodeCount).toBe(15);
        expect(summary.linkCount).toBe(2);
        expect(summary.branches.find((branch) => branch.id === "n_func")?.count).toBe(3);
        expect(summary.byType.ui).toBe(1);

        const tree = service.tree(undefined, 2);
        expect(tree?.node.id).toBe("n_root");
        expect(tree?.children).toHaveLength(4);
        expect(tree?.children[0]?.children.length).toBeGreaterThan(0);

        const group = nodeByName(service.load().document, "订单");
        const detail = service.nodeDetail(group.id);
        expect(detail?.path.map((node) => node.id)).toEqual(["n_root", "n_func", group.id]);
        expect(detail?.children.map((node) => node.name)).toEqual(["订单管理", "订单列表"]);
        expect(detail?.validation).toEqual([]);

        expect(service.searchNodes("orders").map((node) => node.name)).toEqual(["订单列表"]);
        expect(service.searchNodes("订单").length).toBeGreaterThanOrEqual(2);
        expect(service.searchNodes("  ")).toEqual([]);
    });
});

describe("总图服务 · 历史", () => {
    it("补丁记录 actor、标签与快照", () => {
        const { service } = createService();
        const result = service.apply(
            [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "会员" } }],
            "agent",
            { message: "新增会员分组" },
        );
        expect(result.actor).toBe("agent");
        expect(result.message).toBe("新增会员分组");
        const history = service.history();
        expect(history[0]).toMatchObject({
            revision: 1,
            actor: "agent",
            label: "新增会员分组",
            changedNodes: 1,
        });
        expect(service.restore(0).after.revision).toBe(2);
        expect(service.load().document.nodes[result.diff.addedNodes[0]?.id ?? ""]).toBeUndefined();
    });
});
