import { describe, expect, it } from "vitest";
import { mapToolFocusNodeId } from "../../src/renderer/src/map/map-tool-focus";

describe("总图工具调用定位（T5-05）", () => {
    it("map_read / map_review 使用参数中的节点 id", () => {
        expect(mapToolFocusNodeId({ name: "map_read", input: { view: "node", id: "n_order" } })).toBe("n_order");
        expect(mapToolFocusNodeId({ name: "map_review", input: { nodeId: "n_module" } })).toBe("n_module");
        expect(mapToolFocusNodeId({ name: "map_read", input: { view: "summary" } })).toBeNull();
    });

    it("map_patch 优先取补丁涉及的节点或新增父级", () => {
        expect(
            mapToolFocusNodeId({
                name: "map_patch",
                input: { ops: [{ op: "update", id: "n_order", set: { name: "订单 V2" } }] },
            }),
        ).toBe("n_order");
        expect(
            mapToolFocusNodeId({
                name: "map_patch",
                input: {
                    ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
                },
            }),
        ).toBe("n_func");
        expect(
            mapToolFocusNodeId({
                name: "map_patch",
                input: {
                    ops: [
                        { op: "add", parentId: "n_func", node: { id: "n_stock", type: "functionGroup", name: "库存" } },
                    ],
                },
            }),
        ).toBe("n_stock");
        expect(
            mapToolFocusNodeId({
                name: "map_patch",
                input: { ops: [{ op: "link", link: { from: "n_ui", to: "n_table", type: "reads" } }] },
            }),
        ).toBe("n_ui");
    });

    it("非总图工具与缺少参数时返回 null", () => {
        expect(mapToolFocusNodeId({ name: "fs_write", input: { path: "README.md" } })).toBeNull();
        expect(mapToolFocusNodeId({ name: "map_patch", input: {} })).toBeNull();
        expect(mapToolFocusNodeId({ name: "map_patch" })).toBeNull();
    });
});
