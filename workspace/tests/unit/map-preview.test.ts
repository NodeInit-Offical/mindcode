import { afterEach, describe, expect, it } from "vitest";
import { MapService, buildMapPatchReview } from "../../src/design";
import type { MapOp } from "../../src/design/types";
import { buildMapPatchMarks, buildMapPatchPreviewDocument } from "../../src/renderer/src/map/map-preview";
import { createTemporaryMap, makeLinkId, makeNode, makeNodeId, makeValidDocument } from "./support/map-fixture";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function buildPreview(ops: MapOp[], document = makeValidDocument()) {
    const temp = createTemporaryMap(document);
    cleanups.push(temp.cleanup);
    const service = new MapService(temp.root);
    const preview = service.preview(ops);
    return {
        before: preview.before,
        after: preview.after,
        review: buildMapPatchReview({ before: preview.before, after: preview.after, ops }),
    };
}

describe("总图补丁画布预览（T5-05）", () => {
    it("为新增、修改、移动、删除的节点与链接生成画布标记", () => {
        const movedId = makeNodeId(9);
        const targetGroupId = makeNodeId(200);
        const updatedId = makeNodeId(4);
        const removedId = makeNodeId(8);
        const newLinkId = makeLinkId(102);
        const document = makeValidDocument();
        document.nodes[targetGroupId] = makeNode({
            id: targetGroupId,
            type: "functionGroup",
            name: "履约",
            parentId: "n_func",
            order: 1,
        });
        const ops: MapOp[] = [
            { op: "move", id: movedId, parentId: targetGroupId, index: 0 },
            { op: "unlink", id: makeLinkId(1) },
            { op: "remove", id: removedId, cascade: true },
            { op: "update", id: updatedId, set: { name: "订单入口 V2" } },
            { op: "link", link: { id: newLinkId, type: "writes", from: makeNodeId(3), to: makeNodeId(7) } },
        ];
        const { review } = buildPreview(ops, document);
        const marks = buildMapPatchMarks(review.preview);

        expect(marks.nodes.get(movedId)).toBe("move");
        expect(marks.nodes.get(updatedId)).toBe("update");
        expect(marks.nodes.get(removedId)).toBe("remove");
        expect(marks.links.get(makeLinkId(1))).toBe("remove");
        expect(marks.links.get(newLinkId)).toBe("add");
    });

    it("预览文档叠加新增项、采用修改后状态，并保留删除项用于虚线标记", () => {
        const movedId = makeNodeId(11);
        const targetGroupId = makeNodeId(201);
        const updatedId = makeNodeId(4);
        const removedId = makeNodeId(8);
        const newLinkId = makeLinkId(102);
        const document = makeValidDocument();
        document.nodes[targetGroupId] = makeNode({
            id: targetGroupId,
            type: "entryGroup",
            name: "履约",
            parentId: "n_entry",
            order: 1,
        });
        const ops: MapOp[] = [
            { op: "move", id: movedId, parentId: targetGroupId, index: 0 },
            { op: "unlink", id: makeLinkId(1) },
            { op: "remove", id: removedId, cascade: true },
            { op: "update", id: updatedId, set: { name: "订单入口 V2" } },
            { op: "link", link: { id: newLinkId, type: "writes", from: makeNodeId(3), to: makeNodeId(7) } },
        ];
        const { before, review } = buildPreview(ops, document);
        const preview = buildMapPatchPreviewDocument(before, review.preview);

        expect(preview.nodes[movedId]?.parentId).toBe(targetGroupId);
        expect(preview.nodes[updatedId]?.name).toBe("订单入口 V2");
        // 删除项在预览文档中保留 before 状态，由画布用红色虚线标记。
        expect(preview.nodes[removedId]).toBeDefined();
        expect(preview.links[newLinkId]?.type).toBe("writes");
        expect(preview.links[makeLinkId(1)]).toBeDefined();
        // 预览文档不写入磁盘：before 保持原 revision 与名称。
        expect(before.nodes[updatedId]?.name).not.toBe("订单入口 V2");
        expect(before.revision).toBe(0);
    });

    it("自动生成 id 的新增节点也能在画布预览中定位", () => {
        const ops: MapOp[] = [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "自动编号分组" } }];
        const { after, review } = buildPreview(ops);
        const added = Object.values(after.nodes).find((node) => node.name === "自动编号分组");
        expect(added).toBeDefined();
        expect(review.items[0]?.addedNodeId).toBe(added?.id);
        expect(review.preview.addedNodes.map((node) => node.id)).toContain(added?.id);
        expect(review.items[0]?.primaryNodeId).toBe("n_func");
    });
});
