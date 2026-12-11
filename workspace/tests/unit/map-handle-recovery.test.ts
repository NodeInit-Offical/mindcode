import { describe, expect, it } from "vitest";
import { type MapHandleRecoveryNode, collectStuckHandleNodeIds } from "../../src/renderer/src/map/map-handle-recovery";

const MEASURED = { width: 216, height: 48 };

function internalNode(
    id: string,
    options: {
        hidden?: boolean;
        measured?: { width?: number; height?: number };
        handleBounds?: unknown;
    } = {},
): MapHandleRecoveryNode {
    return {
        id,
        hidden: options.hidden,
        measured: options.measured ?? MEASURED,
        internals: { handleBounds: "handleBounds" in options ? options.handleBounds : { source: [], target: [] } },
    };
}

describe("collectStuckHandleNodeIds · React Flow 锚点竞态兜底", () => {
    it("只回收已测量但缺少锚点的可见节点", () => {
        const nodes = [
            internalNode("healthy"),
            internalNode("stuck", { handleBounds: undefined }),
            // 正常测量窗口：还没有尺寸，不应该触发重新测量。
            internalNode("measuring", { measured: { width: 0, height: 0 }, handleBounds: undefined }),
            internalNode("half-measured", { measured: { width: 216, height: 0 }, handleBounds: undefined }),
            internalNode("hidden", { hidden: true, handleBounds: undefined }),
            internalNode("no-key", { measured: {}, handleBounds: undefined }),
        ];

        expect(collectStuckHandleNodeIds(nodes)).toEqual(["stuck"]);
    });

    it("保持内部节点顺序，便于一次性批量重新测量", () => {
        const nodes = [
            internalNode("a", { handleBounds: undefined }),
            internalNode("b"),
            internalNode("c", { handleBounds: undefined }),
        ];

        expect(collectStuckHandleNodeIds(nodes)).toEqual(["a", "c"]);
    });

    it("空画布返回空数组", () => {
        expect(collectStuckHandleNodeIds([])).toEqual([]);
    });
});
