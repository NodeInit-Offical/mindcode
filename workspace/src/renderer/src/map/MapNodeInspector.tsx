import {
    AlertTriangle,
    ArrowDownLeft,
    ArrowUpRight,
    CheckCircle2,
    History,
    Info,
    Link2,
    LoaderCircle,
    Lock,
    MapPin,
    Plus,
    RefreshCw,
    Save,
    Table2,
    Tag,
    Trash2,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
    FUNCTION_POINT_SECTIONS,
    firstChildOfType,
    functionPointFixedName,
    functionPointSectionContent,
    isFunctionPointPlaceholderType,
    isFunctionPointTextContainerType,
    listFunctionPointTexts,
} from "../../../design/function-point";
import { resolveNodeGraph } from "../../../design/graph-ownership";
import { mapNodeVisual } from "../../../design/node-visual";
import { isFunctionPointContentType, isMapRefType } from "../../../design/rules";
import type {
    MapDocument,
    MapLink,
    MapNode,
    MapNodeHistoryChangeKind,
    MapNodeHistoryEntry,
    MapValidationIssue,
} from "../../../design/types";
import {
    isUiContentType,
    isUiFixedNodeType,
    isUiTextContainerType,
    isUiTextType,
    listUiLayouts,
    listUiMethods,
    listUiTexts,
    uiFixedName,
} from "../../../design/ui-structure";
import { unwrapIpcResult } from "../../../shared/ipc";
import { toShellError } from "../shell/errors";
import {
    type MapDraftIssue,
    type MapNodeDraft,
    draftFromMapNode,
    mapNodeDraftChanged,
    mapNodeDraftOps,
    mapNodeSummaryLabel,
    mapNodeTypeLabel,
    validateMapNodeDraft,
} from "./map-edit";
import { MAP_LINK_TYPE_LABELS, MAP_VIEWS, mapNodeTone, mapRefTargetNode } from "./map-graph";
import { buildMapTextContainerOp, listMapLinkTypeOptions } from "./map-node-actions";
import {
    MAP_STATUS_LABELS,
    buildMapTree,
    findMapSiblingNameConflict,
    mapNodePathNames,
    mapViewForNode,
    suggestMapNodeName,
} from "./map-tree";
import { mapUiActions, mapUiWriteScope, useMapUi } from "./map-ui-store";

export interface MapNodeInspectorProps {
    workspacePath: string;
    readOnlyHint?: boolean;
}

type InspectorTab = "basic" | "props" | "links" | "history";

const TABS: Array<{ id: InspectorTab; label: string }> = [
    { id: "basic", label: "基本" },
    { id: "props", label: "属性" },
    { id: "links", label: "关联" },
    { id: "history", label: "历史" },
];

const ACTOR_LABELS: Record<string, string> = {
    user: "用户",
    agent: "AI",
    system: "系统",
};

const HISTORY_KIND_LABELS: Record<MapNodeHistoryChangeKind, string> = {
    added: "新增",
    updated: "修改",
    moved: "移动",
    removed: "删除",
    linked: "新增链接",
    unlinked: "移除链接",
};

interface HistoryState {
    phase: "idle" | "loading" | "ready" | "error";
    entries: MapNodeHistoryEntry[];
    error: string | null;
}

const EMPTY_HISTORY: HistoryState = { phase: "idle", entries: [], error: null };

function stringValue(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return "";
}

function booleanValue(value: unknown): boolean {
    return value === true;
}

function firstContentLine(text: string): string {
    return (
        text
            .split(/\r?\n/)
            .map((line) => line.trim())
            .find(Boolean) ?? ""
    );
}

function formatTime(iso: string): string {
    const value = new Date(iso);
    if (Number.isNaN(value.getTime())) {
        return iso || "—";
    }
    return value.toLocaleString("zh-CN", { hour12: false });
}

function tabForField(field: string): InspectorTab {
    return field.startsWith("props.") ? "props" : "basic";
}

/** 把领域校验路径转换为检查器字段，例如 `nodes.n_x.props.route` → `props.route`。 */
function fieldFromIssue(nodeId: string, issue: MapValidationIssue): string | null {
    if (issue.field) {
        return issue.field;
    }
    const path = issue.path?.trim();
    if (!path) {
        return null;
    }
    const prefix = `nodes.${nodeId}.`;
    if (path.startsWith(prefix)) {
        return path.slice(prefix.length);
    }
    if (path === "name" || path.startsWith("meta.") || path.startsWith("props.")) {
        return path;
    }
    return null;
}

/** 把数组类属性转成便于编辑的文本；保存时再还原为数组。 */
function editableDraftFromNode(node: MapNode): MapNodeDraft {
    const draft = draftFromMapNode(node);
    const props = { ...draft.props };
    if (node.type === "index" && Array.isArray(props.columns)) {
        props.columns = props.columns.map((item) => String(item)).join(", ");
    }
    return { ...draft, props };
}

