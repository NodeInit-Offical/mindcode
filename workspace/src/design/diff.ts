import type { MapDiff, MapDiffSummary, MapDocument } from "./types";

function same(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/** 计算两个已校验总图之间的节点/链接差异；用于补丁预览与事件。 */
export function diffMapDocuments(before: MapDocument, after: MapDocument): MapDiff {
    const diff: MapDiff = {
        addedNodes: [],
        updatedNodes: [],
        removedNodes: [],
        addedLinks: [],
        updatedLinks: [],
        removedLinks: [],
    };

    for (const id of new Set([...Object.keys(before.nodes), ...Object.keys(after.nodes)])) {
        const oldNode = before.nodes[id];
        const newNode = after.nodes[id];
        if (!oldNode && newNode) {
            diff.addedNodes.push(newNode);
        } else if (oldNode && !newNode) {
            diff.removedNodes.push(oldNode);
        } else if (oldNode && newNode && !same(oldNode, newNode)) {
            diff.updatedNodes.push({ id, before: oldNode, after: newNode });
        }
    }

    for (const id of new Set([...Object.keys(before.links), ...Object.keys(after.links)])) {
        const oldLink = before.links[id];
        const newLink = after.links[id];
        if (!oldLink && newLink) {
            diff.addedLinks.push(newLink);
        } else if (oldLink && !newLink) {
            diff.removedLinks.push(oldLink);
        } else if (oldLink && newLink && !same(oldLink, newLink)) {
            diff.updatedLinks.push({ id, before: oldLink, after: newLink });
        }
    }

    return diff;
}

export function summarizeMapDiff(diff: MapDiff): MapDiffSummary {
    const added = diff.addedNodes.length;
    const updated = diff.updatedNodes.length;
    const removed = diff.removedNodes.length;
    const linksAdded = diff.addedLinks.length;
    const linksUpdated = diff.updatedLinks.length;
    const linksRemoved = diff.removedLinks.length;
    return {
        added,
        updated,
        removed,
        linksAdded,
        linksUpdated,
        linksRemoved,
        total: added + updated + removed + linksAdded + linksUpdated + linksRemoved,
    };
}

/** 一行补丁摘要，供工具卡片与事件使用。 */
export function formatMapDiffSummary(diff: MapDiff): string {
    const summary = summarizeMapDiff(diff);
    const parts = [
        `节点 +${summary.added} ~${summary.updated} -${summary.removed}`,
        `链接 +${summary.linksAdded} ~${summary.linksUpdated} -${summary.linksRemoved}`,
    ];
    return parts.join(" · ");
}

/** 生成面向审阅者的文本 diff（节点名称 + 字段级变化），不依赖 UI。 */
export function formatMapDiffText(before: MapDocument, after: MapDocument, limit = 200): string {
    const diff = diffMapDocuments(before, after);
    const lines: string[] = [];
    const nodeName = (id: string): string => after.nodes[id]?.name ?? before.nodes[id]?.name ?? id;
    for (const node of diff.addedNodes) {
        lines.push(`+ 节点 ${node.type}「${node.name}」(${node.id})`);
    }
    for (const change of diff.updatedNodes) {
        lines.push(`~ 节点「${change.after.name}」(${change.id})`);
    }
    for (const node of diff.removedNodes) {
        lines.push(`- 节点「${node.name}」(${node.id})`);
    }
    for (const link of diff.addedLinks) {
        lines.push(`+ 链接 ${link.type}: ${nodeName(link.from)} → ${nodeName(link.to)}`);
    }
    for (const change of diff.updatedLinks) {
        lines.push(`~ 链接 ${change.after.type}: ${nodeName(change.after.from)} → ${nodeName(change.after.to)}`);
    }
    for (const link of diff.removedLinks) {
        lines.push(`- 链接 ${link.type}: ${nodeName(link.from)} → ${nodeName(link.to)}`);
    }
    if (lines.length > limit) {
        return `${lines.slice(0, limit).join("\n")}\n… 共 ${lines.length} 条变更`;
    }
    return lines.join("\n");
}
