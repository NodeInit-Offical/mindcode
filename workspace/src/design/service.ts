import { existsSync, readFileSync } from "node:fs";
import { extname, isAbsolute, join, normalize, relative, sep } from "node:path";
import { atomicWriteFile } from "../util/atomic-write";
import { createUlid } from "../util/ulid";
import { diffMapDocuments } from "./diff";
import { MapError } from "./errors";
import { exportMapDocument, mapExportFileName } from "./export";
import { functionPointFixedName, isFunctionPointTextType } from "./function-point";
import { resolveNodeArea } from "./graph-ownership";
import { type MapIndex, ancestorsOf, buildMapIndex, childrenOf, descendantsOf, isDescendantOf } from "./indexes";
import {
    isChildTypeAllowed,
    isFixedStructureNodeType,
    isFunctionPointManagedType,
    isInstanceRootType,
    isLinkEndpointAllowed,
    isMapRefType,
    mapRefTargetType,
    normalizeNodeName,
} from "./rules";
import { mapLinkIdSchema, mapNodeIdSchema, mapNodeMetaSchema, mapNodeNameSchema, mapNodeTypeSchema } from "./schema";
import { type MapCommitOptions, MapStore, type MapStoreOptions } from "./store";
import {
    MAP_FIXED_BRANCHES,
    MAP_INSTANCE_BRANCH_ID,
    type MapActor,
    type MapCommitSummary,
    type MapDocument,
    type MapExportScope,
    type MapLink,
    type MapNode,
    type MapNodeDetail,
    type MapNodeHistoryChange,
    type MapNodeHistoryEntry,
    type MapNodeUpdate,
    type MapOp,
    type MapPatchInput,
    type MapPatchPreview,
    type MapStoreSnapshot,
    type MapSummary,
    type MapSummaryNode,
    type MapTextExportFormat,
    type MapTreeNode,
    type MapValidationIssue,
    type MapValidationReport,
    type MapWriteScope,
    type NewMapLink,
    type NewMapNode,
    type PatchResult,
} from "./types";
import { isUiManagedType, isUiTextType, uiFixedName } from "./ui-structure";
import { type ValidateMapOptions, issuesForNode, validateMapDocument } from "./validate";

const MAX_PATCH_OPS = 200;

export interface MapServiceOptions extends MapStoreOptions {
    /** 测试可注入固定随机字节；默认使用 crypto.randomBytes(10)。 */
    random?: () => Uint8Array;
}

export interface MapApplyOptions {
    expectedRevision?: number;
    expectedHash?: string;
    message?: string;
    /** 单图写入范围；省略时表示系统批量写入（初始化/导入/生成）。 */
    scope?: MapWriteScope;
}

export interface MapServiceNodeResult {
    node: MapNode;
    result: PatchResult;
}

export interface MapServiceRemoveResult {
    removed: MapNode[];
    result: PatchResult;
}

export interface MapServiceLinkResult {
    link: MapLink;
    result: PatchResult;
}

export interface MapExportFileResult {
    path: string;
    format: MapTextExportFormat;
    bytes: number;
    fileName: string;
    content: string;
    before: string | null;
}

export interface MapPngExportFileResult {
    path: string;
    format: "png";
    bytes: number;
    fileName: string;
}

