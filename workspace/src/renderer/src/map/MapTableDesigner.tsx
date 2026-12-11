import hljs from "highlight.js/lib/common";
import {
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    Check,
    Copy,
    GripVertical,
    Info,
    KeyRound,
    Plus,
    RefreshCw,
    Table2,
    Trash2,
} from "lucide-react";
import { type DragEvent, type ReactElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MapDocument, MapNode } from "../../../design/types";
import { Modal } from "../shell/Modal";
import { toShellError } from "../shell/errors";
import { createMapLinkId, createMapNodeId } from "./map-node-actions";
import {
    MAP_TABLE_COLUMN_TYPES,
    type MapTableColumnDraft,
    type MapTableDesignDraft,
    type MapTableDesignIssue,
    type MapTableForeignKeyDraft,
    type MapTableIndexDraft,
    addCommonMapTableColumns,
    buildMapTableDesignOps,
    findMapTableColumnImpact,
    listMapTableColumnNodes,
    listMapTableTargets,
    mapTableDesignDirty,
    previewMapTableDdl,
    readMapTableDesign,
    removeMapTableColumn,
    renameMapTableColumn,
    validateMapTableDesign,
} from "./map-table-designer";
import { mapUiActions, useMapUi } from "./map-ui-store";

export interface MapTableDesignerProps {
    workspacePath: string;
    editable: boolean;
}

type TableDesignerTab = "columns" | "indexes" | "foreignKeys" | "ddl";

const TABS: ReadonlyArray<{ id: TableDesignerTab; label: string }> = [
    { id: "columns", label: "字段" },
    { id: "indexes", label: "索引" },
    { id: "foreignKeys", label: "外键" },
    { id: "ddl", label: "DDL" },
];

function nodeColumnName(node: MapNode): string {
    return typeof node.props.name === "string" && node.props.name.trim() ? node.props.name.trim() : node.name;
}

function tableLabel(document: MapDocument, table: MapNode): string {
    const database = table.parentId ? document.nodes[table.parentId] : undefined;
    return database ? `${database.name} / ${table.name}` : table.name;
}

function tabForField(field: string): TableDesignerTab {
    if (field.startsWith("indexes.")) {
        return "indexes";
    }
    if (field.startsWith("foreignKeys.")) {
        return "foreignKeys";
    }
    if (field === "ddl") {
        return "ddl";
    }
    return "columns";
}

function fieldIssues(issues: readonly MapTableDesignIssue[], field: string): MapTableDesignIssue[] {
    return issues.filter((issue) => issue.field === field);
}

function rowIssues(issues: readonly MapTableDesignIssue[], prefix: string): MapTableDesignIssue[] {
    return issues.filter((issue) => issue.field === prefix || issue.field.startsWith(`${prefix}.`));
}

function severityClass(issue: MapTableDesignIssue): string {
    return issue.severity === "error" ? "is-error" : "is-warning";
}

function TableIssueList({
    issues,
    onFocus,
    testId,
}: {
    issues: readonly MapTableDesignIssue[];
    onFocus: (field: string) => void;
    testId?: string;
}): ReactElement | null {
    if (issues.length === 0) {
        return null;
    }
    return (
        <ul className="mc-table-designer__issues" data-testid={testId}>
            {issues.map((issue, index) => (
                <li key={`${issue.field}-${issue.message}-${index}`} className={severityClass(issue)}>
                    <button type="button" onClick={() => onFocus(issue.field)}>
                        {issue.severity === "error" ? (
                            <AlertTriangle size={11} aria-hidden="true" />
                        ) : (
                            <Info size={11} aria-hidden="true" />
                        )}
                        {issue.message}
                    </button>
                </li>
            ))}
        </ul>
    );
}

function copyText(text: string): Promise<boolean> {
    return (async () => {
        try {
            if (navigator.clipboard?.writeText) {
                await navigator.clipboard.writeText(text);
                return true;
            }
        } catch {
            // 剪贴板权限受限时退回 execCommand。
        }
        try {
            const area = document.createElement("textarea");
            area.value = text;
            area.setAttribute("readonly", "true");
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.append(area);
            area.select();
            const copied = document.execCommand("copy");
            area.remove();
            return copied;
        } catch {
            return false;
        }
    })();
}

function nextIndexName(draft: MapTableDesignDraft): string {
    const prefix = `idx_${draft.physicalName.trim().toLowerCase() || "table"}`;
    const used = new Set(draft.indexes.map((item) => item.name.trim().toLowerCase()));
    let sequence = 1;
    while (used.has(`${prefix}_${sequence}`)) {
        sequence += 1;
    }
    return `${prefix}_${sequence}`;
}

function newColumnDraft(order: number): MapTableColumnDraft {
    return {
        id: createMapNodeId(),
        name: `column_${order}`,
        dataType: "varchar",
        length: "255",
        nullable: true,
        primaryKey: false,
        autoIncrement: false,
        defaultValue: "",
        unique: false,
        comment: "",
    };
}

