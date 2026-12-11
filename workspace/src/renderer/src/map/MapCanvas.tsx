import {
    Background,
    Controls,
    type Edge,
    Handle,
    MarkerType,
    MiniMap,
    type Node,
    type NodeProps,
    type NodeTypes,
    Position,
    ReactFlow,
    ReactFlowProvider,
    type SmoothStepPathOptions,
    ViewportPortal,
    useNodesState,
    useReactFlow,
    useStore,
    useStoreApi,
    useUpdateNodeInternals,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
    AlertTriangle,
    AppWindow,
    Boxes,
    CheckCircle2,
    Database,
    Download,
    History,
    LoaderCircle,
    LocateFixed,
    Map as MapIcon,
    RefreshCw,
    RotateCcw,
    ScanSearch,
    Table2,
    X,
} from "lucide-react";
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isFunctionPointTextContainerType, isFunctionPointTextType } from "../../../design/function-point";
import { mapNodeVisual } from "../../../design/node-visual";
import { isFixedStructureNodeType, isMapRefType } from "../../../design/rules";
import { isUiTextContainerType, isUiTextType } from "../../../design/ui-structure";
import type { MapEvent } from "../../../shared/ipc";
import { sameWorkspacePath, toShellError } from "../shell/errors";
import { MapErView } from "./MapErView";
import { MapExportCenter } from "./MapExportCenter";
import { MapHistoryDrawer } from "./MapHistoryDrawer";
import { MapLeafDetail } from "./MapLeafDetail";
import { MapNodeActions } from "./MapNodeActions";
import { MapReviewCenter } from "./MapReviewCenter";
import { MapTableDesigner } from "./MapTableDesigner";
import { MapTreePanel } from "./MapTreePanel";
import {
    MAP_NODE_TYPE_LABELS,
    MAP_VIEWS,
    type MapGraph,
    type MapGraphNode,
    type MapLaneId,
    type MapNodeSize,
    type MapViewId,
    buildMapGraph,
    estimateMapNodeSize,
    isMapDetailRootType,
    mapDetailRootForNode,
    mapNodeTone,
} from "./map-graph";
import { collectStuckHandleNodeIds } from "./map-handle-recovery";
import { MAP_JUNCTION_OFFSET, type MapLayout, buildMapLayout } from "./map-layout";
import { buildMapSiblingReorderOp, buildMapTextContainerOp, canMapAddChild } from "./map-node-actions";
import {
    type MapPatchLinkMark,
    type MapPatchMarks,
    type MapPatchNodeMark,
    buildMapPatchMarks,
    buildMapPatchPreviewDocument,
} from "./map-preview";
import type { MapCanvasSample, MapCanvasSampleMode, MapCanvasSnapshot, MapCanvasTestApi } from "./map-test-api";
import { mapViewForNode } from "./map-tree";
import { getMapUiState, mapUiActions, mapUiWriteScope, resetMapUi, useMapUi } from "./map-ui-store";
import { shouldFitMapViewport } from "./map-viewport";
import "./map.css";

type MapPhase = "loading" | "layout" | "ready" | "error";

interface MapNodeData extends Record<string, unknown> {
    nodeId: string;
    label: string;
    type: MapGraphNode["type"];
    kind: string;
    lane: MapLaneId | null;
    code: string;
    fixed: boolean;
    /** 同级序号（1 起始）；根节点为 0。 */
    siblingIndex: number;
    hasError: boolean;
    hasWarning: boolean;
    isRoot: boolean;
    /** 补丁预览状态；null 表示普通节点。 */
    patch: "add" | "update" | "move" | "remove" | null;
    /** 补丁项是否被勾选；未勾选节点会降低不透明度。 */
    patchSelected: boolean;
    /** 内联编辑正文：简述取描述，文本节点取名称。 */
    content: string;
    /** 当前画布是否允许内联编辑。 */
    editable: boolean;
    /** 只读引用节点（模块、界面或功能点引用）。 */
    reference: boolean;
    /** 内联编辑保存所需的工作区路径。 */
    workspacePath: string;
    /** 外部触发内联编辑的请求序号；0 表示未请求。 */
    editNonce: number;
}

type MapFlowNode = Node<MapNodeData, "mapNode">;

/** smoothstep 边支持 pathOptions（如直角折线），但基础 Edge 类型未声明该字段。 */
type MapHierarchyEdge = Edge<MapEdgeData, "smoothstep"> & { pathOptions?: SmoothStepPathOptions };

export interface MapCanvasProps {
    workspacePath: string;
    /** 工作区本身已降级只读时，画布不再允许写回。 */
    readOnlyHint?: boolean;
    /** 打开工作区并完成加载后应用的默认视图；仅首次就绪时生效。 */
    defaultView?: MapViewId;
    /** 用户通过工具栏或快捷键切换视图时触发，用于写回偏好。 */
    onViewChange?: (view: MapViewId) => void;
}

const PATCH_NODE_LABELS: Record<NonNullable<MapNodeData["patch"]>, string> = {
    add: "新增",
    update: "修改",
    move: "移动",
    remove: "删除",
};

/** 低于该缩放只保留节点轮廓与名称，避免大批量小徽标/色条拖慢平移。 */
const MAP_FAR_ZOOM = 0.35;

/** 密集图远景不渲染连线；稳定的空数组避免 React Flow 每帧重建边。 */
const EMPTY_EDGES: Edge[] = [];

const LEAF_NODE_TYPES: ReadonlySet<MapGraphNode["type"]> = new Set([
    "functionModule",
    "functionPoint",
    "ui",
    "uiEvents",
    "uiMethod",
    "table",
]);

type MapEdgePatch = MapPatchLinkMark | "move";

interface MapEdgeData extends Record<string, unknown> {
    patch: MapEdgePatch | null;
    /** hierarchy 边跟随目标节点；link 边跟随链接 id。 */
    patchKind: "node" | "link" | null;
    patchSelected: boolean;
}

const EDGE_PATCH_COLORS: Record<MapEdgePatch, string> = {
    add: "var(--mc-success)",
    update: "var(--mc-accent-strong)",
    move: "var(--mc-warning)",
    remove: "var(--mc-danger)",
};

const EDGE_PATCH_DASH: Record<MapEdgePatch, string | undefined> = {
    add: undefined,
    update: undefined,
    move: "5 4",
    remove: "3 3",
};

function patchEdgeClassName(patch: MapEdgePatch, selected: boolean): string {
    return `mc-map-edge mc-map-edge--patch-${patch}${selected ? "" : " is-patch-off"}`;
}