export interface MapExportFileOptions {
    outPath?: string;
    generatedAt?: string;
    /** 全量或固定分支范围；JSON 始终全量。 */
    scope?: MapExportScope;
    /** DDL 单表导出；其他格式不允许。 */
    tableId?: string;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_PNG_BYTES = 32 * 1024 * 1024;
const MAX_PNG_SIDE = 16_384;

function decodePngBase64(value: string): { data: Buffer; width: number; height: number } {
    const trimmed = value.trim();
    const payload = trimmed.startsWith("data:image/png;base64,")
        ? trimmed.slice("data:image/png;base64,".length)
        : trimmed;
    const compact = payload.replace(/\s+/g, "");
    if (!compact || !/^[A-Za-z0-9+/]+={0,2}$/.test(compact)) {
        throw new MapError("E_MAP_EXPORT", "PNG 数据不是合法的 Base64");
    }
    const data = Buffer.from(compact, "base64");
    if (data.length < 24 || !data.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new MapError("E_MAP_EXPORT", "PNG 数据缺少有效文件签名");
    }
    if (data.length > MAX_PNG_BYTES) {
        throw new MapError("E_MAP_EXPORT", `PNG 文件超过 ${Math.round(MAX_PNG_BYTES / 1024 / 1024)} MB 上限`);
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (width < 1 || height < 1 || width > MAX_PNG_SIDE || height > MAX_PNG_SIDE) {
        throw new MapError("E_MAP_EXPORT", `PNG 尺寸 ${width}×${height} 超出支持范围`);
    }
    return { data, width, height };
}

function clampIndex(value: number | undefined, length: number): number {
    if (value === undefined || !Number.isFinite(value)) {
        return length;
    }
    return Math.max(0, Math.min(length, Math.floor(value)));
}

function metaDefaults(): MapNode["meta"] {
    return { code: "", status: "draft", version: "", description: "", tags: [] };
}

function opIssue(
    nodeId: string | undefined,
    field: string,
    message: string,
    rule: "E-03" | "E-05" | "E-13" | "E-14" | "E-15" | "E-16" | "E-17" | "E-18" | "E-19" = "E-03",
) {
    return {
        rule,
        severity: "error" as const,
        message,
        path: nodeId ? `nodes.${nodeId}.${field}` : field,
        ...(nodeId ? { nodeId, field } : {}),
    };
}

function validationIssueKey(issue: MapValidationIssue): string {
    return `${issue.rule}|${issue.path}|${issue.message}`;
}

function scopeLabel(scope: MapWriteScope): string {
    if (scope === "function") {
        return "功能图";
    }
    if (scope === "entry") {
        return "入口图";
    }
    return "库表图";
}

const HISTORY_LINK_LABELS: Record<MapLink["type"], string> = {
    navigates: "跳转",
    reads: "读取",
    writes: "写入",
    crud: "增删改查",
    fk: "外键",
};

function historyValue(value: string): string {
    return value.trim() ? value : "未设置";
}

function sameHistoryValue(left: unknown, right: unknown): boolean {
    return JSON.stringify(left) === JSON.stringify(right);
}

function nodeLinks(document: MapDocument, nodeId: string): MapLink[] {
    return Object.values(document.links).filter((link) => link.from === nodeId || link.to === nodeId);
}

function stringPropOf(node: MapNode, key: string): string {
    const value = node.props[key];
    return typeof value === "string" ? value.trim() : "";
}

/** 节点通过 props.instanceId 引用实例（模块/界面/功能点引用）。 */
function referencedNodeIds(node: MapNode): string[] {
    if (!isMapRefType(node.type)) {
        return [];
    }
    const instanceId = stringPropOf(node, "instanceId");
    return instanceId ? [instanceId] : [];
}

function linkTargetName(document: MapDocument, id: string): string {
    return document.nodes[id]?.name ?? id;
}

const REF_TARGET_LABELS: Partial<Record<MapNode["type"], string>> = {
    functionModule: "功能模块",
    ui: "用户界面",
    functionPoint: "功能点",
};

/** 找到实例节点所属的实例根（模块或界面）；不属于实例库返回 null。 */
function instanceRootOf(document: MapDocument, nodeId: string): MapNode | null {
    const seen = new Set<string>();
    let current: MapNode | undefined = document.nodes[nodeId];
    while (current && !seen.has(current.id)) {
        if (current.id === MAP_INSTANCE_BRANCH_ID) {
            return null;
        }
        if (current.parentId === MAP_INSTANCE_BRANCH_ID) {
            return current;
        }
        seen.add(current.id);
        const parentId: string | null = current.parentId;
        current = parentId ? document.nodes[parentId] : undefined;
    }
    return null;
}

function describeLinkChange(
    document: MapDocument,
    link: MapLink,
    nodeId: string,
    action: "新增" | "移除",
): MapNodeHistoryChange {
    const label = HISTORY_LINK_LABELS[link.type];
    if (link.from === nodeId && link.to === nodeId) {
        return { kind: action === "新增" ? "linked" : "unlinked", summary: `${action}自引用${label}链接` };
    }
    if (link.from === nodeId) {
        return {
            kind: action === "新增" ? "linked" : "unlinked",
            summary: `${action}${label}链接 →「${linkTargetName(document, link.to)}」`,
        };
    }
    return {
        kind: action === "新增" ? "linked" : "unlinked",
        summary: `${action}${label}链接 ←「${linkTargetName(document, link.from)}」`,
    };
}

/** 比较两个 revision 中与指定节点相关的变化，供检查器历史页签展示。 */
function describeNodeHistory(before: MapDocument, after: MapDocument, nodeId: string): MapNodeHistoryChange[] {
    const changes: MapNodeHistoryChange[] = [];
    const oldNode = before.nodes[nodeId];
    const newNode = after.nodes[nodeId];

    if (!oldNode && newNode) {
        changes.push({ kind: "added", summary: `新增节点「${newNode.name}」` });
    } else if (oldNode && !newNode) {
        changes.push({ kind: "removed", summary: `删除节点「${oldNode.name}」` });
    } else if (oldNode && newNode) {
        if (oldNode.name !== newNode.name) {
            changes.push({ kind: "updated", summary: `名称「${oldNode.name}」→「${newNode.name}」` });
        }
        if (oldNode.meta.code !== newNode.meta.code) {
            changes.push({
                kind: "updated",
                summary: `编码「${historyValue(oldNode.meta.code)}」→「${historyValue(newNode.meta.code)}」`,
            });
        }
        if (oldNode.meta.status !== newNode.meta.status) {
            changes.push({
                kind: "updated",
                summary: `状态「${historyValue(oldNode.meta.status)}」→「${historyValue(newNode.meta.status)}」`,
            });
        }
        if (oldNode.meta.version !== newNode.meta.version) {
            changes.push({
                kind: "updated",
                summary: `版本「${historyValue(oldNode.meta.version)}」→「${historyValue(newNode.meta.version)}」`,
            });
        }
        if (oldNode.meta.description !== newNode.meta.description) {
            changes.push({ kind: "updated", summary: "更新说明" });
        }
        if (!sameHistoryValue(oldNode.meta.tags, newNode.meta.tags)) {
            changes.push({ kind: "updated", summary: "更新标签" });
        }
        if (oldNode.parentId !== newNode.parentId) {
            const oldParent = oldNode.parentId ? linkTargetName(before, oldNode.parentId) : "无";
            const newParent = newNode.parentId ? linkTargetName(after, newNode.parentId) : "无";
            changes.push({ kind: "moved", summary: `父级「${oldParent}」→「${newParent}」` });
        }
        if (oldNode.order !== newNode.order) {
            changes.push({ kind: "updated", summary: `排序 ${oldNode.order} → ${newNode.order}` });
        }
        const keys = new Set([...Object.keys(oldNode.props), ...Object.keys(newNode.props)]);
        const changedKeys = [...keys].filter((key) => !sameHistoryValue(oldNode.props[key], newNode.props[key]));
        if (changedKeys.length > 0) {
            const shown = changedKeys.slice(0, 5).join("、");
            const suffix = changedKeys.length > 5 ? ` 等 ${changedKeys.length} 项` : "";
            changes.push({ kind: "updated", summary: `更新属性 ${shown}${suffix}` });
        }
    }

    const oldLinks = new Map(nodeLinks(before, nodeId).map((link) => [link.id, link]));
    const newLinks = new Map(nodeLinks(after, nodeId).map((link) => [link.id, link]));
    for (const [id, link] of newLinks) {
        if (!oldLinks.has(id)) {
            changes.push(describeLinkChange(after, link, nodeId, "新增"));
        }
    }
    for (const [id, link] of oldLinks) {
        if (!newLinks.has(id)) {
            changes.push(describeLinkChange(before, link, nodeId, "移除"));
        }
    }

    return changes;
}

/**
 * 总图领域服务（03 §10.2）：
 * - 所有写操作在一个事务内完成，失败回滚内存且不落盘；
 * - 补丁前后由校验器检查，存在 error 时拒绝写入；
 * - revision、快照、锁由 MapStore 负责，服务只关心领域规则。
 */
export class MapService {
    readonly store: MapStore;
    private readonly now: () => Date;
    private readonly random?: () => Uint8Array;

    constructor(root: string, options: MapServiceOptions = {}) {
        this.now = options.now ?? (() => new Date());
        if (options.random) {
            this.random = options.random;
        }
        this.store = new MapStore(root, options);
    }

    get paths() {
        return this.store.paths;
    }

    load(): MapStoreSnapshot {
        return this.store.load();
    }

    getNode(id: string): MapNode | undefined {
        return this.store.load().document.nodes[id];
    }

    childrenOf(parentId: string): MapNode[] {
        return childrenOf(buildMapIndex(this.store.load().document), parentId);
    }

    validate(options: ValidateMapOptions = {}): MapValidationReport {
        return validateMapDocument(this.store.load().document, options);
    }

    apply(ops: MapOp[], actor: MapActor = "user", options: MapApplyOptions = {}): PatchResult {
        if (ops.length === 0) {
            throw new MapError("E_MAP_OP", "补丁至少包含一个操作");
        }
        if (ops.length > MAX_PATCH_OPS) {
            throw new MapError("E_MAP_OP", `单个补丁最多 ${MAX_PATCH_OPS} 个操作，请拆分后重试`);
        }
        const message = options.message?.trim() || `总图补丁（${ops.length} 个操作）`;
        return this.commitMutation(
            (document) => {
                this.runOps(document, ops, options.scope);
            },
            actor,
            message,
            options,
        );
    }

    /**
     * 补丁预览：在内存克隆上应用并校验，不落盘。
     * 返回 before/after/diff 与新增错误，供工具权限确认与画布 diff 预览。
     */
    preview(ops: MapOp[], scope?: MapWriteScope): MapPatchPreview {
        if (ops.length === 0) {
            throw new MapError("E_MAP_OP", "补丁至少包含一个操作");
        }
        if (ops.length > MAX_PATCH_OPS) {
            throw new MapError("E_MAP_OP", `单个补丁最多 ${MAX_PATCH_OPS} 个操作，请拆分后重试`);
        }
        const snapshot = this.store.load();
        const before = snapshot.document;
        const baseline = new Set(validateMapDocument(before).errors.map(validationIssueKey));
        const draft = structuredClone(before);
        const report = this.runOps(draft, ops, scope);
        const after: MapDocument = {
            ...draft,
            revision: before.revision + 1,
            updatedAt: this.nowIso(),
        };
        const introducedErrors = report.errors.filter((issue) => !baseline.has(validationIssueKey(issue)));
        return {
            before,
            after,
            diff: diffMapDocuments(before, after),
            errors: report.errors,
            introducedErrors,
            warnings: report.warnings,
            revision: after.revision,
            stamp: snapshot.stamp,
        };
    }

    applyPatch(input: MapPatchInput, actor: MapActor = "user", options: MapApplyOptions = {}): PatchResult {
        return this.apply(input.ops, actor, {
            ...options,
            ...(input.message ? { message: input.message } : {}),
            ...(input.scope ? { scope: input.scope } : {}),
        });
    }

    addNode(parentId: string, input: NewMapNode, actor: MapActor = "user"): MapServiceNodeResult {
        const result = this.apply(
            [
                {
                    op: "add",
                    parentId,
                    node: input,
                    ...(input.order !== undefined ? { index: input.order } : {}),
                },
            ],
            actor,
        );
        const node = result.diff.addedNodes[0];
        if (!node) {
            throw new MapError("E_MAP_OP", "新增节点失败：未产生节点");
        }
        return { node, result };
    }

    updateNode(id: string, set: MapNodeUpdate, actor: MapActor = "user"): MapServiceNodeResult {
        const result = this.apply([{ op: "update", id, set }], actor);
        const node = result.after.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_OP", `更新节点失败：${id} 不存在`);
        }
        return { node, result };
    }

    moveNode(id: string, parentId: string, index?: number, actor: MapActor = "user"): MapServiceNodeResult {
        const result = this.apply([{ op: "move", id, parentId, ...(index !== undefined ? { index } : {}) }], actor);
        const node = result.after.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_OP", `移动节点失败：${id} 不存在`);
        }
        return { node, result };
    }

