import { buildMapIndex, childrenOf } from "../indexes";
import type { MapDocument, MapLink, MapNode } from "../types";

export interface MapDdlOptions {
    generatedAt?: string;
    /** 只导出指定表的 CREATE TABLE，并保留这些表发起的外键。用于表设计器单表预览。 */
    tableIds?: readonly string[];
}

function quote(identifier: string): string {
    return `\`${identifier.replaceAll("`", "``")}\``;
}

function quoteString(value: string): string {
    return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "''")}'`;
}

function sqlType(column: MapNode): string {
    const raw = typeof column.props.dataType === "string" ? column.props.dataType.trim() : "";
    const base = raw || "TEXT";
    if (base.includes("(")) {
        return base;
    }
    const length = column.props.length;
    if (typeof length === "number" || (typeof length === "string" && length.trim() !== "")) {
        return `${base}(${String(length).trim()})`;
    }
    const precision = column.props.precision;
    if (typeof precision === "number" || (typeof precision === "string" && precision.trim() !== "")) {
        const scale = column.props.scale;
        const hasScale = typeof scale === "number" || (typeof scale === "string" && scale.trim() !== "");
        return `${base}(${String(precision).trim()}${hasScale ? `,${String(scale).trim()}` : ""})`;
    }
    return base;
}

function sqlDefault(value: unknown): string | null {
    if (value === undefined || value === null) {
        return null;
    }
    if (typeof value === "number") {
        return String(value);
    }
    if (typeof value === "boolean") {
        return value ? "1" : "0";
    }
    if (typeof value !== "string") {
        return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return null;
    }
    if (/^(CURRENT_TIMESTAMP(?:\(\d*\))?|NULL|TRUE|FALSE|NOW\(\))$/i.test(trimmed)) {
        return trimmed;
    }
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        return trimmed;
    }
    return quoteString(trimmed);
}

function columnDefinition(column: MapNode): string {
    const name =
        typeof column.props.name === "string" && column.props.name.trim() ? column.props.name.trim() : column.name;
    const parts = [quote(name), sqlType(column)];
    const primaryKey = column.props.primaryKey === true;
    if (primaryKey || column.props.nullable === false) {
        parts.push("NOT NULL");
    }
    if (column.props.autoIncrement === true) {
        parts.push("AUTO_INCREMENT");
    }
    const defaultValue = sqlDefault(column.props.defaultValue);
    if (defaultValue !== null) {
        parts.push(`DEFAULT ${defaultValue}`);
    }
    if (column.props.unique === true && !primaryKey) {
        parts.push("UNIQUE");
    }
    if (typeof column.props.comment === "string" && column.props.comment.trim()) {
        parts.push(`COMMENT ${quoteString(column.props.comment.trim())}`);
    }
    return parts.join(" ");
}

function tableName(table: MapNode): string {
    const physical = table.props.physicalName;
    return typeof physical === "string" && physical.trim() ? physical.trim() : table.name;
}

function databaseName(database: MapNode): string {
    const code = database.props.code;
    return typeof code === "string" && code.trim() ? code.trim() : database.name;
}

/** 表归属：父级即数据库连接。 */
function tableScope(document: MapDocument, table: MapNode): { database?: MapNode } {
    const database = table.parentId ? document.nodes[table.parentId] : undefined;
    return { database };
}

function scopeLabel(document: MapDocument, table: MapNode): string {
    const { database } = tableScope(document, table);
    return database ? databaseName(database) : "";
}

function normalizeAction(value: unknown): string | null {
    if (typeof value !== "string") {
        return null;
    }
    const normalized = value.trim().toUpperCase().replaceAll("_", " ");
    return /^(CASCADE|SET NULL|RESTRICT|NO ACTION|SET DEFAULT)$/.test(normalized) ? normalized : null;
}

function stringArray(value: unknown): string[] {
    return Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "")
        : [];
}

