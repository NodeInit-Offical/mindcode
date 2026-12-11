import { describe, expect, it } from "vitest";
import type { MapDocument, MapNode, MapNodeType } from "../../src/design/types";
import {
    buildMapCopyPlan,
    buildMapCreateLinkOp,
    buildMapFunctionPointTextOp,
    buildMapNewNodeOps,
    buildMapRefOp,
    buildMapReferencePastePlan,
    buildMapSiblingReorderOp,
    canMapAddChild,
    createMapEntityId,
    createMapNodeId,
    findMapDuplicateLink,
    initialMapNewNodeFields,
    listMapChildTypeOptions,
    listMapLinkTargets,
    listMapLinkTypeOptions,
    mapDeleteImpact,
    mapNewNodeProps,
    mapReferencePasteType,
    validateMapLinkDraft,
    validateMapNewNodeFields,
} from "../../src/renderer/src/map/map-node-actions";
import { makeLinkId, makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

const CROCKFORD_ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function nodeByType(document: MapDocument, type: MapNodeType): MapNode {
    const found = Object.values(document.nodes).find((node) => node.type === type);
    if (!found) {
        throw new Error(`fixture 缺少 ${type} 节点`);
    }
    return found;
}

function addNode(
    document: MapDocument,
    input: {
        id: string;
        type: MapNodeType;
        name: string;
        parentId: string;
        order: number;
        props?: Record<string, unknown>;
    },
): void {
    document.nodes[input.id] = makeNode({
        id: input.id,
        type: input.type,
        name: input.name,
        parentId: input.parentId,
        order: input.order,
        props: input.props,
    });
}

describe("map-node-actions", () => {
    it("生成浏览器安全的 n_/l_ ULID，长度与字符集符合 schema", () => {
        const time = 1_764_000_000_000;
        const random = new Uint8Array(10).fill(7);
        const first = createMapEntityId("n", time, random);
        const second = createMapEntityId("n", time, new Uint8Array(10).fill(8));
        expect(first).toMatch(/^n_/);
        expect(first.slice(2)).toMatch(CROCKFORD_ID);
        expect(first).toHaveLength(28);
        expect(first).not.toBe(second);
        expect(createMapEntityId("n", time, random)).toBe(first);
        expect(createMapNodeId()).toMatch(/^n_[0-9A-HJKMNP-TV-Z]{26}$/);
    });

    it("按父类型过滤新增类型：功能模块只新增功能点，固定结构不重复新增", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const module = nodeByType(document, "functionModule");
        const rootOptions = listMapChildTypeOptions(document, "n_root");
        expect(rootOptions).toEqual([]);
        expect(canMapAddChild(document, "n_root")).toBe(false);
        expect(canMapAddChild(document, "n_func")).toBe(true);
        expect(canMapAddChild(document, "n_instances")).toBe(true);
        expect(listMapChildTypeOptions(document, module.id).map((option) => option.type)).toEqual(["functionPoint"]);
        expect(canMapAddChild(document, module.id)).toBe(true);
        expect(listMapChildTypeOptions(document, "n_func").map((option) => option.type)).toEqual(["functionGroup"]);
        expect(listMapChildTypeOptions(document, "n_instances").map((option) => option.type)).toEqual([
            "functionModule",
            "ui",
        ]);
        expect(listMapChildTypeOptions(document, "n_entry").map((option) => option.type)).toEqual(["entryGroup"]);

        const options = listMapChildTypeOptions(document, group.id);
        expect(options.map((option) => option.type).sort()).toEqual(["functionGroup", "functionModuleRef", "uiRef"]);
        expect(options.every((option) => option.disabled === false)).toBe(true);

        const pointId = makeNodeId(40);
        const criteriaId = makeNodeId(41);
        const logicId = makeNodeId(42);
        addNode(document, {
            id: pointId,
            type: "functionPoint",
            name: "查询订单",
            parentId: module.id,
            order: 0,
        });
        addNode(document, {
            id: criteriaId,
            type: "acceptanceCriteria",
            name: "验收标准",
            parentId: pointId,
            order: 1,
        });
        addNode(document, {
            id: logicId,
            type: "processingLogic",
            name: "处理逻辑",
            parentId: pointId,
            order: 2,
        });
        expect(listMapChildTypeOptions(document, pointId)).toEqual([]);
        expect(listMapChildTypeOptions(document, logicId)).toEqual([]);
        expect(listMapChildTypeOptions(document, criteriaId).map((option) => option.type)).toEqual([
            "functionPointText",
        ]);
        expect(listMapChildTypeOptions(document, criteriaId).map((option) => option.label)).toEqual(["新建文本"]);
    });

    it("文本容器直接新增无边框文本节点并保持同级名称唯一", () => {
        const document = makeValidDocument();
        const module = nodeByType(document, "functionModule");
        const pointId = makeNodeId(50);
        const criteriaId = makeNodeId(51);
        addNode(document, {
            id: pointId,
            type: "functionPoint",
            name: "查询订单",
            parentId: module.id,
            order: 0,
        });
        addNode(document, {
            id: criteriaId,
            type: "acceptanceCriteria",
            name: "验收标准",
            parentId: pointId,
            order: 1,
        });
        addNode(document, {
            id: makeNodeId(52),
            type: "functionPointText",
            name: "新文本",
            parentId: criteriaId,
            order: 0,
        });
        addNode(document, {
            id: makeNodeId(53),
            type: "functionPointText",
            name: "新文本 2",
            parentId: criteriaId,
            order: 1,
        });

        expect(initialMapNewNodeFields(document, criteriaId, "functionPointText").name).toBe("新文本 3");
        expect(buildMapFunctionPointTextOp(document, criteriaId)).toMatchObject({
            op: "add",
            parentId: criteriaId,
            node: { type: "functionPointText", name: "新文本 3" },
        });
    });

    it("新增字段初始值与同级唯一化", () => {
        const document = makeValidDocument();
        const database = nodeByType(document, "database");
        addNode(document, {
            id: makeNodeId(20),
            type: "table",
            name: "新表",
            parentId: database.id,
            order: 1,
            props: { physicalName: "new_table" },
        });

        const fields = initialMapNewNodeFields(document, database.id, "table");
        expect(fields.name).toMatch(/^新数据表/);
        expect(fields.physicalName).toBe("new_table_copy");

        const instanceBranch = nodeByType(document, "instanceModel");
        const moduleFields = initialMapNewNodeFields(document, instanceBranch.id, "functionModule");
        expect(moduleFields.name).toMatch(/^新功能模块/);
        expect(moduleFields.instanceId).toBe("");
        expect(moduleFields.code).toBe("");

        const group = nodeByType(document, "functionGroup");
        const refFields = initialMapNewNodeFields(document, group.id, "uiRef");
        expect(refFields.name).toMatch(/^新界面引用/);
        expect(refFields.instanceId).toBe("");

        const uiFields = initialMapNewNodeFields(document, instanceBranch.id, "ui");
        expect(uiFields.route).not.toBe("/orders");
        expect(uiFields.route).toMatch(/^\/new-page/);
    });

    it("校验新增节点：父级、类型、同级名称、引用目标与 UI 路由查重", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const instanceBranch = nodeByType(document, "instanceModel");
        const ui = nodeByType(document, "ui");

        const rootFields = initialMapNewNodeFields(document, group.id, "uiRef");
        expect(validateMapNewNodeFields(document, "n_root", rootFields)).toEqual([
            { field: "parentId", message: "根节点下只能保留四个固定分支，不能手动新增子节点" },
        ]);

        const duplicateRoute = {
            ...initialMapNewNodeFields(document, instanceBranch.id, "ui"),
            name: "新界面",
            route: "/orders",
        };
        expect(validateMapNewNodeFields(document, instanceBranch.id, duplicateRoute)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ field: "props.route", message: expect.stringContaining("路由已被") }),
            ]),
        );

        const duplicateName = {
            ...initialMapNewNodeFields(document, instanceBranch.id, "functionModule"),
            name: "订单管理",
        };
        expect(validateMapNewNodeFields(document, instanceBranch.id, duplicateName)).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ field: "name", message: expect.stringContaining("订单管理") }),
            ]),
        );

        const missingTarget = initialMapNewNodeFields(document, group.id, "uiRef");
        expect(validateMapNewNodeFields(document, group.id, missingTarget)).toEqual(
            expect.arrayContaining([{ field: "props.instanceId", message: "请选择一个已存在的目标实例" }]),
        );

        const validRef = { ...missingTarget, name: ui.name, instanceId: ui.id };
        expect(validateMapNewNodeFields(document, group.id, validRef)).toEqual([]);

        const wrongTarget = { ...missingTarget, instanceId: makeNodeId(2) };
        expect(validateMapNewNodeFields(document, group.id, wrongTarget)).toEqual(
            expect.arrayContaining([{ field: "props.instanceId", message: "请选择一个已存在的目标实例" }]),
        );

        const illegalType = { ...initialMapNewNodeFields(document, "n_entry", "entryGroup"), type: "table" as const };
        expect(validateMapNewNodeFields(document, "n_entry", illegalType)).toEqual([
            { field: "type", message: "「入口模型」不能包含「数据表」" },
        ]);
    });

    it("新增引用时写入 instanceId 并使用目标实例名称", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");

        const moduleFields = {
            ...initialMapNewNodeFields(document, group.id, "functionModuleRef"),
            name: module.name,
            instanceId: module.id,
        };
        expect(mapNewNodeProps(moduleFields)).toEqual({ instanceId: module.id });
        const plan = buildMapNewNodeOps(document, group.id, moduleFields, makeNodeId(30));
        expect(plan.id).toBe(makeNodeId(30));
        expect(plan.ops).toEqual([
            {
                op: "add",
                parentId: group.id,
                node: {
                    id: makeNodeId(30),
                    type: "functionModuleRef",
                    name: module.name,
                    props: { instanceId: module.id },
                },
            },
        ]);

        const uiFields = {
            ...initialMapNewNodeFields(document, "n_entry", "uiRef"),
            name: ui.name,
            instanceId: ui.id,
        };
        expect(buildMapRefOp(document, makeNodeId(4), "uiRef", ui.id, makeNodeId(31))).toEqual({
            op: "add",
            parentId: makeNodeId(4),
            node: { id: makeNodeId(31), type: "uiRef", name: ui.name, props: { instanceId: ui.id } },
        });
        expect(mapNewNodeProps(uiFields)).toEqual({ instanceId: ui.id });
    });

    it("新增功能点时一次生成固定结构，复制时随子树整体复制", () => {
        const document = makeValidDocument();
        const module = nodeByType(document, "functionModule");
        const fields = {
            ...initialMapNewNodeFields(document, module.id, "functionPoint"),
            name: "查询订单",
        };
        const plan = buildMapNewNodeOps(document, module.id, fields, makeNodeId(50));
        const added = plan.ops.filter((op) => op.op === "add");
        expect(added).toHaveLength(8);
        const byType = new Map(added.map((op) => (op.op === "add" ? [op.node.type, op.node] : [null, null])));
        expect(byType.get("functionPoint")?.name).toBe("查询订单");
        expect(byType.get("functionBrief")?.name).toBe("简述");
        expect(byType.get("acceptanceCriteria")?.name).toBe("验收标准");
        expect(byType.get("processingLogic")?.name).toBe("处理逻辑");
        expect(byType.get("processingInput")?.name).toBe("输入参数");
        expect(byType.get("processingOutput")?.name).toBe("返回参数");
        expect(byType.get("processingStep")?.name).toBe("处理步骤");
        const logic = byType.get("processingLogic");
        for (const type of ["processingInput", "processingOutput", "processingStep"] as const) {
            const add = added.find((op) => op.op === "add" && op.node.type === type);
            expect(add?.op === "add" ? add.parentId : null).toBe(logic?.id);
        }
        // 返回参数默认带一个空白文本节点，名称使用“新文本”以满足非空约束。
        const outputText = added.find((op) => op.op === "add" && op.node.type === "functionPointText");
        expect(outputText?.op === "add" ? outputText.parentId : null).toBe(byType.get("processingOutput")?.id);
        expect(outputText?.op === "add" ? outputText.node.name : "").toBe("新文本");
        expect(new Set(added.map((op) => (op.op === "add" ? op.node.id : ""))).size).toBe(8);

        for (const op of added) {
            if (op.op !== "add") {
                continue;
            }
            const nodeId = op.node.id;
            if (!nodeId) {
                throw new Error("构建功能点结构时必须生成节点 id");
            }
            document.nodes[nodeId] = makeNode({
                id: nodeId,
                type: op.node.type,
                name: op.node.name,
                parentId: op.parentId,
                order: 0,
            });
        }
        const copy = buildMapCopyPlan(document, plan.id);
        expect(copy?.nodeCount).toBe(8);
        expect(copy?.ops.filter((op) => op.op === "add")).toHaveLength(8);
        expect(buildMapCopyPlan(document, byType.get("functionBrief")?.id ?? "")).toBeNull();
    });

    it("删除影响包含后代与链接，固定节点不可删除", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");
        const impact = mapDeleteImpact(document, group.id);
        expect(impact).toMatchObject({
            node: group,
            directChildren: 2,
            linkCount: 0,
            requiresTypedConfirmation: true,
        });
        expect(impact?.descendants.map((node) => node.id).sort()).toEqual([makeNodeId(9), makeNodeId(10)].sort());
        // 模块与界面实例各自带一条库表链接，删除时需要提示影响。
        expect(mapDeleteImpact(document, module.id)?.linkCount).toBe(1);
        expect(mapDeleteImpact(document, module.id)?.requiresTypedConfirmation).toBe(true);
        expect(mapDeleteImpact(document, ui.id)?.linkCount).toBe(1);
        // 引用节点没有后代与链接，可以直接删除。
        expect(mapDeleteImpact(document, makeNodeId(11))).toMatchObject({
            directChildren: 0,
            linkCount: 0,
            requiresTypedConfirmation: false,
        });
        expect(mapDeleteImpact(document, "n_root")).toBeNull();
        expect(mapDeleteImpact(document, "n_func")).toBeNull();
        expect(mapDeleteImpact(document, "n_missing")).toBeNull();
    });

    it("复制子树时生成新 id、保留引用目标与唯一化属性", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");
        const moduleRef = nodeByType(document, "functionModuleRef");

        const plan = buildMapCopyPlan(document, group.id);
        expect(plan).not.toBeNull();
        expect(plan?.nodeCount).toBe(3);
        // 模块引用与界面引用没有子树内链接，库表链接都在实例上，不复制。
        expect(plan?.linkCount).toBe(0);
        expect(plan?.rootName).toContain("订单 副本");
        expect(plan?.ops.filter((op) => op.op === "add")).toHaveLength(3);

        const added = plan?.ops.filter((op) => op.op === "add") ?? [];
        const rootAdd = added.find((op) => op.op === "add" && op.parentId === group.parentId);
        expect(rootAdd).toMatchObject({ node: { type: "functionGroup", name: plan?.rootName } });
        const addedIds: string[] = [];
        for (const op of added) {
            if (op.op === "add" && op.node.id) {
                addedIds.push(op.node.id);
            }
        }
        const newIds = new Set(addedIds);
        expect(newIds.size).toBe(3);
        for (const id of newIds) {
            expect(id).toMatch(/^n_[0-9A-HJKMNP-TV-Z]{26}$/);
            expect(document.nodes[id]).toBeUndefined();
        }

        const copiedUi = buildMapCopyPlan(document, ui.id);
        const copiedUiAdd = copiedUi?.ops.find((op) => op.op === "add");
        expect(copiedUiAdd && copiedUiAdd.op === "add" ? copiedUiAdd.node.props?.route : null).toBe("/orders-copy");
        expect(plan?.ops.some((op) => op.op === "link")).toBe(false);

        const copiedRef = buildMapCopyPlan(document, moduleRef.id);
        const refAdd = copiedRef?.ops.find((op) => op.op === "add");
        expect(refAdd && refAdd.op === "add" ? refAdd.node.props?.instanceId : null).toBe(module.id);

        const entryGroup = nodeByType(document, "entryGroup");
        const entryPlan = buildMapCopyPlan(document, entryGroup.id);
        expect(entryPlan?.nodeCount).toBe(2);
        const entryRefAdd = entryPlan?.ops.find((op) => op.op === "add" && op.node.type === "uiRef");
        expect(entryRefAdd && entryRefAdd.op === "add" ? entryRefAdd.node.props?.instanceId : null).toBe(ui.id);
        expect(buildMapCopyPlan(document, "n_root")).toBeNull();
    });

    it("同级排序生成 move index，跨级与固定节点返回 null", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const second = makeNodeId(21);
        addNode(document, {
            id: second,
            type: "functionGroup",
            name: "会员",
            parentId: "n_func",
            order: 1,
        });
        expect(buildMapSiblingReorderOp(document, group.id, second)).toEqual({
            op: "move",
            id: group.id,
            parentId: "n_func",
            index: 1,
        });
        expect(buildMapSiblingReorderOp(document, second, group.id)).toEqual({
            op: "move",
            id: second,
            parentId: "n_func",
            index: 0,
        });
        expect(buildMapSiblingReorderOp(document, group.id, group.id)).toBeNull();
        expect(buildMapSiblingReorderOp(document, "n_func", second)).toBeNull();
        expect(buildMapSiblingReorderOp(document, group.id, "n_func")).toBeNull();
    });

    it("链接类型按端点规则过滤并统计可选目标", () => {
        const document = makeValidDocument();
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");
        const functionUiRef = document.nodes[makeNodeId(10)];
        const table = nodeByType(document, "table");
        const typeOption = (nodeId: string, type: string) =>
            listMapLinkTypeOptions(document, nodeId).find((option) => option.type === type);

        expect(typeOption(module.id, "crud")).toMatchObject({ disabled: false, targetCount: 1 });
        expect(typeOption(module.id, "navigates")).toMatchObject({
            disabled: true,
            reason: expect.stringContaining("不能作为"),
        });

        expect(typeOption(ui.id, "navigates")).toMatchObject({ disabled: true });
        expect(typeOption(ui.id, "reads")).toMatchObject({ disabled: false, targetCount: 1 });
        expect(typeOption(ui.id, "writes")).toMatchObject({ disabled: false, targetCount: 1 });

        if (!functionUiRef) {
            throw new Error("夹具缺少功能图界面引用");
        }
        expect(typeOption(functionUiRef.id, "navigates")).toMatchObject({ disabled: false, targetCount: 1 });
        expect(typeOption(table.id, "fk")).toMatchObject({ disabled: true });

        const rootOptions = listMapLinkTypeOptions(document, "n_root");
        expect(rootOptions).toHaveLength(5);
        expect(rootOptions.every((option) => option.disabled)).toBe(true);
        expect(rootOptions[0]?.reason).toBe("固定节点不可编辑链接");
        expect(listMapLinkTypeOptions(document, "n_missing")).toEqual([]);
    });

    it("链接目标按类型过滤、排除自身并标记跨模型与重复", () => {
        const document = makeValidDocument();
        const ui = nodeByType(document, "ui");
        const table = nodeByType(document, "table");
        const database = nodeByType(document, "database");
        const functionUiRef = nodeByType(document, "uiRef");

        const reads = listMapLinkTargets(document, ui.id, "reads");
        expect(reads).toHaveLength(1);
        expect(reads[0]).toMatchObject({
            node: table,
            lane: "table",
            crossModel: true,
            duplicate: true,
        });
        expect(reads[0]?.path).toContain("订单");
        expect(listMapLinkTargets(document, ui.id, "navigates")).toEqual([]);

        const navigates = listMapLinkTargets(document, functionUiRef.id, "navigates");
        expect(navigates).toHaveLength(1);
        expect(navigates[0]).toMatchObject({
            node: document.nodes[makeNodeId(11)],
            lane: "entry",
            crossModel: true,
            duplicate: false,
        });

        const secondTable = makeNodeId(21);
        addNode(document, {
            id: secondTable,
            type: "table",
            name: "会员表",
            parentId: database.id,
            order: 1,
            props: { physicalName: "t_member" },
        });
        const fkTargets = listMapLinkTargets(document, table.id, "fk");
        expect(fkTargets.map((option) => option.node.id)).toEqual([secondTable]);
        expect(fkTargets[0]).toMatchObject({ crossModel: false, duplicate: false });
    });

    it("校验链接端点与重复，并生成 link 补丁", () => {
        const document = makeValidDocument();
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");
        const table = nodeByType(document, "table");
        const functionUiRef = document.nodes[makeNodeId(10)];
        const entryUiRef = document.nodes[makeNodeId(11)];

        expect(validateMapLinkDraft(document, { type: "reads", from: ui.id, to: table.id })).toBe("同类型链接已存在");
        expect(validateMapLinkDraft(document, { type: "writes", from: ui.id, to: table.id })).toBeNull();
        expect(validateMapLinkDraft(document, { type: "writes", from: ui.id, to: ui.id })).toBe("不能连接节点自身");

        if (!functionUiRef || !entryUiRef) {
            throw new Error("夹具缺少界面引用");
        }
        expect(
            validateMapLinkDraft(document, { type: "navigates", from: functionUiRef.id, to: entryUiRef.id }),
        ).toBeNull();
        expect(validateMapLinkDraft(document, { type: "navigates", from: ui.id, to: entryUiRef.id })).toContain(
            "不能连接",
        );
        expect(validateMapLinkDraft(document, { type: "crud", from: module.id, to: ui.id })).toContain("不能连接");
        expect(findMapDuplicateLink(document, "reads", ui.id, table.id)?.id).toBe(makeLinkId(1));
        expect(findMapDuplicateLink(document, "writes", ui.id, table.id)).toBeNull();

        const op = buildMapCreateLinkOp(
            document,
            { type: "writes", from: ui.id, to: table.id, props: { trigger: "click" } },
            () => makeLinkId(9),
        );
        expect(op).toEqual({
            op: "link",
            link: {
                id: makeLinkId(9),
                type: "writes",
                from: ui.id,
                to: table.id,
                props: { trigger: "click" },
            },
        });
    });

    it("链接 id 与已有记录冲突时重试生成", () => {
        const document = makeValidDocument();
        const ui = nodeByType(document, "ui");
        const table = nodeByType(document, "table");
        const candidates = [makeLinkId(1), makeLinkId(2), makeLinkId(9), makeLinkId(10)];
        let index = 0;
        const op = buildMapCreateLinkOp(
            document,
            { type: "writes", from: ui.id, to: table.id },
            () => candidates[index++] ?? makeLinkId(99),
        );
        expect(op.link.id).toBe(makeLinkId(9));
        expect(index).toBe(3);
    });

    it("模块/界面实例粘贴到分组时转换为引用，实例保持原位", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const entryGroup = nodeByType(document, "entryGroup");
        const module = nodeByType(document, "functionModule");
        const ui = nodeByType(document, "ui");
        const moduleRef = nodeByType(document, "functionModuleRef");

        expect(mapReferencePasteType(document, module.id, group.id)).toBe("functionModuleRef");
        expect(mapReferencePasteType(document, ui.id, group.id)).toBe("uiRef");
        expect(mapReferencePasteType(document, ui.id, entryGroup.id)).toBe("uiRef");
        // 目标本身可以容纳实例时保持普通粘贴/移动，不做隐式转换。
        expect(mapReferencePasteType(document, module.id, "n_instances")).toBeNull();
        // 入口分组不接收模块引用；引用节点也不会再次转引用。
        expect(mapReferencePasteType(document, module.id, entryGroup.id)).toBeNull();
        expect(mapReferencePasteType(document, moduleRef.id, group.id)).toBeNull();

        const plan = buildMapReferencePastePlan(document, module.id, group.id, makeNodeId(70));
        expect(plan).toMatchObject({
            rootId: makeNodeId(70),
            rootName: "订单管理",
            nodeCount: 1,
            refType: "functionModuleRef",
            instanceId: module.id,
        });
        expect(plan?.ops).toEqual([
            {
                op: "add",
                parentId: group.id,
                node: {
                    id: makeNodeId(70),
                    type: "functionModuleRef",
                    name: "订单管理",
                    props: { instanceId: module.id },
                },
            },
        ]);
        // 只新增引用，不移动或删除实例本身。
        expect(plan?.ops.some((op) => op.op === "move" || op.op === "remove")).toBe(false);
        expect(buildMapReferencePastePlan(document, module.id, entryGroup.id)).toBeNull();
    });

    it("界面实例复制后粘贴为引用可重复创建", () => {
        const document = makeValidDocument();
        const group = nodeByType(document, "functionGroup");
        const ui = nodeByType(document, "ui");

        const first = buildMapReferencePastePlan(document, ui.id, group.id, makeNodeId(71));
        const second = buildMapReferencePastePlan(document, ui.id, group.id, makeNodeId(72));
        expect(first?.ops[0]).toMatchObject({
            parentId: group.id,
            node: { type: "uiRef", props: { instanceId: ui.id } },
        });
        expect(second?.ops[0]).toMatchObject({
            parentId: group.id,
            node: { type: "uiRef", props: { instanceId: ui.id } },
        });
        // 计划本身不落盘，实例节点保持不变。
        expect(document.nodes[ui.id]?.parentId).toBe("n_instances");
        expect(document.nodes[makeNodeId(71)]).toBeUndefined();
    });
});
