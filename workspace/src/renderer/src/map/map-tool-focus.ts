import type { SessionToolView } from "../../../shared/ipc";

/**
 * 从总图工具调用参数推导需要在画布中选中的节点（T5-05）。
 *
 * 只根据输入参数推导，保证 tool-call 到达时（工具尚未执行）就能联动；
 * 不读取工具结果，避免在聊天里重复解析大段 JSON。
 */
type ToolInput = Pick<SessionToolView, "name" | "input">;

function asRecord(value: unknown): Record<string, unknown> | null {
    return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function text(value: unknown): string | null {
    return typeof value === "string" && value.trim() ? value.trim() : null;
}

function patchFocusNodeId(input: Record<string, unknown>): string | null {
    if (!Array.isArray(input.ops)) {
        return null;
    }
    for (const raw of input.ops) {
        const op = asRecord(raw);
        if (!op) {
            continue;
        }
        switch (op.op) {
            case "add": {
                const node = asRecord(op.node);
                const explicitId = node ? text(node.id) : null;
                if (explicitId) {
                    return explicitId;
                }
                const parentId = text(op.parentId);
                if (parentId) {
                    return parentId;
                }
                break;
            }
            case "update":
            case "move":
            case "remove": {
                const id = text(op.id);
                if (id) {
                    return id;
                }
                break;
            }
            case "link": {
                const link = asRecord(op.link);
                const from = link ? text(link.from) : null;
                if (from) {
                    return from;
                }
                break;
            }
            default:
                break;
        }
    }
    return null;
}

export function mapToolFocusNodeId(tool: ToolInput): string | null {
    const input = asRecord(tool.input);
    if (!input) {
        return null;
    }
    switch (tool.name) {
        case "map_read":
            return text(input.id);
        case "map_review":
            return text(input.nodeId);
        case "map_patch":
            return patchFocusNodeId(input);
        default:
            return null;
    }
}
