import { AlertTriangle, ArrowLeft, ArrowRight, Database, KeyRound, Search, Table2, X } from "lucide-react";
import { type ReactElement, useEffect, useMemo, useState } from "react";
import { Modal } from "../shell/Modal";
import { type MapErModel, type MapErRelation, type MapErTable, buildMapErModel } from "./map-table-designer";
import { mapUiActions, useMapUi } from "./map-ui-store";

function relationText(relation: MapErRelation, direction: "outgoing" | "incoming"): string {
    const columns =
        direction === "outgoing"
            ? `${relation.fromColumns.join(", ") || "?"} → ${relation.toTableName}.${
                  relation.toColumns.join(", ") || "?"
              }`
            : `${relation.fromTableName}.${relation.fromColumns.join(", ") || "?"} → ${
                  relation.toColumns.join(", ") || "?"
              }`;
    return columns;
}

function matchesQuery(table: MapErTable, query: string): boolean {
    if (!query) {
        return true;
    }
    const normalized = query.trim().toLowerCase();
    if (!normalized) {
        return true;
    }
    if (
        table.name.toLowerCase().includes(normalized) ||
        table.physicalName.toLowerCase().includes(normalized) ||
        table.databaseName.toLowerCase().includes(normalized)
    ) {
        return true;
    }
    return table.columns.some((column) => column.name.toLowerCase().includes(normalized));
}

function ErTableCard({ table, query }: { table: MapErTable; query: string }): ReactElement {
    const visibleColumns = table.columns.slice(0, 8);
    const incompatible = [...table.outgoing, ...table.incoming].filter((relation) => !relation.typeCompatible).length;
    return (
        <article className="mc-map-er__table" data-testid={`map-er-table-${table.id}`}>
            <header className="mc-map-er__table-head">
                <div>
                    <strong>{table.name}</strong>
                    <code>{table.physicalName}</code>
                </div>
                <button
                    type="button"
                    className="mc-link-button"
                    onClick={() => mapUiActions.openTableDesigner(table.id)}
                    data-testid={`map-er-open-${table.id}`}
                >
                    <Table2 size={12} aria-hidden="true" />
                    打开设计器
                </button>
            </header>
            <div className="mc-map-er__table-meta">
                <span>
                    <Database size={11} aria-hidden="true" />
                    {table.databaseName}
                </span>
                <span>{table.columns.length} 字段</span>
                <span>{table.indexes} 索引</span>
                {table.columns.some((column) => column.primaryKey) ? (
                    <span className="is-pk">
                        <KeyRound size={11} aria-hidden="true" />
                        主键
                    </span>
                ) : (
                    <span className="is-warning">无主键</span>
                )}
                {incompatible > 0 ? (
                    <span className="is-warning">
                        <AlertTriangle size={11} aria-hidden="true" />
                        {incompatible} 条类型不一致
                    </span>
                ) : null}
            </div>
            <ul className="mc-map-er__columns">
                {visibleColumns.length === 0 ? (
                    <li className="mc-map-er__empty">尚未定义字段</li>
                ) : (
                    visibleColumns.map((column) => (
                        <li
                            key={column.id}
                            className={query && column.name.toLowerCase().includes(query.toLowerCase()) ? "is-hit" : ""}
                        >
                            <span className="mc-map-er__column-name">
                                {column.primaryKey ? <KeyRound size={10} aria-hidden="true" /> : null}
                                {column.name}
                            </span>
                            <span className="mc-map-er__column-type">{column.dataType}</span>
                            <span className="mc-map-er__column-null">{column.nullable ? "NULL" : "NOT NULL"}</span>
                        </li>
                    ))
                )}
                {table.columns.length > visibleColumns.length ? (
                    <li className="mc-map-er__more">还有 {table.columns.length - visibleColumns.length} 个字段…</li>
                ) : null}
            </ul>
            {table.outgoing.length > 0 || table.incoming.length > 0 ? (
                <div className="mc-map-er__relations">
                    {table.outgoing.map((relation) => (
                        <div
                            key={`out-${relation.linkId}`}
                            className={`mc-map-er__relation${relation.typeCompatible ? "" : " is-warning"}`}
                            title={relation.typeCompatible ? undefined : "外键字段类型不一致（W-05）"}
                        >
                            <ArrowRight size={11} aria-hidden="true" />
                            <span>{relationText(relation, "outgoing")}</span>
                        </div>
                    ))}
                    {table.incoming.map((relation) => (
                        <div
                            key={`in-${relation.linkId}`}
                            className={`mc-map-er__relation is-incoming${relation.typeCompatible ? "" : " is-warning"}`}
                            title={relation.typeCompatible ? undefined : "外键字段类型不一致（W-05）"}
                        >
                            <ArrowLeft size={11} aria-hidden="true" />
                            <span>{relationText(relation, "incoming")}</span>
                        </div>
                    ))}
                </div>
            ) : null}
        </article>
    );
}