    removeNode(id: string, cascade = false, actor: MapActor = "user"): MapServiceRemoveResult {
        const result = this.apply([{ op: "remove", id, cascade }], actor);
        return { removed: result.diff.removedNodes, result };
    }

    createLink(input: NewMapLink, actor: MapActor = "user"): MapServiceLinkResult {
        const result = this.apply([{ op: "link", link: input }], actor);
        const link =
            result.diff.addedLinks.find(
                (item) => item.type === input.type && item.from === input.from && item.to === input.to,
            ) ??
            result.after.links[
                Object.values(result.after.links).find(
                    (item) => item.type === input.type && item.from === input.from && item.to === input.to,
                )?.id ?? ""
            ];
        if (!link) {
            throw new MapError("E_MAP_OP", "创建链接失败：未产生链接");
        }
        return { link, result };
    }

    removeLink(id: string, actor: MapActor = "user"): MapServiceLinkResult {
        const result = this.apply([{ op: "unlink", id }], actor);
        const link = result.diff.removedLinks[0];
        if (!link) {
            throw new MapError("E_MAP_OP", `删除链接失败：${id} 不存在`);
        }
        return { link, result };
    }

    /** 同父级内按给定 id 顺序重排；必须覆盖当前全部子节点。 */
    sortChildren(parentId: string, orderedIds: readonly string[], actor: MapActor = "user"): PatchResult {
        const unique = [...new Set(orderedIds)];
        return this.commitMutation(
            (document) => {
                const children = Object.values(document.nodes).filter((node) => node.parentId === parentId);
                const current = new Set(children.map((node) => node.id));
                if (unique.length !== children.length || unique.some((id) => !current.has(id))) {
                    throw new MapError("E_MAP_OP", "排序列表必须完整覆盖当前父级的全部子节点", {
                        issues: [opIssue(parentId, "order", "排序列表不完整")],
                    });
                }
                this.reorderSiblings(document, unique, this.nowIso());
            },
            actor,
            `调整 ${parentId} 下的子节点顺序`,
            {},
        );
    }

    history(limit = 50): MapCommitSummary[] {
        return this.store.listHistory(limit);
    }

    /**
     * 节点级历史：扫描保留期内的快照，逐 revision 比较节点自身与相关链接。
     * 只返回真正影响该节点的 revision，最新在前。
     */
    nodeHistory(nodeId: string, limit = 50): MapNodeHistoryEntry[] {
        const current = this.store.load().document;
        if (!current.nodes[nodeId]) {
            throw new MapError("E_MAP_OP", `找不到节点 ${nodeId}`);
        }
        // 多取一条更早的提交，才能比较出窗口内最早 revision 相对其前一条快照的变化。
        const summaries = this.store.listHistory(Math.min(200, Math.max(limit + 1, 2)));
        const documents = new Map<number, MapDocument>([[current.revision, current]]);
        for (const summary of summaries) {
            if (documents.has(summary.revision)) {
                continue;
            }
            try {
                documents.set(summary.revision, this.store.readSnapshot(summary.revision));
            } catch {
                // 快照可能已按保留策略清理，跳过即可。
            }
        }
        const revisions = [...documents.keys()].sort((left, right) => left - right);
        const entries: MapNodeHistoryEntry[] = [];
        for (let index = 1; index < revisions.length; index += 1) {
            const beforeRevision = revisions[index - 1];
            const afterRevision = revisions[index];
            if (beforeRevision === undefined || afterRevision === undefined) {
                continue;
            }
            const before = documents.get(beforeRevision);
            const after = documents.get(afterRevision);
            if (!before || !after) {
                continue;
            }
            const changes = describeNodeHistory(before, after, nodeId);
            if (changes.length === 0) {
                continue;
            }
            const summary = summaries.find((item) => item.revision === afterRevision);
            entries.push({
                revision: afterRevision,
                createdAt: after.updatedAt,
                actor: summary?.actor ?? "system",
                label: summary?.label ?? `rev ${afterRevision}`,
                changes,
            });
        }
        return entries.sort((left, right) => right.revision - left.revision).slice(0, Math.max(1, limit));
    }

