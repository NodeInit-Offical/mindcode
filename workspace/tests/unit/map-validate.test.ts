import { describe, expect, it } from "vitest";
import {
    type MapDocument,
    type MapNode,
    type MapValidationReport,
    issuesForNode,
    validateMapDocument,
} from "../../src/design";
import { makeLink, makeLinkId, makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

function nodeByName(document: MapDocument, name: string): MapNode {
    const node = Object.values(document.nodes).find((item) => item.name === name);
    if (!node) {
        throw new Error(`测试夹具缺少节点：${name}`);
    }
    return node;
}

function errorRules(report: MapValidationReport): string[] {
    return report.errors.map((issue) => issue.rule);
}

function warningRules(report: MapValidationReport): string[] {
    return report.warnings.map((issue) => issue.rule);
}

function addNode(document: MapDocument, node: MapNode): void {
    document.nodes[node.id] = node;
}

describe("总图校验 · 合法样例", () => {
    it("最小合法总图没有 error 与 warning", () => {
        const report = validateMapDocument(makeValidDocument());
        expect(report.errors).toEqual([]);
        expect(report.warnings).toEqual([]);
        expect(report.ok).toBe(true);
        expect(report.counts.nodes).toBe(Object.keys(makeValidDocument().nodes).length);
        expect(report.counts.links).toBe(2);
        expect(report.counts.byType.functionGroup).toBe(1);
    });
});

describe("总图校验 · E-01 根节点与固定分支", () => {
    it("缺少固定分支", () => {
        const document = makeValidDocument();
        document.nodes = Object.fromEntries(Object.entries(document.nodes).filter(([id]) => id !== "n_func"));
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-01");
        expect(report.errors.some((issue) => issue.path === "nodes.n_func")).toBe(true);
    });

    it("固定分支类型错误", () => {
        const document = makeValidDocument();
        const branch = document.nodes.n_func;
        if (!branch) {
            throw new Error("夹具缺少 n_func");
        }
        branch.type = "functionGroup";
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-01");
        expect(report.errors.some((issue) => issue.nodeId === "n_func" && issue.field === "type")).toBe(true);
    });

    it("出现第二个根节点或 project 节点", () => {
        const document = makeValidDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(90),
                type: "project",
                name: "第二个项目",
                parentId: null,
                order: 9,
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-01");
    });
});

describe("总图校验 · E-02 父子引用与环", () => {
    it("父节点不存在", () => {
        const document = makeValidDocument();
        const group = nodeByName(document, "订单");
        group.parentId = makeNodeId(99);
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-02");
        expect(report.errors.some((issue) => issue.nodeId === group.id && issue.field === "parentId")).toBe(true);
    });

    it("节点以自身为父节点", () => {
        const document = makeValidDocument();
        const group = nodeByName(document, "订单");
        group.parentId = group.id;
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-02");
    });

    it("两个节点互为父节点形成环", () => {
        const document = makeValidDocument();
        const group = nodeByName(document, "订单");
        const a = makeNodeId(91);
        const b = makeNodeId(92);
        addNode(document, makeNode({ id: a, type: "functionGroup", name: "节点 A", parentId: b, order: 5 }));
        addNode(document, makeNode({ id: b, type: "functionGroup", name: "节点 B", parentId: a, order: 0 }));
        group.parentId = "n_func";
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-02");
    });
});

describe("总图校验 · E-03 父子类型", () => {
    it("数据表不能直接挂在库表模型下", () => {
        const document = makeValidDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(80),
                type: "table",
                name: "越级表",
                parentId: "n_db",
                order: 1,
                props: { physicalName: "t_skip" },
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-03");
    });
});

describe("总图校验 · E-04 同级重名", () => {
    it("忽略大小写与首尾空格后重名", () => {
        const document = makeValidDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(82),
                type: "functionGroup",
                name: "  订单 ",
                parentId: "n_func",
                order: 5,
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-04");
    });
});

describe("总图校验 · E-05 固定节点", () => {
    it("固定分支被改名", () => {
        const document = makeValidDocument();
        const branch = document.nodes.n_func;
        if (!branch) {
            throw new Error("夹具缺少 n_func");
        }
        branch.name = "功能";
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-05");
        expect(report.errors.some((issue) => issue.nodeId === "n_func" && issue.field === "name")).toBe(true);
    });

    it("普通节点被错误标记为固定节点", () => {
        const document = makeValidDocument();
        const group = nodeByName(document, "订单");
        group.fixed = true;
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-05");
    });
});

describe("总图校验 · 用户界面固定结构不参与命名校验", () => {
    function addUi(document: MapDocument, parentId: string): Record<string, MapNode> {
        const ui = makeNode({
            id: makeNodeId(300),
            type: "ui",
            name: "订单看板",
            parentId,
            order: 0,
            props: { route: "/orders/board" },
        });
        const params = makeNode({
            id: makeNodeId(301),
            type: "uiParams",
            name: "参数变量",
            parentId: ui.id,
            order: 0,
        });
        const input = makeNode({
            id: makeNodeId(302),
            type: "uiInputParam",
            name: "输入参数",
            parentId: params.id,
            order: 0,
        });
        const output = makeNode({
            id: makeNodeId(303),
            type: "uiOutputParam",
            name: "返回参数",
            parentId: params.id,
            order: 1,
        });
        const textA = makeNode({
            id: makeNodeId(304),
            type: "uiText",
            name: "orderId: string",
            parentId: input.id,
            order: 0,
        });
        const textB = makeNode({
            id: makeNodeId(305),
            type: "uiText",
            name: "orderId: string",
            parentId: input.id,
            order: 1,
        });
        const rules = makeNode({
            id: makeNodeId(306),
            type: "uiRules",
            name: "界面规则",
            parentId: ui.id,
            order: 2,
        });
        const events = makeNode({
            id: makeNodeId(307),
            type: "uiEvents",
            name: "界面事件",
            parentId: ui.id,
            order: 1,
        });
        const method = makeNode({
            id: makeNodeId(308),
            type: "uiMethod",
            name: "提交查询",
            parentId: events.id,
            order: 0,
        });
        for (const node of [ui, params, input, output, textA, textB, rules, events, method]) {
            addNode(document, node);
        }
        return { ui, params, input, output, textA, textB, rules, events, method };
    }

    it("文本条目允许同级重复名称，固定结构不触发 W-06", () => {
        const document = makeValidDocument();
        const nodes = addUi(document, "n_instances");
        const report = validateMapDocument(document);
        expect(errorRules(report)).not.toContain("E-04");
        for (const node of [
            nodes.params,
            nodes.input,
            nodes.output,
            nodes.textA,
            nodes.textB,
            nodes.events,
            nodes.method,
            nodes.rules,
        ]) {
            const rules = issuesForNode(report, node.id).map((issue) => issue.rule);
            expect(rules).not.toContain("E-04");
            expect(rules).not.toContain("W-06");
        }
    });

    it("界面方法名称由用户维护，同级重名仍然报告 E-04", () => {
        const document = makeValidDocument();
        const nodes = addUi(document, "n_instances");
        const duplicate = makeNode({
            id: makeNodeId(309),
            type: "uiMethod",
            name: "提交查询",
            parentId: nodes.events.id,
            order: 1,
        });
        addNode(document, duplicate);
        const report = validateMapDocument(document);
        expect(issuesForNode(report, duplicate.id).some((issue) => issue.rule === "E-04")).toBe(true);
    });

    it("页面结构由用户命名，同级重名仍然报告 E-04", () => {
        const document = makeValidDocument();
        const nodes = addUi(document, "n_instances");
        const first = makeNode({
            id: makeNodeId(310),
            type: "uiLayout",
            name: "查询栏",
            parentId: nodes.rules.id,
            order: 0,
        });
        const second = makeNode({
            id: makeNodeId(311),
            type: "uiLayout",
            name: "查询栏",
            parentId: nodes.rules.id,
            order: 1,
        });
        addNode(document, first);
        addNode(document, second);
        const report = validateMapDocument(document);
        expect(issuesForNode(report, second.id).some((issue) => issue.rule === "E-04")).toBe(true);
    });
});

describe("总图校验 · 功能点固定结构不参与校验", () => {
    function addFunctionPoint(document: MapDocument, moduleId: string): Record<string, MapNode> {
        const point = makeNode({
            id: makeNodeId(120),
            type: "functionPoint",
            name: "查询订单",
            parentId: moduleId,
            order: 0,
        });
        const brief = makeNode({
            id: makeNodeId(121),
            type: "functionBrief",
            name: "简述",
            parentId: point.id,
            order: 0,
            meta: { description: "按条件查询订单列表。" },
        });
        const criteria = makeNode({
            id: makeNodeId(122),
            type: "acceptanceCriteria",
            name: "验收标准",
            parentId: point.id,
            order: 1,
        });
        const criterion = makeNode({
            id: makeNodeId(123),
            type: "functionPointText",
            name: "查询结果按创建时间倒序。",
            parentId: criteria.id,
            order: 0,
        });
        const logic = makeNode({
            id: makeNodeId(124),
            type: "processingLogic",
            name: "处理逻辑",
            parentId: point.id,
            order: 2,
        });
        const input = makeNode({
            id: makeNodeId(125),
            type: "processingInput",
            name: "输入参数",
            parentId: logic.id,
            order: 0,
            meta: { description: "keyword: string" },
        });
        const output = makeNode({
            id: makeNodeId(126),
            type: "processingOutput",
            name: "返回参数",
            parentId: logic.id,
            order: 1,
            meta: { description: "orders: Order[]" },
        });
        const step = makeNode({
            id: makeNodeId(127),
            type: "processingStep",
            name: "处理步骤",
            parentId: logic.id,
            order: 2,
            meta: { description: "1. 校验参数\n2. 查询并返回列表" },
        });
        for (const node of [point, brief, criteria, criterion, logic, input, output, step]) {
            addNode(document, node);
        }
        return { point, brief, criteria, criterion, logic, input, output, step };
    }

    it("完整结构与内容不产生功能点错误或警告", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        addFunctionPoint(document, module.id);
        const report = validateMapDocument(document);
        expect(errorRules(report)).not.toContain("E-14");
        expect(errorRules(report)).not.toContain("E-15");
        expect(warningRules(report)).not.toContain("W-09");
        // 固定结构「输入参数 / 返回参数」名称相近，但不属于用户命名冲突。
        expect(warningRules(report)).not.toContain("W-06");
    });

    it("缺少处理步骤不再报告 E-14", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        const nodes = addFunctionPoint(document, module.id);
        delete document.nodes[nodes.step.id];
        const report = validateMapDocument(document);
        expect(errorRules(report)).not.toContain("E-14");
    });

    it("固定节点改名不再报告 E-15", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        const nodes = addFunctionPoint(document, module.id);
        nodes.brief.name = "说明";
        nodes.input.name = "入参";
        const report = validateMapDocument(document);
        expect(errorRules(report)).not.toContain("E-15");
    });

    it("简述、验收标准或处理逻辑为空不再报告 W-09", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        const nodes = addFunctionPoint(document, module.id);
        nodes.brief.meta = { ...nodes.brief.meta, description: "" };
        delete document.nodes[nodes.criterion.id];
        nodes.input.meta = { ...nodes.input.meta, description: "" };
        nodes.output.meta = { ...nodes.output.meta, description: "" };
        nodes.step.meta = { ...nodes.step.meta, description: "" };
        const report = validateMapDocument(document);
        expect(warningRules(report)).not.toContain("W-09");
    });

    it("同一容器内的文本条目允许重名或近似名称", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        const nodes = addFunctionPoint(document, module.id);
        for (const [index, name] of ["结果为空时提示", "结果为空时提示", "结果为空时提示2"].entries()) {
            addNode(
                document,
                makeNode({
                    id: makeNodeId(160 + index),
                    type: "functionPointText",
                    name,
                    parentId: nodes.criteria.id,
                    order: index,
                }),
            );
        }
        const report = validateMapDocument(document);
        expect(errorRules(report)).not.toContain("E-04");
        expect(warningRules(report)).not.toContain("W-06");
    });
});