export function MapTableDesigner({ workspacePath, editable }: MapTableDesignerProps): ReactElement | null {
    const ui = useMapUi();
    const mapDocument = ui.document;
    const tableId = ui.tableDesigner?.tableId ?? null;
    const table = mapDocument && tableId ? mapDocument.nodes[tableId] : undefined;
    const [draft, setDraft] = useState<MapTableDesignDraft | null>(() =>
        mapDocument && tableId ? readMapTableDesign(mapDocument, tableId) : null,
    );
    const originalRef = useRef<MapTableDesignDraft | null>(draft ? structuredClone(draft) : null);
    const [tab, setTab] = useState<TableDesignerTab>("columns");
    const [saving, setSaving] = useState(false);
    const [serverError, setServerError] = useState<string | null>(null);
    const [confirmClose, setConfirmClose] = useState(false);
    const [pendingDeleteColumnId, setPendingDeleteColumnId] = useState<string | null>(null);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [copied, setCopied] = useState(false);
    const panelRef = useRef<HTMLDivElement | null>(null);

    const issues = useMemo(
        () => (mapDocument && draft ? validateMapTableDesign(mapDocument, draft) : []),
        [mapDocument, draft],
    );
    const errorIssues = useMemo(() => issues.filter((issue) => issue.severity === "error"), [issues]);
    const warningIssues = useMemo(() => issues.filter((issue) => issue.severity === "warning"), [issues]);
    const dirty = Boolean(draft && originalRef.current && mapTableDesignDirty(originalRef.current, draft));
    const readOnly = ui.readOnly || !editable;
    const activeTableId = table?.type === "table" ? table.id : null;

    // 组件可能先挂载、后打开设计器；表 id 变化时重新读取草稿，文档外部更新不覆盖未保存草稿。
    useEffect(() => {
        if (!activeTableId) {
            if (draft) {
                setDraft(null);
            }
            originalRef.current = null;
            return;
        }
        if (draft?.tableId === activeTableId) {
            return;
        }
        const next = mapDocument ? readMapTableDesign(mapDocument, activeTableId) : null;
        originalRef.current = next ? structuredClone(next) : null;
        setDraft(next);
    }, [activeTableId, draft, mapDocument]);

    const ddl = useMemo(
        () => (tab === "ddl" && mapDocument && draft ? previewMapTableDdl(mapDocument, draft) : ""),
        [tab, mapDocument, draft],
    );
    const ddlHtml = useMemo(() => {
        if (!ddl) {
            return "";
        }
        try {
            return hljs.highlight(ddl, { language: "sql", ignoreIllegals: true }).value;
        } catch {
            return "";
        }
    }, [ddl]);

    const requestClose = useCallback((): void => {
        if (saving) {
            return;
        }
        if (dirty) {
            setConfirmClose(true);
            return;
        }
        mapUiActions.closeTableDesigner();
    }, [dirty, saving]);

    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") {
                return;
            }
            event.preventDefault();
            event.stopPropagation();
            requestClose();
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [requestClose]);

    useEffect(() => {
        if (!copied) {
            return;
        }
        const timer = window.setTimeout(() => setCopied(false), 1600);
        return () => window.clearTimeout(timer);
    }, [copied]);

    if (!mapDocument || !tableId || !table || table.type !== "table" || !draft) {
        return null;
    }

    const focusField = (field: string): void => {
        setTab(tabForField(field));
        window.setTimeout(() => {
            const element = panelRef.current?.querySelector<HTMLElement>(`[data-table-field="${field}"]`);
            element?.focus();
            element?.scrollIntoView?.({ block: "center" });
        }, 0);
    };

    const updateColumn = (index: number, patch: Partial<MapTableColumnDraft>): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            const column = current.columns[index];
            if (!column) {
                return current;
            }
            if (patch.name !== undefined) {
                return renameMapTableColumn(current, column.id, patch.name);
            }
            return {
                ...current,
                columns: current.columns.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
            };
        });
        setServerError(null);
    };

    const moveColumn = (from: number, to: number): void => {
        if (from === to) {
            return;
        }
        setDraft((current) => {
            if (!current || to < 0 || to >= current.columns.length) {
                return current;
            }
            const columns = [...current.columns];
            const [moved] = columns.splice(from, 1);
            if (!moved) {
                return current;
            }
            columns.splice(to, 0, moved);
            return { ...current, columns };
        });
        setServerError(null);
    };

    const removeColumn = (columnId: string): void => {
        const impact = findMapTableColumnImpact(mapDocument, draft, columnId);
        if (
            impact.indexes.length > 0 ||
            impact.outgoingForeignKeys.length > 0 ||
            impact.incomingForeignKeys.length > 0
        ) {
            setPendingDeleteColumnId(columnId);
            return;
        }
        setDraft((current) => (current ? removeMapTableColumn(current, columnId) : current));
        setServerError(null);
    };

    const confirmRemoveColumn = (): void => {
        if (!pendingDeleteColumnId) {
            return;
        }
        setDraft((current) => (current ? removeMapTableColumn(current, pendingDeleteColumnId) : current));
        setPendingDeleteColumnId(null);
        setServerError(null);
    };

    const updateIndex = (index: number, patch: Partial<MapTableIndexDraft>): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                indexes: current.indexes.map((item, itemIndex) => (itemIndex === index ? { ...item, ...patch } : item)),
            };
        });
        setServerError(null);
    };

    const addIndex = (): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                indexes: [
                    ...current.indexes,
                    {
                        id: createMapNodeId(),
                        name: nextIndexName(current),
                        unique: false,
                        type: "BTREE",
                        columns: current.columns[0]?.name ? [current.columns[0].name] : [],
                    },
                ],
            };
        });
        setServerError(null);
    };

    const removeIndex = (index: number): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return { ...current, indexes: current.indexes.filter((_item, itemIndex) => itemIndex !== index) };
        });
        setServerError(null);
    };

    const addIndexColumn = (index: number, name: string): void => {
        if (!name) {
            return;
        }
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                indexes: current.indexes.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, columns: [...item.columns, name] } : item,
                ),
            };
        });
        setServerError(null);
    };

    const removeIndexColumn = (index: number, position: number): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                indexes: current.indexes.map((item, itemIndex) =>
                    itemIndex === index
                        ? { ...item, columns: item.columns.filter((_name, columnIndex) => columnIndex !== position) }
                        : item,
                ),
            };
        });
        setServerError(null);
    };

    const updateForeignKey = (index: number, patch: Partial<MapTableForeignKeyDraft>): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                foreignKeys: current.foreignKeys.map((item, itemIndex) =>
                    itemIndex === index ? { ...item, ...patch } : item,
                ),
            };
        });
        setServerError(null);
    };

    const addForeignKey = (): void => {
        const targets = listMapTableTargets(mapDocument, table.id);
        const target = targets[0];
        if (!target) {
            return;
        }
        const targetColumns = listMapTableColumnNodes(mapDocument, target.id);
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                foreignKeys: [
                    ...current.foreignKeys,
                    {
                        id: createMapLinkId(),
                        sourceId: null,
                        to: target.id,
                        fromColumns: current.columns[0]?.name ? [current.columns[0].name] : [""],
                        toColumns: targetColumns[0] ? [nodeColumnName(targetColumns[0])] : [""],
                        onDelete: "",
                        onUpdate: "",
                    },
                ],
            };
        });
        setServerError(null);
    };

    const removeForeignKey = (index: number): void => {
        setDraft((current) => {
            if (!current) {
                return current;
            }
            return {
                ...current,
                foreignKeys: current.foreignKeys.filter((_item, itemIndex) => itemIndex !== index),
            };
        });
        setServerError(null);
    };

    const changeForeignKeyTarget = (index: number, targetId: string): void => {
        const targetColumns = listMapTableColumnNodes(mapDocument, targetId);
        updateForeignKey(index, {
            to: targetId,
            fromColumns: draft.columns[0]?.name ? [draft.columns[0].name] : [""],
            toColumns: targetColumns[0] ? [nodeColumnName(targetColumns[0])] : [""],
        });
    };

    const addForeignKeyPair = (index: number): void => {
        const foreignKey = draft.foreignKeys[index];
        if (!foreignKey) {
            return;
        }
        const targetColumns = listMapTableColumnNodes(mapDocument, foreignKey.to);
        const usedFrom = new Set(foreignKey.fromColumns.map((name) => name.trim().toLowerCase()));
        const usedTo = new Set(foreignKey.toColumns.map((name) => name.trim().toLowerCase()));
        const fromColumn = draft.columns.find((column) => !usedFrom.has(column.name.trim().toLowerCase()));
        const toColumn = targetColumns.find((column) => !usedTo.has(nodeColumnName(column).toLowerCase()));
        updateForeignKey(index, {
            fromColumns: [...foreignKey.fromColumns, fromColumn?.name ?? ""],
            toColumns: [...foreignKey.toColumns, toColumn ? nodeColumnName(toColumn) : ""],
        });
    };

    const removeForeignKeyPair = (index: number, position: number): void => {
        const foreignKey = draft.foreignKeys[index];
        if (!foreignKey) {
            return;
        }
        updateForeignKey(index, {
            fromColumns: foreignKey.fromColumns.filter((_name, pairIndex) => pairIndex !== position),
            toColumns: foreignKey.toColumns.filter((_name, pairIndex) => pairIndex !== position),
        });
    };

    const save = (): void => {
        if (readOnly || saving) {
            return;
        }
        const problems = validateMapTableDesign(mapDocument, draft).filter((issue) => issue.severity === "error");
        if (problems.length > 0) {
            const first = problems[0];
            if (first) {
                focusField(first.field);
                setServerError(`有 ${problems.length} 个错误需要修正后才能保存`);
            }
            return;
        }
        const plan = buildMapTableDesignOps(mapDocument, draft);
        if (plan.ops.length === 0) {
            mapUiActions.setNotice({ tone: "info", message: "表设计器没有需要保存的修改" });
            mapUiActions.closeTableDesigner();
            return;
        }
        setSaving(true);
        setServerError(null);
        void (async () => {
            try {
                await mapUiActions.applyOps(workspacePath, plan.ops, `更新表「${draft.name.trim() || table.name}」`, {
                    notice: `已保存表「${draft.name.trim() || table.name}」`,
                    undo: true,
                    selectId: table.id,
                });
                mapUiActions.closeTableDesigner();
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
                setSaving(false);
            }
        })();
    };

    const pendingColumn = pendingDeleteColumnId
        ? draft.columns.find((column) => column.id === pendingDeleteColumnId)
        : undefined;
    const pendingImpact = pendingDeleteColumnId
        ? findMapTableColumnImpact(mapDocument, draft, pendingDeleteColumnId)
        : null;
    const incomingForeignKeys = Object.values(mapDocument.links).filter(
        (link) => link.type === "fk" && link.to === table.id && link.from !== table.id,
    );
    const tableTargets = listMapTableTargets(mapDocument, table.id);
    const databaseName = table.parentId ? (mapDocument.nodes[table.parentId]?.name ?? "未归类数据库") : "未归类数据库";

    const tableFieldError = (field: string): string | null =>
        issues.find((issue) => issue.field === field && issue.severity === "error")?.message ?? null;

    const columnNameOptions = draft.columns.map((column) => column.name.trim()).filter(Boolean);
    const summaryIssues = errorIssues.slice(0, 6);

    return (
        <Modal
            title={`表设计器 · ${table.name}`}
            subtitle={`${databaseName} · ${draft.physicalName || "未设置物理名"} · 草稿修改在保存后写入总图`}
            icon={<Table2 size={18} aria-hidden="true" />}
            onClose={requestClose}
            width="xl"
            testId="map-table-designer"
            footer={
                <>
                    <span className="mc-table-designer__footer-note" data-testid="map-table-designer-status">
                        {errorIssues.length > 0
                            ? `${errorIssues.length} 个错误`
                            : warningIssues.length > 0
                              ? `${warningIssues.length} 个警告`
                              : dirty
                                ? "有未保存修改"
                                : "没有修改"}
                        {readOnly ? " · 只读" : ""}
                    </span>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={requestClose}
                        disabled={saving}
                    >
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={save}
                        disabled={saving || readOnly || !dirty}
                        data-testid="map-table-designer-save"
                    >
                        {saving ? "保存中…" : "保存表"}
                    </button>
                </>
            }
        >
            <div className="mc-table-designer" ref={panelRef}>
                {readOnly ? (
                    <div className="mc-table-designer__banner is-lock" data-testid="map-table-designer-readonly">
                        <KeyRound size={13} aria-hidden="true" />
                        当前工作区只读，表设计器仅提供查看与 DDL 预览。
                    </div>
                ) : null}

                {confirmClose ? (
                    <div
                        className="mc-table-designer__banner is-confirm"
                        data-testid="map-table-designer-confirm-close"
                    >
                        <AlertTriangle size={14} aria-hidden="true" />
                        <span>有未保存的表设计修改，关闭后草稿会丢失。</span>
                        <button type="button" className="mc-link-button" onClick={() => setConfirmClose(false)}>
                            继续编辑
                        </button>
                        <button
                            type="button"
                            className="mc-link-button is-danger"
                            onClick={() => mapUiActions.closeTableDesigner()}
                        >
                            放弃并关闭
                        </button>
                    </div>
                ) : null}

                <div className="mc-table-designer__meta">
                    <label className="mc-table-designer__field">
                        <span>显示名</span>
                        <input
                            data-table-field="name"
                            value={draft.name}
                            disabled={readOnly}
                            placeholder="例如 订单表"
                            aria-invalid={Boolean(tableFieldError("name"))}
                            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                        />
                    </label>
                    <label className="mc-table-designer__field">
                        <span>物理名</span>
                        <input
                            data-table-field="physicalName"
                            value={draft.physicalName}
                            disabled={readOnly}
                            placeholder="t_order"
                            aria-invalid={Boolean(tableFieldError("physicalName"))}
                            onChange={(event) => setDraft({ ...draft, physicalName: event.target.value })}
                        />
                    </label>
                    <label className="mc-table-designer__field">
                        <span>引擎</span>
                        <input
                            value={draft.engine}
                            disabled={readOnly}
                            placeholder="InnoDB"
                            onChange={(event) => setDraft({ ...draft, engine: event.target.value })}
                        />
                    </label>
                    <label className="mc-table-designer__field">
                        <span>字符集</span>
                        <input
                            value={draft.charset}
                            disabled={readOnly}
                            placeholder="utf8mb4"
                            onChange={(event) => setDraft({ ...draft, charset: event.target.value })}
                        />
                    </label>
                    <label className="mc-table-designer__field is-wide">
                        <span>注释</span>
                        <input
                            value={draft.comment}
                            disabled={readOnly}
                            placeholder="表用途说明"
                            onChange={(event) => setDraft({ ...draft, comment: event.target.value })}
                        />
                    </label>
                </div>

                <TableIssueList
                    issues={fieldIssues(issues, "name").concat(fieldIssues(issues, "physicalName"))}
                    onFocus={focusField}
                />

                {errorIssues.length > 0 ? (
                    <div className="mc-table-designer__summary is-error" data-testid="map-table-designer-errors">
                        <div className="mc-table-designer__summary-head">
                            <AlertTriangle size={13} aria-hidden="true" />
                            保存前需要修正 {errorIssues.length} 个错误
                        </div>
                        <ul>
                            {summaryIssues.map((issue, index) => (
                                <li key={`${issue.field}-${index}`}>
                                    <button type="button" onClick={() => focusField(issue.field)}>
                                        {issue.message}
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {errorIssues.length > summaryIssues.length ? (
                            <span>还有 {errorIssues.length - summaryIssues.length} 个错误…</span>
                        ) : null}
                    </div>
                ) : warningIssues.length > 0 ? (
                    <div className="mc-table-designer__summary is-warning" data-testid="map-table-designer-warnings">
                        <AlertTriangle size={13} aria-hidden="true" />
                        {warningIssues.length} 个警告不阻断保存：命名规范、主键缺失或外键类型兼容性。
                    </div>
                ) : null}

                {serverError ? (
                    <div className="mc-table-designer__banner is-error" role="alert">
                        <AlertTriangle size={14} aria-hidden="true" />
                        {serverError}
                    </div>
                ) : null}

                <div className="mc-table-designer__tabs" role="tablist" aria-label="表设计器页签">
                    {TABS.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            role="tab"
                            aria-selected={tab === item.id}
                            className={`mc-table-designer__tab${tab === item.id ? " is-active" : ""}`}
                            onClick={() => setTab(item.id)}
                            data-testid={`map-table-designer-tab-${item.id}`}
                        >
                            {item.label}
                            {item.id === "columns" ? <span>{draft.columns.length}</span> : null}
                            {item.id === "indexes" ? <span>{draft.indexes.length}</span> : null}
                            {item.id === "foreignKeys" ? <span>{draft.foreignKeys.length}</span> : null}
                        </button>
                    ))}
                </div>

                {tab === "columns" ? (
                    <div className="mc-table-designer__panel" role="tabpanel" aria-label="字段">
                        <div className="mc-table-designer__toolbar">
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                disabled={readOnly}
                                onClick={() => {
                                    setDraft({
                                        ...draft,
                                        columns: [...draft.columns, newColumnDraft(draft.columns.length + 1)],
                                    });
                                    setServerError(null);
                                }}
                                data-testid="map-table-add-column"
                            >
                                <Plus size={13} aria-hidden="true" />
                                添加字段
                            </button>
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                disabled={readOnly}
                                onClick={() => {
                                    setDraft(addCommonMapTableColumns(draft));
                                    setServerError(null);
                                }}
                                data-testid="map-table-add-common-columns"
                            >
                                <RefreshCw size={13} aria-hidden="true" />
                                补齐 id / created_at / updated_at
                            </button>
                            <span className="mc-table-designer__counter">
                                {draft.columns.length} 个字段 ·{" "}
                                {draft.columns.filter((column) => column.primaryKey).length} 个主键
                            </span>
                        </div>

                        {pendingColumn && pendingImpact ? (
                            <div className="mc-table-designer__impact" data-testid="map-table-column-impact">
                                <div className="mc-table-designer__impact-head">
                                    <AlertTriangle size={14} aria-hidden="true" />
                                    删除字段「{pendingColumn.name.trim() || pendingColumn.id}」？
                                </div>
                                <p>删除字段会同步清理本表索引与出向外键映射；其他表指向它的外键会在保存时移除。</p>
                                <ul>
                                    <li>
                                        索引：{pendingImpact.indexes.length} 个
                                        {pendingImpact.indexes.length > 0
                                            ? `（${pendingImpact.indexes.map((item) => item.name).join("、")}）`
                                            : ""}
                                    </li>
                                    <li>本表出向外键：{pendingImpact.outgoingForeignKeys.length} 条</li>
                                    <li>其他表入向外键：{pendingImpact.incomingForeignKeys.length} 条</li>
                                </ul>
                                <div className="mc-table-designer__impact-actions">
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={() => setPendingDeleteColumnId(null)}
                                    >
                                        取消
                                    </button>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--danger"
                                        onClick={confirmRemoveColumn}
                                        data-testid="map-table-column-impact-confirm"
                                    >
                                        删除字段并清理引用
                                    </button>
                                </div>
                            </div>
                        ) : null}

                        {draft.columns.length === 0 ? (
                            <p className="mc-table-designer__empty">还没有字段。至少添加一个字段后才能生成 DDL。</p>
                        ) : (
                            <div className="mc-table-designer__columns">
                                {draft.columns.map((column, index) => {
                                    const prefix = `columns.${index}`;
                                    const columnProblems = rowIssues(issues, prefix);
                                    return (
                                        <div
                                            key={column.id}
                                            className={`mc-table-designer__column${
                                                dragIndex === index ? " is-dragging" : ""
                                            }`}
                                            data-testid={`map-table-column-${index}`}
                                            onDragOver={(event) => {
                                                if (dragIndex !== null) {
                                                    event.preventDefault();
                                                }
                                            }}
                                            onDrop={(event: DragEvent<HTMLDivElement>) => {
                                                event.preventDefault();
                                                if (dragIndex !== null && dragIndex !== index) {
                                                    moveColumn(dragIndex, index);
                                                }
                                                setDragIndex(null);
                                            }}
                                        >
                                            <div className="mc-table-designer__column-main">
                                                <button
                                                    type="button"
                                                    className="mc-table-designer__drag"
                                                    title="拖拽调整字段顺序"
                                                    aria-label={`拖拽排序字段 ${column.name || index + 1}`}
                                                    draggable={!readOnly}
                                                    onDragStart={() => setDragIndex(index)}
                                                    onDragEnd={() => setDragIndex(null)}
                                                    disabled={readOnly}
                                                >
                                                    <GripVertical size={14} aria-hidden="true" />
                                                </button>
                                                <span className="mc-table-designer__ord">{index + 1}</span>
                                                <input
                                                    className="is-name"
                                                    data-table-field={`${prefix}.name`}
                                                    aria-label={`第 ${index + 1} 个字段名`}
                                                    value={column.name}
                                                    disabled={readOnly}
                                                    placeholder="字段名"
                                                    aria-invalid={columnProblems.some(
                                                        (issue) =>
                                                            issue.field === `${prefix}.name` &&
                                                            issue.severity === "error",
                                                    )}
                                                    onChange={(event) =>
                                                        updateColumn(index, { name: event.target.value })
                                                    }
                                                />
                                                <input
                                                    className="is-type"
                                                    data-table-field={`${prefix}.dataType`}
                                                    aria-label={`第 ${index + 1} 个字段类型`}
                                                    list="mc-table-column-types"
                                                    value={column.dataType}
                                                    disabled={readOnly}
                                                    placeholder="varchar"
                                                    aria-invalid={columnProblems.some(
                                                        (issue) =>
                                                            issue.field === `${prefix}.dataType` &&
                                                            issue.severity === "error",
                                                    )}
                                                    onChange={(event) =>
                                                        updateColumn(index, { dataType: event.target.value })
                                                    }
                                                />
                                                <input
                                                    className="is-length"
                                                    data-table-field={`${prefix}.length`}
                                                    aria-label={`第 ${index + 1} 个字段长度`}
                                                    value={column.length}
                                                    disabled={readOnly}
                                                    placeholder="255 / 10,2"
                                                    aria-invalid={columnProblems.some(
                                                        (issue) =>
                                                            issue.field === `${prefix}.length` &&
                                                            issue.severity === "error",
                                                    )}
                                                    onChange={(event) =>
                                                        updateColumn(index, { length: event.target.value })
                                                    }
                                                />
                                                <div className="mc-table-designer__flags">
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            data-table-field={`${prefix}.nullable`}
                                                            checked={column.nullable}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateColumn(index, { nullable: event.target.checked })
                                                            }
                                                        />
                                                        可空
                                                    </label>
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            data-table-field={`${prefix}.primaryKey`}
                                                            checked={column.primaryKey}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateColumn(index, {
                                                                    primaryKey: event.target.checked,
                                                                })
                                                            }
                                                        />
                                                        主键
                                                    </label>
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            data-table-field={`${prefix}.autoIncrement`}
                                                            checked={column.autoIncrement}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateColumn(index, {
                                                                    autoIncrement: event.target.checked,
                                                                })
                                                            }
                                                        />
                                                        自增
                                                    </label>
                                                    <label>
                                                        <input
                                                            type="checkbox"
                                                            data-table-field={`${prefix}.unique`}
                                                            checked={column.unique}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateColumn(index, { unique: event.target.checked })
                                                            }
                                                        />
                                                        唯一
                                                    </label>
                                                </div>
                                                <div className="mc-table-designer__column-actions">
                                                    <button
                                                        type="button"
                                                        className="mc-icon-button mc-icon-button--small"
                                                        aria-label={`上移字段 ${column.name || index + 1}`}
                                                        title="上移"
                                                        disabled={readOnly || index === 0}
                                                        onClick={() => moveColumn(index, index - 1)}
                                                    >
                                                        <ArrowUp size={12} aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="mc-icon-button mc-icon-button--small"
                                                        aria-label={`下移字段 ${column.name || index + 1}`}
                                                        title="下移"
                                                        disabled={readOnly || index === draft.columns.length - 1}
                                                        onClick={() => moveColumn(index, index + 1)}
                                                    >
                                                        <ArrowDown size={12} aria-hidden="true" />
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="mc-icon-button mc-icon-button--small is-danger"
                                                        aria-label={`删除字段 ${column.name || index + 1}`}
                                                        title="删除字段"
                                                        disabled={readOnly}
                                                        onClick={() => removeColumn(column.id)}
                                                    >
                                                        <Trash2 size={12} aria-hidden="true" />
                                                    </button>
                                                </div>
                                            </div>
                                            <div className="mc-table-designer__column-extra">
                                                <label>
                                                    <span>默认值</span>
                                                    <input
                                                        data-table-field={`${prefix}.defaultValue`}
                                                        value={column.defaultValue}
                                                        disabled={readOnly}
                                                        placeholder="CURRENT_TIMESTAMP"
                                                        onChange={(event) =>
                                                            updateColumn(index, { defaultValue: event.target.value })
                                                        }
                                                    />
                                                </label>
                                                <label>
                                                    <span>注释</span>
                                                    <input
                                                        data-table-field={`${prefix}.comment`}
                                                        value={column.comment}
                                                        disabled={readOnly}
                                                        placeholder="字段说明"
                                                        onChange={(event) =>
                                                            updateColumn(index, { comment: event.target.value })
                                                        }
                                                    />
                                                </label>
                                            </div>
                                            <TableIssueList
                                                issues={columnProblems}
                                                onFocus={focusField}
                                                testId={`map-table-column-issues-${index}`}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                        <datalist id="mc-table-column-types">
                            {MAP_TABLE_COLUMN_TYPES.map((type) => (
                                <option key={type} value={type} />
                            ))}
                        </datalist>
                    </div>
                ) : null}

                {tab === "indexes" ? (
                    <div className="mc-table-designer__panel" role="tabpanel" aria-label="索引">
                        <div className="mc-table-designer__toolbar">
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                disabled={readOnly || draft.columns.length === 0}
                                onClick={addIndex}
                                data-testid="map-table-add-index"
                            >
                                <Plus size={13} aria-hidden="true" />
                                添加索引
                            </button>
                            <span className="mc-table-designer__counter">
                                字段顺序即索引列顺序；唯一索引会生成 UNIQUE KEY
                            </span>
                        </div>
                        {draft.indexes.length === 0 ? (
                            <p className="mc-table-designer__empty">还没有索引。可选普通索引或唯一索引。</p>
                        ) : (
                            <div className="mc-table-designer__cards">
                                {draft.indexes.map((item, index) => {
                                    const prefix = `indexes.${index}`;
                                    const problems = rowIssues(issues, prefix);
                                    const available = columnNameOptions.filter(
                                        (name) =>
                                            !item.columns.some(
                                                (existing) =>
                                                    existing.trim().toLowerCase() === name.trim().toLowerCase(),
                                            ),
                                    );
                                    return (
                                        <div
                                            key={item.id}
                                            className="mc-table-designer__card"
                                            data-testid={`map-table-index-${index}`}
                                        >
                                            <div className="mc-table-designer__card-head">
                                                <input
                                                    data-table-field={`${prefix}.name`}
                                                    aria-label={`第 ${index + 1} 个索引名`}
                                                    value={item.name}
                                                    disabled={readOnly}
                                                    placeholder="idx_order_status"
                                                    onChange={(event) =>
                                                        updateIndex(index, { name: event.target.value })
                                                    }
                                                />
                                                <label className="mc-table-designer__inline-check">
                                                    <input
                                                        type="checkbox"
                                                        checked={item.unique}
                                                        disabled={readOnly}
                                                        onChange={(event) =>
                                                            updateIndex(index, { unique: event.target.checked })
                                                        }
                                                    />
                                                    唯一
                                                </label>
                                                <select
                                                    aria-label={`第 ${index + 1} 个索引类型`}
                                                    data-table-field={`${prefix}.type`}
                                                    value={item.type}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        updateIndex(index, {
                                                            type: event.target.value === "HASH" ? "HASH" : "BTREE",
                                                        })
                                                    }
                                                >
                                                    <option value="BTREE">BTREE</option>
                                                    <option value="HASH">HASH</option>
                                                </select>
                                                <button
                                                    type="button"
                                                    className="mc-icon-button mc-icon-button--small is-danger"
                                                    aria-label={`删除索引 ${item.name || index + 1}`}
                                                    title="删除索引"
                                                    disabled={readOnly}
                                                    onClick={() => removeIndex(index)}
                                                >
                                                    <Trash2 size={12} aria-hidden="true" />
                                                </button>
                                            </div>
                                            <div
                                                className="mc-table-designer__chips"
                                                data-table-field={`${prefix}.columns`}
                                                tabIndex={-1}
                                            >
                                                {item.columns.length === 0 ? (
                                                    <span className="mc-table-designer__chip is-empty">
                                                        尚未选择字段
                                                    </span>
                                                ) : (
                                                    item.columns.map((name, position) => (
                                                        <span
                                                            // biome-ignore lint/suspicious/noArrayIndexKey: 复合索引允许同名字段出现，位置是顺序的一部分
                                                            key={`${name}-${position}`}
                                                            className="mc-table-designer__chip"
                                                        >
                                                            <em>{position + 1}</em>
                                                            {name}
                                                            <button
                                                                type="button"
                                                                aria-label={`从索引中移除字段 ${name}`}
                                                                disabled={readOnly}
                                                                onClick={() => removeIndexColumn(index, position)}
                                                            >
                                                                ×
                                                            </button>
                                                        </span>
                                                    ))
                                                )}
                                                <select
                                                    aria-label={`为索引 ${item.name || index + 1} 添加字段`}
                                                    value=""
                                                    disabled={readOnly || available.length === 0}
                                                    onChange={(event) => {
                                                        addIndexColumn(index, event.target.value);
                                                        event.target.value = "";
                                                    }}
                                                >
                                                    <option value="">
                                                        {available.length === 0 ? "没有可添加的字段" : "添加字段…"}
                                                    </option>
                                                    {available.map((name) => (
                                                        <option key={name} value={name}>
                                                            {name}
                                                        </option>
                                                    ))}
                                                </select>
                                            </div>
                                            <TableIssueList
                                                issues={problems}
                                                onFocus={focusField}
                                                testId={`map-table-index-issues-${index}`}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                ) : null}

                {tab === "foreignKeys" ? (
                    <div className="mc-table-designer__panel" role="tabpanel" aria-label="外键">
                        <div className="mc-table-designer__toolbar">
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                disabled={readOnly || tableTargets.length === 0 || draft.columns.length === 0}
                                onClick={addForeignKey}
                                data-testid="map-table-add-foreign-key"
                            >
                                <Plus size={13} aria-hidden="true" />
                                添加外键
                            </button>
                            <span className="mc-table-designer__counter">
                                外键以链接保存；保存时同步其他表的入向引用
                            </span>
                        </div>
                        {tableTargets.length === 0 ? (
                            <p className="mc-table-designer__empty">同一总图中没有其他数据表可作为外键目标。</p>
                        ) : null}
                        {draft.foreignKeys.length === 0 ? (
                            <p className="mc-table-designer__empty">还没有出向外键。</p>
                        ) : (
                            <div className="mc-table-designer__cards">
                                {draft.foreignKeys.map((item, index) => {
                                    const prefix = `foreignKeys.${index}`;
                                    const problems = rowIssues(issues, prefix);
                                    const targetColumns = listMapTableColumnNodes(mapDocument, item.to);
                                    return (
                                        <div
                                            key={item.id}
                                            className="mc-table-designer__card"
                                            data-testid={`map-table-foreign-key-${index}`}
                                        >
                                            <div className="mc-table-designer__card-head">
                                                <select
                                                    data-table-field={`${prefix}.to`}
                                                    aria-label={`第 ${index + 1} 个外键目标表`}
                                                    value={item.to}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        changeForeignKeyTarget(index, event.target.value)
                                                    }
                                                >
                                                    {tableTargets.map((target) => (
                                                        <option key={target.id} value={target.id}>
                                                            {tableLabel(mapDocument, target)}
                                                        </option>
                                                    ))}
                                                </select>
                                                <select
                                                    aria-label={`第 ${index + 1} 个外键删除策略`}
                                                    value={item.onDelete}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        updateForeignKey(index, {
                                                            onDelete: event.target
                                                                .value as MapTableForeignKeyDraft["onDelete"],
                                                        })
                                                    }
                                                >
                                                    <option value="">ON DELETE 未设置</option>
                                                    <option value="CASCADE">ON DELETE CASCADE</option>
                                                    <option value="SET NULL">ON DELETE SET NULL</option>
                                                    <option value="RESTRICT">ON DELETE RESTRICT</option>
                                                    <option value="NO ACTION">ON DELETE NO ACTION</option>
                                                </select>
                                                <select
                                                    aria-label={`第 ${index + 1} 个外键更新策略`}
                                                    value={item.onUpdate}
                                                    disabled={readOnly}
                                                    onChange={(event) =>
                                                        updateForeignKey(index, {
                                                            onUpdate: event.target
                                                                .value as MapTableForeignKeyDraft["onUpdate"],
                                                        })
                                                    }
                                                >
                                                    <option value="">ON UPDATE 未设置</option>
                                                    <option value="CASCADE">ON UPDATE CASCADE</option>
                                                    <option value="SET NULL">ON UPDATE SET NULL</option>
                                                    <option value="RESTRICT">ON UPDATE RESTRICT</option>
                                                    <option value="NO ACTION">ON UPDATE NO ACTION</option>
                                                </select>
                                                <button
                                                    type="button"
                                                    className="mc-icon-button mc-icon-button--small is-danger"
                                                    aria-label={`删除外键 ${index + 1}`}
                                                    title="删除外键"
                                                    disabled={readOnly}
                                                    onClick={() => removeForeignKey(index)}
                                                >
                                                    <Trash2 size={12} aria-hidden="true" />
                                                </button>
                                            </div>
                                            <div className="mc-table-designer__fk-map">
                                                {item.fromColumns.map((fromName, pairIndex) => (
                                                    <div
                                                        // biome-ignore lint/suspicious/noArrayIndexKey: 字段映射按位置配对，重复字段需要保留顺序
                                                        key={`${fromName}-${pairIndex}`}
                                                        className="mc-table-designer__fk-pair"
                                                    >
                                                        <select
                                                            data-table-field={
                                                                pairIndex === 0 ? `${prefix}.fromColumns` : undefined
                                                            }
                                                            aria-label={`第 ${pairIndex + 1} 对本表字段`}
                                                            value={fromName}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateForeignKey(index, {
                                                                    fromColumns: item.fromColumns.map((name, at) =>
                                                                        at === pairIndex ? event.target.value : name,
                                                                    ),
                                                                })
                                                            }
                                                        >
                                                            <option value="">选择字段…</option>
                                                            {draft.columns.map((column) => {
                                                                const name = column.name.trim();
                                                                return name ? (
                                                                    <option key={column.id} value={name}>
                                                                        {name}
                                                                    </option>
                                                                ) : null;
                                                            })}
                                                        </select>
                                                        <span aria-hidden="true">→</span>
                                                        <select
                                                            data-table-field={
                                                                pairIndex === 0 ? `${prefix}.toColumns` : undefined
                                                            }
                                                            aria-label={`第 ${pairIndex + 1} 个目标字段`}
                                                            value={item.toColumns[pairIndex] ?? ""}
                                                            disabled={readOnly}
                                                            onChange={(event) =>
                                                                updateForeignKey(index, {
                                                                    toColumns: item.toColumns.map((name, at) =>
                                                                        at === pairIndex ? event.target.value : name,
                                                                    ),
                                                                })
                                                            }
                                                        >
                                                            <option value="">选择目标字段…</option>
                                                            {targetColumns.map((column) => {
                                                                const name = nodeColumnName(column);
                                                                return (
                                                                    <option key={column.id} value={name}>
                                                                        {name}
                                                                    </option>
                                                                );
                                                            })}
                                                        </select>
                                                        <button
                                                            type="button"
                                                            className="mc-icon-button mc-icon-button--small is-danger"
                                                            aria-label={`删除第 ${pairIndex + 1} 对字段映射`}
                                                            title="删除字段映射"
                                                            disabled={readOnly}
                                                            onClick={() => removeForeignKeyPair(index, pairIndex)}
                                                        >
                                                            <Trash2 size={11} aria-hidden="true" />
                                                        </button>
                                                    </div>
                                                ))}
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    disabled={readOnly}
                                                    onClick={() => addForeignKeyPair(index)}
                                                >
                                                    <Plus size={11} aria-hidden="true" />
                                                    添加字段映射
                                                </button>
                                            </div>
                                            <TableIssueList
                                                issues={problems}
                                                onFocus={focusField}
                                                testId={`map-table-foreign-key-issues-${index}`}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        <section className="mc-table-designer__incoming" aria-label="其他表指向本表的外键">
                            <h4>入向外键（其他表 → 本表）</h4>
                            {incomingForeignKeys.length === 0 ? (
                                <p className="mc-table-designer__empty">没有其他表引用本表。</p>
                            ) : (
                                <ul>
                                    {incomingForeignKeys.map((link) => {
                                        const source = mapDocument.nodes[link.from];
                                        const fromColumns = Array.isArray(link.props.fromColumns)
                                            ? link.props.fromColumns.filter(
                                                  (value): value is string => typeof value === "string",
                                              )
                                            : [];
                                        const toColumns = Array.isArray(link.props.toColumns)
                                            ? link.props.toColumns.filter(
                                                  (value): value is string => typeof value === "string",
                                              )
                                            : [];
                                        return (
                                            <li key={link.id} data-testid={`map-table-incoming-${link.id}`}>
                                                <span>{source?.name ?? link.from}</span>
                                                <code>
                                                    {fromColumns.join(", ") || "?"} → {toColumns.join(", ") || "?"}
                                                </code>
                                            </li>
                                        );
                                    })}
                                </ul>
                            )}
                            <p className="mc-table-designer__hint">
                                字段改名或删除时，入向外键会在保存时自动重建或移除。
                            </p>
                        </section>
                    </div>
                ) : null}

                {tab === "ddl" ? (
                    <div className="mc-table-designer__panel" role="tabpanel" aria-label="DDL">
                        <div className="mc-table-designer__toolbar">
                            <span className="mc-table-designer__counter">
                                MySQL 方言 · 基于当前草稿 · 只读预览，不执行
                            </span>
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-table-designer__copy"
                                onClick={() => void copyText(ddl).then((ok) => setCopied(ok))}
                            >
                                {copied ? (
                                    <Check size={13} aria-hidden="true" />
                                ) : (
                                    <Copy size={13} aria-hidden="true" />
                                )}
                                {copied ? "已复制" : "复制 DDL"}
                            </button>
                        </div>
                        <div className="mc-table-designer__ddl" data-testid="map-table-ddl">
                            <pre>
                                {ddlHtml ? (
                                    // biome-ignore lint/security/noDangerouslySetInnerHtml: highlight.js 输出已转义，只允许标签与类名
                                    <code className="hljs" dangerouslySetInnerHTML={{ __html: ddlHtml }} />
                                ) : (
                                    <code>{ddl}</code>
                                )}
                            </pre>
                        </div>
                        <p className="mc-table-designer__hint">
                            预览会应用当前草稿中的字段、索引与外键；关闭前保存才会写入总图。
                        </p>
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}