    /**
     * 导出到工作区 `design/exports/`（或工作区内绝对路径）。
     * 评审稿在存在 error 时拒绝导出；JSON 备份仍允许导出。warning 附在 Markdown 文末。
     */
    exportToFile(format: MapTextExportFormat, options: MapExportFileOptions = {}): MapExportFileResult {
        const document = this.store.load().document;
        const report = validateMapDocument(document);
        if (report.errors.length > 0 && format !== "json") {
            throw new MapError("E_MAP_VALIDATION", `导出前请先修复 ${report.errors.length} 个错误`, {
                path: this.store.paths.mapFile,
                issues: report.errors.slice(0, 20),
            });
        }
        this.assertExportTarget(document, format, options);
        const exported = exportMapDocument(document, format, {
            warnings: report.warnings,
            ...(options.generatedAt ? { generatedAt: options.generatedAt } : {}),
            ...(options.scope ? { scope: options.scope } : {}),
            ...(options.tableId ? { tableIds: [options.tableId] } : {}),
        });
        const target = this.resolveExportPath(exported.fileName, options.outPath, exported.extension);
        const before = existsSync(target) ? readFileSync(target, "utf8") : null;
        atomicWriteFile(target, exported.content);
        return {
            path: target,
            format,
            bytes: Buffer.byteLength(exported.content, "utf8"),
            fileName: exported.fileName,
            content: exported.content,
            before,
        };
    }

    /** 写入由渲染进程栅格化的 PNG；主进程只校验签名、尺寸与大小，不重新生成图片。 */
    exportPngToFile(
        base64: string,
        options: Pick<MapExportFileOptions, "outPath" | "scope"> = {},
    ): MapPngExportFileResult {
        const document = this.store.load().document;
        const report = validateMapDocument(document);
        if (report.errors.length > 0) {
            throw new MapError("E_MAP_VALIDATION", `导出前请先修复 ${report.errors.length} 个错误`, {
                path: this.store.paths.mapFile,
                issues: report.errors.slice(0, 20),
            });
        }
        const { data } = decodePngBase64(base64);
        const fileName = mapExportFileName(document, "png", {
            ...(options.scope ? { scope: options.scope } : {}),
        });
        const target = this.resolveExportPath(fileName, options.outPath, "png");
        if (extname(target).toLowerCase() !== ".png") {
            throw new MapError("E_MAP_EXPORT", "PNG 导出路径必须以 .png 结尾", { path: target });
        }
        atomicWriteFile(target, data);
        return {
            path: target,
            format: "png",
            bytes: data.length,
            fileName,
        };
    }

    restore(revision: number, actor: MapActor = "user"): PatchResult {
        const before = this.store.load().document;
        const result = this.store.restore(revision, actor);
        const report = validateMapDocument(result.after);
        return {
            revision: result.after.revision,
            before,
            after: result.after,
            diff: diffMapDocuments(before, result.after),
            errors: report.errors,
            warnings: report.warnings,
            actor,
            message: `恢复到 rev ${revision}`,
        };
    }

    /**
     * 以新 revision 写回完整文档（撤销/重做、导入恢复）。
     * 不把历史 revision 直接覆盖到磁盘；校验错误会随结果返回，不阻断恢复。
     */
    replaceDocument(document: MapDocument, actor: MapActor = "user", options: MapApplyOptions = {}): PatchResult {
        const label = options.message?.trim() || `恢复总图内容（rev ${document.revision}）`;
        const committed = this.store.replace(document, {
            actor,
            label,
            ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
            ...(options.expectedHash !== undefined ? { expectedHash: options.expectedHash } : {}),
        });
        const report = validateMapDocument(committed.after);
        return {
            revision: committed.after.revision,
            before: committed.before,
            after: committed.after,
            diff: diffMapDocuments(committed.before, committed.after),
            errors: report.errors,
            warnings: report.warnings,
            actor,
            message: label,
        };
    }

    /** L0/L1 摘要；节点详情见 nodeDetail/tree。 */
    summary(level: 0 | 1 | 2 | 3 = 1, nodeId?: string): MapSummary {
        const document = this.store.load().document;
        const index = buildMapIndex(document);
        const byType: MapSummary["byType"] = {};
        for (const node of Object.values(document.nodes)) {
            byType[node.type] = (byType[node.type] ?? 0) + 1;
        }
        const rootNode = document.nodes[document.rootId] ?? null;
        const branches = MAP_FIXED_BRANCHES.map((branch) => {
            const node = document.nodes[branch.id];
            const count = node ? childrenOf(index, node.id).length : 0;
            return {
                id: branch.id,
                type: branch.type,
                name: node?.name ?? branch.name,
                parentId: node?.parentId ?? null,
                childCount: count,
                fixed: node?.fixed ?? true,
                count: node ? descendantsOf(index, node.id).length - 1 : 0,
            };
        });
        const recent = Object.values(document.nodes)
            .filter((node) => node.id !== document.rootId && !MAP_FIXED_BRANCHES.some((item) => item.id === node.id))
            .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
            .slice(0, 5)
            .map((node) => this.toSummaryNode(index, node));
        const root = rootNode ? this.toSummaryNode(index, rootNode) : null;
        if (level >= 2 && nodeId) {
            const target = document.nodes[nodeId];
            if (target) {
                return {
                    revision: document.revision,
                    nodeCount: Object.keys(document.nodes).length,
                    linkCount: Object.keys(document.links).length,
                    byType,
                    root,
                    branches,
                    recent: descendantsOf(index, nodeId).map((node) => this.toSummaryNode(index, node)),
                };
            }
        }
        return {
            revision: document.revision,
            nodeCount: Object.keys(document.nodes).length,
            linkCount: Object.keys(document.links).length,
            byType,
            root,
            branches,
            recent,
        };
    }