export function MapErView(): ReactElement | null {
    const ui = useMapUi();
    const mapDocument = ui.document;
    const [query, setQuery] = useState("");

    useEffect(() => {
        if (!ui.erOpen) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            mapUiActions.closeErView();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [ui.erOpen]);

    const model = useMemo<MapErModel | null>(
        () => (ui.erOpen && mapDocument ? buildMapErModel(mapDocument) : null),
        [ui.erOpen, mapDocument],
    );

    if (!ui.erOpen || !mapDocument || !model) {
        return null;
    }

    const filtered = model.tables.filter((table) => matchesQuery(table, query));
    const groups = new Map<string, MapErTable[]>();
    for (const table of filtered) {
        const groupKey = table.databaseName;
        const list = groups.get(groupKey);
        if (list) {
            list.push(table);
        } else {
            groups.set(groupKey, [table]);
        }
    }
    const incompatible = model.relations.filter((relation) => !relation.typeCompatible).length;

    return (
        <Modal
            title="ER 视图"
            subtitle={`${model.tables.length} 张表 · ${model.relations.length} 条外键关系 · 点击表卡片打开设计器`}
            icon={<Database size={18} aria-hidden="true" />}
            onClose={() => mapUiActions.closeErView()}
            width="xl"
            testId="map-er-view"
            footer={
                <>
                    <span className="mc-map-er__footer-note">
                        {filtered.length} / {model.tables.length} 张表
                        {incompatible > 0 ? ` · ${incompatible} 条外键类型不一致` : ""}
                    </span>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => mapUiActions.closeErView()}
                    >
                        <X size={13} aria-hidden="true" />
                        关闭
                    </button>
                </>
            }
        >
            <div className="mc-map-er">
                <div className="mc-map-er__toolbar">
                    <label className="mc-map-er__search">
                        <Search size={14} aria-hidden="true" />
                        <input
                            data-autofocus
                            value={query}
                            placeholder="搜索表名、物理名或字段…"
                            aria-label="搜索 ER 视图"
                            onChange={(event) => setQuery(event.target.value)}
                        />
                        {query ? (
                            <button type="button" aria-label="清空搜索" onClick={() => setQuery("")}>
                                <X size={12} aria-hidden="true" />
                            </button>
                        ) : null}
                    </label>
                    <span className="mc-map-er__hint">关系按表卡片展示；类型不一致的字段映射以警告标记。</span>
                </div>

                {filtered.length === 0 ? (
                    <p className="mc-map-er__empty-state">没有匹配「{query}」的数据表。</p>
                ) : (
                    <div className="mc-map-er__groups">
                        {[...groups.entries()].map(([groupKey, tables]) => (
                            <section key={groupKey} className="mc-map-er__group" aria-label={groupKey}>
                                <h3>
                                    <Database size={13} aria-hidden="true" />
                                    {groupKey}
                                    <span>{tables.length} 张表</span>
                                </h3>
                                <div className="mc-map-er__grid">
                                    {tables.map((table) => (
                                        <ErTableCard key={table.id} table={table} query={query} />
                                    ))}
                                </div>
                            </section>
                        ))}
                    </div>
                )}
            </div>
        </Modal>
    );
}
