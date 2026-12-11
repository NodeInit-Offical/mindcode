import {
    AlertTriangle,
    ArrowUpRight,
    ChevronDown,
    ChevronRight,
    Filter,
    ListTree,
    LoaderCircle,
    Lock,
    RotateCcw,
    Search,
    X,
} from "lucide-react";
import {
    type ReactElement,
    type MouseEvent as ReactMouseEvent,
    memo,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { isFunctionPointTextContainerType, isFunctionPointTextType } from "../../../design/function-point";
import { mapNodeVisual } from "../../../design/node-visual";
import {
    isBodyTextType,
    isFixedStructureNodeType,
    isFunctionPointContentType,
    normalizeNodeName,
} from "../../../design/rules";
import type { MapNodeType } from "../../../design/types";
import { isUiContentType, isUiTextContainerType, isUiTextType } from "../../../design/ui-structure";
import { MAP_NODE_TYPE_LABELS, MAP_VIEWS, mapNodeTone } from "./map-graph";
import { buildMapSiblingReorderOp, buildMapTextContainerOp, canMapAddChild } from "./map-node-actions";
import {
    EMPTY_MAP_TREE_FILTER,
    type MapTreeFilter,
    type MapTreeMatch,
    type MapTreeNodeView,
    buildMapTree,
    findMapSiblingNameConflict,
    hasActiveMapTreeFilter,
    mapNodeAncestorIds,
    mapStatusLabel,
    toggleMapTreeArrayValue,
} from "./map-tree";
import { mapUiActions, useMapUi } from "./map-ui-store";

export interface MapTreePanelProps {
    workspacePath: string;
    editable: boolean;
    /** 详情页签根节点；设置后树只显示该子树。 */
    scopeNodeId?: string | null;
}

const FILTER_TYPES: MapNodeType[] = [
    "project",
    "functionGroup",
    "functionModule",
    "functionModuleRef",
    "functionPoint",
    "functionPointRef",
    "functionBrief",
    "acceptanceCriteria",
    "processingLogic",
    "ui",
    "uiRef",
    "uiEvents",
    "uiMethod",
    "instanceModel",
    "database",
    "table",
    "column",
    "index",
];

function nodeExcerpt(description: string): string {
    const first = description
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean);
    return first ?? "";
}

const BRANCH_IDS: Record<string, string[]> = {
    function: ["n_func"],
    entry: ["n_entry"],
    table: ["n_db"],
};

function defaultExpanded(view: string, rootId: string | null, scopeNodeId?: string | null): string[] {
    if (scopeNodeId) {
        return [scopeNodeId];
    }
    const branches = BRANCH_IDS[view];
    if (branches) {
        return [rootId ?? "n_root", ...branches];
    }
    return [rootId ?? "n_root", "n_func", "n_entry", "n_db", "n_instances"];
}

function mergeIds(current: readonly string[], extra: readonly string[]): string[] {
    const set = new Set(current);
    for (const id of extra) {
        set.add(id);
    }
    return [...set];
}

function Highlight({ text, match }: { text: string; match: MapTreeMatch | null }): ReactElement {
    if (!match || match.end <= match.start || match.start >= text.length) {
        return <>{text}</>;
    }
    const end = Math.min(match.end, text.length);
    return (
        <>
            {text.slice(0, match.start)}
            <mark>{text.slice(match.start, end)}</mark>
            {text.slice(end)}
        </>
    );
}

interface FlatRow {
    node: MapTreeNodeView;
    level: number;
}

function flattenTree(nodes: MapTreeNodeView[], expanded: Set<string>): FlatRow[] {
    const rows: FlatRow[] = [];
    const walk = (items: MapTreeNodeView[], level: number): void => {
        for (const node of items) {
            rows.push({ node, level });
            if (node.children.length > 0 && expanded.has(node.id)) {
                walk(node.children, level + 1);
            }
        }
    };
    walk(nodes, 0);
    return rows;
}

