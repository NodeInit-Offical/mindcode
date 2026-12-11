import type { MapDiff, MapDocument, MapLink, MapNode } from "../../../design/types";

/**
 * 总图补丁画布预览（T5-05）。
 *
 * 只做渲染前的只读整理：
 * - 新增节点/链接直接叠加到当前文档，便于在正式落盘前看到草稿；
 * - 修改使用 after 状态、移动使用新的父级；
 * - 删除项保留 before 状态，由调用方用红色虚线标记，而不是从画布消失。
 */
export type MapPatchNodeMark = "add" | "update" | "move" | "remove";
export type MapPatchLinkMark = "add" | "update" | "remove";

export interface MapPatchMarks {
    nodes: Map<string, MapPatchNodeMark>;
    links: Map<string, MapPatchLinkMark>;
}

export function buildMapPatchMarks(diff: MapDiff): MapPatchMarks {
    const nodes = new Map<string, MapPatchNodeMark>();
    for (const node of diff.addedNodes) {
        nodes.set(node.id, "add");
    }
    for (const change of diff.updatedNodes) {
        nodes.set(change.id, change.before.parentId === change.after.parentId ? "update" : "move");
    }
    for (const node of diff.removedNodes) {
        nodes.set(node.id, "remove");
    }

    const links = new Map<string, MapPatchLinkMark>();
    for (const link of diff.addedLinks) {
        links.set(link.id, "add");
    }
    for (const change of diff.updatedLinks) {
        links.set(change.id, "update");
    }
    for (const link of diff.removedLinks) {
        links.set(link.id, "remove");
    }
    return { nodes, links };
}

function cloneNode(node: MapNode): MapNode {
    return { ...node, props: { ...node.props }, meta: { ...node.meta, tags: [...node.meta.tags] } };
}

function cloneLink(link: MapLink): MapLink {
    return { ...link, props: { ...link.props } };
}

/** 生成用于画布的预览文档：新增项叠加、修改/移动采用 after、删除项保留 before。 */
export function buildMapPatchPreviewDocument(document: MapDocument, diff: MapDiff): MapDocument {
    const nodes: Record<string, MapNode> = { ...document.nodes };
    const links: Record<string, MapLink> = { ...document.links };
    for (const change of diff.updatedNodes) {
        nodes[change.id] = cloneNode(change.after);
    }
    for (const node of diff.addedNodes) {
        nodes[node.id] = cloneNode(node);
    }
    for (const change of diff.updatedLinks) {
        links[change.id] = cloneLink(change.after);
    }
    for (const link of diff.addedLinks) {
        links[link.id] = cloneLink(link);
    }
    return { ...document, nodes, links };
}