function normalizeDraftForSave(node: MapNode, draft: MapNodeDraft): MapNodeDraft {
    const props = { ...draft.props };
    if (node.type === "index" && typeof props.columns === "string") {
        props.columns = props.columns
            .split(/[,，\n]/)
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return { ...draft, props };
}

function FieldError({ message }: { message: string | undefined }): ReactNode {
    return message ? <span className="mc-map-field__error">{message}</span> : null;
}

function fieldError(issues: readonly MapDraftIssue[], field: string): string | undefined {
    return issues.find((issue) => issue.field === field)?.message;
}

function groupLinksByType(links: MapLink[]): Array<{ type: MapLink["type"]; links: MapLink[] }> {
    const groups = new Map<MapLink["type"], MapLink[]>();
    for (const link of links) {
        const list = groups.get(link.type);
        if (list) {
            list.push(link);
        } else {
            groups.set(link.type, [link]);
        }
    }
    return [...groups.entries()].map(([type, items]) => ({ type, links: items }));
}

export function MapNodeInspector({ workspacePath, readOnlyHint = false }: MapNodeInspectorProps): ReactNode {
    const ui = useMapUi();
    const [tab, setTab] = useState<InspectorTab>("basic");
    const [draft, setDraft] = useState<MapNodeDraft | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [unlinkConfirmId, setUnlinkConfirmId] = useState<string | null>(null);
    const [historyNonce, setHistoryNonce] = useState(0);
    const [history, setHistory] = useState<HistoryState>(EMPTY_HISTORY);
    const panelRef = useRef<HTMLDivElement | null>(null);

    const document = ui.document;
    const node = ui.selectedId && document ? (document.nodes[ui.selectedId] ?? null) : null;
    const revision = document?.revision ?? -1;
    const nodeId = node?.id ?? null;
    const designerTableId =
        !document || !node
            ? null
            : node.type === "table"
              ? node.id
              : (node.type === "column" || node.type === "index") &&
                  node.parentId &&
                  document.nodes[node.parentId]?.type === "table"
                ? node.parentId
                : null;

    useEffect(() => {
        const current = ui.selectedId && ui.document ? ui.document.nodes[ui.selectedId] : null;
        setDraft(current ? editableDraftFromNode(current) : null);
        setSaveError(null);
        setUnlinkConfirmId(null);
    }, [ui.document, ui.selectedId]);

    // historyNonce 与 revision 作为刷新触发器：点击刷新或总图 revision 变化时重新读取节点历史。
    // biome-ignore lint/correctness/useExhaustiveDependencies: historyNonce/revision 仅用于触发重新加载。
    useEffect(() => {
        if (tab !== "history" || !nodeId) {
            return;
        }
        let alive = true;
        setHistory({ phase: "loading", entries: [], error: null });
        void (async () => {
            try {
                const map = window.mindcode?.map;
                if (!map) {
                    throw new Error("preload 未提供总图接口");
                }
                const entries = unwrapIpcResult(await map.nodeHistory({ workspacePath, nodeId, limit: 30 }));
                if (alive) {
                    setHistory({ phase: "ready", entries, error: null });
                }
            } catch (caught) {
                if (alive) {
                    setHistory({ phase: "error", entries: [], error: toShellError(caught).message });
                }
            }
        })();
        return () => {
            alive = false;
        };
    }, [historyNonce, nodeId, revision, tab, workspacePath]);

    const structurePlaceholder = Boolean(
        node && (isFunctionPointPlaceholderType(node.type) || isUiFixedNodeType(node.type)),
    );
    const effectiveDraft = useMemo(() => (node && draft ? normalizeDraftForSave(node, draft) : null), [draft, node]);

    const issues = useMemo(() => {
        if (!document || !node || !effectiveDraft || node.fixed || structurePlaceholder) {
            return [];
        }
        return validateMapNodeDraft(document, node.id, effectiveDraft);
    }, [document, effectiveDraft, node, structurePlaceholder]);

    const nodeIssues = useMemo(() => {
        if (!node || !ui.validation || structurePlaceholder) {
            return [];
        }
        return [...ui.validation.errors, ...ui.validation.warnings].filter((issue) => issue.nodeId === node.id);
    }, [node, structurePlaceholder, ui.validation]);

    const stats = useMemo(
        () => (document ? buildMapTree(document, "overview", ui.validation ?? undefined).stats : null),
        [document, ui.validation],
    );

    const pathNames = useMemo(() => (document && node ? mapNodePathNames(document, node.id) : []), [document, node]);

    const parent = node?.parentId && document ? (document.nodes[node.parentId] ?? null) : null;
    const siblings = useMemo(() => {
        if (!document || !node) {
            return [];
        }
        return Object.values(document.nodes)
            .filter((item) => item.parentId === node.parentId)
            .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, "zh-Hans-CN"));
    }, [document, node]);
    const siblingIndex = node ? siblings.findIndex((item) => item.id === node.id) + 1 : 0;

    const links = useMemo(() => {
        if (!document || !node) {
            return [];
        }
        return Object.values(document.links).filter((link) => link.from === node.id || link.to === node.id);
    }, [document, node]);
    const outgoing = node ? links.filter((link) => link.from === node.id) : [];
    const incoming = node ? links.filter((link) => link.to === node.id) : [];

    const nameSuggestion = useMemo(() => {
        if (!document || !node || !draft) {
            return "";
        }
        const conflict = findMapSiblingNameConflict(document, node.parentId, draft.name, node.id);
        return conflict ? suggestMapNodeName(document, node.parentId, draft.name, node.id) : "";
    }, [document, draft, node]);

    const hasChanges = Boolean(
        node && effectiveDraft && !structurePlaceholder && mapNodeDraftChanged(node, effectiveDraft),
    );
    const writeScope = mapUiWriteScope(ui);
    const writeGraph = writeScope === "table" ? "database" : writeScope;
    const nodeGraph = document && node ? resolveNodeGraph(document, node.id) : null;
    const outsideWriteScope = Boolean(node && nodeGraph && writeGraph !== nodeGraph);
    const isReference = Boolean(node && isMapRefType(node.type));
    const referenceTarget = document && node && isReference ? mapRefTargetNode(document, node) : null;
    const readOnly = Boolean(readOnlyHint || ui.readOnly || node?.fixed || outsideWriteScope || isReference);
    const linkTypeOptions = useMemo(
        () => (document && node ? listMapLinkTypeOptions(document, node.id) : []),
        [document, node],
    );
    const canCreateLink = Boolean(!readOnly && linkTypeOptions.some((option) => !option.disabled));
    // 保存按钮保持可点击：点击后跑一次局部校验并把焦点移到首个错误字段。
    const canSave = Boolean(node && effectiveDraft && !readOnly && !structurePlaceholder && !saving && hasChanges);

    const nodeTone = node ? mapNodeTone(node.type) : null;
    const nodeVisual = node ? mapNodeVisual(node.type) : null;

    const childRefs = useMemo(() => {
        if (!document || !node) {
            return [];
        }
        return Object.values(document.nodes)
            .filter((child) => child.parentId === node.id && isMapRefType(child.type))
            .sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, "zh-Hans-CN"))
            .map((child) => ({ ref: child, target: mapRefTargetNode(document, child) }));
    }, [document, node]);
    const referenceDisplayName = node ? (isReference ? (referenceTarget?.name ?? node.name) : node.name) : "";
    const referenceCode = node ? (isReference ? (referenceTarget?.meta.code ?? node.meta.code) : node.meta.code) : "";
    const fixedStructureName = node ? (functionPointFixedName(node.type) ?? uiFixedName(node.type)) : null;
    const isFunctionContent = Boolean(node && (isFunctionPointContentType(node.type) || isUiContentType(node.type)));
    const functionSections =
        document && node && (node.type === "functionPoint" || node.type === "uiMethod")
            ? FUNCTION_POINT_SECTIONS.map((section) => ({
                  ...section,
                  child: firstChildOfType(document, node.id, section.type),
              }))
            : [];
    const textContainer = Boolean(
        node && (isFunctionPointTextContainerType(node.type) || isUiTextContainerType(node.type)),
    );
    const textItems =
        document && node && textContainer
            ? isUiTextContainerType(node.type)
                ? listUiTexts(document, node.id)
                : listFunctionPointTexts(document, node.id)
            : [];
    // 返回参数只有一个：默认文本节点已存在时不再提供新增；旧数据为空时允许补一次。
    const canAddTextItem = Boolean(
        textContainer &&
            node &&
            ((node.type !== "processingOutput" && node.type !== "uiOutputParam") || textItems.length === 0),
    );
    const textSectionLabel =
        node?.type === "acceptanceCriteria"
            ? "验收标准条目"
            : node?.type === "processingInput"
              ? "输入参数条目"
              : node?.type === "processingOutput"
                ? "返回参数内容"
                : node?.type === "processingStep"
                  ? "处理步骤条目"
                  : node?.type === "uiInputParam"
                    ? "输入参数条目"
                    : node?.type === "uiOutputParam"
                      ? "返回参数内容"
                      : node?.type === "uiVariable"
                        ? "界面变量条目"
                        : "文本内容";
    const textAddLabel =
        node?.type === "acceptanceCriteria"
            ? "新增验收标准"
            : node?.type === "processingOutput" || node?.type === "uiOutputParam"
              ? "补一个返回参数文本"
              : "新增文本";
    const isTextContentNode = Boolean(node && (node.type === "functionPointText" || isUiTextType(node.type)));
    const descriptionLabel = node?.type === "functionBrief" ? "简述内容" : isTextContentNode ? "备注（可选）" : "描述";
    const descriptionRows = 3;
    const descriptionPlaceholder = node?.type === "functionBrief" ? "用一句话说明这个功能点做什么。" : undefined;
    const nameRows = Math.min(10, Math.max(2, (draft?.name ?? "").split(/\r?\n/).length));

    const uiParamsNode = document && node?.type === "ui" ? firstChildOfType(document, node.id, "uiParams") : null;
    const uiEventsNode = document && node?.type === "ui" ? firstChildOfType(document, node.id, "uiEvents") : null;
    const uiRulesNode = document && node?.type === "ui" ? firstChildOfType(document, node.id, "uiRules") : null;
    const uiInputParamNode =
        document && uiParamsNode ? firstChildOfType(document, uiParamsNode.id, "uiInputParam") : null;
    const uiOutputParamNode =
        document && uiParamsNode ? firstChildOfType(document, uiParamsNode.id, "uiOutputParam") : null;
    const uiVariableNode = document && uiParamsNode ? firstChildOfType(document, uiParamsNode.id, "uiVariable") : null;
    const uiParamCounts = {
        input: document && uiInputParamNode ? listUiTexts(document, uiInputParamNode.id).length : 0,
        output: document && uiOutputParamNode ? listUiTexts(document, uiOutputParamNode.id).length : 0,
        variable: document && uiVariableNode ? listUiTexts(document, uiVariableNode.id).length : 0,
        methods: document && uiEventsNode ? listUiMethods(document, uiEventsNode.id).length : 0,
        layouts: document && uiRulesNode ? listUiLayouts(document, uiRulesNode.id).length : 0,
    };
    const uiLayouts = document && node?.type === "uiRules" ? listUiLayouts(document, node.id) : [];
    const uiMethods = document && node?.type === "uiEvents" ? listUiMethods(document, node.id) : [];
    const tabs = structurePlaceholder ? TABS.filter((item) => item.id !== "props") : TABS;

    useEffect(() => {
        if (structurePlaceholder && tab === "props") {
            setTab("basic");
        }
    }, [structurePlaceholder, tab]);

    const focusField = (field: string): void => {
        setTab(tabForField(field));
        window.setTimeout(() => {
            const element = panelRef.current?.querySelector<HTMLElement>(`[data-map-field="${field}"]`);
            element?.focus();
            element?.scrollIntoView?.({ block: "center" });
        }, 0);
    };

    const focusIssue = (issue: MapValidationIssue): void => {
        const field = node ? fieldFromIssue(node.id, issue) : null;
        if (field) {
            focusField(field);
        } else {
            panelRef.current?.querySelector<HTMLElement>(".mc-map-inspector__head")?.focus();
        }
    };

    const locateNode = (targetId: string): void => {
        if (!document) {
            return;
        }
        const view = mapViewForNode(document, targetId);
        if (view !== ui.view) {
            mapUiActions.setView(view);
        }
        mapUiActions.requestLocate(targetId);
    };

    const unlinkLink = (link: MapLink): void => {
        if (readOnly || !node) {
            return;
        }
        const label = MAP_LINK_TYPE_LABELS[link.type];
        void mapUiActions
            .applyOps(workspacePath, [{ op: "unlink", id: link.id }], `删除${label}链接`, {
                notice: `已删除${label}链接`,
                undo: true,
                selectId: node.id,
            })
            .catch(() => undefined)
            .finally(() => setUnlinkConfirmId(null));
    };

    const setProp = (key: string, value: unknown): void => {
        setDraft((current) => (current ? { ...current, props: { ...current.props, [key]: value } } : current));
    };

    const changeName = (name: string): void => {
        setDraft((current) => (current ? { ...current, name } : current));
        setSaveError(null);
    };

    const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
        event.preventDefault();
        void saveNode();
    };

    const saveNode = async (): Promise<void> => {
        if (!node || !effectiveDraft || saving || structurePlaceholder) {
            return;
        }
        if (node.fixed) {
            setSaveError("固定分支不可编辑");
            return;
        }
        if (issues.length > 0) {
            setSaveError(`请先修正 ${issues.length} 个字段`);
            const first = issues[0];
            if (first) {
                focusField(first.field);
            }
            return;
        }
        const ops = mapNodeDraftOps(node, effectiveDraft);
        if (ops.length === 0) {
            mapUiActions.setNotice({ tone: "info", message: "没有需要保存的修改" });
            return;
        }
        setSaving(true);
        setSaveError(null);
        try {
            await mapUiActions.applyOps(workspacePath, ops, `更新「${node.name}」`);
        } catch {
            // store 已显示失败通知，保留草稿便于重试。
        } finally {
            setSaving(false);
        }
    };

    const addTextItem = async (): Promise<void> => {
        if (!document || !node || !textContainer || !canAddTextItem || readOnly) {
            return;
        }
        const op = buildMapTextContainerOp(document, node.id);
        if (!op) {
            return;
        }
        const newId = op.op === "add" ? op.node.id : undefined;
        try {
            await mapUiActions.applyOps(workspacePath, [op], "新增文本", {
                notice: "已新增文本，直接输入内容",
                selectId: newId,
            });
            if (newId) {
                mapUiActions.requestInlineEdit(newId);
            }
        } catch {
            // store 已展示失败通知。
        }
    };

    const setActiveTab = (next: InspectorTab): void => {
        setTab(next);
        if (next !== "history") {
            setHistory(EMPTY_HISTORY);
        }
    };

    if (!document) {
        return (
            <div className="mc-map-inspector" data-testid="map-node-inspector" ref={panelRef}>
                <section className="mc-inspector__section">
                    <h3>总图</h3>
                    <p className="mc-inspector__empty">
                        {ui.phase === "error" ? (
                            <>
                                <AlertTriangle size={15} aria-hidden="true" />
                                {ui.error?.message ?? "总图加载失败"}
                            </>
                        ) : (
                            <>
                                <LoaderCircle size={15} aria-hidden="true" />
                                正在加载总图…
                            </>
                        )}
                    </p>
                </section>
            </div>
        );
    }

    if (!node) {
        return (
            <div className="mc-map-inspector" data-testid="map-node-inspector" ref={panelRef}>
                <section className="mc-inspector__section">
                    <h3>选中的节点</h3>
                    <p className="mc-inspector__empty">
                        <Info size={15} aria-hidden="true" />
                        在画布或结构树中选择节点后，这里显示详情、属性、关联与历史。
                    </p>
                </section>
                {stats ? (
                    <section className="mc-inspector__section" data-testid="map-inspector-stats">
                        <h3>总图统计</h3>
                        <dl className="mc-kv">
                            <dt>Revision</dt>
                            <dd>rev {document.revision} · 已保存</dd>
                            <dt>节点 / 链接</dt>
                            <dd>
                                {stats.totalNodes} 节点 · {stats.totalLinks} 链接
                            </dd>
                            <dt>模块引用</dt>
                            <dd>
                                {stats.moduleRefsWithUi}/{stats.moduleRefs} 个模块引用已配界面
                            </dd>
                            <dt>入口覆盖</dt>
                            <dd>
                                {stats.uiWithEntry}/{stats.uiInstances} 个界面被入口引用 · {stats.entryRefs} 个入口引用
                            </dd>
                            <dt>孤立节点</dt>
                            <dd>{stats.isolatedIds.length}</dd>
                        </dl>
                    </section>
                ) : null}
            </div>
        );
    }

    const locked = node.fixed;
    const nodeView = mapViewForNode(document, node.id);
    const outsideView = ui.view !== "overview" && nodeView !== ui.view;
    const nodeViewLabel = MAP_VIEWS.find((item) => item.id === nodeView)?.label ?? nodeView;
    const nameError = fieldError(issues, "name");
    const codeError = fieldError(issues, "meta.code");
    const statusError = fieldError(issues, "meta.status");
    const versionError = fieldError(issues, "meta.version");
    const descriptionError = fieldError(issues, "meta.description");
    const tagsError = fieldError(issues, "meta.tags");

    return (
        <div className="mc-map-inspector" data-testid="map-node-inspector" ref={panelRef}>
            <header className="mc-map-inspector__head" tabIndex={-1}>
                <div className="mc-map-inspector__title-row">
                    <div className="mc-map-inspector__title">{referenceDisplayName}</div>
                    {locked ? (
                        <span className="mc-map-inspector__lock">
                            <Lock size={11} aria-hidden="true" />
                            固定
                        </span>
                    ) : null}
                    {isReference ? (
                        <span className="mc-map-inspector__lock" data-testid="map-inspector-ref-badge">
                            <ArrowUpRight size={11} aria-hidden="true" />
                            引用
                        </span>
                    ) : null}
                </div>
                <div className="mc-map-inspector__subtitle">
                    {nodeVisual ? (
                        <span
                            className={`mc-map-inspector__tone${
                                nodeTone ? ` mc-map-inspector__tone--${nodeTone}` : ""
                            } mc-map-inspector__tone--family-${nodeVisual.family}`}
                            data-testid="map-inspector-tone"
                            aria-hidden="true"
                        />
                    ) : null}
                    {mapNodeTypeLabel(node.type)} · {mapNodeSummaryLabel(node)}
                    {referenceCode ? ` · ${referenceCode}` : ""}
                </div>
                {pathNames.length > 1 ? (
                    <div className="mc-map-inspector__path" title={pathNames.join(" / ")}>
                        {pathNames.join(" / ")}
                    </div>
                ) : null}
            </header>

            {locked ? (
                <div className="mc-map-inspector__banner is-lock" data-testid="map-inspector-locked">
                    <Lock size={14} aria-hidden="true" />
                    固定分支不可编辑；可以查看属性、关联与历史。
                </div>
            ) : readOnlyHint || ui.readOnly ? (
                <div className="mc-map-inspector__banner is-lock" data-testid="map-inspector-readonly">
                    <Lock size={14} aria-hidden="true" />
                    当前工作区为只读，检查器仅提供查看。
                </div>
            ) : !writeScope ? (
                <div className="mc-map-inspector__banner is-outside" data-testid="map-inspector-overview">
                    <MapPin size={14} aria-hidden="true" />
                    总览只读；请切换到功能、入口或库表图中编辑。
                </div>
            ) : outsideWriteScope ? (
                <div className="mc-map-inspector__banner is-outside" data-testid="map-inspector-scope">
                    <MapPin size={14} aria-hidden="true" />
                    该节点属于其他图，请到对应图中编辑。
                </div>
            ) : isReference ? (
                <div className="mc-map-inspector__banner is-outside" data-testid="map-inspector-ref">
                    <ArrowUpRight size={14} aria-hidden="true" />
                    <span>
                        引用节点只读：{referenceTarget?.name ?? "目标实例不存在"}
                        {referenceTarget ? ` · ${mapNodeTypeLabel(referenceTarget.type)}` : ""}
                        {referenceCode ? ` · ${referenceCode}` : ""}
                    </span>
                    {referenceTarget ? (
                        <button
                            type="button"
                            className="mc-link-button"
                            onClick={() => mapUiActions.openLeafView(referenceTarget.id)}
                            data-testid="map-inspector-open-ref"
                        >
                            打开目标
                        </button>
                    ) : null}
                </div>
            ) : null}

            {outsideView ? (
                <div className="mc-map-inspector__banner is-outside" data-testid="map-inspector-outside-view">
                    <MapPin size={14} aria-hidden="true" />
                    <span>该节点在「{nodeViewLabel}」视图，当前画布不显示。</span>
                    <button
                        type="button"
                        className="mc-link-button"
                        data-testid="map-inspector-jump"
                        onClick={() => {
                            mapUiActions.setView(nodeView);
                            mapUiActions.requestLocate(node.id);
                        }}
                    >
                        跳转
                    </button>
                </div>
            ) : null}

            {designerTableId ? (
                <div className="mc-map-inspector__table-action">
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => mapUiActions.openTableDesigner(designerTableId)}
                        data-testid="map-inspector-table-designer"
                    >
                        <Table2 size={13} aria-hidden="true" />
                        打开表设计器
                    </button>
                    <span>字段、索引、外键与 DDL 预览</span>
                </div>
            ) : null}

            {nodeIssues.length > 0 ? (
                <div className="mc-map-inspector__validation" data-testid="map-inspector-issues">
                    <div className="mc-map-inspector__validation-head">
                        <AlertTriangle size={13} aria-hidden="true" />
                        校验问题 {nodeIssues.length}
                    </div>
                    <ul>
                        {nodeIssues.map((issue, index) => (
                            <li key={`${issue.rule}-${issue.path ?? index}`}>
                                <button
                                    type="button"
                                    className={`mc-map-inspector__issue is-${issue.severity}`}
                                    onClick={() => focusIssue(issue)}
                                    data-testid={`map-inspector-issue-${index}`}
                                >
                                    <span>{issue.rule}</span>
                                    {issue.message}
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}

            {issues.length > 0 ? (
                <div className="mc-map-inspector__validation is-local" data-testid="map-inspector-local-issues">
                    <div className="mc-map-inspector__validation-head">
                        <AlertTriangle size={13} aria-hidden="true" />
                        {issues.length} 个字段需修正
                    </div>
                    <button
                        type="button"
                        className="mc-link-button"
                        onClick={() => focusField(issues[0]?.field ?? "name")}
                    >
                        定位到首个错误
                    </button>
                </div>
            ) : null}

            <div className="mc-map-inspector__tabs" role="tablist" aria-label="节点检查器页签">
                {tabs.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className={`mc-map-inspector__tab${tab === item.id ? " is-active" : ""}`}
                        onClick={() => setActiveTab(item.id)}
                        data-testid={`map-inspector-tab-${item.id}`}
                    >
                        {item.label}
                        {item.id === "links" && links.length > 0 ? (
                            <span className="mc-map-inspector__count">{links.length}</span>
                        ) : null}
                    </button>
                ))}
            </div>

            <form className="mc-map-inspector__form" onSubmit={handleSubmit} noValidate>
                {tab === "basic" ? (
                    <div className="mc-map-inspector__panel" role="tabpanel" aria-label="基本">
                        {structurePlaceholder ? (
                            <div className="mc-map-inspector__subsection" data-testid="map-inspector-fixed-structure">
                                <div className="mc-map-inspector__subsection-title">
                                    {fixedStructureName ?? mapNodeTypeLabel(node.type)}
                                </div>
                                <p className="mc-map-inspector__muted">
                                    {node.type === "processingLogic"
                                        ? "系统固定结构，仅用于组织输入参数、返回参数与处理步骤；不承载可编辑属性。"
                                        : node.type === "uiParams"
                                          ? "系统固定结构，用于归类输入参数、返回参数与界面变量；正文由下级文本节点承载。"
                                          : node.type === "uiInputParam"
                                            ? "系统固定结构，打开界面时传入的参数；正文由下级文本节点承载，可继续新增。"
                                            : node.type === "uiOutputParam"
                                              ? "系统固定结构，界面返回给调用方的参数；默认带一个文本节点。"
                                              : node.type === "uiVariable"
                                                ? "系统固定结构，界面内部使用的变量；正文由下级文本节点承载，可继续新增。"
                                                : node.type === "uiRules"
                                                  ? "系统固定结构，表示页面布局；页面结构由用户按需新增。"
                                                  : node.type === "uiEvents"
                                                    ? "系统固定结构，承载前端界面的方法；方法由用户按需新增，每个方法自动生成与功能点一致的结构。"
                                                    : "系统固定结构，仅作为内容占位；名称与属性不可修改，具体内容由下级文本节点承载。"}
                                </p>
                                {node.type === "processingLogic" ? (
                                    <p className="mc-map-inspector__hint">
                                        请选择下级的输入参数、返回参数或处理步骤，在其中维护文本条目。
                                    </p>
                                ) : null}
                                {node.type === "uiInputParam" || node.type === "uiVariable" ? (
                                    <p className="mc-map-inspector__hint">点击下方「新增文本」逐条录入。</p>
                                ) : null}
                            </div>
                        ) : (
                            <>
                                <label className="mc-map-field" htmlFor="map-inspector-name">
                                    <span>{isTextContentNode ? "文本内容" : "名称"}</span>
                                    {isTextContentNode ? (
                                        <textarea
                                            id="map-inspector-name"
                                            data-map-field="name"
                                            rows={nameRows}
                                            value={draft?.name ?? ""}
                                            disabled={readOnly || Boolean(fixedStructureName)}
                                            aria-invalid={Boolean(nameError)}
                                            onChange={(event) => changeName(event.target.value)}
                                        />
                                    ) : (
                                        <input
                                            id="map-inspector-name"
                                            data-map-field="name"
                                            value={draft?.name ?? ""}
                                            disabled={readOnly || Boolean(fixedStructureName)}
                                            aria-invalid={Boolean(nameError)}
                                            onChange={(event) => changeName(event.target.value)}
                                        />
                                    )}
                                    <FieldError message={nameError} />
                                    {fixedStructureName ? (
                                        <p className="mc-map-inspector__hint">固定结构名称由系统维护，不能改名。</p>
                                    ) : null}
                                    {nameSuggestion && nameError ? (
                                        <button
                                            type="button"
                                            className="mc-map-field__suggest"
                                            onClick={() => changeName(nameSuggestion)}
                                        >
                                            使用建议名「{nameSuggestion}」
                                        </button>
                                    ) : null}
                                </label>

                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>编码</span>
                                        <input
                                            data-map-field="meta.code"
                                            value={draft?.code ?? ""}
                                            disabled={readOnly}
                                            aria-invalid={Boolean(codeError)}
                                            onChange={(event) =>
                                                setDraft((current) =>
                                                    current ? { ...current, code: event.target.value } : current,
                                                )
                                            }
                                        />
                                        <FieldError message={codeError} />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>版本</span>
                                        <input
                                            data-map-field="meta.version"
                                            value={draft?.version ?? ""}
                                            disabled={readOnly}
                                            aria-invalid={Boolean(versionError)}
                                            onChange={(event) =>
                                                setDraft((current) =>
                                                    current ? { ...current, version: event.target.value } : current,
                                                )
                                            }
                                        />
                                        <FieldError message={versionError} />
                                    </label>
                                </div>

                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>状态</span>
                                        <input
                                            list="mc-map-status-options"
                                            data-map-field="meta.status"
                                            value={draft?.status ?? ""}
                                            disabled={readOnly}
                                            aria-invalid={Boolean(statusError)}
                                            onChange={(event) =>
                                                setDraft((current) =>
                                                    current ? { ...current, status: event.target.value } : current,
                                                )
                                            }
                                        />
                                        <FieldError message={statusError} />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>标签</span>
                                        <input
                                            data-map-field="meta.tags"
                                            value={draft?.tags ?? ""}
                                            placeholder="用逗号分隔"
                                            disabled={readOnly}
                                            aria-invalid={Boolean(tagsError)}
                                            onChange={(event) =>
                                                setDraft((current) =>
                                                    current ? { ...current, tags: event.target.value } : current,
                                                )
                                            }
                                        />
                                        <FieldError message={tagsError} />
                                    </label>
                                </div>

                                <label className="mc-map-field">
                                    <span>{descriptionLabel}</span>
                                    <textarea
                                        data-map-field="meta.description"
                                        rows={descriptionRows}
                                        value={draft?.description ?? ""}
                                        placeholder={descriptionPlaceholder}
                                        disabled={readOnly}
                                        aria-invalid={Boolean(descriptionError)}
                                        onChange={(event) =>
                                            setDraft((current) =>
                                                current ? { ...current, description: event.target.value } : current,
                                            )
                                        }
                                    />
                                    <FieldError message={descriptionError} />
                                    {isFunctionContent ? (
                                        <p className="mc-map-inspector__hint">
                                            {isTextContentNode
                                                ? "文本内容保存在节点名称中，支持换行；画布上双击也能直接编辑（Ctrl/⌘+Enter 保存）。"
                                                : "内容保存在节点描述中，支持换行；点击「保存」立即写回总图。"}
                                        </p>
                                    ) : null}
                                </label>
                            </>
                        )}

                        {node.type === "functionPoint" || node.type === "uiMethod" ? (
                            <div
                                className="mc-map-inspector__subsection"
                                data-testid={
                                    node.type === "uiMethod"
                                        ? "map-inspector-ui-method"
                                        : "map-inspector-function-point"
                                }
                            >
                                <div className="mc-map-inspector__subsection-head">
                                    <span>{node.type === "uiMethod" ? "界面方法内容" : "功能点内容"}</span>
                                    <button
                                        type="button"
                                        className="mc-link-button"
                                        onClick={() => mapUiActions.openLeafView(node.id)}
                                    >
                                        打开详情
                                    </button>
                                </div>
                                <ul className="mc-map-inspector__node-list">
                                    {functionSections.map((section) => (
                                        <li key={section.type}>
                                            <button
                                                type="button"
                                                className="mc-link-button"
                                                disabled={!section.child}
                                                onClick={() => {
                                                    if (section.child) {
                                                        mapUiActions.select(section.child.id);
                                                    }
                                                }}
                                            >
                                                {section.name}
                                                <span className="mc-map-inspector__route">
                                                    {!section.child
                                                        ? "缺少固定结构"
                                                        : section.type === "acceptanceCriteria"
                                                          ? `${listFunctionPointTexts(document, section.child.id).length} 条标准`
                                                          : section.type === "processingLogic"
                                                            ? `${
                                                                  firstContentLine(
                                                                      (() => {
                                                                          const step = firstChildOfType(
                                                                              document,
                                                                              section.child?.id ?? "",
                                                                              "processingStep",
                                                                          );
                                                                          return step
                                                                              ? functionPointSectionContent(
                                                                                    document,
                                                                                    step,
                                                                                )
                                                                              : (section.child?.meta.description ?? "");
                                                                      })(),
                                                                  ) || "待填写处理步骤"
                                                              }`
                                                            : firstContentLine(
                                                                  functionPointSectionContent(document, section.child),
                                                              ) || "待填写"}
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}

                        {node.type === "ui" ? (
                            <div className="mc-map-inspector__subsection" data-testid="map-inspector-ui-structure">
                                <div className="mc-map-inspector__subsection-head">
                                    <span>界面结构</span>
                                    <button
                                        type="button"
                                        className="mc-link-button"
                                        onClick={() => mapUiActions.openLeafView(node.id)}
                                    >
                                        打开详情
                                    </button>
                                </div>
                                <ul className="mc-map-inspector__node-list">
                                    <li>
                                        <button
                                            type="button"
                                            className="mc-link-button"
                                            disabled={!uiParamsNode}
                                            onClick={() => {
                                                if (uiParamsNode) {
                                                    mapUiActions.select(uiParamsNode.id);
                                                }
                                            }}
                                        >
                                            参数变量
                                            <span className="mc-map-inspector__route">
                                                {uiParamsNode
                                                    ? `输入 ${uiParamCounts.input} · 返回 ${uiParamCounts.output} · 变量 ${uiParamCounts.variable}`
                                                    : "缺少固定结构"}
                                            </span>
                                        </button>
                                    </li>
                                    <li>
                                        <button
                                            type="button"
                                            className="mc-link-button"
                                            disabled={!uiRulesNode}
                                            onClick={() => {
                                                if (uiRulesNode) {
                                                    mapUiActions.select(uiRulesNode.id);
                                                }
                                            }}
                                        >
                                            界面规则
                                            <span className="mc-map-inspector__route">
                                                {uiRulesNode ? `${uiParamCounts.layouts} 项页面结构` : "缺少固定结构"}
                                            </span>
                                        </button>
                                    </li>
                                    <li>
                                        <button
                                            type="button"
                                            className="mc-link-button"
                                            disabled={!uiEventsNode}
                                            onClick={() => {
                                                if (uiEventsNode) {
                                                    mapUiActions.select(uiEventsNode.id);
                                                }
                                            }}
                                        >
                                            界面事件
                                            <span className="mc-map-inspector__route">
                                                {uiEventsNode ? `${uiParamCounts.methods} 个界面方法` : "缺少固定结构"}
                                            </span>
                                        </button>
                                    </li>
                                </ul>
                            </div>
                        ) : null}

                        {node.type === "uiEvents" ? (
                            <div className="mc-map-inspector__subsection" data-testid="map-inspector-ui-events">
                                <div className="mc-map-inspector__subsection-head">
                                    <span>界面方法</span>
                                    <span className="mc-map-inspector__muted">{uiMethods.length} 个</span>
                                </div>
                                {uiMethods.length > 0 ? (
                                    <ul className="mc-map-inspector__node-list">
                                        {uiMethods.map((method) => {
                                            const criteria = firstChildOfType(
                                                document,
                                                method.id,
                                                "acceptanceCriteria",
                                            );
                                            return (
                                                <li key={method.id}>
                                                    <button
                                                        type="button"
                                                        className="mc-link-button"
                                                        onClick={() => mapUiActions.select(method.id)}
                                                    >
                                                        {method.name}
                                                        <span className="mc-map-inspector__route">
                                                            {criteria
                                                                ? `${listFunctionPointTexts(document, criteria.id).length} 条验收标准`
                                                                : "缺少固定结构"}
                                                        </span>
                                                    </button>
                                                </li>
                                            );
                                        })}
                                    </ul>
                                ) : (
                                    <p className="mc-map-inspector__muted">
                                        还没有界面方法，先新增一个；系统会同时生成简述、验收标准与处理逻辑（输入参数/返回参数/处理步骤）。
                                    </p>
                                )}
                                {!readOnly ? (
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        disabled={saving}
                                        onClick={() => mapUiActions.openNodeDialog({ kind: "add", parentId: node.id })}
                                        data-testid="map-inspector-add-ui-method"
                                    >
                                        <Plus size={13} aria-hidden="true" />
                                        新增界面方法
                                    </button>
                                ) : null}
                            </div>
                        ) : null}

                        {node.type === "uiRules" ? (
                            <div className="mc-map-inspector__subsection" data-testid="map-inspector-ui-rules">
                                <div className="mc-map-inspector__subsection-head">
                                    <span>页面结构</span>
                                    <span className="mc-map-inspector__muted">{uiLayouts.length} 项</span>
                                </div>
                                {uiLayouts.length > 0 ? (
                                    <ul className="mc-map-inspector__node-list">
                                        {uiLayouts.map((layout) => (
                                            <li key={layout.id}>
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    onClick={() => mapUiActions.select(layout.id)}
                                                >
                                                    {layout.name}
                                                    <span className="mc-map-inspector__route">
                                                        {listUiLayouts(document, layout.id).length} 个子结构 ·{" "}
                                                        {listUiTexts(document, layout.id).length} 条文本
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="mc-map-inspector__muted">
                                        还没有页面结构，按查询栏、按钮栏、列表栏等自行新增。
                                    </p>
                                )}
                                {!readOnly ? (
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        disabled={saving}
                                        onClick={() => mapUiActions.openNodeDialog({ kind: "add", parentId: node.id })}
                                        data-testid="map-inspector-add-ui-layout"
                                    >
                                        <Plus size={13} aria-hidden="true" />
                                        新增页面结构
                                    </button>
                                ) : null}
                            </div>
                        ) : null}

                        {textContainer ? (
                            <div
                                className="mc-map-inspector__subsection"
                                data-testid={
                                    node.type === "acceptanceCriteria"
                                        ? "map-inspector-acceptance"
                                        : "map-inspector-texts"
                                }
                            >
                                <div className="mc-map-inspector__subsection-head">
                                    <span>{textSectionLabel}</span>
                                    <span className="mc-map-inspector__muted">{textItems.length} 条</span>
                                </div>
                                {textItems.length > 0 ? (
                                    <ul className="mc-map-inspector__node-list">
                                        {textItems.map((item) => (
                                            <li key={item.id}>
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    onClick={() => mapUiActions.select(item.id)}
                                                >
                                                    {item.name}
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="mc-map-inspector__muted">
                                        {node.type === "acceptanceCriteria"
                                            ? "一行一条；还没有标准，先新增一条。"
                                            : node.type === "processingOutput" || node.type === "uiOutputParam"
                                              ? "返回参数默认带一个文本节点；当前为空，可补一条。"
                                              : "还没有文本内容，先新增一条。"}
                                    </p>
                                )}
                                {canAddTextItem ? (
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        disabled={readOnly || saving}
                                        onClick={() => void addTextItem()}
                                        data-testid={
                                            node.type === "acceptanceCriteria"
                                                ? "map-inspector-add-criterion"
                                                : "map-inspector-add-text"
                                        }
                                    >
                                        <Plus size={13} aria-hidden="true" />
                                        {textAddLabel}
                                    </button>
                                ) : null}
                            </div>
                        ) : null}

                        {node.type === "functionGroup" || childRefs.length > 0 ? (
                            <div className="mc-map-inspector__subsection" data-testid="map-inspector-child-refs">
                                <div className="mc-map-inspector__subsection-head">
                                    <span>引用成员</span>
                                    <span className="mc-map-inspector__muted">{childRefs.length} 个</span>
                                </div>
                                {childRefs.length > 0 ? (
                                    <ul className="mc-map-inspector__node-list">
                                        {childRefs.map(({ ref, target }) => (
                                            <li key={ref.id}>
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    disabled={!target}
                                                    onClick={() => {
                                                        if (target) {
                                                            mapUiActions.openLeafView(target.id);
                                                        }
                                                    }}
                                                >
                                                    <ArrowUpRight size={12} aria-hidden="true" />
                                                    {target?.name ?? "目标实例缺失"}
                                                    <span className="mc-map-inspector__route">
                                                        {mapNodeTypeLabel(ref.type)}
                                                        {target?.type === "ui"
                                                            ? ` · ${stringValue(target.props.route) || "未设置路由"}`
                                                            : target?.meta.code
                                                              ? ` · ${target.meta.code}`
                                                              : ""}
                                                    </span>
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="mc-map-inspector__muted">还没有引用模块或界面。</p>
                                )}
                            </div>
                        ) : null}

                        <dl className="mc-kv mc-map-inspector__meta">
                            <dt>父节点</dt>
                            <dd>
                                {parent ? (
                                    <button
                                        type="button"
                                        className="mc-link-button"
                                        onClick={() => locateNode(parent.id)}
                                    >
                                        {parent.name}
                                    </button>
                                ) : (
                                    "无父节点"
                                )}
                            </dd>
                            <dt>排序</dt>
                            <dd>
                                第 {siblingIndex} 个 / 共 {siblings.length} 个
                            </dd>
                            <dt>创建</dt>
                            <dd>{formatTime(node.createdAt)}</dd>
                            <dt>更新</dt>
                            <dd>{formatTime(node.updatedAt)}</dd>
                        </dl>
                        <datalist id="mc-map-status-options">
                            {Object.entries(MAP_STATUS_LABELS).map(([value, label]) => (
                                <option key={value} value={value}>
                                    {label}
                                </option>
                            ))}
                        </datalist>
                    </div>
                ) : null}

                {tab === "props" ? (
                    <div className="mc-map-inspector__panel" role="tabpanel" aria-label="属性">
                        {node.type === "ui" ? (
                            <>
                                <div className="mc-map-inspector__subsection-title">界面属性</div>
                                <label className="mc-map-field">
                                    <span>路由</span>
                                    <input
                                        data-map-field="props.route"
                                        value={stringValue(draft?.props.route)}
                                        disabled={readOnly}
                                        aria-invalid={Boolean(fieldError(issues, "props.route"))}
                                        placeholder="/orders"
                                        onChange={(event) => setProp("route", event.target.value)}
                                    />
                                    <FieldError message={fieldError(issues, "props.route")} />
                                </label>
                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>布局</span>
                                        <input
                                            data-map-field="props.layout"
                                            value={stringValue(draft?.props.layout)}
                                            disabled={readOnly}
                                            placeholder="default"
                                            onChange={(event) => setProp("layout", event.target.value)}
                                        />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>鉴权方式</span>
                                        <input
                                            data-map-field="props.auth"
                                            value={stringValue(draft?.props.auth)}
                                            disabled={readOnly}
                                            placeholder="required"
                                            onChange={(event) => setProp("auth", event.target.value)}
                                        />
                                    </label>
                                </div>
                            </>
                        ) : null}

                        {node.type === "database" ? (
                            <>
                                <div className="mc-map-inspector__subsection-title">数据库属性</div>
                                <label className="mc-map-field">
                                    <span>DBMS</span>
                                    <input
                                        data-map-field="props.dbms"
                                        value={stringValue(draft?.props.dbms)}
                                        disabled={readOnly}
                                        list="mc-map-dbms-options"
                                        aria-invalid={Boolean(fieldError(issues, "props.dbms"))}
                                        onChange={(event) => setProp("dbms", event.target.value)}
                                    />
                                    <FieldError message={fieldError(issues, "props.dbms")} />
                                </label>
                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>编码</span>
                                        <input
                                            data-map-field="props.code"
                                            value={stringValue(draft?.props.code)}
                                            disabled={readOnly}
                                            aria-invalid={Boolean(fieldError(issues, "props.code"))}
                                            onChange={(event) => setProp("code", event.target.value)}
                                        />
                                        <FieldError message={fieldError(issues, "props.code")} />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>字符集</span>
                                        <input
                                            data-map-field="props.charset"
                                            value={stringValue(draft?.props.charset)}
                                            disabled={readOnly}
                                            placeholder="utf8mb4"
                                            onChange={(event) => setProp("charset", event.target.value)}
                                        />
                                    </label>
                                </div>
                                <datalist id="mc-map-dbms-options">
                                    <option value="MYSQL">MySQL</option>
                                    <option value="POSTGRESQL">PostgreSQL</option>
                                    <option value="SQLITE">SQLite</option>
                                    <option value="SQLSERVER">SQL Server</option>
                                    <option value="ORACLE">Oracle</option>
                                </datalist>
                            </>
                        ) : null}

                        {node.type === "table" ? (
                            <>
                                <div className="mc-map-inspector__subsection-title">数据表属性</div>
                                <label className="mc-map-field">
                                    <span>物理名</span>
                                    <input
                                        data-map-field="props.physicalName"
                                        value={stringValue(draft?.props.physicalName)}
                                        disabled={readOnly}
                                        placeholder="order_info"
                                        aria-invalid={Boolean(fieldError(issues, "props.physicalName"))}
                                        onChange={(event) => setProp("physicalName", event.target.value)}
                                    />
                                    <FieldError message={fieldError(issues, "props.physicalName")} />
                                </label>
                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>引擎</span>
                                        <input
                                            data-map-field="props.engine"
                                            value={stringValue(draft?.props.engine)}
                                            disabled={readOnly}
                                            placeholder="InnoDB"
                                            onChange={(event) => setProp("engine", event.target.value)}
                                        />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>字符集</span>
                                        <input
                                            data-map-field="props.charset"
                                            value={stringValue(draft?.props.charset)}
                                            disabled={readOnly}
                                            placeholder="utf8mb4"
                                            onChange={(event) => setProp("charset", event.target.value)}
                                        />
                                    </label>
                                </div>
                                <label className="mc-map-field">
                                    <span>注释</span>
                                    <input
                                        data-map-field="props.comment"
                                        value={stringValue(draft?.props.comment)}
                                        disabled={readOnly}
                                        onChange={(event) => setProp("comment", event.target.value)}
                                    />
                                </label>
                            </>
                        ) : null}

                        {node.type === "column" ? (
                            <>
                                <div className="mc-map-inspector__subsection-title">字段属性</div>
                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>字段名</span>
                                        <input
                                            data-map-field="props.name"
                                            value={stringValue(draft?.props.name)}
                                            disabled={readOnly}
                                            aria-invalid={Boolean(fieldError(issues, "props.name"))}
                                            onChange={(event) => setProp("name", event.target.value)}
                                        />
                                        <FieldError message={fieldError(issues, "props.name")} />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>类型</span>
                                        <input
                                            data-map-field="props.dataType"
                                            value={stringValue(draft?.props.dataType)}
                                            disabled={readOnly}
                                            placeholder="varchar"
                                            aria-invalid={Boolean(fieldError(issues, "props.dataType"))}
                                            onChange={(event) => setProp("dataType", event.target.value)}
                                        />
                                        <FieldError message={fieldError(issues, "props.dataType")} />
                                    </label>
                                </div>
                                <div className="mc-map-field-row">
                                    <label className="mc-map-field">
                                        <span>长度</span>
                                        <input
                                            data-map-field="props.length"
                                            value={stringValue(draft?.props.length)}
                                            disabled={readOnly}
                                            inputMode="numeric"
                                            onChange={(event) => setProp("length", event.target.value)}
                                        />
                                    </label>
                                    <label className="mc-map-field">
                                        <span>默认值</span>
                                        <input
                                            data-map-field="props.defaultValue"
                                            value={stringValue(draft?.props.defaultValue)}
                                            disabled={readOnly}
                                            onChange={(event) => setProp("defaultValue", event.target.value)}
                                        />
                                    </label>
                                </div>
                                <label className="mc-map-check">
                                    <input
                                        type="checkbox"
                                        data-map-field="props.nullable"
                                        checked={booleanValue(draft?.props.nullable)}
                                        disabled={readOnly}
                                        onChange={(event) => setProp("nullable", event.target.checked)}
                                    />
                                    允许为空
                                </label>
                                <label className="mc-map-field">
                                    <span>注释</span>
                                    <input
                                        data-map-field="props.comment"
                                        value={stringValue(draft?.props.comment)}
                                        disabled={readOnly}
                                        onChange={(event) => setProp("comment", event.target.value)}
                                    />
                                </label>
                            </>
                        ) : null}

                        {node.type === "index" ? (
                            <>
                                <div className="mc-map-inspector__subsection-title">索引属性</div>
                                <label className="mc-map-field">
                                    <span>索引名</span>
                                    <input
                                        data-map-field="props.name"
                                        value={stringValue(draft?.props.name)}
                                        disabled={readOnly}
                                        aria-invalid={Boolean(fieldError(issues, "props.name"))}
                                        onChange={(event) => setProp("name", event.target.value)}
                                    />
                                    <FieldError message={fieldError(issues, "props.name")} />
                                </label>
                                <label className="mc-map-field">
                                    <span>字段（逗号分隔）</span>
                                    <input
                                        data-map-field="props.columns"
                                        value={stringValue(draft?.props.columns)}
                                        disabled={readOnly}
                                        placeholder="order_id, created_at"
                                        aria-invalid={Boolean(fieldError(issues, "props.columns"))}
                                        onChange={(event) => setProp("columns", event.target.value)}
                                    />
                                    <FieldError message={fieldError(issues, "props.columns")} />
                                </label>
                                <label className="mc-map-check">
                                    <input
                                        type="checkbox"
                                        data-map-field="props.unique"
                                        checked={booleanValue(draft?.props.unique)}
                                        disabled={readOnly}
                                        onChange={(event) => setProp("unique", event.target.checked)}
                                    />
                                    唯一索引
                                </label>
                            </>
                        ) : null}

                        {!["ui", "database", "table", "column", "index"].includes(node.type) ? (
                            <div className="mc-map-inspector__subsection">
                                <div className="mc-map-inspector__subsection-title">通用属性</div>
                                <p className="mc-map-inspector__muted">
                                    {node.type === "project"
                                        ? "项目根节点没有类型专属属性。"
                                        : node.type === "functionGroup"
                                          ? "功能菜单没有额外属性；引用模块与界面见「基本」页签。"
                                          : isMapRefType(node.type)
                                            ? "引用节点只保存目标实例 id，名称由目标实例同步。"
                                            : "该类型在 v1 中只读展示原始属性。"}
                                </p>
                                <pre className="mc-map-inspector__json">{JSON.stringify(node.props, null, 2)}</pre>
                            </div>
                        ) : null}

                        {!isMapRefType(node.type) && childRefs.length > 0 ? (
                            <div className="mc-map-inspector__subsection">
                                <div className="mc-map-inspector__subsection-title">引用成员</div>
                                <ul className="mc-map-inspector__node-list">
                                    {childRefs.map(({ ref, target }) => (
                                        <li key={ref.id}>
                                            <button
                                                type="button"
                                                className="mc-link-button"
                                                disabled={!target}
                                                onClick={() => {
                                                    if (target) {
                                                        mapUiActions.openLeafView(target.id);
                                                    }
                                                }}
                                            >
                                                <ArrowUpRight size={12} aria-hidden="true" />
                                                {target?.name ?? "目标实例缺失"}
                                                <span className="mc-map-inspector__route">
                                                    {mapNodeTypeLabel(ref.type)}
                                                    {target?.type === "ui"
                                                        ? ` · ${stringValue(target.props.route) || "未设置路由"}`
                                                        : target?.meta.code
                                                          ? ` · ${target.meta.code}`
                                                          : ""}
                                                </span>
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {tab === "links" ? (
                    <div className="mc-map-inspector__panel" role="tabpanel" aria-label="关联">
                        <div className="mc-map-inspector__subsection-head">
                            <span>
                                <Link2 size={13} aria-hidden="true" />
                                链接
                            </span>
                            {canCreateLink ? (
                                <button
                                    type="button"
                                    className="mc-link-button"
                                    data-testid="map-inspector-add-link"
                                    onClick={() => mapUiActions.openNodeDialog({ kind: "link", nodeId: node.id })}
                                >
                                    <Plus size={12} aria-hidden="true" />
                                    添加链接
                                </button>
                            ) : null}
                        </div>
                        {links.length === 0 ? (
                            <p className="mc-inspector__empty">
                                <Link2 size={15} aria-hidden="true" />
                                暂无关联链接。
                            </p>
                        ) : (
                            <>
                                <LinkSection
                                    title="出链"
                                    icon={<ArrowUpRight size={13} aria-hidden="true" />}
                                    links={outgoing}
                                    direction="out"
                                    document={document}
                                    nodeId={node.id}
                                    onLocate={locateNode}
                                    onUnlink={readOnly ? undefined : unlinkLink}
                                    confirmUnlinkId={unlinkConfirmId}
                                    onRequestUnlink={setUnlinkConfirmId}
                                    onCancelUnlink={() => setUnlinkConfirmId(null)}
                                    onConfirmUnlink={unlinkLink}
                                />
                                <LinkSection
                                    title="入链"
                                    icon={<ArrowDownLeft size={13} aria-hidden="true" />}
                                    links={incoming}
                                    direction="in"
                                    document={document}
                                    nodeId={node.id}
                                    onLocate={locateNode}
                                    onUnlink={readOnly ? undefined : unlinkLink}
                                    confirmUnlinkId={unlinkConfirmId}
                                    onRequestUnlink={setUnlinkConfirmId}
                                    onCancelUnlink={() => setUnlinkConfirmId(null)}
                                    onConfirmUnlink={unlinkLink}
                                />
                            </>
                        )}
                    </div>
                ) : null}

                {tab === "history" ? (
                    <div className="mc-map-inspector__panel" role="tabpanel" aria-label="历史">
                        <div className="mc-map-inspector__history-head">
                            <span>
                                <History size={13} aria-hidden="true" />
                                节点历史
                            </span>
                            <button
                                type="button"
                                className="mc-link-button"
                                onClick={() => setHistoryNonce((current) => current + 1)}
                                disabled={history.phase === "loading"}
                            >
                                <RefreshCw size={12} aria-hidden="true" />
                                刷新
                            </button>
                        </div>
                        {history.phase === "loading" ? (
                            <p className="mc-map-inspector__muted">
                                <LoaderCircle size={14} aria-hidden="true" />
                                正在读取快照…
                            </p>
                        ) : null}
                        {history.phase === "error" ? (
                            <p className="mc-map-inspector__hint is-danger" role="alert">
                                <AlertTriangle size={13} aria-hidden="true" />
                                {history.error ?? "历史加载失败"}
                            </p>
                        ) : null}
                        {history.phase === "ready" && history.entries.length === 0 ? (
                            <p className="mc-inspector__empty">
                                <History size={15} aria-hidden="true" />
                                保留期内没有与当前节点相关的变更。
                            </p>
                        ) : null}
                        {history.entries.length > 0 ? (
                            <ol className="mc-map-inspector__history" data-testid="map-node-history">
                                {history.entries.map((entry) => (
                                    <li key={entry.revision} data-testid={`map-node-history-${entry.revision}`}>
                                        <div className="mc-map-inspector__history-title">
                                            <span className="mc-map-inspector__rev">rev {entry.revision}</span>
                                            <span>{entry.label}</span>
                                        </div>
                                        <div className="mc-map-inspector__history-meta">
                                            {ACTOR_LABELS[entry.actor] ?? entry.actor} · {formatTime(entry.createdAt)}
                                        </div>
                                        <ul className="mc-map-inspector__changes">
                                            {entry.changes.map((change, index) => (
                                                <li key={`${change.kind}-${index}`}>
                                                    <span className={`mc-map-inspector__change is-${change.kind}`}>
                                                        {HISTORY_KIND_LABELS[change.kind]}
                                                    </span>
                                                    {change.summary}
                                                </li>
                                            ))}
                                        </ul>
                                    </li>
                                ))}
                            </ol>
                        ) : null}
                    </div>
                ) : null}

                {structurePlaceholder ? null : (
                    <footer className="mc-map-inspector__actions">
                        <span className="mc-map-inspector__dirty">
                            {hasChanges ? (
                                <>
                                    <Tag size={12} aria-hidden="true" />
                                    未保存
                                </>
                            ) : (
                                <>
                                    <CheckCircle2 size={12} aria-hidden="true" />
                                    已同步
                                </>
                            )}
                        </span>
                        <button
                            type="submit"
                            className="mc-button mc-button--primary"
                            disabled={!canSave}
                            data-testid="map-inspector-save"
                            title={locked ? "固定分支不可编辑" : undefined}
                        >
                            {saving ? (
                                <>
                                    <LoaderCircle size={13} aria-hidden="true" />
                                    保存中…
                                </>
                            ) : (
                                <>
                                    <Save size={13} aria-hidden="true" />
                                    保存
                                </>
                            )}
                        </button>
                        {saveError ? (
                            <span className="mc-map-inspector__save-error" role="alert">
                                {saveError}
                            </span>
                        ) : null}
                    </footer>
                )}
            </form>

            {stats ? (
                <footer className="mc-map-inspector__stats" data-testid="map-inspector-stats">
                    <div>
                        {stats.totalNodes} 节点 · {stats.totalLinks} 链接 · {stats.errorCount} 错误 ·{" "}
                        {stats.warningCount} 警告
                    </div>
                    <div>
                        模块引用 {stats.moduleRefsWithUi}/{stats.moduleRefs} · 入口覆盖 {stats.uiWithEntry}/
                        {stats.uiInstances} · 入口引用 {stats.entryRefs} · 孤立 {stats.isolatedIds.length}
                    </div>
                </footer>
            ) : null}
        </div>
    );
}

function LinkSection({
    title,
    icon,
    links,
    direction,
    document,
    nodeId,
    onLocate,
    onUnlink,
    confirmUnlinkId,
    onRequestUnlink,
    onCancelUnlink,
    onConfirmUnlink,
}: {
    title: string;
    icon: ReactNode;
    links: MapLink[];
    direction: "in" | "out";
    document: MapDocument;
    nodeId: string;
    onLocate: (id: string) => void;
    onUnlink?: (link: MapLink) => void;
    confirmUnlinkId?: string | null;
    onRequestUnlink?: (linkId: string) => void;
    onCancelUnlink?: () => void;
    onConfirmUnlink?: (link: MapLink) => void;
}): ReactNode {
    if (links.length === 0) {
        return null;
    }
    return (
        <div className="mc-map-inspector__subsection">
            <div className="mc-map-inspector__subsection-head">
                <span>
                    {icon}
                    {title}
                </span>
                <span className="mc-map-inspector__muted">{links.length}</span>
            </div>
            {groupLinksByType(links).map((group) => (
                <div key={group.type} className="mc-map-inspector__link-group">
                    <div className="mc-map-inspector__link-type">{MAP_LINK_TYPE_LABELS[group.type]}</div>
                    <ul className="mc-map-inspector__node-list">
                        {group.links.map((link) => {
                            const otherId = direction === "out" ? link.to : link.from;
                            const other = document.nodes[otherId];
                            const trigger = stringValue(link.props.trigger);
                            return (
                                <li key={link.id} className="mc-map-inspector__link-row">
                                    <button
                                        type="button"
                                        className="mc-link-button"
                                        onClick={() => onLocate(otherId)}
                                        data-testid={`map-inspector-link-${link.id}`}
                                    >
                                        <span className="mc-map-inspector__direction" aria-hidden="true">
                                            {direction === "out" ? "→" : "←"}
                                        </span>
                                        {other?.name ?? otherId}
                                        {trigger ? (
                                            <span className="mc-map-inspector__route">trigger={trigger}</span>
                                        ) : null}
                                    </button>
                                    {onUnlink ? (
                                        confirmUnlinkId === link.id ? (
                                            <span className="mc-map-inspector__confirm-actions">
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    onClick={onCancelUnlink}
                                                >
                                                    取消
                                                </button>
                                                <button
                                                    type="button"
                                                    className="mc-link-button is-danger"
                                                    data-testid={`map-inspector-unlink-confirm-${link.id}`}
                                                    onClick={() => onConfirmUnlink?.(link)}
                                                >
                                                    确认删除
                                                </button>
                                            </span>
                                        ) : (
                                            <button
                                                type="button"
                                                className="mc-link-button is-danger"
                                                aria-label={`删除${MAP_LINK_TYPE_LABELS[link.type]}链接`}
                                                data-testid={`map-inspector-unlink-${link.id}`}
                                                onClick={() => onRequestUnlink?.(link.id)}
                                            >
                                                <Trash2 size={12} aria-hidden="true" />
                                            </button>
                                        )
                                    ) : null}
                                </li>
                            );
                        })}
                    </ul>
                </div>
            ))}
            {links.some((link) => link.from === nodeId && link.to === nodeId) ? (
                <p className="mc-map-inspector__muted">包含自引用链接。</p>
            ) : null}
        </div>
    );
}
