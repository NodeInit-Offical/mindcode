import { describe, expect, it } from "vitest";
import {
    functionPointNodeContent,
    functionPointSectionContent,
    functionPointSectionHasContent,
    isFunctionPointTextType,
    listFunctionPointTexts,
} from "../../src/design/function-point";
import type { MapDocument, MapNode } from "../../src/design/types";
import { makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

function addNode(document: MapDocument, node: MapNode): MapNode {
    document.nodes[node.id] = node;
    return node;
}

function makeFunctionPointDocument(): {
    document: MapDocument;
    point: MapNode;
    criteria: MapNode;
    input: MapNode;
    output: MapNode;
    step: MapNode;
} {
    const document = makeValidDocument();
    const point = addNode(
        document,
        makeNode({
            id: makeNodeId(140),
            type: "functionPoint",
            name: "查询订单",
            parentId: makeNodeId(2),
            order: 0,
        }),
    );
    const criteria = addNode(
        document,
        makeNode({
            id: makeNodeId(141),
            type: "acceptanceCriteria",
            name: "验收标准",
            parentId: point.id,
            order: 1,
        }),
    );
    const logic = addNode(
        document,
        makeNode({
            id: makeNodeId(142),
            type: "processingLogic",
            name: "处理逻辑",
            parentId: point.id,
            order: 2,
        }),
    );
    const input = addNode(
        document,
        makeNode({
            id: makeNodeId(143),
            type: "processingInput",
            name: "输入参数",
            parentId: logic.id,
            order: 0,
            meta: { description: "keyword: string" },
        }),
    );
    const output = addNode(
        document,
        makeNode({
            id: makeNodeId(144),
            type: "processingOutput",
            name: "返回参数",
            parentId: logic.id,
            order: 1,
        }),
    );
    const step = addNode(
        document,
        makeNode({
            id: makeNodeId(145),
            type: "processingStep",
            name: "处理步骤",
            parentId: logic.id,
            order: 2,
        }),
    );
    return { document, point, criteria, input, output, step };
}

describe("功能点文本子节点", () => {
    it("识别无边框文本类型，并按同级顺序列出文本节点", () => {
        const { document, criteria } = makeFunctionPointDocument();
        expect(isFunctionPointTextType("functionPointText")).toBe(true);
        expect(isFunctionPointTextType("functionBrief")).toBe(false);

        const second = addNode(
            document,
            makeNode({
                id: makeNodeId(146),
                type: "functionPointText",
                name: "按更新时间倒序",
                parentId: criteria.id,
                order: 1,
            }),
        );
        const first = addNode(
            document,
            makeNode({
                id: makeNodeId(147),
                type: "functionPointText",
                name: "按创建时间倒序",
                parentId: criteria.id,
                order: 0,
            }),
        );
        expect(listFunctionPointTexts(document, criteria.id).map((item) => item.id)).toEqual([first.id, second.id]);
    });

    it("正文优先取文本子节点，旧版描述作为兼容回退", () => {
        const { document, criteria, input, output, step } = makeFunctionPointDocument();
        addNode(
            document,
            makeNode({
                id: makeNodeId(148),
                type: "functionPointText",
                name: "结果为空时提示",
                parentId: criteria.id,
                order: 0,
            }),
        );
        expect(functionPointSectionContent(document, criteria)).toBe("结果为空时提示");
        expect(functionPointSectionHasContent(document, criteria)).toBe(true);

        // 没有文本子节点时仍读取旧版描述。
        expect(functionPointSectionContent(document, input)).toBe("keyword: string");
        expect(functionPointSectionHasContent(document, input)).toBe(true);

        addNode(
            document,
            makeNode({
                id: makeNodeId(149),
                type: "functionPointText",
                name: "pageSize: number",
                parentId: input.id,
                order: 0,
            }),
        );
        expect(functionPointSectionContent(document, input)).toBe("pageSize: number");

        addNode(
            document,
            makeNode({
                id: makeNodeId(150),
                type: "functionPointText",
                name: "success: boolean",
                parentId: output.id,
                order: 0,
            }),
        );
        addNode(
            document,
            makeNode({
                id: makeNodeId(151),
                type: "functionPointText",
                name: "1. 校验参数",
                parentId: step.id,
                order: 0,
            }),
        );
        addNode(
            document,
            makeNode({
                id: makeNodeId(152),
                type: "functionPointText",
                name: "2. 查询并返回列表",
                parentId: step.id,
                order: 1,
            }),
        );
        expect(functionPointSectionContent(document, output)).toBe("success: boolean");
        expect(functionPointSectionContent(document, step)).toBe("1. 校验参数\n2. 查询并返回列表");
        expect(functionPointSectionHasContent(document, step)).toBe(true);
    });

    it("验收标准只认文本子节点，空描述不再单独视为有内容", () => {
        const { document, criteria } = makeFunctionPointDocument();
        criteria.meta = { ...criteria.meta, description: "旧版正文" };
        expect(listFunctionPointTexts(document, criteria.id)).toEqual([]);
        expect(functionPointSectionHasContent(document, criteria)).toBe(false);

        const text = addNode(
            document,
            makeNode({
                id: makeNodeId(153),
                type: "functionPointText",
                name: "按创建时间倒序",
                parentId: criteria.id,
                order: 0,
            }),
        );
        expect(functionPointSectionHasContent(document, criteria)).toBe(true);
        expect(functionPointNodeContent(text)).toBe("按创建时间倒序");
        expect(functionPointNodeContent(criteria)).toBe("旧版正文");
    });
});