const nodeTypes: NodeTypes = {
    mapNode: memo(function MapNodeView({ data, selected }: NodeProps<MapFlowNode>) {
        const lane = data.lane ?? "root";
        const tone = mapNodeTone(data.type);
        const toneClass = tone ? ` mc-map-node--tone-${tone}` : "";
        const visual = mapNodeVisual(data.type);
        const visualClass = ` mc-map-node--family-${visual.family} mc-map-node--role-${visual.role}`;
        const patchClass = data.patch ? ` mc-map-node--patch-${data.patch}` : "";
        const patchOff = data.patch && !data.patchSelected ? " is-patch-off" : "";
        const isText = isFunctionPointTextType(data.type) || isUiTextType(data.type);
        const isBrief = data.type === "functionBrief";
        // 默认带出的固定节点（根以下的固定分支）与系统固定结构统一灰底；
        // 项目根保留强调色，避免整体层级失焦。
        const isLocked = !data.isRoot && (data.fixed || isFixedStructureNodeType(data.type));
        const inlineKind: "brief" | "text" | null = isBrief ? "brief" : isText ? "text" : null;
        const [editing, setEditing] = useState(false);
        const [draft, setDraft] = useState("");
        const inputRef = useRef<HTMLTextAreaElement>(null);
        const committingRef = useRef(false);
        const handledNonceRef = useRef(0);
        const draftRows = Math.min(10, Math.max(1, draft.split(/\r?\n/).length));

        const beginEdit = useCallback((): void => {
            if (!inlineKind || !data.editable) {
                return;
            }
            setDraft(data.content);
            setEditing(true);
        }, [data.content, data.editable, inlineKind]);

        // biome-ignore lint/correctness/useExhaustiveDependencies: 外部编辑请求只消费一次，避免保存回写时重置输入。
        useEffect(() => {
            if (!data.editNonce || data.editNonce === handledNonceRef.current) {
                return;
            }
            handledNonceRef.current = data.editNonce;
            if (!inlineKind || !data.editable) {
                return;
            }
            setDraft(data.content);
            setEditing(true);
        }, [data.editNonce]);

        useEffect(() => {
            if (!editing) {
                return;
            }
            inputRef.current?.focus();
            inputRef.current?.select();
        }, [editing]);

        const commitInlineEdit = useCallback(async (): Promise<void> => {
            if (committingRef.current) {
                return;
            }
            if (!inlineKind || !data.editable) {
                setEditing(false);
                return;
            }
            const value = draft.trim();
            if (inlineKind === "text" && !value) {
                setEditing(false);
                return;
            }
            if (value === data.content.trim()) {
                setEditing(false);
                return;
            }
            committingRef.current = true;
            try {
                await mapUiActions.applyOps(
                    data.workspacePath,
                    [
                        inlineKind === "brief"
                            ? { op: "update", id: data.nodeId, set: { meta: { description: value } } }
                            : { op: "update", id: data.nodeId, set: { name: value } },
                    ],
                    inlineKind === "brief" ? "更新简述" : "更新文本",
                    { notice: inlineKind === "brief" ? "简述已更新" : "文本已更新", selectId: data.nodeId },
                );
                setEditing(false);
            } catch {
                // store 已展示失败通知，保留输入框便于修正。
            } finally {
                committingRef.current = false;
            }
        }, [data.content, data.editable, data.nodeId, data.workspacePath, draft, inlineKind]);

        return (
            <>
                {/* Handle 必须挂在 React Flow 的节点容器上，而不是带边框的卡片内部：
                    卡片的边框会让锚点相对 padding box 内缩，导致连线终点比布局少 1–2px。 */}
                <Handle
                    id="in"
                    type="target"
                    position={Position.Left}
                    className="mc-map-node__handle"
                    isConnectable={false}
                />
                <div
                    className={`mc-map-node mc-map-node--${lane}${toneClass}${visualClass}${selected ? " is-selected" : ""}${
                        data.isRoot ? " is-root" : ""
                    }${patchClass}${patchOff}${isText ? " mc-map-node--text" : ""}${
                        isBrief ? " mc-map-node--brief" : ""
                    }${isLocked ? " mc-map-node--locked" : ""}${data.reference ? " mc-map-node--reference" : ""}${editing ? " is-editing" : ""}`}
                    title={`${data.label} · ${data.kind}${data.code ? ` · ${data.code}` : ""}`}
                    data-map-node-id={data.type}
                    data-patch-state={data.patch ?? undefined}
                    onDoubleClick={(event) => {
                        if (!inlineKind || !data.editable) {
                            return;
                        }
                        event.stopPropagation();
                        beginEdit();
                    }}
                >
                    {isText || isBrief ? null : <span className="mc-map-node__accent" aria-hidden="true" />}
                    {!isText && !isBrief && !data.isRoot && data.siblingIndex > 0 ? (
                        <span className="mc-map-node__order" aria-hidden="true">
                            {data.siblingIndex}
                        </span>
                    ) : null}
                    {editing ? (
                        <textarea
                            ref={inputRef}
                            className="mc-map-node__inline-input nodrag nopan"
                            rows={draftRows}
                            value={draft}
                            aria-label={inlineKind === "brief" ? "编辑简述" : "编辑文本"}
                            data-testid={`map-node-inline-${data.nodeId}`}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={(event) => event.stopPropagation()}
                            onChange={(event) => setDraft(event.target.value)}
                            onKeyDown={(event) => {
                                event.stopPropagation();
                                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                                    event.preventDefault();
                                    void commitInlineEdit();
                                } else if (event.key === "Escape") {
                                    event.preventDefault();
                                    setEditing(false);
                                }
                            }}
                            onBlur={() => void commitInlineEdit()}
                        />
                    ) : (
                        <span className="mc-map-node__name">{data.label}</span>
                    )}
                    {data.patch ? (
                        <span className={`mc-map-node__patch is-${data.patch}`}>{PATCH_NODE_LABELS[data.patch]}</span>
                    ) : null}
                    {data.hasError ? (
                        <span className="mc-map-node__issue mc-map-node__issue--error" title="存在校验错误" />
                    ) : data.hasWarning ? (
                        <span className="mc-map-node__issue mc-map-node__issue--warning" title="存在校验警告" />
                    ) : null}
                </div>
                <Handle
                    id="out"
                    type="source"
                    position={Position.Right}
                    className="mc-map-node__handle"
                    isConnectable={false}
                />
            </>
        );
    }),
};

function nodeData(
    node: MapGraphNode,
    marks: MapPatchMarks | null,
    selectedNodeIds: ReadonlySet<string>,
    editable: boolean,
    workspacePath: string,
): MapNodeData {
    const patch = marks?.nodes.get(node.id) ?? null;
    return {
        nodeId: node.id,
        label: node.displayName,
        type: node.type,
        kind: MAP_NODE_TYPE_LABELS[node.type],
        lane: node.lane,
        code: node.code,
        fixed: node.fixed,
        siblingIndex: node.siblingIndex,
        hasError: node.hasError,
        hasWarning: node.hasWarning,
        isRoot: node.isRoot,
        patch,
        patchSelected: patch ? selectedNodeIds.has(node.id) : true,
        content:
            isFunctionPointTextType(node.type) || isUiTextType(node.type)
                ? node.name
                : node.type === "functionBrief"
                  ? node.description
                  : node.displayName,
        editable,
        reference: isMapRefType(node.type),
        workspacePath,
        editNonce: 0,
    };
}

function nodeSize(node: MapGraphNode, layout: MapLayout): MapNodeSize {
    return layout.sizes.get(node.id) ?? estimateMapNodeSize(node);
}

function toFlowNodes(
    graph: MapGraph,
    layout: MapLayout,
    marks: MapPatchMarks | null,
    selectedNodeIds: ReadonlySet<string>,
    editable: boolean,
    workspacePath: string,
): MapFlowNode[] {
    return graph.nodes.map((node): MapFlowNode => {
        const position = layout.positions.get(node.id) ?? { x: 0, y: 0 };
        const size = nodeSize(node, layout);
        return {
            id: node.id,
            type: "mapNode",
            position,
            data: nodeData(node, marks, selectedNodeIds, editable, workspacePath),
            width: size.width,
            height: size.height,
            initialWidth: size.width,
            initialHeight: size.height,
            style: { width: size.width, height: size.height },
            draggable: false,
            selectable: true,
            focusable: false,
            deletable: false,
            connectable: false,
            zIndex: 1,
        };
    });
}

function hierarchyPatch(mark: MapPatchNodeMark | undefined): MapEdgePatch | null {
    if (mark === "add" || mark === "move" || mark === "remove") {
        return mark;
    }
    return null;
}