    tree(nodeId?: string, depth = 3): MapTreeNode | null {
        const document = this.store.load().document;
        const index = buildMapIndex(document);
        const root = document.nodes[nodeId ?? document.rootId];
        if (!root) {
            return null;
        }
        const build = (node: MapNode, remaining: number): MapTreeNode => {
            const children = childrenOf(index, node.id);
            return {
                node,
                children: remaining <= 0 ? [] : children.map((child) => build(child, remaining - 1)),
            };
        };
        return build(root, Math.max(0, depth));
    }

    nodeDetail(id: string): MapNodeDetail | null {
        const document = this.store.load().document;
        const index = buildMapIndex(document);
        const node = document.nodes[id];
        if (!node) {
            return null;
        }
        const report = validateMapDocument(document);
        return {
            node,
            path: ancestorsOf(index, id),
            children: childrenOf(index, id),
            incoming: index.linksByTo.get(id) ?? [],
            outgoing: index.linksByFrom.get(id) ?? [],
            validation: issuesForNode(report, id),
        };
    }

    searchNodes(query: string, limit = 50): MapNode[] {
        const document = this.store.load().document;
        const needle = query.trim().toLowerCase();
        if (!needle) {
            return [];
        }
        return Object.values(document.nodes)
            .filter((node) => {
                return (
                    node.name.toLowerCase().includes(needle) ||
                    node.meta.code.toLowerCase().includes(needle) ||
                    node.id.toLowerCase().includes(needle) ||
                    (typeof node.props.route === "string" && node.props.route.toLowerCase().includes(needle))
                );
            })
            .slice(0, Math.max(1, limit));
    }

    private runOps(document: MapDocument, ops: readonly MapOp[], scope?: MapWriteScope): MapValidationReport {
        const timestamp = this.nowIso();
        let index = buildMapIndex(document);
        for (const op of ops) {
            if (scope) {
                this.assertOpScope(document, op, scope);
            }
            this.applyOp(document, index, op, timestamp);
            index = buildMapIndex(document);
        }
        return validateMapDocument(document);
    }

    /** E-19：scope 下只允许编辑对应图，以及属于该范围的模块/界面实例。 */
    private assertOpScope(document: MapDocument, op: MapOp, scope: MapWriteScope): void {
        const area = scope === "table" ? "database" : scope;
        const fail = (nodeId: string, message: string): never => {
            throw new MapError("E_MAP_OP", message, {
                issues: [opIssue(nodeId, "scope", message, "E-19")],
            });
        };
        const allowedInstanceRoot = (node: MapNode): boolean =>
            (scope === "function" && node.type === "functionModule") || (scope === "entry" && node.type === "ui");
        const assertNode = (nodeId: string): void => {
            const node = document.nodes[nodeId];
            if (!node) {
                return;
            }
            if (node.id === MAP_INSTANCE_BRANCH_ID) {
                fail(nodeId, "设计实例库分支本身不可编辑");
            }
            if (resolveNodeArea(document, nodeId) === area) {
                return;
            }
            const root = instanceRootOf(document, nodeId);
            if (root && allowedInstanceRoot(root)) {
                return;
            }
            fail(nodeId, `节点「${node.name}」不属于当前编辑的${scopeLabel(scope)}`);
        };
        const assertInstanceParent = (node: MapNode | undefined): void => {
            if (node && allowedInstanceRoot(node)) {
                return;
            }
            fail(MAP_INSTANCE_BRANCH_ID, `当前范围不能在设计实例库下新增或移动${node?.name ?? "节点"}`);
        };
        switch (op.op) {
            case "add":
                if (op.parentId === MAP_INSTANCE_BRANCH_ID) {
                    if (
                        (scope === "function" && op.node.type === "functionModule") ||
                        (scope === "entry" && op.node.type === "ui")
                    ) {
                        return;
                    }
                    fail(MAP_INSTANCE_BRANCH_ID, `当前范围不能在实例库下新增 ${op.node.type} 节点`);
                }
                assertNode(op.parentId);
                return;
            case "update":
            case "remove":
                assertNode(op.id);
                return;
            case "move":
                assertNode(op.id);
                if (op.parentId === MAP_INSTANCE_BRANCH_ID) {
                    assertInstanceParent(document.nodes[op.id]);
                } else {
                    assertNode(op.parentId);
                }
                return;
            case "link":
                assertNode(op.link.from);
                return;
            case "unlink": {
                const link = document.links[op.id];
                if (link) {
                    assertNode(link.from);
                }
                return;
            }
        }
    }

    private commitMutation(
        mutate: (document: MapDocument, index: MapIndex) => void,
        actor: MapActor,
        label: string,
        options: MapApplyOptions,
    ): PatchResult {
        let report: MapValidationReport | null = null;
        const commitOptions: MapCommitOptions = {
            actor,
            label,
            ...(options.expectedRevision !== undefined ? { expectedRevision: options.expectedRevision } : {}),
            ...(options.expectedHash !== undefined ? { expectedHash: options.expectedHash } : {}),
        };
        const committed = this.store.commit((document, index) => {
            // 允许在已有错误的草图上继续修复：只有本补丁新引入的错误才阻断。
            const baseline = new Set(validateMapDocument(document).errors.map(validationIssueKey));
            mutate(document, index);
            report = validateMapDocument(document);
            const introduced = report.errors.filter((issue) => !baseline.has(validationIssueKey(issue)));
            if (introduced.length > 0) {
                throw new MapError(
                    "E_MAP_VALIDATION",
                    `总图校验失败，已回滚：${introduced[0]?.message ?? "未知错误"}`,
                    {
                        path: this.store.paths.mapFile,
                        issues: introduced.slice(0, 20),
                    },
                );
            }
            return document;
        }, commitOptions);
        const finalReport = report ?? validateMapDocument(committed.after);
        return {
            revision: committed.after.revision,
            before: committed.before,
            after: committed.after,
            diff: diffMapDocuments(committed.before, committed.after),
            errors: finalReport.errors,
            warnings: finalReport.warnings,
            actor,
            ...(options.message ? { message: options.message } : {}),
        };
    }

