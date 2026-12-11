import { useSyncExternalStore } from "react";
import type {
    MapDiff,
    MapDocument,
    MapLinkType,
    MapNode,
    MapNodeType,
    MapOp,
    MapValidationReport,
    MapWriteScope,
} from "../../../design/types";
import { type MapImportView, type MapPatchView, unwrapIpcResult } from "../../../shared/ipc";
import { sameWorkspacePath, toShellError } from "../shell/errors";
import { type MapViewId, isMapDetailRootType } from "./map-graph";

export type MapUiPhase = "idle" | "loading" | "layout" | "ready" | "error";

export interface MapUiNoticeUndo {
    /** 操作前的 revision；toast 的「撤销」通过恢复快照实现。 */
    revision: number;
    label: string;
}

export interface MapUiNotice {
    tone: "success" | "warning" | "danger" | "info";
    message: string;
    undo?: MapUiNoticeUndo;
}

export interface MapUiLocate {
    nodeId: string;
    nonce: number;
}

/** 补丁审阅期间叠加到画布上的只读预览与勾选状态。 */
export interface MapPatchPreviewState {
    workspacePath: string;
    diff: MapDiff;
    selectedNodeIds: string[];
    selectedLinkIds: string[];
    focusNodeId: string | null;
}

interface PendingMapNavigation {
    workspacePath: string;
    nodeId: string;
}

export interface MapNodeMenu {
    nodeId: string;
    x: number;
    y: number;
}

export interface MapTableDesignerState {
    tableId: string;
}

export interface MapLeafViewState {
    nodeId: string;
}

/** 总图工作区内的详情页签；id 由节点 id 稳定生成，同一节点不重复开页签。 */
export interface MapDetailTab {
    id: string;
    nodeId: string;
    type: Extract<MapNodeType, "functionModule" | "ui" | "table">;
}

export function mapDetailTabId(nodeId: string): string {
    return `detail:${nodeId}`;
}

/** 子树剪贴板：一次只存一个子树，按工作区隔离。 */
export type MapClipboardMode = "copy" | "cut";

export interface MapClipboardState {
    workspacePath: string;
    mode: MapClipboardMode;
    nodeId: string;
    name: string;
}

export type MapNodeDialog =
    | { kind: "add"; parentId: string; presetType?: MapNodeType }
    | { kind: "delete"; nodeId: string }
    | { kind: "link"; nodeId: string; presetType?: MapLinkType };

export interface MapUiRenameRequest {
    nodeId: string;
    nonce: number;
}

/** 请求画布节点进入内联编辑；由 MapCanvas 消费后清空。 */
export interface MapUiInlineEditRequest {
    nodeId: string;
    nonce: number;
}

export interface MapUiState {
    workspacePath: string | null;
    document: MapDocument | null;
    validation: MapValidationReport | null;
    /** 工作区只读或宿主传入只读提示。 */
    readOnly: boolean;
    phase: MapUiPhase;
    view: MapViewId;
    selectedId: string | null;
    error: { code: string; message: string } | null;
    notice: MapUiNotice | null;
    locate: MapUiLocate | null;
    reloadToken: number;
    applying: boolean;
    nodeMenu: MapNodeMenu | null;
    nodeDialog: MapNodeDialog | null;
    rename: MapUiRenameRequest | null;
    inlineEdit: MapUiInlineEditRequest | null;
    tableDesigner: MapTableDesignerState | null;
    leafView: MapLeafViewState | null;
    /** 双击模块/界面/表打开的详情页签；空数组时只显示总图。 */
    detailTabs: MapDetailTab[];
    /** 当前激活的详情页签；null 表示总图。 */
    activeDetailTabId: string | null;
    clipboard: MapClipboardState | null;
    erOpen: boolean;
    exportOpen: boolean;
    reviewOpen: boolean;
    /** AI 补丁审阅期间的总图预览；应用/拒绝后清空。 */
    patchPreview: MapPatchPreviewState | null;
}

const initialState: MapUiState = {
    workspacePath: null,
    document: null,
    validation: null,
    readOnly: false,
    phase: "idle",
    view: "overview",
    selectedId: null,
    error: null,
    notice: null,
    locate: null,
    reloadToken: 0,
    applying: false,
    nodeMenu: null,
    nodeDialog: null,
    rename: null,
    inlineEdit: null,
    tableDesigner: null,
    leafView: null,
    detailTabs: [],
    activeDetailTabId: null,
    clipboard: null,
    erOpen: false,
    exportOpen: false,
    reviewOpen: false,
    patchPreview: null,
};