function toFlowEdges(
    graph: MapGraph,
    marks: MapPatchMarks | null,
    selectedNodeIds: ReadonlySet<string>,
    selectedLinkIds: ReadonlySet<string>,
): Edge[] {
    const showLinkLabels = graph.stats.linkEdges <= 64;
    return graph.edges.map((edge) => {
        const patch =
            edge.kind === "hierarchy"
                ? hierarchyPatch(marks?.nodes.get(edge.target))
                : (marks?.links.get(edge.id) ?? null);
        const patchKind = patch ? (edge.kind === "hierarchy" ? "node" : "link") : null;
        const patchSelected =
            patchKind === "node"
                ? selectedNodeIds.has(edge.target)
                : patchKind === "link"
                  ? selectedLinkIds.has(edge.id)
                  : true;

        if (edge.kind === "hierarchy") {
            const base: MapHierarchyEdge = {
                id: edge.id,
                source: edge.source,
                target: edge.target,
                sourceHandle: "out",
                targetHandle: "in",
                type: "smoothstep",
                // 统一标准：父节点右缘外 17px 处转折（折叠钮圆心与竖干同 x），再水平 17px 接到子节点左缘。
                pathOptions: { borderRadius: 0, offset: MAP_JUNCTION_OFFSET, stepPosition: 0 },
                selectable: false,
                focusable: false,
                deletable: false,
                style: { stroke: "var(--mc-faint)", strokeWidth: 1.4 },
                data: { patch: null, patchKind: null, patchSelected: true } satisfies MapEdgeData,
            };
            if (!patch) {
                return base;
            }
            const dash = EDGE_PATCH_DASH[patch];
            return {
                ...base,
                className: patchEdgeClassName(patch, patchSelected),
                data: { patch, patchKind, patchSelected } satisfies MapEdgeData,
                style: {
                    stroke: EDGE_PATCH_COLORS[patch],
                    strokeWidth: 1.8,
                    ...(dash ? { strokeDasharray: dash } : {}),
                    opacity: patchSelected ? 0.95 : 0.2,
                },
            };
        }

        const base: Edge = {
            id: edge.id,
            source: edge.source,
            target: edge.target,
            type: "straight",
            selectable: false,
            focusable: false,
            deletable: false,
            // 连线不参与点击/悬停；关闭 20px 命中区域，避免每条边额外渲染一条不可见 path。
            interactionWidth: 0,
            ...(showLinkLabels && edge.label
                ? {
                      label: edge.label,
                      labelStyle: { fill: "var(--mc-muted)", fontSize: 9 },
                      labelBgStyle: { fill: "var(--mc-surface)", fillOpacity: 0.85 },
                      labelBgPadding: [4, 2] as [number, number],
                      labelBgBorderRadius: 4,
                  }
                : {}),
            style: {
                stroke: "var(--mc-accent)",
                strokeWidth: 1.3,
                strokeDasharray: "6 5",
                opacity: 0.72,
            },
            markerEnd: {
                type: MarkerType.ArrowClosed,
                width: 14,
                height: 14,
                color: "var(--mc-accent)",
            },
            data: { patch: null, patchKind: null, patchSelected: true } satisfies MapEdgeData,
        };
        if (!patch) {
            return base;
        }
        const dash = EDGE_PATCH_DASH[patch];
        const color = EDGE_PATCH_COLORS[patch];
        return {
            ...base,
            className: patchEdgeClassName(patch, patchSelected),
            data: { patch, patchKind, patchSelected } satisfies MapEdgeData,
            style: {
                ...base.style,
                stroke: color,
                strokeWidth: 1.8,
                ...(dash ? { strokeDasharray: dash } : {}),
                opacity: patchSelected ? 0.95 : 0.2,
            },
            markerEnd: {
                type: MarkerType.ArrowClosed,
                width: 14,
                height: 14,
                color,
            },
        };
    });
}

/** 只订阅视口缩放，避免缩放时整块画布重渲染。 */
function MapZoomLabel() {
    const zoom = useStore((state) => state.transform[2]);
    return <span>{Math.round(zoom * 100)}%</span>;
}

/** 缩放跨过远景阈值时才通知画布切换细节，避免每帧重渲染。 */
function MapZoomDetail({ onFarChange }: { onFarChange: (far: boolean) => void }) {
    const far = useStore(
        (state) => state.transform[2] < MAP_FAR_ZOOM,
        (left, right) => left === right,
    );
    useEffect(() => {
        onFarChange(far);
    }, [far, onFarChange]);
    return null;
}

/**
 * 兜底修复 React Flow 12 的受控节点测量竞态（xyflow#6102）：
 * 重新布局的 setNodes 与 updateNodeInternals 重叠时，节点会保留 measured 却丢失 handleBounds，
 * 连线永久不渲染。每次受控节点数组更新后回收“已测量但没有锚点”的节点并重新测量；
 * 升级到 React Flow 13（库内已修复）后可删除。
 */
function MapHandleRecovery() {
    const store = useStoreApi<MapFlowNode, Edge>();
    const updateNodeInternals = useUpdateNodeInternals();
    const controlledNodes = useStore((state) => state.nodes);
    useEffect(() => {
        if (controlledNodes.length === 0) {
            return;
        }
        const stuck = collectStuckHandleNodeIds(store.getState().nodeLookup.values());
        if (stuck.length > 0) {
            updateNodeInternals(stuck);
        }
    }, [controlledNodes, store, updateNodeInternals]);
    return null;
}

