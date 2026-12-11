import { buildMapIndex, isDescendantOf } from "../../../design/indexes";
import { isChildTypeAllowed } from "../../../design/rules";
import type { MapDocument, MapNode } from "../../../design/types";
import { MAP_NODE_TYPE_LABELS } from "./map-graph";

export interface MapDropCandidate {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface MapDropPoint {
    x: number;
    y: number;
}

export type MapDropFailure = "fixed" | "no-target" | "same-parent" | "descendant" | "invalid-parent" | "missing";

export type MapDropResult = { ok: true; target: MapNode } | { ok: false; code: MapDropFailure; reason: string };

function contains(candidate: MapDropCandidate, point: MapDropPoint): boolean {
    return (
        point.x >= candidate.x &&
        point.x <= candidate.x + candidate.width &&
        point.y >= candidate.y &&
        point.y <= candidate.y + candidate.height
    );
}

/**
 * 拖动落点判定：选择包含落点、面积最小（最深层）的节点作为新父级。
 * 规则全部复用领域层，避免画布与 `map_patch` 出现两套父子语义。
 */
export function resolveMapDrop(input: {
    document: MapDocument;
    draggedId: string;
    point: MapDropPoint;
    candidates: readonly MapDropCandidate[];
}): MapDropResult {
    const dragged = input.document.nodes[input.draggedId];
    if (!dragged) {
        return { ok: false, code: "missing", reason: "拖动节点已不存在" };
    }
    if (dragged.fixed) {
        return { ok: false, code: "fixed", reason: "固定节点不能移动" };
    }

    const index = buildMapIndex(input.document);
    const ordered = input.candidates
        .filter((candidate) => candidate.id !== dragged.id)
        .map((candidate) => ({ candidate, node: input.document.nodes[candidate.id] }))
        .filter((item): item is { candidate: MapDropCandidate; node: MapNode } => Boolean(item.node))
        .filter(({ candidate }) => contains(candidate, input.point))
        .sort(
            (left, right) =>
                left.candidate.width * left.candidate.height - right.candidate.width * right.candidate.height,
        );

    for (const { node } of ordered) {
        if (node.id === dragged.parentId) {
            return { ok: false, code: "same-parent", reason: `「${node.name}」已是当前父级` };
        }
        if (isDescendantOf(index, node.id, dragged.id)) {
            return { ok: false, code: "descendant", reason: "不能移动到自己的子节点下" };
        }
        if (!isChildTypeAllowed(node.type, dragged.type)) {
            return {
                ok: false,
                code: "invalid-parent",
                reason: `「${MAP_NODE_TYPE_LABELS[node.type]}」不能包含「${MAP_NODE_TYPE_LABELS[dragged.type]}」`,
            };
        }
        return { ok: true, target: node };
    }

    return { ok: false, code: "no-target", reason: "未找到可放置的父节点" };
}