function foreignKeyStatement(link: MapLink, document: MapDocument): string | null {
    const fromTable = document.nodes[link.from];
    const toTable = document.nodes[link.to];
    if (!fromTable || !toTable || fromTable.type !== "table" || toTable.type !== "table") {
        return null;
    }
    const fromColumns = stringArray(link.props.fromColumns);
    const toColumns = stringArray(link.props.toColumns);
    if (fromColumns.length === 0 || toColumns.length === 0 || fromColumns.length !== toColumns.length) {
        return null;
    }
    const onDelete = normalizeAction(link.props.onDelete);
    const onUpdate = normalizeAction(link.props.onUpdate);
    const clauses = [
        `ALTER TABLE ${quote(tableName(fromTable))} ADD CONSTRAINT ${quote(`fk_${link.id}`)}`,
        `FOREIGN KEY (${fromColumns.map(quote).join(", ")}) REFERENCES ${quote(tableName(toTable))} (${toColumns
            .map(quote)
            .join(", ")})`,
        onDelete ? `ON DELETE ${onDelete}` : "",
        onUpdate ? `ON UPDATE ${onUpdate}` : "",
    ].filter(Boolean);
    return `${clauses.join(" ")};`;
}

/** MySQL 方言 DDL：数据库/表/字段/索引/外键；只生成文本，不执行。 */
export function exportMapDdl(document: MapDocument, options: MapDdlOptions = {}): string {
    const index = buildMapIndex(document);
    const generatedAt = options.generatedAt ?? new Date().toISOString();
    const root = document.nodes[document.rootId];
    const tableFilter = options.tableIds ? new Set(options.tableIds) : null;
    const lines: string[] = [
        "-- MindCode 总图 DDL（MySQL 方言，仅导出，不执行）",
        `-- 项目：${root?.name ?? ""}`,
        `-- 修订：rev ${document.revision}`,
        `-- 生成时间：${generatedAt}`,
        "",
    ];

    for (const node of Object.values(document.nodes)) {
        if (tableFilter === null && node.type === "database") {
            lines.push(`-- 数据库连接：${databaseName(node)}（${String(node.props.dbms ?? "MYSQL")}）`);
        }
        if (node.type !== "table") {
            continue;
        }
        if (tableFilter !== null && !tableFilter.has(node.id)) {
            continue;
        }
        const scope = scopeLabel(document, node);
        if (scope) {
            lines.push(`-- 表：${tableName(node)} · ${scope}`);
        }
        const columns = childrenOf(index, node.id).filter((child) => child.type === "column");
        if (columns.length === 0) {
            lines.push(`-- 表 ${tableName(node)} 尚未定义字段，已跳过`);
            lines.push("");
            continue;
        }
        const definitions: string[] = columns.map((column) => `  ${columnDefinition(column)}`);
        const primaryKeys = columns
            .filter((column) => column.props.primaryKey === true)
            .map((column) =>
                quote(
                    typeof column.props.name === "string" && column.props.name.trim()
                        ? column.props.name.trim()
                        : column.name,
                ),
            );
        if (primaryKeys.length > 0) {
            definitions.push(`  PRIMARY KEY (${primaryKeys.join(", ")})`);
        }
        for (const child of childrenOf(index, node.id)) {
            if (child.type !== "index") {
                continue;
            }
            const indexName =
                typeof child.props.name === "string" && child.props.name.trim() ? child.props.name.trim() : child.name;
            const columnsList = stringArray(child.props.columns);
            if (columnsList.length === 0 || !indexName.trim()) {
                continue;
            }
            const keyword = child.props.unique === true ? "UNIQUE KEY" : "KEY";
            definitions.push(`  ${keyword} ${quote(indexName)} (${columnsList.map(quote).join(", ")})`);
        }
        lines.push(`CREATE TABLE ${quote(tableName(node))} (`);
        lines.push(definitions.join(",\n"));
        lines.push(");");
        if (typeof node.props.comment === "string" && node.props.comment.trim()) {
            lines.push(`ALTER TABLE ${quote(tableName(node))} COMMENT = ${quoteString(node.props.comment.trim())};`);
        }
        lines.push("");
    }

    const foreignKeys = Object.values(document.links)
        .filter((link) => link.type === "fk")
        .filter((link) => tableFilter === null || tableFilter.has(link.from))
        .map((link) => foreignKeyStatement(link, document))
        .filter((statement): statement is string => statement !== null);
    if (foreignKeys.length > 0) {
        lines.push("-- 外键");
        lines.push(...foreignKeys);
        lines.push("");
    }
    return `${lines.join("\n")}\n`;
}