let state: MapUiState = initialState;
const listeners = new Set<() => void>();
let loadSequence = 0;
let locateNonce = 0;
let renameNonce = 0;
let inlineEditNonce = 0;
let pendingSelection: PendingMapNavigation | null = null;
let pendingLocate: PendingMapNavigation | null = null;
/** 目录页双击后，等总图画布挂载并加载完成再打开的详情根节点。 */
let pendingDetailTab: PendingMapNavigation | null = null;

function requestLocateInternal(nodeId: string): void {
    locateNonce += 1;
    emit({ selectedId: nodeId, locate: { nodeId, nonce: locateNonce } });
}

function emit(patch: Partial<MapUiState>): void {
    const next = { ...state, ...patch };
    let changed = false;
    for (const key of Object.keys(patch) as Array<keyof MapUiState>) {
        if (state[key] !== next[key]) {
            changed = true;
            break;
        }
    }
    if (!changed) {
        return;
    }
    state = next;
    for (const listener of listeners) {
        listener();
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function snapshot(): MapUiState {
    return state;
}

export function getMapUiState(): MapUiState {
    return state;
}

export function useMapUi(): MapUiState {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * 当前画布允许写入的图。详情页签优先（模块=功能、界面=入口、表=库表），
 * 否则按视图；总览没有可写图，返回 null 表示只读。
 */
export function mapUiWriteScope(current: MapUiState): MapWriteScope | null {
    const activeDetailTab = current.detailTabs.find((tab) => tab.id === current.activeDetailTabId);
    if (activeDetailTab) {
        if (activeDetailTab.type === "functionModule") {
            return "function";
        }
        if (activeDetailTab.type === "ui") {
            return "entry";
        }
        return "table";
    }
    if (current.view === "function") {
        return "function";
    }
    if (current.view === "entry") {
        return "entry";
    }
    if (current.view === "table") {
        return "table";
    }
    return null;
}

function pruneDetailTabs(
    document: MapDocument,
    tabs: readonly MapDetailTab[],
    activeId: string | null,
): Pick<MapUiState, "detailTabs" | "activeDetailTabId"> {
    const detailTabs = tabs.filter((tab) => {
        const node: MapNode | undefined = document.nodes[tab.nodeId];
        return Boolean(node && node.type === tab.type && isMapDetailRootType(node.type));
    });
    const activeDetailTabId = detailTabs.some((tab) => tab.id === activeId) ? activeId : null;
    return { detailTabs, activeDetailTabId };
}

function readyState(
    path: string,
    view: { document: MapDocument; validation: MapValidationReport; readOnly: boolean },
    readOnlyHint: boolean,
): Partial<MapUiState> {
    const document = view.document;
    return {
        workspacePath: path,
        document,
        validation: view.validation,
        readOnly: view.readOnly || readOnlyHint,
        phase: "layout",
        error: null,
        selectedId: state.selectedId && document.nodes[state.selectedId] ? state.selectedId : null,
        nodeMenu: null,
        nodeDialog: null,
        tableDesigner: null,
        leafView: null,
        ...pruneDetailTabs(document, state.detailTabs, state.activeDetailTabId),
        erOpen: false,
        exportOpen: false,
        reviewOpen: false,
    };
}

function requireMapApi() {
    const api = window.mindcode?.map;
    if (!api) {
        throw new Error("preload 未提供总图接口");
    }
    return api;
}

function patchUiState(
    result: MapPatchView,
    notice: MapUiNotice,
    selection: string | null | undefined,
): Partial<MapUiState> {
    const requested = selection === undefined ? state.selectedId : selection;
    return {
        document: result.document,
        validation: {
            ok: result.errors.length === 0,
            strict: state.validation?.strict ?? false,
            errors: result.errors,
            warnings: result.warnings,
            counts: {
                ...(state.validation?.counts ?? { nodes: 0, links: 0, byType: {}, errors: 0, warnings: 0 }),
                nodes: Object.keys(result.document.nodes).length,
                links: Object.keys(result.document.links).length,
                errors: result.errors.length,
                warnings: result.warnings.length,
            },
        },
        selectedId: requested && result.document.nodes[requested] ? requested : null,
        phase: "layout",
        notice,
        nodeMenu: null,
        nodeDialog: null,
        leafView: null,
        ...pruneDetailTabs(result.document, state.detailTabs, state.activeDetailTabId),
    };
}

export interface MapApplyUiOptions {
    /** 成功提示；会自动追加 ` · rev N`。 */
    notice?: string;
    /** 为本次写入生成 toast「撤销」（恢复操作前 revision）。 */
    undo?: boolean;
    /** 写入后选中节点；传 null 清空选中。 */
    selectId?: string | null;
}

function openDetailTabInternal(nodeId: string): void {
    const node = state.document?.nodes[nodeId];
    if (!node || !isMapDetailRootType(node.type)) {
        return;
    }
    const id = mapDetailTabId(nodeId);
    const exists = state.detailTabs.some((tab) => tab.id === id);
    emit({
        detailTabs: exists ? state.detailTabs : [...state.detailTabs, { id, nodeId: node.id, type: node.type }],
        activeDetailTabId: id,
        leafView: null,
        tableDesigner: null,
        erOpen: false,
        exportOpen: false,
        reviewOpen: false,
        selectedId: node.id,
        nodeMenu: null,
        nodeDialog: null,
    });
}

function openLeafPreviewInternal(nodeId: string, allowDetailRoots = false): void {
    const node = state.document?.nodes[nodeId];
    if (
        !node ||
        !(
            node.type === "functionPoint" ||
            node.type === "uiEvents" ||
            node.type === "uiMethod" ||
            (allowDetailRoots && (node.type === "functionModule" || node.type === "ui"))
        )
    ) {
        return;
    }
    emit({
        leafView: { nodeId },
        tableDesigner: null,
        erOpen: false,
        exportOpen: false,
        reviewOpen: false,
        selectedId: nodeId,
        nodeMenu: null,
        nodeDialog: null,
    });
}

export const mapUiActions = {
    openWorkspace(path: string, readOnlyHint = false): void {
        if (!sameWorkspacePath(state.workspacePath, path) || state.document === null) {
            loadSequence += 1;
            const preview =
                state.patchPreview && sameWorkspacePath(state.patchPreview.workspacePath, path)
                    ? state.patchPreview
                    : null;
            state = {
                ...initialState,
                workspacePath: path,
                readOnly: readOnlyHint,
                phase: "loading",
                ...(preview ? { patchPreview: preview } : {}),
            };
            for (const listener of listeners) {
                listener();
            }
        } else {
            emit({ readOnly: readOnlyHint || state.readOnly });
        }
    },

    async load(path: string, readOnlyHint = false): Promise<void> {
        const sequence = ++loadSequence;
        emit({
            workspacePath: path,
            phase: state.document ? state.phase : "loading",
            error: null,
            readOnly: state.document ? state.readOnly : readOnlyHint,
        });
        try {
            const view = unwrapIpcResult(await requireMapApi().load({ workspacePath: path }));
            if (sequence !== loadSequence || !sameWorkspacePath(state.workspacePath, path)) {
                return;
            }
            emit({ ...readyState(path, view, readOnlyHint), readOnly: view.readOnly || readOnlyHint });
        } catch (caught) {
            if (sequence !== loadSequence || !sameWorkspacePath(state.workspacePath, path)) {
                return;
            }
            const error = toShellError(caught);
            emit({
                phase: "error",
                error: { code: error.code, message: error.message },
                ...(state.document
                    ? { notice: { tone: "danger" as const, message: `${error.code}: ${error.message}` } }
                    : {}),
            });
        }
    },

    reload(): void {
        emit({ reloadToken: state.reloadToken + 1 });
    },

    setPhase(phase: MapUiPhase): void {
        emit({ phase });
    },

    setError(error: { code: string; message: string } | null): void {
        emit({ error, phase: error ? "error" : state.phase });
    },

    setReadOnlyHint(hint: boolean): void {
        if (hint && !state.readOnly) {
            emit({ readOnly: true });
        }
    },

    setView(view: MapViewId): void {
        emit({ view });
    },

    select(nodeId: string | null): void {
        emit({ selectedId: nodeId });
    },

    requestLocate(nodeId: string): void {
        requestLocateInternal(nodeId);
    },

    /**
     * 从对话或补丁审阅请求在总图中定位。画布未挂载时保存意图，
     * 等 MapCanvas 完成加载后再消费，避免切换标签时丢失。
     */
    requestMapNavigation(nodeId: string, workspacePath: string): void {
        if (state.document && sameWorkspacePath(state.workspacePath, workspacePath)) {
            pendingLocate = null;
            requestLocateInternal(nodeId);
            return;
        }
        pendingLocate = { nodeId, workspacePath };
    },

    /** AI 读取/修改节点时在画布中选中；画布未挂载时留到下次进入。 */
    focusFromTool(nodeId: string, workspacePath: string): void {
        if (state.document && sameWorkspacePath(state.workspacePath, workspacePath) && state.document.nodes[nodeId]) {
            pendingSelection = null;
            emit({ selectedId: nodeId });
            return;
        }
        pendingSelection = { nodeId, workspacePath };
    },

    /**
     * 目录页双击功能模块/用户界面：总图画布未挂载时先记下意图，
     * 等 MapCanvas 加载完成后打开详情根图；画布已挂载则立即打开。
     */
    requestDetailTab(nodeId: string, workspacePath: string): void {
        if (state.document && sameWorkspacePath(state.workspacePath, workspacePath) && state.document.nodes[nodeId]) {
            pendingDetailTab = null;
            openDetailTabInternal(nodeId);
            return;
        }
        pendingDetailTab = { nodeId, workspacePath };
    },

    consumePendingDetailTab(workspacePath: string): string | null {
        if (!pendingDetailTab || !sameWorkspacePath(pendingDetailTab.workspacePath, workspacePath)) {
            return null;
        }
        const nodeId = pendingDetailTab.nodeId;
        pendingDetailTab = null;
        return nodeId;
    },

    consumePendingSelection(workspacePath: string): string | null {
        if (!pendingSelection || !sameWorkspacePath(pendingSelection.workspacePath, workspacePath)) {
            return null;
        }
        const nodeId = pendingSelection.nodeId;
        pendingSelection = null;
        return nodeId;
    },

    consumePendingNavigation(workspacePath: string): string | null {
        if (!pendingLocate || !sameWorkspacePath(pendingLocate.workspacePath, workspacePath)) {
            return null;
        }
        const nodeId = pendingLocate.nodeId;
        pendingLocate = null;
        return nodeId;
    },

    hasPendingNavigation(workspacePath: string): boolean {
        return Boolean(pendingLocate && sameWorkspacePath(pendingLocate.workspacePath, workspacePath));
    },

    setPatchPreview(preview: MapPatchPreviewState | null): void {
        emit({ patchPreview: preview });
    },

    clearPatchPreview(): void {
        if (state.patchPreview) {
            emit({ patchPreview: null });
        }
    },

    clearLocate(): void {
        if (state.locate) {
            emit({ locate: null });
        }
    },

    setNotice(notice: MapUiNotice | null): void {
        emit({ notice });
    },

    clearNotice(): void {
        emit({ notice: null });
    },

    openNodeMenu(nodeId: string, x: number, y: number): void {
        emit({ nodeMenu: { nodeId, x, y } });
    },

    closeNodeMenu(): void {
        if (state.nodeMenu) {
            emit({ nodeMenu: null });
        }
    },

    openNodeDialog(dialog: MapNodeDialog): void {
        emit({ nodeDialog: dialog, nodeMenu: null });
    },

    closeNodeDialog(): void {
        if (state.nodeDialog) {
            emit({ nodeDialog: null });
        }
    },

    openTableDesigner(tableId: string): void {
        const table = state.document?.nodes[tableId];
        if (!table || table.type !== "table") {
            return;
        }
        emit({
            tableDesigner: { tableId },
            leafView: null,
            erOpen: false,
            exportOpen: false,
            reviewOpen: false,
            selectedId: tableId,
            nodeMenu: null,
            nodeDialog: null,
        });
    },

    closeTableDesigner(): void {
        if (state.tableDesigner) {
            emit({ tableDesigner: null });
        }
    },

    /**
     * 双击功能模块/用户界面/数据表：打开（或聚焦）详情页签。
     * 功能点、界面事件与界面方法仍使用覆盖式详情面板。
     */
    openDetailTab(nodeId: string): void {
        openDetailTabInternal(nodeId);
    },

    activateDetailTab(tabId: string | null): void {
        if (tabId === null) {
            emit({
                activeDetailTabId: null,
                selectedId: null,
                leafView: null,
                tableDesigner: null,
                erOpen: false,
                exportOpen: false,
                reviewOpen: false,
                nodeMenu: null,
                nodeDialog: null,
            });
            return;
        }
        const tab = state.detailTabs.find((item) => item.id === tabId);
        const node = tab ? state.document?.nodes[tab.nodeId] : undefined;
        if (!tab || !node) {
            return;
        }
        emit({
            activeDetailTabId: tab.id,
            selectedId: node.id,
            leafView: null,
            tableDesigner: null,
            erOpen: false,
            exportOpen: false,
            reviewOpen: false,
            nodeMenu: null,
            nodeDialog: null,
        });
    },

    closeDetailTab(tabId: string): void {
        const index = state.detailTabs.findIndex((tab) => tab.id === tabId);
        if (index < 0) {
            return;
        }
        const wasActive = state.activeDetailTabId === tabId;
        const detailTabs = state.detailTabs.filter((tab) => tab.id !== tabId);
        const next = wasActive ? (detailTabs[Math.min(index, detailTabs.length - 1)] ?? null) : null;
        const activeDetailTabId = wasActive ? (next?.id ?? null) : state.activeDetailTabId;
        emit({
            detailTabs,
            activeDetailTabId,
            ...(wasActive
                ? {
                      selectedId: next?.nodeId ?? null,
                      leafView: null,
                      tableDesigner: null,
                      nodeMenu: null,
                      nodeDialog: null,
                  }
                : {}),
        });
    },

    /** 详情页签工具栏的旧版摘要面板入口。 */
    openLeafSummary(nodeId: string): void {
        openLeafPreviewInternal(nodeId, true);
    },

    openLeafView(nodeId: string): void {
        const node = state.document?.nodes[nodeId];
        if (!node) {
            return;
        }
        if (isMapDetailRootType(node.type)) {
            openDetailTabInternal(node.id);
            return;
        }
        openLeafPreviewInternal(node.id);
    },

    closeLeafView(): void {
        if (state.leafView) {
            emit({ leafView: null });
        }
    },

    setClipboard(nodeId: string, mode: MapClipboardMode): void {
        const node = state.document?.nodes[nodeId];
        const workspacePath = state.workspacePath;
        if (!node || node.fixed || !workspacePath) {
            return;
        }
        emit({
            clipboard: { workspacePath, mode, nodeId, name: node.name },
            nodeMenu: null,
        });
    },

    clearClipboard(): void {
        if (state.clipboard) {
            emit({ clipboard: null });
        }
    },

    openErView(): void {
        emit({
            erOpen: true,
            tableDesigner: null,
            leafView: null,
            exportOpen: false,
            reviewOpen: false,
            nodeMenu: null,
            nodeDialog: null,
        });
    },

    closeErView(): void {
        if (state.erOpen) {
            emit({ erOpen: false });
        }
    },

    openExportCenter(): void {
        emit({
            exportOpen: true,
            tableDesigner: null,
            leafView: null,
            erOpen: false,
            reviewOpen: false,
            nodeMenu: null,
            nodeDialog: null,
        });
    },

    closeExportCenter(): void {
        if (state.exportOpen) {
            emit({ exportOpen: false });
        }
    },

    openReviewCenter(): void {
        if (!state.document) {
            return;
        }
        emit({
            reviewOpen: true,
            tableDesigner: null,
            leafView: null,
            erOpen: false,
            exportOpen: false,
            nodeMenu: null,
            nodeDialog: null,
        });
    },

    closeReviewCenter(): void {
        if (state.reviewOpen) {
            emit({ reviewOpen: false });
        }
    },

    requestRename(nodeId: string): void {
        renameNonce += 1;
        emit({
            selectedId: nodeId,
            rename: { nodeId, nonce: renameNonce },
            nodeMenu: null,
        });
    },

    clearRename(): void {
        if (state.rename) {
            emit({ rename: null });
        }
    },

    requestInlineEdit(nodeId: string): void {
        inlineEditNonce += 1;
        emit({ inlineEdit: { nodeId, nonce: inlineEditNonce } });
    },

    clearInlineEdit(): void {
        if (state.inlineEdit) {
            emit({ inlineEdit: null });
        }
    },

    async applyOps(
        workspacePath: string,
        ops: MapOp[],
        message?: string,
        options: MapApplyUiOptions = {},
    ): Promise<MapPatchView> {
        if (state.readOnly) {
            throw new Error("当前工作区只读，不能修改总图");
        }
        if (!state.document) {
            throw new Error("总图尚未加载");
        }
        const scope = mapUiWriteScope(state);
        if (!scope) {
            throw new Error("总览只读，请在功能、入口或库表图中编辑");
        }
        if (ops.length === 0) {
            throw new Error("没有需要保存的修改");
        }
        const beforeRevision = state.document.revision;
        emit({ applying: true });
        try {
            const result = unwrapIpcResult(
                await requireMapApi().applyPatch({
                    workspacePath,
                    ops,
                    scope,
                    ...(message ? { message } : {}),
                    expectedRevision: beforeRevision,
                }),
            );
            const baseMessage = options.notice ?? "已保存";
            const notice: MapUiNotice = {
                tone: "success",
                message: `${baseMessage} · rev ${result.revision}`,
                ...(options.undo
                    ? { undo: { revision: beforeRevision, label: options.notice ?? message ?? "本次修改" } }
                    : {}),
            };
            emit(patchUiState(result, notice, options.selectId));
            return result;
        } catch (caught) {
            const error = toShellError(caught);
            emit({
                notice: { tone: "danger", message: `${error.code}: ${error.message}` },
                ...(error.code === "E_MAP_CONFLICT" ? { reloadToken: state.reloadToken + 1 } : {}),
            });
            throw caught;
        } finally {
            emit({ applying: false });
        }
    },

    /** 恢复操作前快照；恢复本身生成新的单调 revision。 */
    async undoNotice(): Promise<void> {
        const undo = state.notice?.undo;
        const workspacePath = state.workspacePath;
        if (!undo || !workspacePath) {
            return;
        }
        if (state.readOnly) {
            throw new Error("当前工作区只读，不能撤销总图修改");
        }
        emit({ applying: true });
        try {
            const result = unwrapIpcResult(await requireMapApi().restore({ workspacePath, revision: undo.revision }));
            emit(
                patchUiState(
                    result,
                    { tone: "success", message: `已撤销「${undo.label}」 · rev ${result.revision}` },
                    state.selectedId,
                ),
            );
        } catch (caught) {
            const error = toShellError(caught);
            emit({ notice: { tone: "danger", message: `${error.code}: ${error.message}` } });
            throw caught;
        } finally {
            emit({ applying: false });
        }
    },

    /** 导入用户选择的 JSON，覆盖当前总图并生成新 revision。 */
    async importJson(workspacePath: string, filePath: string): Promise<MapImportView> {
        if (state.readOnly) {
            throw new Error("当前工作区只读，不能导入总图");
        }
        if (!state.document) {
            throw new Error("总图尚未加载");
        }
        emit({ applying: true });
        try {
            const result = unwrapIpcResult(
                await requireMapApi().importJson({
                    workspacePath,
                    filePath,
                    expectedRevision: state.document.revision,
                }),
            );
            emit({
                ...patchUiState(result, { tone: "success", message: `已导入总图 · rev ${result.revision}` }, null),
                exportOpen: false,
            });
            return result;
        } catch (caught) {
            const error = toShellError(caught);
            emit({
                notice: { tone: "danger", message: `${error.code}: ${error.message}` },
                ...(error.code === "E_MAP_CONFLICT" ? { reloadToken: state.reloadToken + 1 } : {}),
            });
            throw caught;
        } finally {
            emit({ applying: false });
        }
    },

    async validate(workspacePath: string): Promise<MapValidationReport> {
        const report = unwrapIpcResult(await requireMapApi().validate({ workspacePath }));
        emit({ validation: report });
        return report;
    },
};

/** 测试与工作区切换时清空模块级状态。 */
export function resetMapUi(options: { preserveTransient?: boolean } = {}): void {
    loadSequence += 1;
    const preview = options.preserveTransient ? state.patchPreview : null;
    state = { ...initialState, ...(preview ? { patchPreview: preview } : {}) };
    if (!options.preserveTransient) {
        pendingSelection = null;
        pendingLocate = null;
        pendingDetailTab = null;
    }
    for (const listener of listeners) {
        listener();
    }
}

export type { MapPatchView };