function MapCanvasInner({
    workspacePath,
    readOnlyHint = false,
    defaultView = "overview",
    onViewChange,
}: MapCanvasProps) {
    const ui = useMapUi();
    const [layout, setLayout] = useState<MapLayout | null>(null);
    const [layoutMs, setLayoutMs] = useState(0);
    const [layoutNonce, setLayoutNonce] = useState(0);
    // 已适应过视口的视图键（workspacePath::view），以及已消费的「重新布局」非零序号。
    const fittedViewKeysRef = useRef<Set<string>>(new Set());
    const fittedLayoutNonceRef = useRef(0);
    const currentViewKeyRef = useRef(`${workspacePath}::view:${ui.view}`);
    const previousDetailRootRef = useRef<string | null>(null);
    // 默认视图只在每个工作区首次就绪时应用；用户手动切换后不再覆盖。
    const appliedDefaultViewRef = useRef<string | null>(null);
    const [farZoom, setFarZoom] = useState(false);
    const [nodes, setNodes, onNodesChange] = useNodesState<MapFlowNode>([]);
    const [edges, setEdges] = useState<Edge[]>([]);
    // 折叠状态按视图保存；收起后隐藏后代并在画布内重新紧凑布局。
    const [collapsedByView, setCollapsedByView] = useState<Record<string, string[]>>({});
    const collapsedWorkspaceRef = useRef(workspacePath);
    const flow = useReactFlow<MapFlowNode, Edge>();
    const store = useStoreApi<MapFlowNode, Edge>();

    const document = ui.document;
    const preview =
        ui.patchPreview && sameWorkspacePath(ui.patchPreview.workspacePath, workspacePath) ? ui.patchPreview : null;
    const previewDiff = preview?.diff ?? null;
    const previewActive = Boolean(preview && document);
    const writeScope = mapUiWriteScope(ui);
    const editable = Boolean(document && !ui.readOnly && !previewActive && writeScope !== null);
    const validation = ui.validation ?? undefined;
    const phase: MapPhase = ui.phase === "idle" ? "loading" : ui.phase;

    const selectView = useCallback(
        (view: MapViewId): void => {
            appliedDefaultViewRef.current = workspacePath;
            if (view !== ui.view) {
                mapUiActions.setView(view);
            }
            onViewChange?.(view);
        },
        [onViewChange, ui.view, workspacePath],
    );

    const effectiveDocument = useMemo(
        () => (document && previewDiff ? buildMapPatchPreviewDocument(document, previewDiff) : document),
        [document, previewDiff],
    );
    const detailTabs = useMemo(
        () =>
            ui.detailTabs.filter(
                (tab) => effectiveDocument?.nodes[tab.nodeId]?.type === tab.type && isMapDetailRootType(tab.type),
            ),
        [effectiveDocument, ui.detailTabs],
    );
    const activeDetailTab = detailTabs.find((tab) => tab.id === ui.activeDetailTabId) ?? null;
    const detailRootId = activeDetailTab?.nodeId ?? null;
    const detailRoot = detailRootId ? (effectiveDocument?.nodes[detailRootId] ?? null) : null;
    const pageKey = detailRoot ? `detail:${detailRoot.id}` : `view:${ui.view}`;
    const collapseKey = detailRoot ? pageKey : ui.view;
    currentViewKeyRef.current = `${workspacePath}::${pageKey}`;
    const patchMarks = useMemo(() => (previewDiff ? buildMapPatchMarks(previewDiff) : null), [previewDiff]);
    const previewSelectedNodeIds = preview?.selectedNodeIds;
    const previewSelectedLinkIds = preview?.selectedLinkIds;
    const selectedPatchNodeIds = useMemo(() => new Set(previewSelectedNodeIds ?? []), [previewSelectedNodeIds]);
    const selectedPatchLinkIds = useMemo(() => new Set(previewSelectedLinkIds ?? []), [previewSelectedLinkIds]);
    const patchSelectionRef = useRef<{ nodes: ReadonlySet<string>; links: ReadonlySet<string> }>({
        nodes: selectedPatchNodeIds,
        links: selectedPatchLinkIds,
    });
    patchSelectionRef.current = { nodes: selectedPatchNodeIds, links: selectedPatchLinkIds };

    const graph = useMemo(
        () =>
            effectiveDocument
                ? buildMapGraph(
                      effectiveDocument,
                      ui.view,
                      validation,
                      detailRootId
                          ? { scopeNodeId: detailRootId }
                          : {
                                collapseDetails: true,
                            },
                  )
                : null,
        [detailRootId, effectiveDocument, ui.view, validation],
    );

    // 当前视图下每个父节点的直接子节点数；折叠后仍用它显示数字并保留交点。
    const viewChildCounts = useMemo(() => {
        const counts = new Map<string, number>();
        for (const node of graph?.nodes ?? []) {
            if (!node.parentId) {
                continue;
            }
            counts.set(node.parentId, (counts.get(node.parentId) ?? 0) + 1);
        }
        return counts;
    }, [graph]);

    const collapsedIds = useMemo(() => new Set(collapsedByView[collapseKey] ?? []), [collapseKey, collapsedByView]);

    const hiddenIds = useMemo(() => {
        const hidden = new Set<string>();
        if (!graph || collapsedIds.size === 0) {
            return hidden;
        }
        const childrenByParent = new Map<string, string[]>();
        for (const node of graph.nodes) {
            if (!node.parentId) {
                continue;
            }
            const children = childrenByParent.get(node.parentId) ?? [];
            children.push(node.id);
            childrenByParent.set(node.parentId, children);
        }
        const queue = [...collapsedIds];
        while (queue.length > 0) {
            const parentId = queue.pop();
            if (!parentId) {
                continue;
            }
            for (const childId of childrenByParent.get(parentId) ?? []) {
                if (hidden.has(childId)) {
                    continue;
                }
                hidden.add(childId);
                queue.push(childId);
            }
        }
        return hidden;
    }, [collapsedIds, graph]);

    const displayGraph = useMemo(() => {
        if (!graph) {
            return null;
        }
        const nodes = graph.nodes
            .filter((node) => !hiddenIds.has(node.id))
            .map((node) => ({ ...node, childCount: viewChildCounts.get(node.id) ?? 0 }));
        const visible = new Set(nodes.map((node) => node.id));
        const edges = graph.edges.filter((edge) => visible.has(edge.source) && visible.has(edge.target));
        return {
            ...graph,
            nodes,
            edges,
            root: nodes.find((node) => node.isRoot) ?? null,
            stats: {
                ...graph.stats,
                visibleNodes: nodes.length,
                visibleLinks: edges.filter((edge) => edge.kind === "link").length,
                hierarchyEdges: edges.filter((edge) => edge.kind === "hierarchy").length,
                linkEdges: edges.filter((edge) => edge.kind === "link").length,
            },
        } satisfies MapGraph;
    }, [graph, hiddenIds, viewChildCounts]);

    // 密集图（压测总图等）在远景下用 CSS 隐藏连线，见 map.css 的 is-far.is-dense 规则。
    const dense = (displayGraph?.stats.visibleNodes ?? 0) > 400;

    const addableIds = useMemo(() => {
        const ids = new Set<string>();
        if (!effectiveDocument || !editable) {
            return ids;
        }
        for (const node of graph?.nodes ?? []) {
            if (canMapAddChild(effectiveDocument, node.id)) {
                ids.add(node.id);
            }
        }
        return ids;
    }, [effectiveDocument, editable, graph]);

    const selectedNode = useMemo(
        () => graph?.nodes.find((node) => node.id === ui.selectedId) ?? null,
        [graph, ui.selectedId],
    );
    const selectedOutsideView = Boolean(ui.selectedId && effectiveDocument?.nodes[ui.selectedId] && !selectedNode);
    const selectedTable =
        ui.selectedId && document?.nodes[ui.selectedId]?.type === "table" ? document.nodes[ui.selectedId] : undefined;
    const jumpTargetView =
        !detailRootId && selectedOutsideView && ui.selectedId && effectiveDocument
            ? mapViewForNode(effectiveDocument, ui.selectedId)
            : null;

    // 选中或定位到被折叠隐藏的节点时，自动展开它的折叠祖先。
    useEffect(() => {
        if (!ui.selectedId || !graph || hiddenIds.size === 0 || !hiddenIds.has(ui.selectedId)) {
            return;
        }
        const byId = new Map(graph.nodes.map((node) => [node.id, node]));
        const collapsedAncestors = new Set<string>();
        let cursor = byId.get(ui.selectedId)?.parentId ?? null;
        while (cursor) {
            if (collapsedIds.has(cursor)) {
                collapsedAncestors.add(cursor);
            }
            cursor = byId.get(cursor)?.parentId ?? null;
        }
        if (collapsedAncestors.size === 0) {
            return;
        }
        setCollapsedByView((previous) => {
            const current = previous[collapseKey] ?? [];
            const next = current.filter((id) => !collapsedAncestors.has(id));
            if (next.length === current.length) {
                return previous;
            }
            return { ...previous, [collapseKey]: next };
        });
    }, [collapseKey, collapsedIds, graph, hiddenIds, ui.selectedId]);

    useEffect(() => {
        if (collapsedWorkspaceRef.current === workspacePath) {
            return;
        }
        collapsedWorkspaceRef.current = workspacePath;
        setCollapsedByView({});
    }, [workspacePath]);

    useEffect(() => {
        mapUiActions.openWorkspace(workspacePath, readOnlyHint);
        void mapUiActions.load(workspacePath, readOnlyHint);
    }, [workspacePath, readOnlyHint]);

    // 总图首次就绪后应用偏好里的默认视图；用户主动切换过的视图不再被覆盖。
    useEffect(() => {
        if (ui.phase !== "ready" || !ui.document || !sameWorkspacePath(ui.workspacePath, workspacePath)) {
            return;
        }
        if (appliedDefaultViewRef.current === workspacePath) {
            return;
        }
        appliedDefaultViewRef.current = workspacePath;
        if (defaultView !== ui.view) {
            mapUiActions.setView(defaultView);
        }
    }, [defaultView, ui.document, ui.phase, ui.view, ui.workspacePath, workspacePath]);

    // 画布卸载时清空模块级 store，避免下次进入显示上一个工作区的残留数据。
    // 保留补丁预览与跨标签定位意图，等下次挂载后再消费。
    useEffect(() => {
        return () => {
            resetMapUi({ preserveTransient: true });
        };
    }, []);

    const reloadToken = ui.reloadToken;
    // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken 仅作为手动重载触发器，请求参数使用当前工作区。
    useEffect(() => {
        if (reloadToken === 0) {
            return;
        }
        void mapUiActions.load(workspacePath, readOnlyHint);
    }, [reloadToken]);

    useEffect(() => {
        const map = window.mindcode?.map;
        if (!map) {
            return;
        }
        return map.onEvent((event: MapEvent) => {
            if (!sameWorkspacePath(event.workspacePath, workspacePath)) {
                return;
            }
            const currentRevision = getMapUiState().document?.revision ?? null;
            if (event.type === "changed" || event.type === "undo" || event.type === "redo") {
                if (event.revision !== null && event.revision === currentRevision) {
                    return;
                }
                mapUiActions.markUndoStale();
                mapUiActions.reload();
                return;
            }
            if (event.type === "reloaded" && event.revision !== currentRevision) {
                mapUiActions.markUndoStale();
                mapUiActions.reload();
            }
        });
    }, [workspacePath]);

    useEffect(() => {
        if (!graph || !displayGraph) {
            return;
        }
        let cancelled = false;
        mapUiActions.setPhase("layout");
        const started = performance.now();
        const viewKey = `${workspacePath}::${pageKey}`;
        const detailScopeChanged = previousDetailRootRef.current !== detailRootId;
        previousDetailRootRef.current = detailRootId;
        if (detailScopeChanged) {
            // 总图 ↔ 详情页签或详情页签之间切换时，重新适应视口。
            fittedViewKeysRef.current.delete(viewKey);
        }
        const manualRelayout = layoutNonce !== fittedLayoutNonceRef.current;
        const locate = getMapUiState().locate;
        const locatePending = Boolean(locate);
        const autoFit = shouldFitMapViewport(
            {
                fittedViewKeys: fittedViewKeysRef.current,
                manualRelayout,
                locatePending,
            },
            viewKey,
        );
        if (locate && graph.nodes.some((node) => node.id === locate.nodeId)) {
            // 目标节点就在当前视图：定位会在布局完成后接管视口。
            // 提前标记为已适配，避免后续保存再次触发 fit。
            fittedViewKeysRef.current.add(viewKey);
            fittedLayoutNonceRef.current = layoutNonce;
        }

        const apply = (next: MapLayout): void => {
            setLayout(next);
            setNodes(
                toFlowNodes(displayGraph, next, patchMarks, patchSelectionRef.current.nodes, editable, workspacePath),
            );
            setEdges(
                toFlowEdges(displayGraph, patchMarks, patchSelectionRef.current.nodes, patchSelectionRef.current.links),
            );
            setLayoutMs(Math.round(performance.now() - started));
            mapUiActions.setPhase("ready");
            if (autoFit) {
                window.requestAnimationFrame(() => {
                    if (cancelled) {
                        return;
                    }
                    // 只有真正下发适应视口后才标记，StrictMode 重跑 effect 时仍会重新适应。
                    fittedViewKeysRef.current.add(viewKey);
                    fittedLayoutNonceRef.current = layoutNonce;
                    if (displayGraph.stats.visibleNodes > 400) {
                        void flow.setViewport({ x: 48, y: 36, zoom: 0.55 });
                    } else {
                        void flow.fitView({ padding: 0.16, duration: 180 });
                    }
                });
            }
        };

        const next = buildMapLayout(displayGraph);
        apply(next);
        return () => {
            cancelled = true;
        };
    }, [detailRootId, displayGraph, editable, flow, graph, layoutNonce, pageKey, patchMarks, setNodes, workspacePath]);

    // 新增文本节点后由 store 请求进入内联编辑；等节点真正进入画布后再下发。
    useEffect(() => {
        const request = ui.inlineEdit;
        if (!request || !ui.document?.nodes[request.nodeId]) {
            return;
        }
        if (!nodes.some((node) => node.id === request.nodeId)) {
            return;
        }
        mapUiActions.clearInlineEdit();
        setNodes((current) =>
            current.map((node) =>
                node.id === request.nodeId ? { ...node, data: { ...node.data, editNonce: request.nonce } } : node,
            ),
        );
    }, [nodes, setNodes, ui.document, ui.inlineEdit]);

    // 补丁勾选变化只更新高亮与淡化，不触发重新布局。
    useEffect(() => {
        setNodes((current) =>
            current.map((node) => {
                const data = node.data as MapNodeData | undefined;
                if (!data?.patch) {
                    return node;
                }
                const patchSelected = selectedPatchNodeIds.has(node.id);
                if (data.patchSelected === patchSelected) {
                    return node;
                }
                return { ...node, data: { ...data, patchSelected } };
            }),
        );
        setEdges((current) =>
            current.map((edge) => {
                const data = edge.data as MapEdgeData | undefined;
                if (!data?.patch) {
                    return edge;
                }
                const patchSelected =
                    data.patchKind === "node"
                        ? selectedPatchNodeIds.has(edge.target)
                        : selectedPatchLinkIds.has(edge.id);
                if (data.patchSelected === patchSelected) {
                    return edge;
                }
                return {
                    ...edge,
                    className: patchEdgeClassName(data.patch, patchSelected),
                    data: { ...data, patchSelected },
                    style: { ...edge.style, opacity: patchSelected ? 0.95 : 0.2 },
                };
            }),
        );
    }, [selectedPatchLinkIds, selectedPatchNodeIds, setNodes]);

    // 定位请求：节点不在当前视图时先切到所属视图；折叠隐藏时先等祖先自动展开。
    useEffect(() => {
        if (!ui.locate || !layout || !graph || !displayGraph || !effectiveDocument || phase !== "ready") {
            return;
        }
        const targetId = ui.locate.nodeId;
        const inView = graph.nodes.some((node) => node.id === targetId);
        if (!inView) {
            const targetDetailRoot = mapDetailRootForNode(effectiveDocument, targetId);
            if (targetDetailRoot) {
                if (targetDetailRoot !== detailRootId) {
                    mapUiActions.openDetailTab(targetDetailRoot);
                    return;
                }
            } else if (detailRootId) {
                mapUiActions.activateDetailTab(null);
                return;
            }
            const targetView = mapViewForNode(effectiveDocument, targetId);
            if (targetView !== ui.view) {
                mapUiActions.setView(targetView);
                return;
            }
            mapUiActions.clearLocate();
            return;
        }
        const target = displayGraph.nodes.find((node) => node.id === targetId);
        const position = layout.positions.get(targetId);
        // 目标被折叠隐藏：选择逻辑会自动展开祖先，布局完成后本 effect 会再次运行。
        if (!target || !position) {
            return;
        }
        const size = nodeSize(target, layout);
        void flow.setCenter(position.x + size.width / 2, position.y + size.height / 2, {
            zoom: Math.max(flow.getViewport().zoom, 0.7),
            duration: 260,
        });
        mapUiActions.clearLocate();
    }, [detailRootId, displayGraph, effectiveDocument, flow, graph, layout, phase, ui.locate, ui.view]);

    // 画布挂载后消费聊天、目录页或补丁审阅留下的定位/选中意图。
    useEffect(() => {
        if (phase !== "ready" || !effectiveDocument) {
            return;
        }
        // 目录页双击要求打开以节点为根的详情图，优先于普通定位。
        const pendingDetailId = mapUiActions.consumePendingDetailTab(workspacePath);
        if (pendingDetailId && effectiveDocument.nodes[pendingDetailId]) {
            mapUiActions.openDetailTab(pendingDetailId);
            return;
        }
        const pendingLocateId = mapUiActions.consumePendingNavigation(workspacePath);
        const pendingSelectionId = mapUiActions.consumePendingSelection(workspacePath);
        const targetId = pendingLocateId ?? pendingSelectionId;
        if (targetId && effectiveDocument.nodes[targetId]) {
            mapUiActions.requestMapNavigation(targetId, workspacePath);
        }
    }, [effectiveDocument, phase, workspacePath]);

    const fitCanvas = useCallback((): void => {
        fittedViewKeysRef.current.add(currentViewKeyRef.current);
        void flow.fitView({ padding: 0.16, duration: 220 });
    }, [flow]);

    /** 点击父子连线交点：收起时隐藏全部后代，展开时恢复。 */
    const toggleJunction = useCallback(
        (nodeId: string): void => {
            const collapsed = collapsedIds.has(nodeId);
            if (!collapsed && ui.selectedId && graph) {
                // 选中项在将被收起的子树里时改选父节点，避免自动展开逻辑与收起操作互相顶开。
                const byId = new Map(graph.nodes.map((node) => [node.id, node]));
                let cursor = byId.get(ui.selectedId)?.parentId ?? null;
                while (cursor) {
                    if (cursor === nodeId) {
                        mapUiActions.select(nodeId);
                        break;
                    }
                    cursor = byId.get(cursor)?.parentId ?? null;
                }
            }
            setCollapsedByView((previous) => {
                const current = previous[collapseKey] ?? [];
                const exists = current.includes(nodeId);
                if (collapsed) {
                    if (!exists) {
                        return previous;
                    }
                    return { ...previous, [collapseKey]: current.filter((id) => id !== nodeId) };
                }
                if (exists) {
                    return previous;
                }
                return { ...previous, [collapseKey]: [...current, nodeId] };
            });
        },
        [collapseKey, collapsedIds, graph, ui.selectedId],
    );

    /** 画布选中节点按 Tab 新增子节点；文本容器直接生成文本并进入内联编辑。 */
    const requestAddChild = useCallback(
        (nodeId: string): void => {
            if (!editable || !ui.document || !addableIds.has(nodeId)) {
                return;
            }
            const parent = ui.document.nodes[nodeId];
            if (!parent) {
                return;
            }
            if (
                (isFunctionPointTextContainerType(parent.type) && parent.type !== "processingOutput") ||
                (isUiTextContainerType(parent.type) && parent.type !== "uiOutputParam")
            ) {
                const op = buildMapTextContainerOp(ui.document, nodeId);
                const newId = op?.op === "add" ? op.node.id : undefined;
                if (!op || !newId) {
                    return;
                }
                void mapUiActions
                    .applyOps(workspacePath, [op], "新增文本", {
                        notice: "已新增文本，直接输入内容",
                        selectId: newId,
                    })
                    .then(() => mapUiActions.requestInlineEdit(newId))
                    .catch(() => undefined);
                return;
            }
            mapUiActions.openNodeDialog({ kind: "add", parentId: nodeId });
        },
        [addableIds, editable, ui.document, workspacePath],
    );

    const reorderSelected = useCallback(
        async (delta: -1 | 1): Promise<void> => {
            if (!editable || !ui.document || !ui.selectedId) {
                return;
            }
            const current = ui.document.nodes[ui.selectedId];
            if (!current || current.fixed || isFixedStructureNodeType(current.type) || !current.parentId) {
                return;
            }
            const siblings = Object.values(ui.document.nodes)
                .filter((node) => node.parentId === current.parentId && !node.fixed)
                .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
            const index = siblings.findIndex((node) => node.id === current.id);
            const target = siblings[index + delta];
            if (!target) {
                return;
            }
            const op = buildMapSiblingReorderOp(ui.document, current.id, target.id);
            if (!op) {
                return;
            }
            try {
                await mapUiActions.applyOps(workspacePath, [op], `调整「${current.name}」的同级顺序`, {
                    notice: `已调整「${current.name}」的同级顺序`,
                });
            } catch {
                // store 已显示错误提示。
            }
        },
        [editable, ui.document, ui.selectedId, workspacePath],
    );

    // 总图局部快捷键：Ctrl/Cmd+F 搜索、0 适应画布、1-4 切换视图、+/- 缩放、
    // 选中节点按 Tab 新增子节点、Ctrl/Cmd+↑/↓ 调整同级顺序。
    useEffect(() => {
        const isTypingTarget = (target: EventTarget | null): boolean => {
            if (!(target instanceof HTMLElement)) {
                return false;
            }
            const tag = target.tagName;
            return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented) {
                return;
            }
            const mod = event.ctrlKey || event.metaKey;
            if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
                const search = window.document.querySelector<HTMLInputElement>('[data-testid="map-tree-search"]');
                if (search) {
                    event.preventDefault();
                    search.focus();
                    search.select();
                }
                return;
            }
            if (mod && !event.altKey && event.key.toLowerCase() === "z") {
                if (isTypingTarget(event.target) || window.document.querySelector('[role="dialog"]')) {
                    return;
                }
                event.preventDefault();
                if (event.shiftKey) {
                    void mapUiActions.redo().catch(() => undefined);
                } else {
                    void mapUiActions.undo().catch(() => undefined);
                }
                return;
            }
            if (mod && !event.altKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
                if (isTypingTarget(event.target) || window.document.querySelector('[role="dialog"]')) {
                    return;
                }
                event.preventDefault();
                void reorderSelected(event.key === "ArrowUp" ? -1 : 1);
                return;
            }
            if (mod || event.altKey || isTypingTarget(event.target)) {
                return;
            }
            if (window.document.querySelector('[role="dialog"]')) {
                return;
            }
            // 选中可新增的节点后按 Tab 打开新增面板；Shift+Tab 保留为反向移动焦点。
            // 折叠钮获得焦点时把 Tab 还给浏览器，避免无法用键盘离开按钮。
            if (event.key === "Tab" && !event.shiftKey) {
                if (event.target instanceof HTMLElement && event.target.closest(".mc-map-junction")) {
                    return;
                }
                const selectedId = ui.selectedId;
                if (selectedId && addableIds.has(selectedId)) {
                    event.preventDefault();
                    requestAddChild(selectedId);
                }
                return;
            }
            const viewIndex = Number.parseInt(event.key, 10) - 1;
            if (event.key === "0") {
                event.preventDefault();
                fitCanvas();
            } else if (!detailRootId && viewIndex >= 0 && viewIndex < MAP_VIEWS.length) {
                const view = MAP_VIEWS[viewIndex];
                if (view) {
                    event.preventDefault();
                    selectView(view.id);
                }
            } else if (event.key === "+" || event.key === "=") {
                event.preventDefault();
                void flow.zoomIn({ duration: 160 });
            } else if (event.key === "-" || event.key === "_") {
                event.preventDefault();
                void flow.zoomOut({ duration: 160 });
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [addableIds, detailRootId, fitCanvas, flow, reorderSelected, requestAddChild, selectView, ui.selectedId]);

    const runValidate = useCallback(async (): Promise<void> => {
        if (!ui.document) {
            return;
        }
        try {
            const report = await mapUiActions.validate(workspacePath);
            mapUiActions.setNotice(
                report.ok
                    ? { tone: "success", message: `校验通过 · ${report.warnings.length} 个警告` }
                    : { tone: "danger", message: `校验失败 · ${report.errors.length} 个错误` },
            );
        } catch (caught) {
            const shellError = toShellError(caught);
            mapUiActions.setNotice({ tone: "danger", message: `${shellError.code}: ${shellError.message}` });
        }
    }, [ui.document, workspacePath]);

    const openLeaf = useCallback((node: MapGraphNode): void => {
        if (!LEAF_NODE_TYPES.has(node.type)) {
            return;
        }
        if (isMapDetailRootType(node.type)) {
            mapUiActions.openDetailTab(node.id);
            return;
        }
        mapUiActions.openLeafView(node.id);
    }, []);

    const snapshot = useCallback((): MapCanvasSnapshot => {
        const viewport = flow.getViewport();
        return {
            phase,
            view: ui.view,
            revision: ui.document?.revision ?? null,
            totalNodes: graph?.stats.totalNodes ?? 0,
            totalLinks: graph?.stats.totalLinks ?? 0,
            visibleNodes: displayGraph?.stats.visibleNodes ?? 0,
            visibleLinks: displayGraph?.stats.visibleLinks ?? 0,
            renderedNodes: window.document.querySelectorAll(".mc-mapcanvas .react-flow__node").length,
            layoutMs,
            viewport,
            selectedId: ui.selectedId,
            error: ui.error?.message ?? null,
            stuckHandles: collectStuckHandleNodeIds(store.getState().nodeLookup.values()).length,
        };
    }, [displayGraph, flow, graph, layoutMs, phase, store, ui.document, ui.error, ui.selectedId, ui.view]);

    const runSample = useCallback(
        (options: { mode?: MapCanvasSampleMode; durationMs?: number } = {}): Promise<MapCanvasSample> => {
            const mode = options.mode ?? "pan";
            const durationMs = options.durationMs ?? 2000;
            const start = flow.getViewport();
            const startedAt = performance.now();
            let last = startedAt;
            let frames = 0;
            let maxFrameGapMs = 0;

            return new Promise((resolve) => {
                const tick = (now: number): void => {
                    const gap = now - last;
                    maxFrameGapMs = Math.max(maxFrameGapMs, gap);
                    last = now;
                    frames += 1;
                    const progress = Math.min(1, (now - startedAt) / durationMs);
                    if (mode === "pan") {
                        void flow.setViewport({ ...start, x: start.x + progress * 220 });
                    } else {
                        void flow.setViewport({ ...start, zoom: start.zoom * (1 + progress * 0.35) });
                    }
                    if (progress < 1) {
                        window.requestAnimationFrame(tick);
                        return;
                    }
                    const elapsedMs = performance.now() - startedAt;
                    resolve({
                        mode,
                        fps: Math.round((frames / (elapsedMs / 1000)) * 10) / 10,
                        frames,
                        durationMs: Math.round(elapsedMs),
                        maxFrameGapMs: Math.round(maxFrameGapMs * 10) / 10,
                        renderedNodes: window.document.querySelectorAll(".mc-mapcanvas .react-flow__node").length,
                        zoom: Math.round(flow.getViewport().zoom * 1000) / 1000,
                    });
                };
                window.requestAnimationFrame(tick);
            });
        },
        [flow],
    );

    /**
     * 仅用于回归测试：复刻 xyflow#6102。等待节点锚点测量落库的同一轮订阅通知，
     * 立刻用缺少 measured 的节点快照调用 setNodes，把 handleBounds 再次清空。
     * 返回是否成功注入；注入后由 MapHandleRecovery 负责恢复。
     */
    const injectHandleBoundsRace = useCallback((): Promise<boolean> => {
        const state = store.getState();
        if (state.nodes.length === 0) {
            return Promise.resolve(false);
        }
        const stale = state.nodes.map((node) => {
            const { measured, ...rest } = node;
            void measured;
            return { ...rest };
        });
        return new Promise((resolve) => {
            let settled = false;
            let unsubscribe = (): void => undefined;
            const timer = window.setTimeout(() => finish(false), 5_000);
            function finish(injected: boolean): void {
                if (settled) {
                    return;
                }
                settled = true;
                window.clearTimeout(timer);
                unsubscribe();
                resolve(injected);
            }
            unsubscribe = store.subscribe((next) => {
                if (settled) {
                    return;
                }
                for (const node of next.nodeLookup.values()) {
                    if (node.hidden || !node.internals.handleBounds) {
                        continue;
                    }
                    store.getState().setNodes(stale.map((item) => ({ ...item })));
                    finish(true);
                    return;
                }
            });
            store.getState().setNodes(stale);
        });
    }, [store]);

    useEffect(() => {
        const api: MapCanvasTestApi = { snapshot, runSample, injectHandleBoundsRace };
        window.__mindcodeMapCanvas = api;
        return () => {
            window.__mindcodeMapCanvas = undefined;
        };
    }, [injectHandleBoundsRace, runSample, snapshot]);

    if (!ui.document && phase === "error" && ui.error) {
        return (
            <div className="mc-mapcanvas" data-testid="map-canvas">
                <div className="mc-mapcanvas__state" role="alert">
                    <AlertTriangle size={24} aria-hidden="true" />
                    <strong>总图加载失败</strong>
                    <p>
                        {ui.error.code}: {ui.error.message}
                    </p>
                    <button
                        type="button"
                        className="mc-button"
                        onClick={() => void mapUiActions.load(workspacePath, readOnlyHint)}
                    >
                        重试
                    </button>
                </div>
            </div>
        );
    }

    return (
        <div className={`mc-mapcanvas${farZoom ? " is-far" : ""}${dense ? " is-dense" : ""}`} data-testid="map-canvas">
            <nav className="mc-map-tabs" role="tablist" aria-label="总图页签" data-testid="map-tabs">
                <button
                    type="button"
                    role="tab"
                    aria-selected={!detailRoot}
                    className={`mc-map-tab${!detailRoot ? " is-active" : ""}`}
                    onClick={() => mapUiActions.activateDetailTab(null)}
                    data-testid="map-tab-overview"
                >
                    <MapIcon size={13} aria-hidden="true" />
                    总图
                </button>
                {detailTabs.map((tab) => {
                    const node = effectiveDocument?.nodes[tab.nodeId];
                    const active = tab.id === ui.activeDetailTabId;
                    return (
                        <span key={tab.id} className={`mc-map-tab${active ? " is-active" : ""}`}>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={active}
                                className="mc-map-tab__label"
                                onClick={() => mapUiActions.activateDetailTab(tab.id)}
                                data-testid={`map-tab-${tab.nodeId}`}
                            >
                                {tab.type === "table" ? (
                                    <Table2 size={13} aria-hidden="true" />
                                ) : tab.type === "ui" ? (
                                    <AppWindow size={13} aria-hidden="true" />
                                ) : (
                                    <Boxes size={13} aria-hidden="true" />
                                )}
                                <span>{node?.name ?? MAP_NODE_TYPE_LABELS[tab.type]}</span>
                            </button>
                            <button
                                type="button"
                                className="mc-map-tab__close"
                                aria-label={`关闭「${node?.name ?? MAP_NODE_TYPE_LABELS[tab.type]}」页签`}
                                title="关闭页签"
                                onClick={() => mapUiActions.closeDetailTab(tab.id)}
                                data-testid={`map-tab-close-${tab.nodeId}`}
                            >
                                <X size={11} aria-hidden="true" />
                            </button>
                        </span>
                    );
                })}
            </nav>

            <div className="mc-mapcanvas__toolbar">
                {detailRoot ? (
                    <div className="mc-mapcanvas__detail-crumb" data-testid="map-detail-crumb">
                        <span className="mc-mapcanvas__detail-kind">{MAP_NODE_TYPE_LABELS[detailRoot.type]}</span>
                        <strong>{detailRoot.name}</strong>
                        <span className="mc-mapcanvas__detail-hint">双击节点继续展开</span>
                    </div>
                ) : (
                    <fieldset className="mc-segmented" aria-label="总图视图">
                        {MAP_VIEWS.map((item) => (
                            <button
                                key={item.id}
                                type="button"
                                className={`mc-segmented__item${ui.view === item.id ? " is-active" : ""}`}
                                aria-pressed={ui.view === item.id}
                                title={item.hint}
                                onClick={() => selectView(item.id)}
                                data-testid={`map-view-${item.id}`}
                            >
                                {item.label}
                            </button>
                        ))}
                    </fieldset>
                )}

                {detailRoot ? (
                    <div className="mc-mapcanvas__table-tools">
                        {detailRoot.type === "functionModule" || detailRoot.type === "ui" ? (
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-mapcanvas__table-action"
                                onClick={() => mapUiActions.openLeafSummary(detailRoot.id)}
                                data-testid="map-detail-summary"
                            >
                                <ScanSearch size={13} aria-hidden="true" />
                                摘要
                            </button>
                        ) : null}
                        {detailRoot.type === "table" ? (
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-mapcanvas__table-action"
                                onClick={() => mapUiActions.openTableDesigner(detailRoot.id)}
                                data-testid="map-table-designer-open"
                            >
                                <Table2 size={13} aria-hidden="true" />
                                表设计器
                            </button>
                        ) : null}
                    </div>
                ) : null}

                {!detailRoot && ui.view === "table" ? (
                    <div className="mc-mapcanvas__table-tools">
                        <button
                            type="button"
                            className="mc-button mc-button--ghost mc-mapcanvas__table-action"
                            onClick={() => mapUiActions.openErView()}
                            data-testid="map-er-open"
                        >
                            <Database size={13} aria-hidden="true" />
                            ER 视图
                        </button>
                        {selectedTable ? (
                            <button
                                type="button"
                                className="mc-button mc-button--ghost mc-mapcanvas__table-action"
                                onClick={() => mapUiActions.openTableDesigner(selectedTable.id)}
                                data-testid="map-table-designer-open"
                            >
                                <Table2 size={13} aria-hidden="true" />
                                表设计器
                            </button>
                        ) : null}
                    </div>
                ) : null}

                <div className="mc-mapcanvas__meta">
                    <button
                        type="button"
                        className="mc-button mc-button--ghost mc-mapcanvas__review"
                        onClick={() => mapUiActions.openReviewCenter()}
                        data-testid="map-review-open"
                    >
                        <ScanSearch size={13} aria-hidden="true" />
                        审查
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost mc-mapcanvas__export"
                        onClick={() => mapUiActions.openExportCenter()}
                        data-testid="map-export-open"
                    >
                        <Download size={13} aria-hidden="true" />
                        导出
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost mc-mapcanvas__history"
                        onClick={() => void mapUiActions.openHistory()}
                        data-testid="map-history-open"
                        title="查看历史版本；恢复会生成新的 revision"
                    >
                        <History size={13} aria-hidden="true" />
                        历史
                    </button>
                    <span className="mc-mapcanvas__revision">
                        rev {ui.document?.revision ?? "—"} · {graph?.stats.visibleNodes ?? 0} 节点
                    </span>
                    {validation ? (
                        <span
                            className={`mc-mapcanvas__validation${
                                validation.errors.length > 0
                                    ? " is-error"
                                    : validation.warnings.length > 0
                                      ? " is-warning"
                                      : " is-ok"
                            }`}
                            title={`校验：${validation.errors.length} 错误 · ${validation.warnings.length} 警告`}
                        >
                            {validation.errors.length > 0 ? (
                                <AlertTriangle size={12} aria-hidden="true" />
                            ) : (
                                <CheckCircle2 size={12} aria-hidden="true" />
                            )}
                            {validation.errors.length > 0
                                ? `${validation.errors.length} 错误`
                                : validation.warnings.length > 0
                                  ? `${validation.warnings.length} 警告`
                                  : "校验通过"}
                        </span>
                    ) : null}
                    {previewActive ? (
                        <span className="mc-badge mc-badge--accent" data-testid="map-patch-preview">
                            补丁预览
                        </span>
                    ) : !editable ? (
                        <span className="mc-badge mc-badge--muted">只读</span>
                    ) : null}
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        title="校验总图"
                        aria-label="校验总图"
                        onClick={() => void runValidate()}
                    >
                        <CheckCircle2 size={15} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        title="重新布局"
                        aria-label="重新布局"
                        onClick={() => setLayoutNonce((current) => current + 1)}
                    >
                        <RefreshCw size={15} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        title="适应画布"
                        aria-label="适应画布"
                        onClick={fitCanvas}
                    >
                        <LocateFixed size={15} aria-hidden="true" />
                    </button>
                </div>
            </div>

            <div className="mc-mapcanvas__body">
                <MapTreePanel workspacePath={workspacePath} editable={editable} scopeNodeId={detailRootId} />
                <div className="mc-mapcanvas__flow" data-testid="map-flow">
                    <ReactFlow
                        nodes={nodes}
                        edges={farZoom && dense ? EMPTY_EDGES : edges}
                        nodeTypes={nodeTypes}
                        onNodesChange={onNodesChange}
                        zoomOnDoubleClick={false}
                        onNodeClick={(_event, node) => {
                            if (node.type !== "mapNode") {
                                return;
                            }
                            mapUiActions.select(node.id);
                        }}
                        onNodeDoubleClick={(_event, node) => {
                            if (node.type !== "mapNode" || !graph || !ui.document) {
                                return;
                            }
                            const target = graph.nodes.find((item) => item.id === node.id);
                            if (!target) {
                                return;
                            }
                            if (target.refTargetId) {
                                if (target.refTargetType === "functionPoint") {
                                    mapUiActions.openLeafView(target.refTargetId);
                                } else {
                                    mapUiActions.openDetailTab(target.refTargetId);
                                }
                                return;
                            }
                            openLeaf(target);
                        }}
                        onNodeContextMenu={(event, node) => {
                            if (node.type !== "mapNode" || !graph || !ui.document) {
                                return;
                            }
                            event.preventDefault();
                            mapUiActions.select(node.id);
                            mapUiActions.openNodeMenu(node.id, event.clientX, event.clientY);
                        }}
                        onPaneClick={() => mapUiActions.select(null)}
                        onlyRenderVisibleElements
                        minZoom={0.04}
                        maxZoom={1.8}
                        fitView={false}
                        nodesFocusable={false}
                        edgesFocusable={false}
                        elevateNodesOnSelect={false}
                        proOptions={{ hideAttribution: false }}
                    >
                        <MapZoomDetail onFarChange={setFarZoom} />
                        <MapHandleRecovery />
                        <Background gap={22} size={1} color="var(--mc-canvas-grid)" />
                        {farZoom ? null : (
                            <MiniMap
                                pannable
                                zoomable
                                nodeColor={(node) => {
                                    if (node.type !== "mapNode") {
                                        return "transparent";
                                    }
                                    const data = node.data as MapNodeData | undefined;
                                    if (!data) {
                                        return "var(--mc-accent)";
                                    }
                                    return `var(--mc-node-family-${mapNodeVisual(data.type).family}-accent)`;
                                }}
                                maskColor="var(--mc-overlay)"
                            />
                        )}
                        <Controls showInteractive={false} />
                        {layout ? (
                            <ViewportPortal>
                                {displayGraph?.nodes.map((node) => {
                                    const point = layout.junctions.get(node.id);
                                    if (!point) {
                                        return null;
                                    }
                                    const collapsed = collapsedIds.has(node.id);
                                    return (
                                        <Fragment key={node.id}>
                                            {collapsed ? (
                                                <span
                                                    className="mc-map-junction-link"
                                                    style={{
                                                        left: point.x - MAP_JUNCTION_OFFSET,
                                                        top: point.y,
                                                        width: MAP_JUNCTION_OFFSET,
                                                    }}
                                                    data-testid={`map-junction-link-${node.id}`}
                                                    aria-hidden="true"
                                                />
                                            ) : null}
                                            <button
                                                type="button"
                                                className={`mc-map-junction nodrag nopan${collapsed ? " is-collapsed" : ""}`}
                                                style={{ left: point.x, top: point.y }}
                                                title={
                                                    collapsed
                                                        ? `展开「${node.displayName}」的 ${node.childCount} 个子节点`
                                                        : `收起「${node.displayName}」的子节点`
                                                }
                                                aria-label={
                                                    collapsed
                                                        ? `展开「${node.displayName}」的 ${node.childCount} 个子节点`
                                                        : `收起「${node.displayName}」的子节点`
                                                }
                                                aria-expanded={!collapsed}
                                                data-testid={`map-junction-${node.id}`}
                                                data-collapsed={collapsed ? "true" : "false"}
                                                onPointerDown={(event) => event.stopPropagation()}
                                                onDoubleClick={(event) => event.stopPropagation()}
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    toggleJunction(node.id);
                                                }}
                                            >
                                                <span aria-hidden="true">{collapsed ? node.childCount : "−"}</span>
                                            </button>
                                        </Fragment>
                                    );
                                })}
                            </ViewportPortal>
                        ) : null}
                    </ReactFlow>

                    {phase === "layout" ? (
                        <div
                            className="mc-mapcanvas__progress"
                            // biome-ignore lint/a11y/useSemanticElements: 布局进度包含旋转图标与动态计数，原生 output 无法覆盖布局状态样式。
                            role="status"
                        >
                            <LoaderCircle size={16} aria-hidden="true" />
                            正在布局 {graph?.stats.visibleNodes ?? 0} 个节点…
                        </div>
                    ) : null}

                    {ui.notice ? (
                        <div
                            className={`mc-mapcanvas__notice is-${ui.notice.tone}`}
                            // biome-ignore lint/a11y/useSemanticElements: 提示条包含「关闭」按钮与动态状态文案，原生 output 只能承载短语内容。
                            role="status"
                        >
                            <span>{ui.notice.message}</span>
                            {ui.notice.undo ? (
                                <button
                                    type="button"
                                    className="mc-mapcanvas__notice-undo"
                                    disabled={ui.applying}
                                    data-testid="map-notice-undo"
                                    onClick={() => {
                                        void mapUiActions.undoNotice().catch(() => undefined);
                                    }}
                                >
                                    <RotateCcw size={12} aria-hidden="true" />
                                    撤销
                                </button>
                            ) : null}
                            {ui.notice.confirm ? (
                                <button
                                    type="button"
                                    className="mc-mapcanvas__notice-undo"
                                    disabled={ui.applying}
                                    data-testid="map-notice-confirm"
                                    onClick={() => {
                                        const action = ui.notice?.confirm?.action;
                                        if (action === "undo") {
                                            void mapUiActions.undo({ force: true }).catch(() => undefined);
                                        } else if (action === "redo") {
                                            void mapUiActions.redo({ force: true }).catch(() => undefined);
                                        }
                                    }}
                                >
                                    <RotateCcw size={12} aria-hidden="true" />
                                    仍要{ui.notice.confirm.action === "undo" ? "撤销" : "重做"}
                                </button>
                            ) : null}
                            <button
                                type="button"
                                className="mc-icon-button mc-icon-button--small"
                                aria-label="关闭提示"
                                onClick={() => mapUiActions.clearNotice()}
                            >
                                <X size={13} aria-hidden="true" />
                            </button>
                        </div>
                    ) : null}

                    {ui.leafView ? (
                        <MapLeafDetail
                            workspacePath={workspacePath}
                            editable={editable}
                            onClose={() => mapUiActions.closeLeafView()}
                        />
                    ) : null}
                    <MapHistoryDrawer />
                </div>
            </div>

            <MapNodeActions workspacePath={workspacePath} editable={editable} />
            {ui.tableDesigner && document?.nodes[ui.tableDesigner.tableId]?.type === "table" ? (
                <MapTableDesigner key={ui.tableDesigner.tableId} workspacePath={workspacePath} editable={editable} />
            ) : null}
            <MapErView />
            {ui.exportOpen ? <MapExportCenter workspacePath={workspacePath} /> : null}
            {ui.reviewOpen ? <MapReviewCenter /> : null}

            <footer className="mc-mapcanvas__status">
                <span>
                    {selectedNode
                        ? `已选择 ${selectedNode.displayName} · 第 ${selectedNode.siblingIndex} 个 · ${
                              viewChildCounts.get(selectedNode.id) ?? 0
                          } 个子节点`
                        : selectedOutsideView && ui.selectedId
                          ? `已选择 ${effectiveDocument?.nodes[ui.selectedId]?.name ?? ui.selectedId} · ${
                                detailRootId ? "不在当前页签" : "不在当前视图"
                            }`
                          : `${displayGraph?.stats.visibleNodes ?? 0} 个节点 · 树形布局`}
                </span>
                {selectedOutsideView && jumpTargetView ? (
                    <button
                        type="button"
                        className="mc-mapcanvas__jump"
                        data-testid="map-status-jump"
                        onClick={() => {
                            if (!ui.selectedId) {
                                return;
                            }
                            mapUiActions.setView(jumpTargetView);
                            mapUiActions.requestLocate(ui.selectedId);
                        }}
                    >
                        <LocateFixed size={12} aria-hidden="true" />
                        跳到「{MAP_VIEWS.find((item) => item.id === jumpTargetView)?.label ?? jumpTargetView}」
                    </button>
                ) : null}
                <span className="mc-mapcanvas__layout">树形布局 · {layoutMs}ms</span>
                <MapZoomLabel />
            </footer>
        </div>
    );
}

export function MapCanvas(props: MapCanvasProps) {
    return (
        <ReactFlowProvider>
            <MapCanvasInner {...props} />
        </ReactFlowProvider>
    );
}

export type { MapLaneId };