describe("总图校验 · E-03 功能模块与 UI 并列", () => {
    it("功能模块不能再包含功能模块子节点", () => {
        const document = makeValidDocument();
        const module = nodeByName(document, "订单管理");
        addNode(
            document,
            makeNode({
                id: makeNodeId(83),
                type: "functionModule",
                name: "订单子模块",
                parentId: module.id,
                order: 1,
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-03");
        expect(report.errors.some((issue) => issue.nodeId === makeNodeId(83))).toBe(true);
    });
});

describe("总图校验 · E-07 UI 路由", () => {
    it("UI 路由为空", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        ui.props = { ...ui.props, route: "  " };
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-07");
        expect(report.errors.some((issue) => issue.nodeId === ui.id && issue.field === "props.route")).toBe(true);
    });

    it("UI 路由重复", () => {
        const document = makeValidDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(84),
                type: "ui",
                name: "订单详情",
                parentId: "n_instances",
                order: 2,
                props: { route: "/orders" },
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-07");
    });
});

describe("总图校验 · E-18 实例引用", () => {
    it("引用指向不存在的实例", () => {
        const document = makeValidDocument();
        const ref = document.nodes[makeNodeId(9)];
        if (!ref) {
            throw new Error("夹具缺少模块引用");
        }
        ref.props = { ...ref.props, instanceId: makeNodeId(98) };
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-18");
        expect(report.errors.some((issue) => issue.nodeId === ref.id && issue.field === "props.instanceId")).toBe(true);
    });

    it("引用目标类型不匹配", () => {
        const document = makeValidDocument();
        const ref = document.nodes[makeNodeId(10)];
        if (!ref) {
            throw new Error("夹具缺少界面引用");
        }
        ref.props = { ...ref.props, instanceId: makeNodeId(2) };
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-18");
    });

    it("引用名称与目标实例不一致时给出 W-07", () => {
        const document = makeValidDocument();
        const ref = document.nodes[makeNodeId(9)];
        if (!ref) {
            throw new Error("夹具缺少模块引用");
        }
        ref.name = "旧模块名";
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-07");
        expect(report.warnings.some((issue) => issue.nodeId === ref.id && issue.field === "name")).toBe(true);
    });
});

describe("总图校验 · E-10 / E-11 库表", () => {
    it("同一数据库内表名重复（忽略大小写）", () => {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        addNode(
            document,
            makeNode({
                id: makeNodeId(86),
                type: "table",
                name: "订单表副本",
                parentId: database.id,
                order: 1,
                props: { physicalName: "T_ORDER" },
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-10");
    });

    it("同表内字段名重复", () => {
        const document = makeValidDocument();
        const table = nodeByName(document, "订单表");
        addNode(
            document,
            makeNode({
                id: makeNodeId(87),
                type: "column",
                name: "ID 副本",
                parentId: table.id,
                order: 1,
                props: { name: "ID", dataType: "bigint" },
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-10");
    });

    it("索引引用不存在的字段", () => {
        const document = makeValidDocument();
        const table = nodeByName(document, "订单表");
        addNode(
            document,
            makeNode({
                id: makeNodeId(88),
                type: "index",
                name: "idx_missing",
                parentId: table.id,
                order: 2,
                props: { name: "idx_missing", columns: ["missing"] },
            }),
        );
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-11");
        expect(report.errors.some((issue) => issue.nodeId === makeNodeId(88) && issue.field === "props.columns")).toBe(
            true,
        );
    });
});

describe("总图校验 · E-12 链接", () => {
    it("链接端点不存在", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        const id = makeLinkId(90);
        document.links[id] = makeLink({
            id,
            type: "reads",
            from: ui.id,
            to: makeNodeId(97),
        });
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-12");
        expect(report.errors.some((issue) => issue.linkId === id)).toBe(true);
    });

    it("链接类型组合非法", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        const table = nodeByName(document, "订单表");
        const id = makeLinkId(91);
        document.links[id] = makeLink({ id, type: "reads", from: table.id, to: ui.id });
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-12");
    });

    it("重复链接", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        const table = nodeByName(document, "订单表");
        const id = makeLinkId(92);
        document.links[id] = makeLink({ id, type: "reads", from: ui.id, to: table.id });
        const report = validateMapDocument(document);
        expect(errorRules(report)).toContain("E-12");
    });
});

describe("总图校验 · W-03~W-07", () => {
    it("W-03 数据表未被链接", () => {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        addNode(
            document,
            makeNode({
                id: makeNodeId(90),
                type: "table",
                name: "孤立表",
                parentId: database.id,
                order: 1,
                props: { physicalName: "t_isolated" },
            }),
        );
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-03");
    });

    it("W-04 数据表无主键", () => {
        const document = makeValidDocument();
        const column = nodeByName(document, "id");
        column.props = { ...column.props, primaryKey: false };
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-04");
    });

    it("W-05 外键字段类型不一致", () => {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        const targetTableId = makeNodeId(91);
        addNode(
            document,
            makeNode({
                id: targetTableId,
                type: "table",
                name: "客户表",
                parentId: database.id,
                order: 1,
                props: { physicalName: "t_customer" },
            }),
        );
        addNode(
            document,
            makeNode({
                id: makeNodeId(92),
                type: "column",
                name: "name",
                parentId: targetTableId,
                order: 0,
                props: { name: "name", dataType: "varchar", primaryKey: true },
            }),
        );
        const table = nodeByName(document, "订单表");
        const linkId = makeLinkId(93);
        document.links[linkId] = makeLink({
            id: linkId,
            type: "fk",
            from: table.id,
            to: targetTableId,
            props: { fromColumns: ["id"], toColumns: ["name"] },
        });
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-05");
    });

    it("W-06 同级名称疑似重复", () => {
        const document = makeValidDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(94),
                type: "functionGroup",
                name: "订单A",
                parentId: "n_func",
                order: 1,
            }),
        );
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-06");
    });

    it("W-07 引用名称与目标实例名称不一致", () => {
        const document = makeValidDocument();
        const ref = document.nodes[makeNodeId(10)];
        if (!ref) {
            throw new Error("测试夹具缺少功能图界面引用");
        }
        ref.name = "订单清单";
        const report = validateMapDocument(document);
        expect(warningRules(report)).toContain("W-07");
        expect(report.warnings.some((issue) => issue.nodeId === ref.id)).toBe(true);
    });
});

describe("总图校验 · strict 与定位", () => {
    it("strict 模式把警告视为不通过", () => {
        const document = makeValidDocument();
        const database = nodeByName(document, "主库");
        addNode(
            document,
            makeNode({
                id: makeNodeId(95),
                type: "table",
                name: "孤立表",
                parentId: database.id,
                order: 1,
                props: { physicalName: "t_orphan" },
            }),
        );
        const normal = validateMapDocument(document);
        const strict = validateMapDocument(document, { strict: true });
        expect(normal.errors).toHaveLength(0);
        expect(normal.warnings.length).toBeGreaterThan(0);
        expect(normal.ok).toBe(true);
        expect(strict.ok).toBe(false);
        expect(strict.strict).toBe(true);
    });

    it("问题包含节点 id、字段与 JSON 路径", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        ui.props = { ...ui.props, route: "" };
        const report = validateMapDocument(document);
        const issue = report.errors.find((item) => item.rule === "E-07");
        expect(issue).toMatchObject({
            nodeId: ui.id,
            field: "props.route",
            path: `nodes.${ui.id}.props.route`,
            severity: "error",
        });
    });
});

describe("总图校验 · 1000 节点性能", () => {
    it("1000+ 节点校验小于 500ms", () => {
        const document = makeValidDocument();
        const groupCount = 20;
        const moduleCount = 10;
        const uiCount = 4;
        let nodeIndex = 100;
        for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
            const groupId = makeNodeId(nodeIndex);
            nodeIndex += 1;
            addNode(
                document,
                makeNode({
                    id: groupId,
                    type: "functionGroup",
                    name: `性能分组 ${groupIndex}`,
                    parentId: "n_func",
                    order: groupIndex + 1,
                }),
            );
            for (let moduleIndex = 0; moduleIndex < moduleCount; moduleIndex += 1) {
                const moduleId = makeNodeId(nodeIndex);
                nodeIndex += 1;
                addNode(
                    document,
                    makeNode({
                        id: moduleId,
                        type: "functionModule",
                        name: `性能模块 ${groupIndex}-${moduleIndex}`,
                        parentId: groupId,
                        order: moduleIndex,
                    }),
                );
                for (let uiIndex = 0; uiIndex < uiCount; uiIndex += 1) {
                    addNode(
                        document,
                        makeNode({
                            id: makeNodeId(nodeIndex),
                            type: "ui",
                            name: `性能界面 ${groupIndex}-${moduleIndex}-${uiIndex}`,
                            parentId: groupId,
                            order: moduleCount + moduleIndex * uiCount + uiIndex,
                            props: { route: `/perf/${groupIndex}/${moduleIndex}/${uiIndex}` },
                        }),
                    );
                    nodeIndex += 1;
                }
            }
        }
        expect(Object.keys(document.nodes).length).toBeGreaterThanOrEqual(1000);

        const startedAt = performance.now();
        const report = validateMapDocument(document);
        const elapsed = performance.now() - startedAt;
        expect(report.counts.nodes).toBeGreaterThanOrEqual(1000);
        expect(elapsed).toBeLessThan(500);
    });
});

describe("总图校验 · 问题辅助", () => {
    it("issuesForNode 只返回指定节点的问题", () => {
        const document = makeValidDocument();
        const ui = nodeByName(document, "订单列表");
        ui.props = { ...ui.props, route: "" };
        const report = validateMapDocument(document);
        const issues = issuesForNode(report, ui.id);
        expect(issues.length).toBeGreaterThan(0);
        expect(issues.every((issue) => issue.nodeId === ui.id || issue.path.includes(`.${ui.id}.`))).toBe(true);
    });
});