    private applyOp(document: MapDocument, index: MapIndex, op: MapOp, timestamp: string): void {
        switch (op.op) {
            case "add":
                this.addNodeInternal(document, index, op.parentId, op.node, op.index, timestamp);
                return;
            case "update":
                this.updateNodeInternal(document, index, op.id, op.set, timestamp);
                return;
            case "move":
                this.moveNodeInternal(document, index, op.id, op.parentId, op.index, timestamp);
                return;
            case "remove":
                this.removeNodeInternal(document, index, op.id, op.cascade === true, timestamp);
                return;
            case "link":
                this.linkInternal(document, index, op.link, timestamp);
                return;
            case "unlink":
                this.unlinkInternal(document, op.id);
                return;
        }
    }

    private addNodeInternal(
        document: MapDocument,
        index: MapIndex,
        parentId: string,
        input: NewMapNode,
        position: number | undefined,
        timestamp: string,
    ): void {
        const parent = document.nodes[parentId];
        if (!parent) {
            throw new MapError("E_MAP_OP", `父节点不存在：${parentId}`, {
                issues: [opIssue(undefined, "parentId", `父节点不存在：${parentId}`, "E-03")],
            });
        }
        const typeResult = mapNodeTypeSchema.safeParse(input.type);
        if (!typeResult.success) {
            throw new MapError("E_MAP_OP", `未知节点类型：${String(input.type)}`);
        }
        const type = typeResult.data;
        if (!isChildTypeAllowed(parent.type, type)) {
            throw new MapError("E_MAP_OP", `节点类型 ${type} 不能作为 ${parent.type} 的子节点`, {
                issues: [opIssue(undefined, "parentId", `节点类型 ${type} 不能作为 ${parent.type} 的子节点`)],
            });
        }
        if (input.fixed === true || input.id === "n_root") {
            throw new MapError("E_MAP_OP", "新增节点不能是固定节点", {
                issues: [opIssue(undefined, "fixed", "新增节点不能是固定节点", "E-05")],
            });
        }
        const isRef = isMapRefType(type);
        const name = isRef ? "" : this.parseName(input.name);
        const id = input.id ?? this.createNodeId(timestamp);
        const idResult = mapNodeIdSchema.safeParse(id);
        if (!idResult.success || document.nodes[id]) {
            throw new MapError("E_MAP_OP", `节点 id 非法或已存在：${id}`);
        }
        this.assertSiblingNameFree(document, parentId, name, null, type);
        const node: MapNode = {
            id,
            type,
            name,
            parentId,
            order: 0,
            fixed: false,
            props: { ...(input.props ?? {}) },
            meta: this.parseMeta(input.meta),
            createdAt: timestamp,
            updatedAt: timestamp,
        };
        document.nodes[id] = node;
        if (isRef) {
            const target = this.assertInstanceRef(document, id, type, node.props);
            node.name = target.name;
        }
        const siblings = [...childrenOf(index, parentId)];
        const insertAt = clampIndex(position, siblings.length);
        siblings.splice(insertAt, 0, node);
        this.reorderSiblings(
            document,
            siblings.map((item) => item.id),
            timestamp,
        );
    }

    private updateNodeInternal(
        document: MapDocument,
        index: MapIndex,
        id: string,
        set: MapNodeUpdate,
        timestamp: string,
    ): void {
        const node = document.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_OP", `节点不存在：${id}`);
        }
        const fixedStructureName = functionPointFixedName(node.type) ?? uiFixedName(node.type);
        if (fixedStructureName) {
            if (set.name !== undefined && this.parseName(set.name) !== node.name) {
                throw new MapError("E_MAP_OP", `固定结构节点名称必须是「${fixedStructureName}」`, {
                    issues: [opIssue(id, "name", `固定结构节点名称必须是「${fixedStructureName}」`, "E-15")],
                });
            }
            if (set.type !== undefined && set.type !== node.type) {
                throw new MapError("E_MAP_OP", "固定结构节点不可修改类型", {
                    issues: [opIssue(id, "type", "固定结构节点不可修改类型", "E-15")],
                });
            }
            if (set.order !== undefined && set.order !== node.order) {
                throw new MapError("E_MAP_OP", "固定结构节点不可调整顺序", {
                    issues: [opIssue(id, "order", "固定结构节点不可调整顺序", "E-15")],
                });
            }
        } else if (
            (isFunctionPointManagedType(node.type) || isUiManagedType(node.type) || isMapRefType(node.type)) &&
            set.type !== undefined &&
            set.type !== node.type
        ) {
            throw new MapError("E_MAP_OP", "结构节点不可修改类型", {
                issues: [opIssue(id, "type", "结构节点不可修改类型", "E-14")],
            });
        }

        if (node.fixed) {
            if (set.name !== undefined && this.parseName(set.name) !== node.name) {
                throw new MapError("E_MAP_OP", "固定节点不可改名", {
                    issues: [opIssue(id, "name", "固定节点不可改名", "E-05")],
                });
            }
            if (set.type !== undefined && set.type !== node.type) {
                throw new MapError("E_MAP_OP", "固定节点不可修改类型", {
                    issues: [opIssue(id, "type", "固定节点不可修改类型", "E-05")],
                });
            }
            if (set.order !== undefined && set.order !== node.order) {
                throw new MapError("E_MAP_OP", "固定节点不可调整顺序", {
                    issues: [opIssue(id, "order", "固定节点不可调整顺序", "E-05")],
                });
            }
        }

