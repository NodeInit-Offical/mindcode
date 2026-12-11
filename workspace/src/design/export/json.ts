import type { MapDocument } from "../types";

/** JSON 全量导出：保持 schema v3 与未知顶层字段，可直接回导。 */
export function exportMapJson(document: MapDocument): string {
    return `${JSON.stringify(document, null, 2)}\n`;
}
