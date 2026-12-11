import { buildMapIndex, descendantsOf } from "../indexes";
import {
    MAP_FIXED_BRANCHES,
    type MapDocument,
    type MapExportFormat,
    type MapExportResult,
    type MapExportScope,
    type MapLink,
    type MapNode,
    type MapTextExportFormat,
    type MapValidationIssue,
} from "../types";
import { exportMapDdl } from "./ddl";
import { exportMapJson } from "./json";
import { exportMapMarkdown } from "./markdown";
import { exportMapMermaid } from "./mermaid";

export { exportMapDdl, type MapDdlOptions } from "./ddl";
export { exportMapJson } from "./json";
export { exportMapMarkdown, type MapMarkdownOptions } from "./markdown";
export { exportMapMermaid } from "./mermaid";

export const MAP_EXPORT_FORMATS: readonly MapExportFormat[] = ["json", "markdown", "mermaid", "ddl", "png"];

export const MAP_TEXT_EXPORT_FORMATS: readonly MapTextExportFormat[] = ["json", "markdown", "mermaid", "ddl"];

export const MAP_EXPORT_SCOPES: readonly MapExportScope[] = ["all", "function", "entry", "table"];

export const MAP_EXPORT_EXTENSIONS: Record<MapExportFormat, string> = {
    json: "json",
    markdown: "md",
    mermaid: "mmd",
    ddl: "sql",
    png: "png",
};

export const MAP_EXPORT_LABELS: Record<MapExportFormat, string> = {
    json: "JSON",
    markdown: "Markdown",
    mermaid: "Mermaid",
    ddl: "DDL",
    png: "PNG",
};

export interface MapExportOptions {
    warnings?: readonly MapValidationIssue[];
    generatedAt?: string;
    /** 全量或固定分支范围；JSON 始终导出全量。 */
    scope?: MapExportScope;
    /** DDL 只导出指定表；传入后忽略 scope 的库表过滤。 */
    tableIds?: readonly string[];
}

function scopeBranchType(scope: Exclude<MapExportScope, "all">): "functionModel" | "entryModel" | "dbModel" {
    switch (scope) {
        case "function":
            return "functionModel";
        case "entry":
            return "entryModel";
        case "table":
            return "dbModel";
    }
}

/**
 * 生成固定分支范围的文档副本：保留根节点、目标固定分支及其后代。
 * 仅用于评审稿投影，不用于写回；JSON 导出必须保持全量。
 */
export function scopeMapDocument(document: MapDocument, scope: MapExportScope): MapDocument {
    if (scope === "all") {
        return document;
    }
    const branch = MAP_FIXED_BRANCHES.find((item) => item.type === scopeBranchType(scope));
    if (!branch || !document.nodes[branch.id]) {
        return document;
    }
    const index = buildMapIndex(document);
    const keep = new Set<string>([document.rootId, branch.id]);
    for (const node of descendantsOf(index, branch.id)) {
        keep.add(node.id);
    }
    const nodes: Record<string, MapNode> = {};
    for (const [id, node] of Object.entries(document.nodes)) {
        if (keep.has(id)) {
            nodes[id] = node;
        }
    }
    const links: Record<string, MapLink> = {};
    for (const [id, link] of Object.entries(document.links)) {
        if (keep.has(link.from) && keep.has(link.to)) {
            links[id] = link;
        }
    }
    return { ...document, nodes, links };
}

function sanitizeFileSegment(value: string): string {
    const cleaned = value
        .trim()
        .replace(/[\\/:*?"<>|\s]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return cleaned.slice(0, 32) || "table";
}

function tableFileSegment(document: MapDocument, tableId: string): string {
    const table = document.nodes[tableId];
    if (!table || table.type !== "table") {
        return sanitizeFileSegment(tableId);
    }
    const physicalName = typeof table.props.physicalName === "string" ? table.props.physicalName.trim() : "";
    return sanitizeFileSegment(physicalName || table.name || tableId);
}

/** 默认文件名；scope/tableId 只影响后缀，保持 `map-rev<rev>` 前缀便于排序。 */
export function mapExportFileName(
    document: MapDocument,
    format: MapExportFormat,
    options: { scope?: MapExportScope; tableId?: string } = {},
): string {
    const extension = MAP_EXPORT_EXTENSIONS[format];
    const tableId = format === "ddl" ? options.tableId : undefined;
    const scope = options.scope && options.scope !== "all" ? options.scope : undefined;
    const suffix = tableId ? `-${tableFileSegment(document, tableId)}` : scope ? `-${scope}` : "";
    return `map-rev${document.revision}${suffix}.${extension}`;
}

/** 纯函数导出：返回内容与建议扩展名，写盘由服务/主进程负责。 */
export function exportMapDocument(
    document: MapDocument,
    format: MapTextExportFormat,
    options: MapExportOptions = {},
): MapExportResult {
    const generatedAt = options.generatedAt ?? new Date().toISOString();
    const scoped = options.scope && options.scope !== "all" ? scopeMapDocument(document, options.scope) : document;
    const content = (() => {
        switch (format) {
            case "json":
                return exportMapJson(document);
            case "markdown":
                return exportMapMarkdown(scoped, {
                    generatedAt,
                    ...(options.warnings ? { warnings: options.warnings } : {}),
                });
            case "mermaid":
                return exportMapMermaid(scoped);
            case "ddl":
                return exportMapDdl(options.tableIds?.length ? document : scoped, {
                    generatedAt,
                    ...(options.tableIds?.length ? { tableIds: options.tableIds } : {}),
                });
        }
    })();
    return {
        format,
        content,
        extension: MAP_EXPORT_EXTENSIONS[format],
        fileName: mapExportFileName(document, format, {
            // JSON 必须是全量备份，调用方即使误传范围也不能生成带后缀的备份名。
            ...(format !== "json" && options.scope ? { scope: options.scope } : {}),
            ...(options.tableIds?.length === 1 && options.tableIds[0] ? { tableId: options.tableIds[0] } : {}),
        }),
    };
}