function MapTreePanelInner({ workspacePath, editable, scopeNodeId }: MapTreePanelProps): ReactElement {
    const ui = useMapUi();
    const scopeRootId = scopeNodeId && ui.document?.nodes[scopeNodeId] ? scopeNodeId : null;
    const treeKey = scopeRootId ? `detail:${scopeRootId}` : ui.view;
    const [filter, setFilter] = useState<MapTreeFilter>(EMPTY_MAP_TREE_FILTER);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const [expandedByView, setExpandedByView] = useState<Record<string, string[]>>({});
    const [editingId, setEditingId] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState("");
    const [renameError, setRenameError] = useState<string | null>(null);
    const [renaming, setRenaming] = useState(false);
    const [draggingId, setDraggingId] = useState<string | null>(null);
    const [dropTargetId, setDropTargetId] = useState<string | null>(null);
    const [reordering, setReordering] = useState(false);
    const inputRef = useRef<HTMLInputElement | null>(null);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const treeRef = useRef<HTMLDivElement | null>(null);

    const tree = useMemo(
        () =>
            ui.document
                ? buildMapTree(ui.document, ui.view, ui.validation ?? undefined, filter, {
                      scopeNodeId: scopeRootId,
                      collapseDetails: !scopeRootId,
                  })
                : null,
        [filter, scopeRootId, ui.document, ui.validation, ui.view],
    );

    const expanded = useMemo(() => {
        const manual = expandedByView[treeKey] ?? [];
        return new Set(manual.length > 0 ? manual : defaultExpanded(ui.view, ui.document?.rootId ?? null, scopeRootId));
    }, [expandedByView, scopeRootId, treeKey, ui.document?.rootId, ui.view]);

    const rows = useMemo(() => (tree ? flattenTree(tree.roots, expanded) : []), [expanded, tree]);
    const filterActive = hasActiveMapTreeFilter(filter);
    const filterCount =
        filter.types.length +
        filter.statuses.length +
        (filter.hasUi ? 1 : 0) +
        (filter.hasEntry ? 1 : 0) +
        (filter.hasLink ? 1 : 0) +
        (filter.onlyIssues ? 1 : 0);
    const statusOptions = tree ? Object.keys(tree.stats.byStatus).sort() : [];
    const scopeNode = scopeRootId ? ui.document?.nodes[scopeRootId] : undefined;

    const setExpanded = (update: (current: string[]) => string[]): void => {
        setExpandedByView((previous) => {
            const current = previous[treeKey] ?? defaultExpanded(ui.view, ui.document?.rootId ?? null, scopeRootId);
            return { ...previous, [treeKey]: update(current) };
        });
    };

    // 每个视图/详情页签首次进入时展开根或固定分支；切换后保留各自的展开状态。
    useEffect(() => {
        if (!ui.document) {
            return;
        }
        setExpandedByView((previous) =>
            previous[treeKey]
                ? previous
                : {
                      ...previous,
                      [treeKey]: defaultExpanded(ui.view, ui.document?.rootId ?? null, scopeRootId),
                  },
        );
    }, [scopeRootId, treeKey, ui.document, ui.view]);

    // 搜索结果自动展开祖先；只在新结果集出现时合并，避免用户手动折叠被反复顶开。
    const expandKey = tree?.expandIds.join("|") ?? "";
    // biome-ignore lint/correctness/useExhaustiveDependencies: expandKey 是 expandIds 的稳定签名。
    useEffect(() => {
        const ids = tree?.expandIds ?? [];
        if (ids.length === 0) {
            return;
        }
        setExpandedByView((previous) => ({
            ...previous,
            [treeKey]: mergeIds(
                previous[treeKey] ?? defaultExpanded(ui.view, ui.document?.rootId ?? null, scopeRootId),
                ids,
            ),
        }));
    }, [expandKey, scopeRootId, treeKey, ui.document?.rootId, ui.view]);

    // 选中节点时展开其祖先，保证画布/B 树/检查器三方同步。
    const ancestorKey = ui.selectedId && ui.document ? mapNodeAncestorIds(ui.document, ui.selectedId).join("|") : "";
    useEffect(() => {
        if (!ancestorKey) {
            return;
        }
        const ids = ancestorKey.split("|").filter(Boolean);
        setExpandedByView((previous) => ({
            ...previous,
            [treeKey]: mergeIds(
                previous[treeKey] ?? defaultExpanded(ui.view, ui.document?.rootId ?? null, scopeRootId),
                ids,
            ),
        }));
    }, [ancestorKey, scopeRootId, treeKey, ui.document?.rootId, ui.view]);

    // 选中后滚动到可见区域（jsdom 没有 scrollIntoView，做存在性判断）。
    // biome-ignore lint/correctness/useExhaustiveDependencies: rows.length 用于过滤后重新滚动到选中行。
    useEffect(() => {
        if (!ui.selectedId || !treeRef.current) {
            return;
        }
        const row = treeRef.current.querySelector<HTMLElement>(`[data-map-tree-id="${ui.selectedId}"]`);
        row?.scrollIntoView?.({ block: "nearest" });
    }, [ui.selectedId, rows.length]);

    useEffect(() => {
        if (!editingId) {
            return;
        }
        const field = textareaRef.current ?? inputRef.current;
        field?.focus();
        field?.select();
    }, [editingId]);

    // 右键菜单「编辑」/ F2 统一走 store 请求，树在可见时进入行内重命名。
    useEffect(() => {
        if (!ui.rename) {
            return;
        }
        const request = ui.rename;
        mapUiActions.clearRename();
        if (!editable) {
            return;
        }
        const row = rows.find((item) => item.node.id === request.nodeId);
        if (!row || row.node.fixed || isFixedStructureNodeType(row.node.type)) {
            return;
        }
        setEditingId(row.node.id);
        setRenameValue(row.node.name);
        setRenameError(null);
    }, [editable, rows, ui.rename]);

    const beginRename = (node: MapTreeNodeView): void => {
        if (!editable || node.fixed || isFixedStructureNodeType(node.type)) {
            return;
        }
        setEditingId(node.id);
        setRenameValue(node.name);
        setRenameError(null);
    };

    const cancelRename = (): void => {
        setEditingId(null);
        setRenameError(null);
    };

    const commitRename = async (node: MapTreeNodeView): Promise<void> => {
        if (!ui.document || renaming) {
            return;
        }
        const name = renameValue.trim();
        if (!name) {
            setRenameError("名称不能为空");
            return;
        }
        if (name.length > 120) {
            setRenameError("名称不能超过 120 个字符");
            return;
        }
        if (normalizeNodeName(name) === normalizeNodeName(node.name)) {
            cancelRename();
            return;
        }
        const conflict = findMapSiblingNameConflict(ui.document, node.parentId, name, node.id);
        if (conflict) {
            setRenameError(`同一父级下已有「${conflict.name}」，请使用不重复的名称`);
            return;
        }
        setRenaming(true);
        try {
            await mapUiActions.applyOps(
                workspacePath,
                [{ op: "update", id: node.id, set: { name } }],
                `重命名「${node.name}」为「${name}」`,
            );
            cancelRename();
        } catch {
            // store 已显示失败通知，保留输入框便于修正。
        } finally {
            setRenaming(false);
        }
    };

    const selectNode = (node: MapTreeNodeView): void => {
        mapUiActions.requestLocate(node.id);
    };

    const toggleNode = (node: MapTreeNodeView): void => {
        setExpanded((current) =>
            current.includes(node.id) ? current.filter((id) => id !== node.id) : [...current, node.id],
        );
    };

    const openAdd = (node: MapTreeNodeView): void => {
        if (!editable || !ui.document || !canMapAddChild(ui.document, node.id)) {
            return;
        }
        // 文本容器直接生成一个无边框文本节点，并请求画布进入内联编辑。
        const textContainer =
            (isFunctionPointTextContainerType(node.type) && node.type !== "processingOutput") ||
            (isUiTextContainerType(node.type) && node.type !== "uiOutputParam");
        if (textContainer) {
            const op = buildMapTextContainerOp(ui.document, node.id);
            const newId = op?.op === "add" ? op.node.id : undefined;
            if (!op || !newId) {
                return;
            }
            void mapUiActions
                .applyOps(workspacePath, [op], "新增文本", {
                    notice: "已新增文本，直接输入内容",
                    selectId: newId,
                })
                .then(() => {
                    mapUiActions.requestInlineEdit(newId);
                })
                .catch(() => undefined);
            return;
        }
        mapUiActions.openNodeDialog({ kind: "add", parentId: node.id });
    };

    const openDelete = (node: MapTreeNodeView): void => {
        if (!editable || node.fixed || isFixedStructureNodeType(node.type)) {
            return;
        }
        mapUiActions.openNodeDialog({ kind: "delete", nodeId: node.id });
    };

    /** 双击模块/界面/表打开详情页签；引用节点打开目标实例；功能点、事件与方法仍打开摘要面板。 */
    const openLeaf = (node: MapTreeNodeView): boolean => {
        if (node.reference && node.refTargetId) {
            const target = ui.document?.nodes[node.refTargetId];
            if (target?.type === "functionPoint") {
                mapUiActions.openLeafView(target.id);
            } else if (target) {
                mapUiActions.openDetailTab(target.id);
            }
            return true;
        }
        if (
            node.type === "functionModule" ||
            node.type === "ui" ||
            node.type === "table" ||
            node.type === "functionPoint" ||
            node.type === "uiEvents" ||
            node.type === "uiMethod"
        ) {
            mapUiActions.openLeafView(node.id);
            return true;
        }
        return false;
    };

    const openContextMenu = (event: ReactMouseEvent, node: MapTreeNodeView): void => {
        if (editingId === node.id) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        mapUiActions.select(node.id);
        mapUiActions.openNodeMenu(node.id, event.clientX, event.clientY);
    };

    const reorderNode = async (draggedId: string, targetId: string): Promise<void> => {
        if (!editable || !ui.document || reordering) {
            return;
        }
        const dragged = ui.document.nodes[draggedId];
        const target = ui.document.nodes[targetId];
        if (!dragged || !target) {
            return;
        }
        if (dragged.parentId !== target.parentId) {
            mapUiActions.setNotice({
                tone: "info",
                message: "结构树仅支持同级拖拽排序；跨级移动请使用剪切/粘贴。",
            });
            return;
        }
        const op = buildMapSiblingReorderOp(ui.document, draggedId, targetId);
        if (!op) {
            return;
        }
        setReordering(true);
        try {
            await mapUiActions.applyOps(workspacePath, [op], `调整「${dragged.name}」顺序`, {
                notice: `已调整「${dragged.name}」顺序`,
                undo: true,
            });
        } catch {
            // store 已展示失败通知。
        } finally {
            setReordering(false);
        }
    };

    if (!ui.document || !tree) {
        return (
            <aside className="mc-maptree" data-testid="map-tree" aria-label="总图结构树">
                <div className="mc-maptree__state">
                    {ui.phase === "error" ? (
                        <>
                            <AlertTriangle size={16} aria-hidden="true" />
                            总图不可用
                        </>
                    ) : (
                        <>
                            <LoaderCircle size={16} aria-hidden="true" />
                            正在加载…
                        </>
                    )}
                </div>
            </aside>
        );
    }

    return (
        <aside className="mc-maptree" data-testid="map-tree" aria-label="总图结构树">
            <header className="mc-maptree__head">
                <span className="mc-maptree__title">
                    <ListTree size={14} aria-hidden="true" />
                    结构树
                </span>
                {scopeNode ? (
                    <span className="mc-maptree__scope" title={`详情根节点：${scopeNode.name}`}>
                        {MAP_NODE_TYPE_LABELS[scopeNode.type]} · {scopeNode.name}
                    </span>
                ) : (
                    <fieldset className="mc-segmented mc-maptree__views" aria-label="树视图">
                        {MAP_VIEWS.map((view) => (
                            <button
                                key={view.id}
                                type="button"
                                className={`mc-segmented__item${ui.view === view.id ? " is-active" : ""}`}
                                aria-pressed={ui.view === view.id}
                                title={view.hint}
                                onClick={() => mapUiActions.setView(view.id)}
                                data-testid={`map-tree-view-${view.id}`}
                            >
                                {view.label}
                            </button>
                        ))}
                    </fieldset>
                )}
            </header>

            <div className="mc-maptree__search">
                <label className="mc-maptree__search-box">
                    <Search size={13} aria-hidden="true" />
                    <input
                        type="search"
                        value={filter.query}
                        placeholder="名称 / 编码 / 路由 / 类型 / 状态"
                        aria-label="搜索总图节点"
                        data-testid="map-tree-search"
                        onChange={(event) => setFilter((current) => ({ ...current, query: event.target.value }))}
                    />
                    {filter.query ? (
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label="清空搜索"
                            onClick={() => setFilter((current) => ({ ...current, query: "" }))}
                        >
                            <X size={12} aria-hidden="true" />
                        </button>
                    ) : null}
                </label>
                <button
                    type="button"
                    className={`mc-icon-button mc-icon-button--small${filtersOpen || filterCount > 0 ? " is-active" : ""}`}
                    aria-label="过滤节点"
                    aria-expanded={filtersOpen}
                    title="过滤节点"
                    data-testid="map-tree-filter-toggle"
                    onClick={() => setFiltersOpen((current) => !current)}
                >
                    <Filter size={14} aria-hidden="true" />
                    {filterCount > 0 ? <span className="mc-maptree__filter-count">{filterCount}</span> : null}
                </button>
            </div>

            {filtersOpen ? (
                <div className="mc-maptree__filters" data-testid="map-tree-filters">
                    <div className="mc-maptree__filter-group">
                        <span className="mc-maptree__filter-label">类型</span>
                        <div className="mc-maptree__chips">
                            {FILTER_TYPES.map((type) => (
                                <button
                                    key={type}
                                    type="button"
                                    className={`mc-maptree__chip${filter.types.includes(type) ? " is-active" : ""}`}
                                    aria-pressed={filter.types.includes(type)}
                                    onClick={() =>
                                        setFilter((current) => ({
                                            ...current,
                                            types: toggleMapTreeArrayValue(current.types, type),
                                        }))
                                    }
                                >
                                    {MAP_NODE_TYPE_LABELS[type]}
                                </button>
                            ))}
                        </div>
                    </div>
                    {statusOptions.length > 1 ? (
                        <div className="mc-maptree__filter-group">
                            <span className="mc-maptree__filter-label">状态</span>
                            <div className="mc-maptree__chips">
                                {statusOptions.map((status) => (
                                    <button
                                        key={status}
                                        type="button"
                                        className={`mc-maptree__chip${
                                            filter.statuses.includes(status) ? " is-active" : ""
                                        }`}
                                        aria-pressed={filter.statuses.includes(status)}
                                        onClick={() =>
                                            setFilter((current) => ({
                                                ...current,
                                                statuses: toggleMapTreeArrayValue(current.statuses, status),
                                            }))
                                        }
                                    >
                                        {mapStatusLabel(status)}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : null}
                    <div className="mc-maptree__toggles">
                        <label>
                            <input
                                type="checkbox"
                                checked={filter.hasUi}
                                onChange={(event) =>
                                    setFilter((current) => ({ ...current, hasUi: event.target.checked }))
                                }
                            />
                            有界面
                        </label>
                        <label>
                            <input
                                type="checkbox"
                                checked={filter.hasEntry}
                                onChange={(event) =>
                                    setFilter((current) => ({ ...current, hasEntry: event.target.checked }))
                                }
                            />
                            有入口
                        </label>
                        <label>
                            <input
                                type="checkbox"
                                checked={filter.hasLink}
                                onChange={(event) =>
                                    setFilter((current) => ({ ...current, hasLink: event.target.checked }))
                                }
                            />
                            有链接
                        </label>
                        <label>
                            <input
                                type="checkbox"
                                checked={filter.onlyIssues}
                                onChange={(event) =>
                                    setFilter((current) => ({ ...current, onlyIssues: event.target.checked }))
                                }
                            />
                            仅问题
                        </label>
                    </div>
                    {filterActive ? (
                        <button
                            type="button"
                            className="mc-link-button"
                            onClick={() => setFilter(EMPTY_MAP_TREE_FILTER)}
                        >
                            <RotateCcw size={12} aria-hidden="true" />
                            清空过滤
                        </button>
                    ) : null}
                </div>
            ) : null}

            <div className="mc-maptree__scroll" ref={treeRef} role="tree" aria-label="总图结构">
                {rows.length === 0 ? (
                    <p className="mc-maptree__empty">
                        {filterActive ? "没有匹配的节点，试试放宽过滤条件。" : "当前视图还没有节点。"}
                    </p>
                ) : (
                    rows.map(({ node, level }) => {
                        const expandedHere = node.children.length > 0 && expanded.has(node.id);
                        const isSelected = ui.selectedId === node.id;
                        const match = node.matches[0] ?? null;
                        const routeText = node.route;
                        const tone = mapNodeTone(node.type);
                        const visual = mapNodeVisual(node.type);
                        // 固定分支与系统结构灰底；项目根保持强调色。
                        const isLocked = node.parentId !== null && (node.fixed || isFixedStructureNodeType(node.type));
                        return (
                            <div
                                key={node.id}
                                role="treeitem"
                                aria-level={level + 1}
                                aria-selected={isSelected}
                                aria-expanded={node.children.length > 0 ? expandedHere : undefined}
                                className={`mc-maptree__node${isSelected ? " is-selected" : ""}${
                                    node.fixed ? " is-fixed" : ""
                                }${isLocked ? " is-locked" : ""}${
                                    isFunctionPointContentType(node.type) || isUiContentType(node.type)
                                        ? " is-managed"
                                        : ""
                                }${
                                    draggingId === node.id ? " is-dragging" : ""
                                }${dropTargetId === node.id && draggingId !== node.id ? " is-drop-target" : ""}`}
                                data-map-tree-id={node.id}
                                data-testid={`map-tree-node-${node.id}`}
                                tabIndex={isSelected || (!ui.selectedId && rows[0]?.node.id === node.id) ? 0 : -1}
                                draggable={
                                    editable &&
                                    !node.fixed &&
                                    !isFixedStructureNodeType(node.type) &&
                                    !ui.applying &&
                                    editingId !== node.id
                                }
                                onClick={() => selectNode(node)}
                                onDoubleClick={() => {
                                    if (!openLeaf(node)) {
                                        beginRename(node);
                                    }
                                }}
                                onContextMenu={(event) => openContextMenu(event, node)}
                                onDragStart={(event) => {
                                    if (!editable || node.fixed || isFixedStructureNodeType(node.type)) {
                                        return;
                                    }
                                    event.dataTransfer.effectAllowed = "move";
                                    event.dataTransfer.setData("text/map-node", node.id);
                                    setDraggingId(node.id);
                                }}
                                onDragEnd={() => {
                                    setDraggingId(null);
                                    setDropTargetId(null);
                                }}
                                onDragOver={(event) => {
                                    if (!editable || !draggingId || draggingId === node.id || !ui.document) {
                                        return;
                                    }
                                    if (!ui.document.nodes[draggingId]) {
                                        return;
                                    }
                                    event.preventDefault();
                                    event.dataTransfer.dropEffect = "move";
                                    setDropTargetId(node.id);
                                }}
                                onDrop={(event) => {
                                    event.preventDefault();
                                    const draggedId = event.dataTransfer.getData("text/map-node") || draggingId;
                                    setDraggingId(null);
                                    setDropTargetId(null);
                                    if (draggedId) {
                                        void reorderNode(draggedId, node.id);
                                    }
                                }}
                                onKeyDown={(event) => {
                                    if (event.target !== event.currentTarget) {
                                        return;
                                    }
                                    // Ctrl/Cmd+↑/↓ 交给画布做同级排序，避免同时移动树焦点。
                                    if (event.ctrlKey || event.metaKey) {
                                        return;
                                    }
                                    if (event.key === "Enter") {
                                        event.preventDefault();
                                        selectNode(node);
                                    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                        event.preventDefault();
                                        const rows = Array.from(
                                            window.document.querySelectorAll<HTMLElement>(
                                                '[data-testid^="map-tree-node-"]',
                                            ),
                                        );
                                        const index = rows.indexOf(event.currentTarget);
                                        const target = rows[index + (event.key === "ArrowDown" ? 1 : -1)];
                                        target?.focus();
                                    } else if (event.key === "F2") {
                                        event.preventDefault();
                                        beginRename(node);
                                    } else if (event.key === "Tab" && !event.shiftKey && !event.altKey) {
                                        // 选中节点按 Tab 新增子节点；Shift+Tab 仍用于反向移动焦点。
                                        event.preventDefault();
                                        openAdd(node);
                                    } else if (event.key === "Delete") {
                                        event.preventDefault();
                                        openDelete(node);
                                    } else if (event.key === "ArrowRight" && node.children.length > 0) {
                                        event.preventDefault();
                                        setExpanded((current) =>
                                            current.includes(node.id) ? current : [...current, node.id],
                                        );
                                    } else if (event.key === "ArrowLeft" && expandedHere) {
                                        event.preventDefault();
                                        toggleNode(node);
                                    }
                                }}
                            >
                                <div
                                    className={`mc-maptree__row${tone ? ` mc-maptree__row--tone-${tone}` : ""} mc-maptree__row--family-${visual.family} mc-maptree__row--role-${visual.role}`}
                                    style={{ paddingLeft: 6 + level * 14 }}
                                >
                                    {node.children.length > 0 ? (
                                        <button
                                            type="button"
                                            className="mc-maptree__toggle"
                                            aria-label={expandedHere ? "折叠" : "展开"}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                toggleNode(node);
                                            }}
                                        >
                                            {expandedHere ? (
                                                <ChevronDown size={13} aria-hidden="true" />
                                            ) : (
                                                <ChevronRight size={13} aria-hidden="true" />
                                            )}
                                        </button>
                                    ) : (
                                        <span className="mc-maptree__toggle-placeholder" aria-hidden="true" />
                                    )}
                                    {level > 0 ? (
                                        <span className="mc-maptree__order" aria-hidden="true">
                                            {node.siblingIndex}
                                        </span>
                                    ) : null}
                                    <span
                                        className={`mc-maptree__dot mc-maptree__dot--${node.lane ?? "root"}${
                                            tone ? ` mc-maptree__dot--tone-${tone}` : ""
                                        } mc-maptree__dot--family-${visual.family}`}
                                    />
                                    <span className="mc-maptree__body">
                                        {editingId === node.id ? (
                                            isBodyTextType(node.type) ? (
                                                <textarea
                                                    ref={textareaRef}
                                                    className="mc-maptree__rename mc-maptree__rename--multiline"
                                                    rows={Math.min(10, Math.max(2, renameValue.split(/\r?\n/).length))}
                                                    value={renameValue}
                                                    aria-label={`重命名 ${node.name}`}
                                                    data-testid="map-tree-rename-input"
                                                    title="内容支持换行；Ctrl/⌘+Enter 保存"
                                                    onClick={(event) => event.stopPropagation()}
                                                    onChange={(event) => {
                                                        setRenameValue(event.target.value);
                                                        setRenameError(null);
                                                    }}
                                                    onKeyDown={(event) => {
                                                        event.stopPropagation();
                                                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                                                            event.preventDefault();
                                                            void commitRename(node);
                                                        } else if (event.key === "Escape") {
                                                            event.preventDefault();
                                                            cancelRename();
                                                        }
                                                    }}
                                                />
                                            ) : (
                                                <input
                                                    ref={inputRef}
                                                    className="mc-maptree__rename"
                                                    value={renameValue}
                                                    aria-label={`重命名 ${node.name}`}
                                                    data-testid="map-tree-rename-input"
                                                    onClick={(event) => event.stopPropagation()}
                                                    onChange={(event) => {
                                                        setRenameValue(event.target.value);
                                                        setRenameError(null);
                                                    }}
                                                    onKeyDown={(event) => {
                                                        event.stopPropagation();
                                                        if (event.key === "Enter") {
                                                            event.preventDefault();
                                                            void commitRename(node);
                                                        } else if (event.key === "Escape") {
                                                            event.preventDefault();
                                                            cancelRename();
                                                        }
                                                    }}
                                                />
                                            )
                                        ) : (
                                            <span className="mc-maptree__name" title={node.name}>
                                                {node.reference ? (
                                                    <ArrowUpRight
                                                        size={11}
                                                        aria-label="引用节点"
                                                        className="mc-maptree__ref-icon"
                                                    />
                                                ) : null}
                                                <Highlight
                                                    text={node.name}
                                                    match={match?.field === "name" ? match : null}
                                                />
                                            </span>
                                        )}
                                        <span className="mc-maptree__meta">
                                            <span>{MAP_NODE_TYPE_LABELS[node.type]}</span>
                                            {isFunctionPointContentType(node.type) || isUiContentType(node.type) ? (
                                                <span className="mc-maptree__excerpt" title={node.description}>
                                                    {node.type === "acceptanceCriteria"
                                                        ? `${node.childCount} 条`
                                                        : node.type === "functionBrief"
                                                          ? nodeExcerpt(node.description) || "待填写"
                                                          : isFunctionPointTextType(node.type) ||
                                                              isUiTextType(node.type)
                                                            ? null
                                                            : isFunctionPointTextContainerType(node.type) ||
                                                                isUiTextContainerType(node.type)
                                                              ? `${node.childCount} 条`
                                                              : node.type === "uiEvents"
                                                                ? `${node.childCount} 个方法`
                                                                : node.type === "uiLayout"
                                                                  ? `${node.childCount} 项`
                                                                  : nodeExcerpt(node.description) || "系统结构"}
                                                </span>
                                            ) : (
                                                <span className="mc-maptree__status">
                                                    {mapStatusLabel(node.status)}
                                                </span>
                                            )}
                                            {routeText ? <span className="mc-maptree__route">{routeText}</span> : null}
                                            {!routeText && node.code ? <span>{node.code}</span> : null}
                                            {node.childCount > 0 &&
                                            !isFunctionPointContentType(node.type) &&
                                            !isUiContentType(node.type) ? (
                                                <span>{node.childCount} 子级</span>
                                            ) : null}
                                            {node.linkCount > 0 ? <span>{node.linkCount} 链接</span> : null}
                                        </span>
                                    </span>
                                    <span className="mc-maptree__icons">
                                        {node.fixed ? <Lock size={11} aria-label="固定节点" /> : null}
                                        {node.hasError ? (
                                            <span className="mc-maptree__issue is-error" title="校验错误" />
                                        ) : node.hasWarning ? (
                                            <span className="mc-maptree__issue is-warning" title="校验警告" />
                                        ) : null}
                                    </span>
                                </div>
                                {editingId === node.id && renameError ? (
                                    <div className="mc-maptree__rename-error" role="alert">
                                        {renameError}
                                        {!node.fixed ? (
                                            <button
                                                type="button"
                                                className="mc-link-button"
                                                onClick={() => setRenameValue(`${node.name} 2`)}
                                            >
                                                使用「{node.name} 2」
                                            </button>
                                        ) : null}
                                    </div>
                                ) : null}
                            </div>
                        );
                    })
                )}
            </div>

            <footer className="mc-maptree__stats" data-testid="map-tree-stats">
                <div>
                    {tree.stats.totalNodes} 节点 · {tree.stats.totalLinks} 链接 · {tree.stats.errorCount} 错误 ·{" "}
                    {tree.stats.warningCount} 警告
                </div>
                <div>
                    模块引用带界面 {tree.stats.moduleRefsWithUi}/{tree.stats.moduleRefs} · 入口覆盖{" "}
                    {tree.stats.uiWithEntry}/{tree.stats.uiInstances} · 孤立 {tree.stats.isolatedIds.length}
                </div>
            </footer>
        </aside>
    );
}

/** 画布缩放等父级状态变化时不重渲染树；树只在总图 store 更新时刷新。 */
export const MapTreePanel = memo(MapTreePanelInner);
