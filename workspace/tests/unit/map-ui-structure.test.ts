import { describe, expect, it } from "vitest";
import { isChildTypeAllowed } from "../../src/design/rules";
import type { MapDocument, MapNode, MapNodeType } from "../../src/design/types";
import {
    UI_FIXED_NAMES,
    UI_STRUCTURE_TEMPLATE,
    isUiContentType,
    isUiFixedNodeType,
    isUiMethodType,
    isUiTextContainerType,
    isUiTextType,
    listUiLayouts,
    listUiMethods,
    listUiTexts,
    uiFixedName,
    uiTextContainerContent,
    uiTextContainerHasContent,
} from "../../src/design/ui-structure";
import {
    buildMapNewNodeOps,
    initialMapNewNodeFields,
    listMapChildTypeOptions,
} from "../../src/renderer/src/map/map-node-actions";
import { makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

function nodeByType(document: MapDocument, type: MapNodeType): MapNode {
    const found = Object.values(document.nodes).find((node) => node.type === type);
    if (!found) {
        throw new Error(`fixture 缺少 ${type} 节点`);
    }
    return found;
}

function addStructure(document: MapDocument, plan: ReturnType<typeof buildMapNewNodeOps>): Map<string, MapNode> {
    const byType = new Map<string, MapNode>();
    for (const op of plan.ops) {
        if (op.op !== "add" || !op.node.id) {
            continue;
        }
        const node = makeNode({
            id: op.node.id,
            type: op.node.type,
            name: op.node.name,
            parentId: op.parentId,
            order: 0,
        });
        document.nodes[node.id] = node;
        byType.set(node.type, node);
    }
    return byType;
}

describe("用户界面固定结构", () => {
    it("模板按参数变量、界面规则、界面事件三个固定分支生成", () => {
        expect(UI_STRUCTURE_TEMPLATE.map((spec) => spec.name)).toEqual(["参数变量", "界面规则", "界面事件"]);
        expect(UI_FIXED_NAMES).toMatchObject({
            uiParams: "参数变量",
            uiInputParam: "输入参数",
            uiOutputParam: "返回参数",
            uiVariable: "界面变量",
            uiEvents: "界面事件",
            uiRules: "界面规则",
        });
        expect(uiFixedName("uiLayout")).toBeNull();
        expect(uiFixedName("uiMethod")).toBeNull();
        expect(isUiFixedNodeType("uiVariable")).toBe(true);
        expect(isUiFixedNodeType("uiEvents")).toBe(true);
        expect(isUiFixedNodeType("uiLayout")).toBe(false);
        expect(isUiTextContainerType("uiOutputParam")).toBe(true);
        expect(isUiTextContainerType("uiRules")).toBe(false);
        expect(isUiTextType("uiText")).toBe(true);
        expect(isUiContentType("uiText")).toBe(true);
        // 界面方法名称由用户维护，因此不按固定内容类型豁免同级重名。
        expect(isUiContentType("uiMethod")).toBe(false);
        expect(isUiContentType("ui")).toBe(false);
        expect(isUiMethodType("uiMethod")).toBe(true);
        expect(isUiMethodType("uiLayout")).toBe(false);
    });

    it("新增用户界面时一次生成 8 个节点，返回参数默认带文本", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const fields = {
            ...initialMapNewNodeFields(document, group.id, "ui"),
            name: "订单看板",
            route: "/orders/board",
        };
        const plan = buildMapNewNodeOps(document, group.id, fields, makeNodeId(200));
        const added = plan.ops.filter((op) => op.op === "add");
        expect(added).toHaveLength(8);
        const byType = addStructure(document, plan);

        expect(byType.get("ui")?.name).toBe("订单看板");
        expect(byType.get("uiParams")?.name).toBe("参数变量");
        expect(byType.get("uiInputParam")?.name).toBe("输入参数");
        expect(byType.get("uiOutputParam")?.name).toBe("返回参数");
        expect(byType.get("uiVariable")?.name).toBe("界面变量");
        expect(byType.get("uiEvents")?.name).toBe("界面事件");
        expect(byType.get("uiRules")?.name).toBe("界面规则");

        const params = byType.get("uiParams");
        expect(byType.get("ui")?.id).toBe(plan.id);
        for (const type of ["uiInputParam", "uiOutputParam", "uiVariable"] as const) {
            const add = added.find((op) => op.op === "add" && op.node.type === type);
            expect(add?.op === "add" ? add.parentId : null).toBe(params?.id);
        }
        const eventsAdd = added.find((op) => op.op === "add" && op.node.type === "uiEvents");
        expect(eventsAdd?.op === "add" ? eventsAdd.parentId : null).toBe(plan.id);
        const rulesAdd = added.find((op) => op.op === "add" && op.node.type === "uiRules");
        expect(rulesAdd?.op === "add" ? rulesAdd.parentId : null).toBe(plan.id);
        expect(
            added
                .filter((op) => op.op === "add" && op.parentId === plan.id)
                .map((op) => (op.op === "add" ? op.node.type : "")),
        ).toEqual(["uiParams", "uiRules", "uiEvents"]);

        const outputParam = byType.get("uiOutputParam");
        const outputText = outputParam ? listUiTexts(document, outputParam.id) : [];
        expect(outputText).toHaveLength(1);
        expect(outputText[0]?.name).toBe("新文本");
        expect(outputParam && uiTextContainerContent(document, outputParam)).toBe("新文本");
        expect(outputParam && uiTextContainerHasContent(document, outputParam)).toBe(true);
        expect(new Set(added.map((op) => (op.op === "add" ? op.node.id : ""))).size).toBe(8);
    });

    it("固定结构只允许规则内的子类型，页面结构与界面方法由用户新增", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const fields = { ...initialMapNewNodeFields(document, group.id, "ui"), name: "订单看板" };
        const plan = buildMapNewNodeOps(document, group.id, fields, makeNodeId(210));
        const byType = addStructure(document, plan);
        const params = byType.get("uiParams");
        if (!params) {
            throw new Error("缺少参数变量节点");
        }

        expect(listMapChildTypeOptions(document, byType.get("ui")?.id ?? "")).toEqual([]);
        expect(listMapChildTypeOptions(document, params.id)).toEqual([]);
        for (const type of ["uiInputParam", "uiOutputParam", "uiVariable"] as const) {
            const node = byType.get(type);
            if (!node) {
                throw new Error(`缺少 ${type} 节点`);
            }
            expect(listMapChildTypeOptions(document, node.id).map((option) => option.type)).toEqual(
                type === "uiOutputParam" ? [] : ["uiText"],
            );
        }
        const events = byType.get("uiEvents");
        if (!events) {
            throw new Error("缺少界面事件节点");
        }
        expect(listMapChildTypeOptions(document, events.id).map((option) => option.type)).toEqual([
            "uiMethod",
            "functionPointRef",
        ]);
        const rules = byType.get("uiRules");
        if (!rules) {
            throw new Error("缺少界面规则节点");
        }
        expect(listMapChildTypeOptions(document, rules.id).map((option) => option.type)).toEqual(["uiLayout"]);

        const layout = makeNode({
            id: makeNodeId(211),
            type: "uiLayout",
            name: "查询栏",
            parentId: rules.id,
            order: 0,
        });
        document.nodes[layout.id] = layout;
        expect(listUiLayouts(document, rules.id).map((node) => node.name)).toEqual(["查询栏"]);
        expect(listMapChildTypeOptions(document, layout.id).map((option) => option.type)).toEqual([
            "uiLayout",
            "uiText",
        ]);
    });

    it("新增界面方法时一次生成与功能点一致的固定结构", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const uiPlan = buildMapNewNodeOps(
            document,
            group.id,
            { ...initialMapNewNodeFields(document, group.id, "ui"), name: "订单看板" },
            makeNodeId(220),
        );
        const uiNodes = addStructure(document, uiPlan);
        const events = uiNodes.get("uiEvents");
        if (!events) {
            throw new Error("缺少界面事件节点");
        }

        const fields = {
            ...initialMapNewNodeFields(document, events.id, "uiMethod"),
            name: "提交查询",
        };
        const plan = buildMapNewNodeOps(document, events.id, fields, makeNodeId(230));
        const added = plan.ops.filter((op) => op.op === "add");
        expect(added).toHaveLength(8);
        expect(added.flatMap((op) => (op.op === "add" ? [op.node.type] : []))).toEqual([
            "uiMethod",
            "functionBrief",
            "acceptanceCriteria",
            "processingLogic",
            "processingInput",
            "processingOutput",
            "functionPointText",
            "processingStep",
        ]);
        expect(added[0]).toMatchObject({ parentId: events.id, node: { name: "提交查询" } });
        const outputText = added.find((op) => op.op === "add" && op.node.type === "functionPointText");
        expect(outputText).toMatchObject({ node: { name: "新文本" } });

        addStructure(document, plan);
        const method = document.nodes[plan.id];
        if (!method) {
            throw new Error("缺少界面方法节点");
        }
        expect(listUiMethods(document, events.id).map((node) => node.name)).toEqual(["提交查询"]);
        // 固定结构已自动生成，父级不再提供重复新增入口。
        expect(listMapChildTypeOptions(document, method.id)).toEqual([]);
        // 领域规则仍允许界面方法复用功能点结构；自动生成后不再暴露新增入口。
        expect(isChildTypeAllowed("uiMethod", "functionBrief")).toBe(true);
        expect(isChildTypeAllowed("uiMethod", "acceptanceCriteria")).toBe(true);
        expect(isChildTypeAllowed("uiMethod", "processingLogic")).toBe(true);
        expect(isChildTypeAllowed("uiMethod", "uiText")).toBe(false);
        expect(uiFixedName("uiMethod")).toBeNull();
        expect(isUiFixedNodeType("uiMethod")).toBe(false);
    });
});