        if (set.name !== undefined) {
            const name = isMapRefType(node.type) ? node.name : this.parseName(set.name);
            if (!node.parentId) {
                throw new MapError("E_MAP_OP", "根节点不可改名", {
                    issues: [opIssue(id, "name", "根节点不可改名", "E-05")],
                });
            }
            this.assertSiblingNameFree(document, node.parentId, name, id, node.type);
            node.name = name;
            this.syncReferenceNames(document, id, name, timestamp);
        }
        if (set.type !== undefined) {
            const typeResult = mapNodeTypeSchema.safeParse(set.type);
            if (!typeResult.success) {
                throw new MapError("E_MAP_OP", `未知节点类型：${String(set.type)}`);
            }
            node.type = typeResult.data;
        }
        if (set.props !== undefined) {
            node.props = { ...set.props };
        }
        if (set.meta !== undefined) {
            node.meta = this.parseMeta({ ...node.meta, ...set.meta });
        }
        if (set.order !== undefined) {
            const parentId = node.parentId;
            if (!parentId) {
                throw new MapError("E_MAP_OP", "根节点不可调整顺序");
            }
            const siblings = childrenOf(index, parentId).filter((item) => item.id !== id);
            const target = clampIndex(set.order, siblings.length);
            siblings.splice(target, 0, node);
            node.order = target;
            this.reorderSiblings(
                document,
                siblings.map((item) => item.id),
                timestamp,
            );
        }
        if (isMapRefType(node.type)) {
            const target = this.assertInstanceRef(document, id, node.type, node.props);
            node.name = target.name;
        }
        node.updatedAt = timestamp;
    }

    private moveNodeInternal(
        document: MapDocument,
        index: MapIndex,
        id: string,
        parentId: string,
        position: number | undefined,
        timestamp: string,
    ): void {
        const node = document.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_OP", `节点不存在：${id}`);
        }
        if (node.fixed) {
            throw new MapError("E_MAP_OP", "固定节点不可移动", {
                issues: [opIssue(id, "parentId", "固定节点不可移动", "E-05")],
            });
        }
        if (isFixedStructureNodeType(node.type)) {
            throw new MapError("E_MAP_OP", "固定结构节点不可移动", {
                issues: [opIssue(id, "parentId", "固定结构节点不可移动", "E-15")],
            });
        }
        const targetParent = document.nodes[parentId];
        if (!targetParent) {
            throw new MapError("E_MAP_OP", `目标父节点不存在：${parentId}`);
        }
        if (parentId === id || isDescendantOf(index, parentId, id)) {
            throw new MapError("E_MAP_OP", "不能移动到自身或自己的子节点下");
        }
        if (!isChildTypeAllowed(targetParent.type, node.type)) {
            throw new MapError("E_MAP_OP", `节点类型 ${node.type} 不能移动到 ${targetParent.type} 下`);
        }
        const oldParentId = node.parentId;
        node.parentId = parentId;
        node.updatedAt = timestamp;
        if (oldParentId && oldParentId !== parentId) {
            const remaining = childrenOf(index, oldParentId).filter((item) => item.id !== id);
            this.reorderSiblings(
                document,
                remaining.map((item) => item.id),
                timestamp,
            );
        }
        const siblings =
            parentId === oldParentId
                ? childrenOf(index, parentId).filter((item) => item.id !== id)
                : [...childrenOf(index, parentId)];
        const insertAt = clampIndex(position, siblings.length);
        siblings.splice(insertAt, 0, node);
        this.reorderSiblings(
            document,
            siblings.map((item) => item.id),
            timestamp,
        );
    }

    private removeNodeInternal(
        document: MapDocument,
        index: MapIndex,
        id: string,
        cascade: boolean,
        timestamp: string,
    ): void {
        const node = document.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_OP", `节点不存在：${id}`);
        }
        if (node.fixed) {
            throw new MapError("E_MAP_OP", "固定节点不可删除", {
                issues: [opIssue(id, "id", "固定节点不可删除", "E-05")],
            });
        }
        if (isFixedStructureNodeType(node.type)) {
            throw new MapError("E_MAP_OP", "固定结构节点不可删除", {
                issues: [opIssue(id, "id", "固定结构节点不可删除", "E-15")],
            });
        }
        const subtree = descendantsOf(index, id);
        const subtreeIds = new Set(subtree.map((item) => item.id));
        const referenceNodes = Object.values(document.nodes).filter(
            (item) => !subtreeIds.has(item.id) && referencedNodeIds(item).some((targetId) => subtreeIds.has(targetId)),
        );
        const relatedLinks = Object.values(document.links).filter(
            (link) => subtreeIds.has(link.from) || subtreeIds.has(link.to),
        );
        if (!cascade && (subtree.length > 1 || relatedLinks.length > 0 || referenceNodes.length > 0)) {
            const details = [
                subtree.length > 1 ? `${subtree.length - 1} 个子节点` : "",
                relatedLinks.length > 0 ? `${relatedLinks.length} 条链接` : "",
                referenceNodes.length > 0
                    ? `${referenceNodes.length} 个引用（${referenceNodes
                          .slice(0, 5)
                          .map((item) => item.name)
                          .join("、")}${referenceNodes.length > 5 ? " 等" : ""}）`
                    : "",
            ].filter(Boolean);
            const message = `删除 ${node.name} 会同时影响${details.join("、")}；请确认级联删除`;
            throw new MapError("E_MAP_OP", message, {
                issues: [opIssue(id, "id", message, "E-13")],
            });
        }

        const affectedIds = new Set(subtreeIds);
        if (cascade) {
            for (const referenceNode of referenceNodes) {
                for (const item of descendantsOf(index, referenceNode.id)) {
                    affectedIds.add(item.id);
                }
            }
        }
        const affectedParents = new Set<string>();
        for (const affectedId of affectedIds) {
            const affected = document.nodes[affectedId];
            if (affected?.parentId) {
                affectedParents.add(affected.parentId);
            }
        }
        for (const item of affectedIds) {
            delete document.nodes[item];
        }
        if (cascade) {
            for (const link of Object.values(document.links)) {
                if (affectedIds.has(link.from) || affectedIds.has(link.to)) {
                    delete document.links[link.id];
                }
            }
        }
        for (const parentId of affectedParents) {
            if (!document.nodes[parentId]) {
                continue;
            }
            const remaining = childrenOf(index, parentId).filter((item) => !affectedIds.has(item.id));
            this.reorderSiblings(
                document,
                remaining.map((item) => item.id),
                timestamp,
            );
        }
    }

    private linkInternal(document: MapDocument, index: MapIndex, input: NewMapLink, timestamp: string): void {
        const from = document.nodes[input.from];
        const to = document.nodes[input.to];
        if (!from || !to) {
            throw new MapError("E_MAP_OP", `链接端点不存在：${!from ? input.from : input.to}`, {
                issues: [opIssue(!from ? input.from : input.to, "from", "链接端点不存在", "E-03")],
            });
        }
        const typeResult = input.type;
        if (!isLinkEndpointAllowed(typeResult, from.type, to.type)) {
            throw new MapError("E_MAP_OP", `链接类型 ${typeResult} 不能连接 ${from.type} → ${to.type}`);
        }
        const duplicate = Object.values(document.links).find(
            (link) => link.type === input.type && link.from === input.from && link.to === input.to,
        );
        if (duplicate) {
            duplicate.props = { ...duplicate.props, ...(input.props ?? {}) };
            duplicate.updatedAt = timestamp;
            return;
        }
        const id = input.id ?? this.createLinkId(timestamp);
        const idResult = mapLinkIdSchema.safeParse(id);
        if (!idResult.success || document.links[id]) {
            throw new MapError("E_MAP_OP", `链接 id 非法或已存在：${id}`);
        }
        document.links[id] = {
            id,
            type: input.type,
            from: input.from,
            to: input.to,
            props: { ...(input.props ?? {}) },
            createdAt: timestamp,
            updatedAt: timestamp,
        };
        void index;
    }

    private unlinkInternal(document: MapDocument, id: string): void {
        if (!document.links[id]) {
            throw new MapError("E_MAP_OP", `链接不存在：${id}`);
        }
        delete document.links[id];
    }

    /** 校验引用节点的 instanceId，并返回目标实例。 */
    private assertInstanceRef(
        document: MapDocument,
        nodeId: string,
        type: MapNode["type"],
        props: Record<string, unknown>,
    ): MapNode {
        const targetType = mapRefTargetType(type);
        const instanceId = typeof props.instanceId === "string" ? props.instanceId.trim() : "";
        const target = instanceId ? document.nodes[instanceId] : undefined;
        const label = targetType ? (REF_TARGET_LABELS[targetType] ?? "实例") : "实例";
        if (!targetType || !instanceId || !target || target.type !== targetType) {
            throw new MapError("E_MAP_OP", `引用必须指向存在的${label}：${instanceId || "(空)"}`, {
                issues: [
                    opIssue(nodeId, "props.instanceId", `引用必须指向存在的${label}：${instanceId || "(空)"}`, "E-18"),
                ],
            });
        }
        if (target.id === nodeId) {
            throw new MapError("E_MAP_OP", "引用不能指向自身", {
                issues: [opIssue(nodeId, "props.instanceId", "引用不能指向自身", "E-18")],
            });
        }
        return target;
    }

    /** 目标实例改名后，同步所有引用节点的显示名。 */
    private syncReferenceNames(document: MapDocument, targetId: string, name: string, timestamp: string): void {
        for (const node of Object.values(document.nodes)) {
            if (!isMapRefType(node.type)) {
                continue;
            }
            if (stringPropOf(node, "instanceId") !== targetId) {
                continue;
            }
            if (node.name !== name) {
                node.name = name;
                node.updatedAt = timestamp;
            }
        }
    }

    private assertSiblingNameFree(
        document: MapDocument,
        parentId: string,
        name: string,
        excludeId: string | null,
        type?: MapNode["type"],
    ): void {
        // 引用显示名来自目标实例，允许与其他同级引用或成对模块/界面同名。
        if (type && isMapRefType(type)) {
            return;
        }
        // 功能点/用户界面文本条目的名称就是正文，允许同一父级下出现相同文本。
        if (type && (isFunctionPointTextType(type) || isUiTextType(type))) {
            return;
        }
        const key = normalizeNodeName(name);
        for (const node of Object.values(document.nodes)) {
            if (node.parentId !== parentId || node.id === excludeId) {
                continue;
            }
            // 模块与界面共享实例库父级，同名视为成对命名而非冲突。
            if (type && isInstanceRootType(type) && isInstanceRootType(node.type) && node.type !== type) {
                continue;
            }
            if (normalizeNodeName(node.name) === key) {
                throw new MapError("E_MAP_OP", `同一父级下名称重复：${name}（已存在 ${node.id}）`, {
                    issues: [opIssue(node.id, "name", `同一父级下名称重复：${name}`, "E-03")],
                });
            }
        }
    }

    private reorderSiblings(document: MapDocument, orderedIds: readonly string[], timestamp: string): void {
        orderedIds.forEach((id, order) => {
            const node = document.nodes[id];
            if (node && node.order !== order) {
                node.order = order;
                node.updatedAt = timestamp;
            }
        });
    }

    private parseName(value: string): string {
        const result = mapNodeNameSchema.safeParse(value);
        if (!result.success) {
            throw new MapError("E_MAP_OP", result.error.issues[0]?.message ?? "节点名称非法");
        }
        return result.data;
    }

    private parseMeta(input: Partial<MapNode["meta"]> | undefined): MapNode["meta"] {
        const result = mapNodeMetaSchema.safeParse({ ...metaDefaults(), ...(input ?? {}) });
        if (!result.success) {
            throw new MapError("E_MAP_OP", result.error.issues[0]?.message ?? "节点属性非法");
        }
        const tags = [...new Set(result.data.tags.map((tag) => tag.trim()).filter(Boolean))];
        return { ...result.data, tags };
    }

    private createNodeId(timestamp: string): string {
        const random = this.random?.();
        return createUlid("n", Date.parse(timestamp), random);
    }

    private createLinkId(timestamp: string): string {
        const random = this.random?.();
        return createUlid("l", Date.parse(timestamp), random);
    }

    private nowIso(): string {
        return this.now().toISOString();
    }

    private assertExportTarget(
        document: MapDocument,
        format: MapTextExportFormat,
        options: MapExportFileOptions,
    ): void {
        if (options.tableId) {
            if (format !== "ddl") {
                throw new MapError("E_MAP_EXPORT", "只有 DDL 支持单表导出");
            }
            const table = document.nodes[options.tableId];
            if (!table || table.type !== "table") {
                throw new MapError("E_MAP_EXPORT", "单表 DDL 指定的表不存在", { path: options.tableId });
            }
        }
        if (format === "json" && options.scope && options.scope !== "all") {
            throw new MapError("E_MAP_EXPORT", "JSON 必须全量导出才能无损回导");
        }
    }

    private resolveExportPath(fileName: string, outPath: string | undefined, extension: string): string {
        const requested = outPath?.trim();
        const target = requested
            ? isAbsolute(requested)
                ? normalize(requested)
                : join(this.store.paths.exportsDir, requested)
            : join(this.store.paths.exportsDir, fileName);
        const finalPath = extname(target) ? target : `${target}.${extension}`;
        const root = normalize(this.store.paths.root);
        const relation = relative(root, finalPath);
        if (!relation || relation === ".." || relation.startsWith(`..${sep}`) || isAbsolute(relation)) {
            throw new MapError("E_MAP_EXPORT", "导出路径必须位于当前工作区内", { path: finalPath });
        }
        const normalizedTarget = finalPath.toLowerCase();
        const blocked = [this.store.paths.mapFile, this.store.paths.lockFile].map((path) =>
            normalize(path).toLowerCase(),
        );
        const historyPrefix = `${normalize(this.store.paths.historyDir).toLowerCase()}${sep}`;
        if (blocked.includes(normalizedTarget) || normalizedTarget.startsWith(historyPrefix)) {
            throw new MapError("E_MAP_EXPORT", "导出路径不能覆盖总图、锁文件或历史快照", { path: finalPath });
        }
        return finalPath;
    }

    private toSummaryNode(index: MapIndex, node: MapNode): MapSummaryNode {
        return {
            id: node.id,
            type: node.type,
            name: node.name,
            parentId: node.parentId,
            childCount: childrenOf(index, node.id).length,
            fixed: node.fixed,
        };
    }
}
