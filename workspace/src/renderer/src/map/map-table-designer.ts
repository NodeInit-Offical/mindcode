import { exportMapDdl } from "../../../design/export/ddl";
import { buildMapIndex, childrenOf } from "../../../design/indexes";
import type { MapDocument, MapLink, MapNode, MapOp } from "../../../design/types";
import { createMapLinkId, createMapNodeId } from "./map-node-actions";

const TABLE_META_DEFAULTS = { code: "", status: "draft", version: "", description: "", tags: [] as string[] };
const NAMING_PATTERN = /^[a-z][a-z0-9_]*$/;
const MAX_IDENTIFIER_LENGTH = 64;

export const MAP_TABLE_COLUMN_TYPES = [
    "bigint",
    "int",
    "tinyint",
    "smallint",
    "mediumint",
    "decimal",
    "numeric",
    "float",
    "double",
    "bit",
    "char",
    "varchar",
    "tinytext",
    "text",
    "mediumtext",
    "longtext",
    "binary",
    "varbinary",
    "blob",
    "date",
    "datetime",
    "timestamp",
    "time",
    "year",
    "json",
    "boolean",
] as const;

const INTEGER_TYPES = new Set(["bigint", "int", "tinyint", "smallint", "mediumint"]);
const LENGTH_TYPES = new Set(["char", "varchar", "binary", "varbinary"]);
const DECIMAL_TYPES = new Set(["decimal", "numeric", "float", "double"]);
const INDEX_TYPES = ["BTREE", "HASH"] as const;
const FK_ACTIONS = ["", "CASCADE", "SET NULL", "RESTRICT", "NO ACTION", "SET DEFAULT"] as const;

export type MapTableIndexType = (typeof INDEX_TYPES)[number];
export type MapTableFkAction = (typeof FK_ACTIONS)[number];

export interface MapTableColumnDraft {
    id: string;
    name: string;
    dataType: string;
    /** 单值表示 length，`10,2` 表示 precision/scale；留空表示未设置。 */
    length: string;
    nullable: boolean;
    primaryKey: boolean;
    autoIncrement: boolean;
    defaultValue: string;
    unique: boolean;
    comment: string;
}

export interface MapTableIndexDraft {
    id: string;
    name: string;
    unique: boolean;
    type: MapTableIndexType;
    columns: string[];
}

export interface MapTableForeignKeyDraft {
    id: string;
    /** 已存在的外键链接 id；新建外键为 null。 */
    sourceId: string | null;
    to: string;
    fromColumns: string[];
    toColumns: string[];
    onDelete: MapTableFkAction;
    onUpdate: MapTableFkAction;
}

export interface MapTableDesignDraft {
    tableId: string;
    name: string;
    physicalName: string;
    comment: string;
    engine: string;
    charset: string;
    columns: MapTableColumnDraft[];
    indexes: MapTableIndexDraft[];
    foreignKeys: MapTableForeignKeyDraft[];
}

export type MapTableDesignIssueSeverity = "error" | "warning";

export interface MapTableDesignIssue {
    field: string;
    message: string;
    severity: MapTableDesignIssueSeverity;
}

export interface MapTableDesignSavePlan {
    ops: MapOp[];
    addedColumns: number;
    removedColumns: number;
    addedIndexes: number;
    removedIndexes: number;
    addedForeignKeys: number;
    removedForeignKeys: number;
}

export interface MapTableDdlPreviewOptions {
    generatedAt?: string;
}

export interface BuildMapTableDesignOptions {
    createNodeId?: () => string;
    createLinkId?: () => string;
}

export interface MapTableColumnImpact {
    indexes: MapTableIndexDraft[];
    outgoingForeignKeys: MapTableForeignKeyDraft[];
    incomingForeignKeys: MapLink[];
}

function stringValue(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return "";
}

function stringArray(value: unknown): string[] {
    return Array.isArray(value)
        ? value.map((item) => stringValue(item).trim()).filter((item): item is string => item !== "")
        : [];
}

function normalizedKey(value: string): string {
    return value.trim().toLowerCase();
}

function baseType(dataType: string): string {
    return dataType.trim().toLowerCase().replace(/\(.*$/, "");
}

function embeddedSize(dataType: string): string | null {
    const match = /\(([^()]*)\)\s*$/.exec(dataType.trim());
    return match?.[1]?.trim() ?? null;
}

function numericValue(value: unknown): string {
    return typeof value === "number" && Number.isFinite(value) ? String(value) : stringValue(value).trim();
}

function columnLengthText(node: MapNode): string {
    const length = numericValue(node.props.length);
    if (length) {
        return length;
    }
    const precision = numericValue(node.props.precision);
    if (!precision) {
        return "";
    }
    const scale = numericValue(node.props.scale);
    return scale ? `${precision},${scale}` : precision;
}

function columnDefaultText(value: unknown): string {
    if (value === undefined || value === null) {
        return "";
    }
    return stringValue(value).trim();
}

function columnDraftFromNode(node: MapNode): MapTableColumnDraft {
    return {
        id: node.id,
        name: stringValue(node.props.name).trim() || node.name,
        dataType: stringValue(node.props.dataType).trim(),
        length: columnLengthText(node),
        nullable: node.props.nullable !== false,
        primaryKey: node.props.primaryKey === true,
        autoIncrement: node.props.autoIncrement === true,
        defaultValue: columnDefaultText(node.props.defaultValue),
        unique: node.props.unique === true,
        comment: stringValue(node.props.comment),
    };
}

function indexDraftFromNode(node: MapNode): MapTableIndexDraft {
    return {
        id: node.id,
        name: stringValue(node.props.name).trim() || node.name,
        unique: node.props.unique === true,
        type: node.props.type === "HASH" ? "HASH" : "BTREE",
        columns: stringArray(node.props.columns),
    };
}

function fkAction(value: unknown): MapTableFkAction {
    const normalized = stringValue(value).trim().toUpperCase().replaceAll("_", " ");
    return (FK_ACTIONS as readonly string[]).includes(normalized) ? (normalized as MapTableFkAction) : "";
}

function foreignKeyDraftFromLink(link: MapLink): MapTableForeignKeyDraft {
    return {
        id: link.id,
        sourceId: link.id,
        to: link.to,
        fromColumns: stringArray(link.props.fromColumns),
        toColumns: stringArray(link.props.toColumns),
        onDelete: fkAction(link.props.onDelete),
        onUpdate: fkAction(link.props.onUpdate),
    };
}

/** 读取表设计器草稿；调用方先确认 `tableId` 指向 `table` 节点。 */
export function readMapTableDesign(document: MapDocument, tableId: string): MapTableDesignDraft | null {
    const table = document.nodes[tableId];
    if (!table || table.type !== "table") {
        return null;
    }
    const index = buildMapIndex(document);
    const children = childrenOf(index, tableId);
    const columns = children.filter((node) => node.type === "column").map(columnDraftFromNode);
    const indexes = children.filter((node) => node.type === "index").map(indexDraftFromNode);
    const foreignKeys = Object.values(document.links)
        .filter((link) => link.type === "fk" && link.from === tableId)
        .sort((left, right) => {
            const leftName = document.nodes[left.to]?.name ?? left.to;
            const rightName = document.nodes[right.to]?.name ?? right.to;
            return leftName.localeCompare(rightName, "zh-Hans-CN") || left.id.localeCompare(right.id);
        })
        .map(foreignKeyDraftFromLink);
    return {
        tableId,
        name: table.name,
        physicalName: stringValue(table.props.physicalName).trim(),
        comment: stringValue(table.props.comment),
        engine: stringValue(table.props.engine),
        charset: stringValue(table.props.charset),
        columns,
        indexes,
        foreignKeys,
    };
}

export function mapTableDesignDirty(original: MapTableDesignDraft, draft: MapTableDesignDraft): boolean {
    return JSON.stringify(original) !== JSON.stringify(draft);
}

interface ParsedSize {
    kind: "none" | "length" | "decimal" | "invalid";
    length?: number;
    precision?: number;
    scale?: number;
    message?: string;
}

/** 解析字段长度输入：单值为 length，`10,2` 为 precision/scale。 */
export function parseMapColumnSize(text: string): ParsedSize {
    const value = text.trim();
    if (!value) {
        return { kind: "none" };
    }
    if (/^\d+\s*,\s*\d+$/.test(value)) {
        const [precisionText, scaleText] = value.split(",").map((part) => part.trim());
        const precision = Number(precisionText);
        const scale = Number(scaleText);
        if (!Number.isInteger(precision) || precision < 1 || precision > 65) {
            return { kind: "invalid", message: "精度必须是 1–65 的整数" };
        }
        if (!Number.isInteger(scale) || scale < 0 || scale > precision) {
            return { kind: "invalid", message: "小数位必须是 0–精度 的整数" };
        }
        return { kind: "decimal", precision, scale };
    }
    if (/^\d+$/.test(value)) {
        const length = Number(value);
        if (!Number.isInteger(length) || length < 1) {
            return { kind: "invalid", message: "长度必须是正整数" };
        }
        return { kind: "length", length };
    }
    return { kind: "invalid", message: "长度应填写 255 或 10,2 这样的正整数" };
}

function effectiveNodeColumnSignature(dataType: string, length: unknown, precision: unknown, scale: unknown): string {
    const base = dataType.trim().toLowerCase();
    if (!base) {
        return "";
    }
    if (base.includes("(")) {
        return base.replace(/\s+/g, "");
    }
    const lengthText = numericValue(length);
    if (lengthText) {
        return `${base}(${lengthText})`;
    }
    const precisionText = numericValue(precision);
    if (precisionText) {
        const scaleText = numericValue(scale);
        return `${base}(${precisionText}${scaleText ? `,${scaleText}` : ""})`;
    }
    return base;
}

/** 字段类型签名，例如 `varchar(64)`；供外键兼容、ER 视图与测试复用。 */
export function mapColumnTypeSignature(column: MapNode): string {
    return effectiveNodeColumnSignature(
        stringValue(column.props.dataType),
        column.props.length,
        column.props.precision,
        column.props.scale,
    );
}

/** 表归属：父级即数据库连接。 */
function tableScope(document: MapDocument, table: MapNode): { database?: MapNode } {
    const database = table.parentId ? document.nodes[table.parentId] : undefined;
    return { database };
}

/** 可作为外键目标的其他表，按数据库连接与表名排序。 */
export function listMapTableTargets(document: MapDocument, tableId: string): MapNode[] {
    const label = (node: MapNode): string => tableScope(document, node).database?.name ?? "";
    return Object.values(document.nodes)
        .filter((node) => node.type === "table" && node.id !== tableId)
        .sort((left, right) => {
            return (
                label(left).localeCompare(label(right), "zh-Hans-CN") ||
                left.order - right.order ||
                left.name.localeCompare(right.name, "zh-Hans-CN")
            );
        });
}

/** 读取指定表的字段节点（按 order 排序）；目标表不存在时返回空数组。 */
export function listMapTableColumnNodes(document: MapDocument, tableId: string): MapNode[] {
    if (!document.nodes[tableId]) {
        return [];
    }
    return childrenOf(buildMapIndex(document), tableId).filter((node) => node.type === "column");
}

function draftColumnSignature(column: MapTableColumnDraft): string {
    if (!column.dataType.trim()) {
        return "";
    }
    if (column.dataType.includes("(")) {
        return column.dataType.trim().toLowerCase().replace(/\s+/g, "");
    }
    const parsed = parseMapColumnSize(column.length);
    if (parsed.kind === "length" && parsed.length !== undefined) {
        return `${column.dataType.trim().toLowerCase()}(${parsed.length})`;
    }
    if (parsed.kind === "decimal" && parsed.precision !== undefined) {
        return `${column.dataType.trim().toLowerCase()}(${parsed.precision}${
            parsed.scale !== undefined ? `,${parsed.scale}` : ""
        })`;
    }
    return column.dataType.trim().toLowerCase();
}

function validateColumnSize(column: MapTableColumnDraft, index: number, issues: MapTableDesignIssue[]): void {
    const field = `columns.${index}.length`;
    const dataType = column.dataType.trim();
    const base = baseType(dataType);
    if (!dataType) {
        return;
    }
    const embedded = embeddedSize(dataType);
    if (embedded !== null) {
        if (column.length.trim()) {
            issues.push({ field, message: "类型已包含长度/精度，请清空长度栏", severity: "error" });
            return;
        }
        if (!/^\d+(\s*,\s*\d+)?$/.test(embedded)) {
            issues.push({ field, message: `类型「${dataType}」中的长度格式不正确`, severity: "error" });
        }
        return;
    }
    const parsed = parseMapColumnSize(column.length);
    if (parsed.kind === "invalid") {
        issues.push({ field, message: parsed.message ?? "长度格式不正确", severity: "error" });
        return;
    }
    if (parsed.kind === "none") {
        if (LENGTH_TYPES.has(base)) {
            issues.push({
                field,
                message: `「${base}」建议填写长度（例如 255），否则 DDL 可能无法执行`,
                severity: "warning",
            });
        }
        return;
    }
    if (parsed.kind === "decimal" && !DECIMAL_TYPES.has(base)) {
        issues.push({ field, message: `「${base}」不使用精度/小数位，请改为单个长度`, severity: "error" });
        return;
    }
    if (parsed.kind === "length" && DECIMAL_TYPES.has(base) && !INTEGER_TYPES.has(base)) {
        // decimal(10) 在 MySQL 中合法，按精度处理。
        return;
    }
    if (parsed.kind === "length" && !LENGTH_TYPES.has(base) && !INTEGER_TYPES.has(base)) {
        issues.push({ field, message: `「${base}」不接受长度参数`, severity: "warning" });
    }
    if (parsed.length !== undefined && LENGTH_TYPES.has(base) && parsed.length > 65535) {
        issues.push({ field, message: "长度超出该类型上限 65535", severity: "warning" });
    }
}

function siblingTables(document: MapDocument, table: MapNode): MapNode[] {
    const index = buildMapIndex(document);
    return childrenOf(index, table.parentId ?? "").filter((node) => node.type === "table");
}

/** 表设计器校验：错误阻断保存；命名规范与主键缺失以警告提示。 */
export function validateMapTableDesign(document: MapDocument, draft: MapTableDesignDraft): MapTableDesignIssue[] {
    const issues: MapTableDesignIssue[] = [];
    const table = document.nodes[draft.tableId];
    if (!table || table.type !== "table") {
        return [{ field: "table", message: "数据表不存在", severity: "error" }];
    }
    const push = (field: string, message: string, severity: MapTableDesignIssueSeverity = "error"): void => {
        issues.push({ field, message, severity });
    };

    const name = draft.name.trim();
    if (!name) {
        push("name", "表显示名不能为空");
    } else {
        const conflict = Object.values(document.nodes).find(
            (node) =>
                node.id !== table.id &&
                node.type === "table" &&
                node.parentId === table.parentId &&
                normalizedKey(node.name) === normalizedKey(name),
        );
        if (conflict) {
            push("name", `同一数据库内已有表「${conflict.name}」`);
        }
    }

    const physicalName = draft.physicalName.trim();
    if (!physicalName) {
        push("physicalName", "物理名不能为空");
    } else {
        if (physicalName.length > MAX_IDENTIFIER_LENGTH) {
            push("physicalName", `物理名不能超过 ${MAX_IDENTIFIER_LENGTH} 个字符`);
        }
        if (!NAMING_PATTERN.test(physicalName)) {
            push("physicalName", "物理名建议使用小写字母、数字和下划线，并以字母开头", "warning");
        }
        const conflict = siblingTables(document, table).find(
            (node) =>
                node.id !== table.id &&
                normalizedKey(stringValue(node.props.physicalName)) === normalizedKey(physicalName),
        );
        if (conflict) {
            push("physicalName", `同一数据库内物理名已被「${conflict.name}」使用`);
        }
    }

    const childNames = new Map<string, string>();
    const columnNames = new Map<string, number>();
    let primaryKeyCount = 0;
    draft.columns.forEach((column, index) => {
        const prefix = `columns.${index}`;
        const columnName = column.name.trim();
        const dataType = column.dataType.trim();
        if (!columnName) {
            push(`${prefix}.name`, "字段名不能为空");
        } else {
            if (columnName.length > MAX_IDENTIFIER_LENGTH) {
                push(`${prefix}.name`, `字段名不能超过 ${MAX_IDENTIFIER_LENGTH} 个字符`);
            }
            if (!NAMING_PATTERN.test(columnName)) {
                push(`${prefix}.name`, "字段名建议使用小写下划线命名", "warning");
            }
            const key = normalizedKey(columnName);
            if (columnNames.has(key)) {
                push(`${prefix}.name`, `字段名「${columnName}」重复`);
            } else {
                columnNames.set(key, index);
            }
            const existingChildName = childNames.get(key);
            if (existingChildName) {
                push(`${prefix}.name`, `表内已有同名子项「${existingChildName}」`);
            } else {
                childNames.set(key, columnName);
            }
        }
        if (!dataType) {
            push(`${prefix}.dataType`, "字段类型不能为空");
        }
        validateColumnSize(column, index, issues);
        if (column.primaryKey) {
            primaryKeyCount += 1;
        }
        if (column.autoIncrement) {
            if (!column.primaryKey) {
                push(`${prefix}.autoIncrement`, "自增字段必须同时设为主键");
            }
            if (!INTEGER_TYPES.has(baseType(dataType))) {
                push(`${prefix}.autoIncrement`, "只有整数类型可以自增");
            }
        }
        if (column.primaryKey && column.nullable) {
            push(`${prefix}.nullable`, "主键字段会按 NOT NULL 生成，建议取消可空", "warning");
        }
        if (column.primaryKey && column.unique) {
            push(`${prefix}.unique`, "主键已保证唯一，无需重复设置唯一", "warning");
        }
    });
    if (draft.columns.length === 0) {
        push("columns", "数据表还没有字段，保存后无法生成 DDL", "warning");
    } else if (primaryKeyCount === 0) {
        push("primaryKey", "数据表尚未设置主键（W-04）", "warning");
    }

    const indexNames = new Set<string>();
    draft.indexes.forEach((item, index) => {
        const prefix = `indexes.${index}`;
        const indexName = item.name.trim();
        if (!indexName) {
            push(`${prefix}.name`, "索引名不能为空");
        } else {
            if (indexName.length > MAX_IDENTIFIER_LENGTH) {
                push(`${prefix}.name`, `索引名不能超过 ${MAX_IDENTIFIER_LENGTH} 个字符`);
            }
            if (!NAMING_PATTERN.test(indexName)) {
                push(`${prefix}.name`, "索引名建议使用小写下划线命名", "warning");
            }
            const key = normalizedKey(indexName);
            if (indexNames.has(key)) {
                push(`${prefix}.name`, `索引名「${indexName}」重复`);
            } else {
                indexNames.add(key);
            }
            const existingChildName = childNames.get(key);
            if (existingChildName) {
                push(`${prefix}.name`, `表内已有同名子项「${existingChildName}」`);
            } else {
                childNames.set(key, indexName);
            }
        }
        if (!INDEX_TYPES.includes(item.type)) {
            push(`${prefix}.type`, "索引类型必须是 BTREE 或 HASH");
        }
        if (item.columns.length === 0) {
            push(`${prefix}.columns`, "索引至少需要一个字段");
        }
        const seen = new Set<string>();
        item.columns.forEach((columnName, columnIndex) => {
            const key = normalizedKey(columnName);
            if (!columnNames.has(key)) {
                push(`${prefix}.columns`, `索引字段「${columnName}」不在当前表中`);
            }
            if (seen.has(key)) {
                push(`${prefix}.columns`, `索引字段「${columnName}」重复`);
            }
            seen.add(key);
            if (!columnName.trim()) {
                push(`${prefix}.columns`, `第 ${columnIndex + 1} 个索引字段为空`);
            }
        });
    });

    draft.foreignKeys.forEach((item, index) => {
        const prefix = `foreignKeys.${index}`;
        const target = document.nodes[item.to];
        if (item.to === draft.tableId) {
            push(`${prefix}.to`, "外键目标不能是当前表自身");
        } else if (!target || target.type !== "table") {
            push(`${prefix}.to`, "外键目标表不存在");
        }
        if (item.fromColumns.length === 0) {
            push(`${prefix}.fromColumns`, "至少需要一个本表字段");
        }
        if (item.fromColumns.length !== item.toColumns.length) {
            push(`${prefix}.fromColumns`, "源字段与目标字段数量必须一致");
        }
        const targetColumns = target
            ? new Set(
                  childrenOf(buildMapIndex(document), target.id)
                      .filter((node) => node.type === "column")
                      .map((node) => normalizedKey(stringValue(node.props.name)))
                      .filter(Boolean),
              )
            : new Set<string>();
        const pairs = Math.max(item.fromColumns.length, item.toColumns.length);
        for (let pair = 0; pair < pairs; pair += 1) {
            const fromName = item.fromColumns[pair]?.trim() ?? "";
            const toName = item.toColumns[pair]?.trim() ?? "";
            if (!fromName) {
                push(`${prefix}.fromColumns`, `第 ${pair + 1} 个源字段为空`);
            } else if (!columnNames.has(normalizedKey(fromName))) {
                push(`${prefix}.fromColumns`, `本表字段「${fromName}」不存在`);
            }
            if (!toName) {
                push(`${prefix}.toColumns`, `第 ${pair + 1} 个目标字段为空`);
            } else if (target && !targetColumns.has(normalizedKey(toName))) {
                push(`${prefix}.toColumns`, `目标表字段「${toName}」不存在`);
            }
            if (target && fromName && toName && columnNames.has(normalizedKey(fromName))) {
                const fromColumn = draft.columns.find(
                    (column) => normalizedKey(column.name) === normalizedKey(fromName),
                );
                const toColumn = childrenOf(buildMapIndex(document), target.id).find(
                    (node) =>
                        node.type === "column" && normalizedKey(stringValue(node.props.name)) === normalizedKey(toName),
                );
                if (fromColumn && toColumn) {
                    const fromSignature = draftColumnSignature(fromColumn);
                    const toSignature = mapColumnTypeSignature(toColumn);
                    if (fromSignature !== toSignature) {
                        push(
                            `${prefix}.fromColumns`,
                            `外键字段类型不一致：${fromName} (${fromSignature || "未知"}) → ${toName} (${
                                toSignature || "未知"
                            })，仅警告`,
                            "warning",
                        );
                    }
                }
            }
        }
    });

    return issues;
}

function tablePropsFromDraft(table: MapNode, draft: MapTableDesignDraft): Record<string, unknown> {
    const props = omitKeys(table.props, ["comment", "engine", "charset"]);
    props.physicalName = draft.physicalName.trim();
    const optional: Array<[string, string]> = [
        ["comment", draft.comment],
        ["engine", draft.engine],
        ["charset", draft.charset],
    ];
    for (const [key, value] of optional) {
        const text = value.trim();
        if (text) {
            props[key] = text;
        }
    }
    return props;
}

function columnPropsFromDraft(column: MapTableColumnDraft, existing: Record<string, unknown>): Record<string, unknown> {
    const props = omitKeys(existing, ["length", "precision", "scale", "defaultValue", "comment"]);
    props.name = column.name.trim();
    props.dataType = column.dataType.trim();
    const parsed = parseMapColumnSize(column.length);
    if (parsed.kind === "length" && parsed.length !== undefined) {
        props.length = parsed.length;
    } else if (parsed.kind === "decimal" && parsed.precision !== undefined) {
        props.precision = parsed.precision;
        if (parsed.scale !== undefined) {
            props.scale = parsed.scale;
        }
    }
    if (column.nullable) {
        if ("nullable" in props) {
            props.nullable = true;
        }
    } else {
        props.nullable = false;
    }
    if (column.primaryKey) {
        props.primaryKey = true;
    } else if ("primaryKey" in props) {
        props.primaryKey = false;
    }
    if (column.autoIncrement) {
        props.autoIncrement = true;
    } else if ("autoIncrement" in props) {
        props.autoIncrement = false;
    }
    if (column.unique) {
        props.unique = true;
    } else if ("unique" in props) {
        props.unique = false;
    }
    if (column.defaultValue.trim()) {
        props.defaultValue = column.defaultValue.trim();
    }
    if (column.comment.trim()) {
        props.comment = column.comment.trim();
    }
    return props;
}

function newColumnProps(column: MapTableColumnDraft): Record<string, unknown> {
    const props: Record<string, unknown> = {
        name: column.name.trim(),
        dataType: column.dataType.trim(),
    };
    const parsed = parseMapColumnSize(column.length);
    if (parsed.kind === "length" && parsed.length !== undefined) {
        props.length = parsed.length;
    } else if (parsed.kind === "decimal" && parsed.precision !== undefined) {
        props.precision = parsed.precision;
        if (parsed.scale !== undefined) {
            props.scale = parsed.scale;
        }
    }
    if (!column.nullable) {
        props.nullable = false;
    }
    if (column.primaryKey) {
        props.primaryKey = true;
    }
    if (column.autoIncrement) {
        props.autoIncrement = true;
    }
    if (column.defaultValue.trim()) {
        props.defaultValue = column.defaultValue.trim();
    }
    if (column.unique) {
        props.unique = true;
    }
    if (column.comment.trim()) {
        props.comment = column.comment.trim();
    }
    return props;
}

function indexPropsFromDraft(index: MapTableIndexDraft, existing: Record<string, unknown>): Record<string, unknown> {
    const props = { ...existing };
    props.name = index.name.trim();
    props.columns = [...index.columns];
    if (index.unique) {
        props.unique = true;
    } else if ("unique" in props) {
        props.unique = false;
    }
    if (index.type === "HASH" || "type" in props) {
        props.type = index.type;
    }
    return props;
}

function newIndexProps(index: MapTableIndexDraft): Record<string, unknown> {
    return {
        name: index.name.trim(),
        unique: index.unique,
        type: index.type,
        columns: [...index.columns],
    };
}

function sameValue(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

/** 删除指定键并保留其余未知扩展字段；避免 `delete` 触发性能规则。 */
function omitKeys(source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
    return Object.fromEntries(Object.entries(source).filter(([key]) => !keys.includes(key)));
}

function foreignKeyProps(foreignKey: MapTableForeignKeyDraft): Record<string, unknown> {
    return {
        fromColumns: [...foreignKey.fromColumns],
        toColumns: [...foreignKey.toColumns],
        ...(foreignKey.onDelete ? { onDelete: foreignKey.onDelete } : {}),
        ...(foreignKey.onUpdate ? { onUpdate: foreignKey.onUpdate } : {}),
    };
}

function sameForeignKey(left: MapTableForeignKeyDraft, right: MapTableForeignKeyDraft): boolean {
    return (
        left.to === right.to &&
        sameValue(left.fromColumns, right.fromColumns) &&
        sameValue(left.toColumns, right.toColumns) &&
        left.onDelete === right.onDelete &&
        left.onUpdate === right.onUpdate
    );
}

function newMapNode(id: string, type: "column" | "index", name: string, props: Record<string, unknown>) {
    return {
        id,
        type,
        name,
        props,
        meta: { ...TABLE_META_DEFAULTS, tags: [] },
        fixed: false,
    };
}

/** 生成最小保存补丁：表属性、字段/索引增删改与排序，以及外键 link/unlink。 */
export function buildMapTableDesignOps(
    document: MapDocument,
    draft: MapTableDesignDraft,
    options: BuildMapTableDesignOptions = {},
): MapTableDesignSavePlan {
    const createNodeId = options.createNodeId ?? createMapNodeId;
    const createLinkId = options.createLinkId ?? createMapLinkId;
    const table = document.nodes[draft.tableId];
    const plan: MapTableDesignSavePlan = {
        ops: [],
        addedColumns: 0,
        removedColumns: 0,
        addedIndexes: 0,
        removedIndexes: 0,
        addedForeignKeys: 0,
        removedForeignKeys: 0,
    };
    if (!table || table.type !== "table") {
        return plan;
    }
    const index = buildMapIndex(document);
    const existingChildren = childrenOf(index, table.id);
    const existingColumns = existingChildren.filter((node) => node.type === "column");
    const existingIndexes = existingChildren.filter((node) => node.type === "index");
    const existingColumnById = new Map(existingColumns.map((node) => [node.id, node]));
    const existingIndexById = new Map(existingIndexes.map((node) => [node.id, node]));
    const draftColumnIds = new Set(draft.columns.map((column) => column.id));
    const draftIndexIds = new Set(draft.indexes.map((item) => item.id));

    const tableName = draft.name.trim();
    const tableProps = tablePropsFromDraft(table, draft);
    if (tableName !== table.name || !sameValue(tableProps, table.props)) {
        plan.ops.push({
            op: "update",
            id: table.id,
            set: {
                ...(tableName !== table.name ? { name: tableName } : {}),
                ...(!sameValue(tableProps, table.props) ? { props: tableProps } : {}),
            },
        });
    }

    for (const node of existingColumns) {
        if (!draftColumnIds.has(node.id)) {
            plan.ops.push({ op: "remove", id: node.id });
            plan.removedColumns += 1;
        }
    }
    for (const node of existingIndexes) {
        if (!draftIndexIds.has(node.id)) {
            plan.ops.push({ op: "remove", id: node.id });
            plan.removedIndexes += 1;
        }
    }

    for (const column of draft.columns) {
        const existing = existingColumnById.get(column.id);
        if (existing) {
            const props = columnPropsFromDraft(column, existing.props);
            const name = column.name.trim();
            if (name !== existing.name || !sameValue(props, existing.props)) {
                plan.ops.push({
                    op: "update",
                    id: existing.id,
                    set: {
                        ...(name !== existing.name ? { name } : {}),
                        ...(!sameValue(props, existing.props) ? { props } : {}),
                    },
                });
            }
        } else {
            const id = column.id || createNodeId();
            plan.ops.push({
                op: "add",
                parentId: table.id,
                node: newMapNode(id, "column", column.name.trim(), newColumnProps(column)),
            });
            plan.addedColumns += 1;
        }
    }

    for (const item of draft.indexes) {
        const existing = existingIndexById.get(item.id);
        if (existing) {
            const props = indexPropsFromDraft(item, existing.props);
            const name = item.name.trim();
            if (name !== existing.name || !sameValue(props, existing.props)) {
                plan.ops.push({
                    op: "update",
                    id: existing.id,
                    set: {
                        ...(name !== existing.name ? { name } : {}),
                        ...(!sameValue(props, existing.props) ? { props } : {}),
                    },
                });
            }
        } else {
            const id = item.id || createNodeId();
            plan.ops.push({
                op: "add",
                parentId: table.id,
                node: newMapNode(id, "index", item.name.trim(), newIndexProps(item)),
            });
            plan.addedIndexes += 1;
        }
    }

    // 让字段在前、索引在后的顺序稳定；只移动已存在且位置变化的子节点。
    draft.columns.forEach((column, order) => {
        const existing = existingColumnById.get(column.id);
        if (existing && existing.order !== order) {
            plan.ops.push({ op: "move", id: existing.id, parentId: table.id, index: order });
        }
    });
    draft.indexes.forEach((item, offset) => {
        const existing = existingIndexById.get(item.id);
        const order = draft.columns.length + offset;
        if (existing && existing.order !== order) {
            plan.ops.push({ op: "move", id: existing.id, parentId: table.id, index: order });
        }
    });

    const existingForeignKeys = Object.values(document.links).filter(
        (link) => link.type === "fk" && link.from === table.id,
    );
    const desktopedForeignKeys = new Map(
        draft.foreignKeys
            .filter((foreignKey) => foreignKey.sourceId)
            .map((foreignKey) => [foreignKey.sourceId as string, foreignKey]),
    );
    for (const link of existingForeignKeys) {
        const desired = desktopedForeignKeys.get(link.id);
        if (!desired) {
            plan.ops.push({ op: "unlink", id: link.id });
            plan.removedForeignKeys += 1;
            continue;
        }
        const before = foreignKeyDraftFromLink(link);
        if (!sameForeignKey(before, desired)) {
            plan.ops.push({ op: "unlink", id: link.id });
            plan.ops.push({
                op: "link",
                link: {
                    id: createLinkId(),
                    type: "fk",
                    from: table.id,
                    to: desired.to,
                    props: foreignKeyProps(desired),
                },
            });
            plan.addedForeignKeys += 1;
        }
    }
    for (const foreignKey of draft.foreignKeys) {
        if (foreignKey.sourceId) {
            continue;
        }
        plan.ops.push({
            op: "link",
            link: {
                id: createLinkId(),
                type: "fk",
                from: table.id,
                to: foreignKey.to,
                props: foreignKeyProps(foreignKey),
            },
        });
        plan.addedForeignKeys += 1;
    }

    // 字段改名/删除时同步维护“别的表指向本表”的外键，避免留下悬空映射。
    const renameByOldName = new Map<string, string>();
    for (const node of existingColumns) {
        const desired = draft.columns.find((column) => column.id === node.id);
        if (!desired) {
            continue;
        }
        const oldName = stringValue(node.props.name).trim();
        const newName = desired.name.trim();
        if (oldName && newName && oldName !== newName) {
            renameByOldName.set(oldName, newName);
        }
    }
    const removedNames = new Set(
        existingColumns
            .filter((node) => !draftColumnIds.has(node.id))
            .map((node) => stringValue(node.props.name).trim())
            .filter(Boolean),
    );
    const handledIncoming = new Set<string>();
    for (const link of Object.values(document.links)) {
        if (link.type !== "fk" || link.from === table.id || link.to !== table.id) {
            continue;
        }
        const toColumns = stringArray(link.props.toColumns);
        const fromColumns = stringArray(link.props.fromColumns);
        const removed = toColumns.some((name) => removedNames.has(name));
        const renamed = toColumns.some((name) => renameByOldName.has(name));
        if (!removed && !renamed) {
            continue;
        }
        handledIncoming.add(link.id);
        plan.ops.push({ op: "unlink", id: link.id });
        if (removed) {
            plan.removedForeignKeys += 1;
            continue;
        }
        const updatedToColumns = toColumns.map((name) => renameByOldName.get(name) ?? name);
        plan.ops.push({
            op: "link",
            link: {
                id: createLinkId(),
                type: "fk",
                from: link.from,
                to: link.to,
                props: { fromColumns, toColumns: updatedToColumns, ...foreignKeyActions(link.props) },
            },
        });
        plan.addedForeignKeys += 1;
    }

    return plan;
}

function foreignKeyActions(props: Record<string, unknown>): Record<string, unknown> {
    return {
        ...(fkAction(props.onDelete) ? { onDelete: fkAction(props.onDelete) } : {}),
        ...(fkAction(props.onUpdate) ? { onUpdate: fkAction(props.onUpdate) } : {}),
    };
}

/** 删除字段的引用影响；删除确认中用它在保存前展示链接、外键与索引。 */
export function findMapTableColumnImpact(
    document: MapDocument,
    draft: MapTableDesignDraft,
    columnId: string,
): MapTableColumnImpact {
    const column = draft.columns.find((item) => item.id === columnId);
    if (!column) {
        return { indexes: [], outgoingForeignKeys: [], incomingForeignKeys: [] };
    }
    const key = normalizedKey(column.name);
    return {
        indexes: draft.indexes.filter((item) => item.columns.some((name) => normalizedKey(name) === key)),
        outgoingForeignKeys: draft.foreignKeys.filter((item) =>
            item.fromColumns.some((name) => normalizedKey(name) === key),
        ),
        incomingForeignKeys: Object.values(document.links).filter(
            (link) =>
                link.type === "fk" &&
                link.to === draft.tableId &&
                stringArray(link.props.toColumns).some((name) => normalizedKey(name) === key),
        ),
    };
}

/** 删除字段并自动清理本表索引/出向外键映射；入向外键在保存时 unlink。 */
export function removeMapTableColumn(draft: MapTableDesignDraft, columnId: string): MapTableDesignDraft {
    const column = draft.columns.find((item) => item.id === columnId);
    if (!column) {
        return draft;
    }
    const key = normalizedKey(column.name);
    const columns = draft.columns.filter((item) => item.id !== columnId);
    const indexes = draft.indexes
        .map((item) => ({ ...item, columns: item.columns.filter((name) => normalizedKey(name) !== key) }))
        .filter((item) => item.columns.length > 0);
    const foreignKeys = draft.foreignKeys
        .map((item) => {
            const pairs = item.fromColumns
                .map((name, index) => ({ from: name, to: item.toColumns[index] ?? "" }))
                .filter((pair) => normalizedKey(pair.from) !== key);
            return {
                ...item,
                fromColumns: pairs.map((pair) => pair.from),
                toColumns: pairs.map((pair) => pair.to),
            };
        })
        .filter((item) => item.fromColumns.length > 0);
    return { ...draft, columns, indexes, foreignKeys };
}

/** 字段改名时同步更新本表索引与出向外键映射。 */
export function renameMapTableColumn(
    draft: MapTableDesignDraft,
    columnId: string,
    nextName: string,
): MapTableDesignDraft {
    const column = draft.columns.find((item) => item.id === columnId);
    if (!column) {
        return draft;
    }
    const oldKey = normalizedKey(column.name);
    const columns = draft.columns.map((item) => (item.id === columnId ? { ...item, name: nextName } : item));
    const indexes = draft.indexes.map((item) => ({
        ...item,
        columns: item.columns.map((name) => (normalizedKey(name) === oldKey ? nextName : name)),
    }));
    const foreignKeys = draft.foreignKeys.map((item) => ({
        ...item,
        fromColumns: item.fromColumns.map((name) => (normalizedKey(name) === oldKey ? nextName : name)),
    }));
    return { ...draft, columns, indexes, foreignKeys };
}

/** 批量补齐 id/created_at/updated_at；已存在同名字段不重复添加。 */
export function addCommonMapTableColumns(
    draft: MapTableDesignDraft,
    createNodeId: () => string = createMapNodeId,
): MapTableDesignDraft {
    const used = new Set(draft.columns.map((column) => normalizedKey(column.name)));
    const columns = [...draft.columns];
    const defaults: Array<Omit<MapTableColumnDraft, "id">> = [
        {
            name: "id",
            dataType: "bigint",
            length: "",
            nullable: false,
            primaryKey: true,
            autoIncrement: true,
            defaultValue: "",
            unique: false,
            comment: "主键",
        },
        {
            name: "created_at",
            dataType: "datetime",
            length: "",
            nullable: false,
            primaryKey: false,
            autoIncrement: false,
            defaultValue: "CURRENT_TIMESTAMP",
            unique: false,
            comment: "创建时间",
        },
        {
            name: "updated_at",
            dataType: "datetime",
            length: "",
            nullable: false,
            primaryKey: false,
            autoIncrement: false,
            defaultValue: "CURRENT_TIMESTAMP",
            unique: false,
            comment: "更新时间",
        },
    ];
    for (const item of defaults) {
        if (used.has(item.name)) {
            continue;
        }
        columns.push({ ...item, id: createNodeId() });
        used.add(item.name);
    }
    return { ...draft, columns };
}

function previewColumnNode(column: MapTableColumnDraft, parentId: string, order: number, existing?: MapNode): MapNode {
    const now = new Date().toISOString();
    return {
        id: column.id,
        type: "column",
        name: column.name.trim() || `column_${order + 1}`,
        parentId,
        order,
        fixed: false,
        props: newColumnProps(column),
        meta: existing?.meta ?? { ...TABLE_META_DEFAULTS, tags: [] },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    };
}

function previewIndexNode(item: MapTableIndexDraft, parentId: string, order: number, existing?: MapNode): MapNode {
    const now = new Date().toISOString();
    return {
        id: item.id,
        type: "index",
        name: item.name.trim() || `idx_${order + 1}`,
        parentId,
        order,
        fixed: false,
        props: newIndexProps(item),
        meta: existing?.meta ?? { ...TABLE_META_DEFAULTS, tags: [] },
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
    };
}

/** 把草稿套到临时文档，用于 DDL 预览；不写盘、不修改原文档。 */
export function buildMapTablePreviewDocument(document: MapDocument, draft: MapTableDesignDraft): MapDocument {
    const preview = structuredClone(document);
    const table = preview.nodes[draft.tableId];
    if (!table || table.type !== "table") {
        return preview;
    }
    table.name = draft.name.trim() || table.name;
    table.props = tablePropsFromDraft(table, draft);
    preview.nodes = Object.fromEntries(
        Object.entries(preview.nodes).filter(
            ([, node]) => !(node.parentId === table.id && (node.type === "column" || node.type === "index")),
        ),
    );
    const index = buildMapIndex(document);
    const existingById = new Map(childrenOf(index, table.id).map((node) => [node.id, node]));
    draft.columns.forEach((column, order) => {
        preview.nodes[column.id] = previewColumnNode(column, table.id, order, existingById.get(column.id));
    });
    draft.indexes.forEach((item, offset) => {
        preview.nodes[item.id] = previewIndexNode(
            item,
            table.id,
            draft.columns.length + offset,
            existingById.get(item.id),
        );
    });
    preview.links = Object.fromEntries(
        Object.entries(preview.links).filter(([, link]) => !(link.type === "fk" && link.from === table.id)),
    );
    const now = new Date().toISOString();
    for (const foreignKey of draft.foreignKeys) {
        preview.links[foreignKey.id] = {
            id: foreignKey.id,
            type: "fk",
            from: table.id,
            to: foreignKey.to,
            props: foreignKeyProps(foreignKey),
            createdAt: now,
            updatedAt: now,
        };
    }
    return preview;
}

/** 生成当前表（含未保存修改）的 MySQL DDL 预览。 */
export function previewMapTableDdl(
    document: MapDocument,
    draft: MapTableDesignDraft,
    options: MapTableDdlPreviewOptions = {},
): string {
    return exportMapDdl(buildMapTablePreviewDocument(document, draft), {
        tableIds: [draft.tableId],
        ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
    });
}

export interface MapErColumn {
    id: string;
    name: string;
    dataType: string;
    primaryKey: boolean;
    nullable: boolean;
}

export interface MapErRelation {
    linkId: string;
    fromTableId: string;
    toTableId: string;
    fromTableName: string;
    toTableName: string;
    fromColumns: string[];
    toColumns: string[];
    onDelete: string;
    onUpdate: string;
    typeCompatible: boolean;
}

export interface MapErTable {
    id: string;
    name: string;
    physicalName: string;
    databaseName: string;
    columns: MapErColumn[];
    indexes: number;
    outgoing: MapErRelation[];
    incoming: MapErRelation[];
}

export interface MapErModel {
    tables: MapErTable[];
    relations: MapErRelation[];
}

/** ER 总览数据：按数据库连接与表排序，附带字段、索引数与双向外键关系。 */
export function buildMapErModel(document: MapDocument): MapErModel {
    const index = buildMapIndex(document);
    const scopeLabel = (node: MapNode): string => tableScope(document, node).database?.name ?? "";
    const tableNodes = Object.values(document.nodes)
        .filter((node) => node.type === "table")
        .sort((left, right) => {
            return (
                scopeLabel(left).localeCompare(scopeLabel(right), "zh-Hans-CN") ||
                left.order - right.order ||
                left.name.localeCompare(right.name, "zh-Hans-CN")
            );
        });
    const tableById = new Map(tableNodes.map((node) => [node.id, node]));
    const relations: MapErRelation[] = [];
    for (const link of Object.values(document.links)) {
        if (link.type !== "fk") {
            continue;
        }
        const fromTable = tableById.get(link.from);
        const toTable = tableById.get(link.to);
        if (!fromTable || !toTable) {
            continue;
        }
        const fromColumns = stringArray(link.props.fromColumns);
        const toColumns = stringArray(link.props.toColumns);
        let typeCompatible = true;
        const pairs = Math.min(fromColumns.length, toColumns.length);
        for (let pair = 0; pair < pairs; pair += 1) {
            const fromColumn = childrenOf(index, fromTable.id).find(
                (node) =>
                    node.type === "column" &&
                    normalizedKey(stringValue(node.props.name)) === normalizedKey(fromColumns[pair] ?? ""),
            );
            const toColumn = childrenOf(index, toTable.id).find(
                (node) =>
                    node.type === "column" &&
                    normalizedKey(stringValue(node.props.name)) === normalizedKey(toColumns[pair] ?? ""),
            );
            if (!fromColumn || !toColumn) {
                typeCompatible = false;
                break;
            }
            const left = mapColumnTypeSignature(fromColumn);
            const right = mapColumnTypeSignature(toColumn);
            if (left !== right) {
                typeCompatible = false;
                break;
            }
        }
        relations.push({
            linkId: link.id,
            fromTableId: fromTable.id,
            toTableId: toTable.id,
            fromTableName: fromTable.name,
            toTableName: toTable.name,
            fromColumns,
            toColumns,
            onDelete: fkAction(link.props.onDelete),
            onUpdate: fkAction(link.props.onUpdate),
            typeCompatible,
        });
    }
    const tables: MapErTable[] = tableNodes.map((table) => {
        const { database } = tableScope(document, table);
        const columns = childrenOf(index, table.id)
            .filter((node) => node.type === "column")
            .map((node) => ({
                id: node.id,
                name: stringValue(node.props.name).trim() || node.name,
                dataType: mapColumnTypeSignature(node) || "未设置类型",
                primaryKey: node.props.primaryKey === true,
                nullable: node.props.nullable !== false,
            }));
        return {
            id: table.id,
            name: table.name,
            physicalName: stringValue(table.props.physicalName).trim() || table.name,
            databaseName: database?.name ?? "未归类连接",
            columns,
            indexes: childrenOf(index, table.id).filter((node) => node.type === "index").length,
            outgoing: relations.filter((relation) => relation.fromTableId === table.id),
            incoming: relations.filter((relation) => relation.toTableId === table.id),
        };
    });
    return { tables, relations };
}
