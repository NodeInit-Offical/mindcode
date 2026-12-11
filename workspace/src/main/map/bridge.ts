import { readFileSync, statSync } from "node:fs";
import { basename, extname, relative, resolve } from "node:path";
import { MapError, MapService, type PatchResult, parseMapDocument } from "../../design";
import type {
    MapApplyPatchRequest,
    MapExportRequest,
    MapExportView,
    MapHistoryRequest,
    MapImportRequest,
    MapImportView,
    MapLoadRequest,
    MapLoadView,
    MapNodeHistoryRequest,
    MapPatchView,
    MapRestoreRequest,
    MapRevisionSummaryView,
    MapValidateRequest,
} from "../../shared/ipc";
import type { HistoryBridge } from "../history";
import type { OpenWorkspaceInfo, WorkspaceBridge } from "../workspace/bridge";

export interface MapBridgeOptions {
    workspace: WorkspaceBridge;
    history?: HistoryBridge;
    now?: () => Date;
}

function isWritable(workspace: OpenWorkspaceInfo): boolean {
    return !workspace.readOnly && !workspace.needsTrust && !workspace.needsInitialize;
}

/**
 * 总图服务桥：IPC 只接受工作区路径，主进程重新校验 design 工作区与只读状态，
 * 再调用领域服务；渲染进程不能直接写 `design/map.json`。
 */
export class MapBridge {
    private readonly workspace: WorkspaceBridge;
    private readonly historyBridge?: HistoryBridge;
    private readonly now?: () => Date;

    constructor(options: MapBridgeOptions) {
        this.workspace = options.workspace;
        if (options.history) {
            this.historyBridge = options.history;
        }
        if (options.now) {
            this.now = options.now;
        }
    }

    load(request: MapLoadRequest): MapLoadView {
        const open = this.requireDesign(request.workspacePath);
        const service = this.service(open.path);
        const snapshot = service.load();
        return {
            document: snapshot.document,
            validation: service.validate(),
            readOnly: !isWritable(open),
        };
    }

    applyPatch(request: MapApplyPatchRequest): MapPatchView {
        const open = this.requireWritable(request.workspacePath);
        const service = this.service(open.path);
        const result = service.apply(request.ops, "user", {
            scope: request.scope,
            ...(request.message ? { message: request.message } : {}),
            ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
            ...(request.expectedHash !== undefined ? { expectedHash: request.expectedHash } : {}),
        });
        this.record(open.path, result);
        return toView(result);
    }

    validate(request: MapValidateRequest): ReturnType<MapService["validate"]> {
        const open = this.requireDesign(request.workspacePath);
        return this.service(open.path).validate({ strict: request.strict });
    }

    history(request: MapHistoryRequest): MapRevisionSummaryView[] {
        const open = this.requireDesign(request.workspacePath);
        return this.service(open.path).history(request.limit);
    }

    nodeHistory(request: MapNodeHistoryRequest): ReturnType<MapService["nodeHistory"]> {
        const open = this.requireDesign(request.workspacePath);
        return this.service(open.path).nodeHistory(request.nodeId, request.limit);
    }

    restore(request: MapRestoreRequest): MapPatchView {
        const open = this.requireWritable(request.workspacePath);
        const service = this.service(open.path);
        const result = service.restore(request.revision, "user");
        this.record(open.path, result);
        return toView(result);
    }

    export(request: MapExportRequest): MapExportView {
        const open = this.requireWritable(request.workspacePath);
        const service = this.service(open.path);
        if (request.format === "png") {
            if (!request.pngBase64) {
                throw new MapError("E_MAP_EXPORT", "PNG 数据缺失，请重新生成预览");
            }
            const result = service.exportPngToFile(request.pngBase64, {
                ...(request.outPath ? { outPath: request.outPath } : {}),
                ...(request.scope ? { scope: request.scope } : {}),
            });
            return {
                path: result.path,
                relativePath: relative(open.path, result.path).replaceAll("\\", "/"),
                format: "png",
                ...(request.scope ? { scope: request.scope } : {}),
                bytes: result.bytes,
                fileName: result.fileName,
                warnings: service.validate().warnings.length,
            };
        }
        const result = service.exportToFile(request.format, {
            ...(request.outPath ? { outPath: request.outPath } : {}),
            ...(request.scope ? { scope: request.scope } : {}),
            ...(request.tableId ? { tableId: request.tableId } : {}),
            ...(this.now ? { generatedAt: this.now().toISOString() } : {}),
        });
        this.historyBridge?.record(open.path, {
            kind: "file",
            path: result.path,
            label: `导出总图 ${request.format}：${relative(open.path, result.path).replaceAll("\\", "/")}`,
            before: result.before,
            after: result.content,
        });
        const report = service.validate();
        return {
            path: result.path,
            relativePath: relative(open.path, result.path).replaceAll("\\", "/"),
            format: result.format,
            ...(request.scope ? { scope: request.scope } : {}),
            bytes: result.bytes,
            fileName: result.fileName,
            warnings: report.warnings.length,
        };
    }

    importJson(request: MapImportRequest): MapImportView {
        const open = this.requireWritable(request.workspacePath);
        const sourcePath = resolve(request.filePath);
        if (extname(sourcePath).toLowerCase() !== ".json") {
            throw new MapError("E_MAP_INVALID", "只能导入 .json 总图文件", { path: sourcePath });
        }
        let text: string;
        try {
            const stats = statSync(sourcePath);
            if (stats.size > 16 * 1024 * 1024) {
                throw new MapError("E_MAP_INVALID", "总图 JSON 超过 16 MB，无法导入", { path: sourcePath });
            }
            text = readFileSync(sourcePath, "utf8");
        } catch (error) {
            if (error instanceof MapError) {
                throw error;
            }
            throw new MapError("E_MAP_INVALID", `无法读取导入文件：${(error as Error).message}`, {
                path: sourcePath,
            });
        }
        const document = parseMapDocument(text, sourcePath);
        const service = this.service(open.path);
        const result = service.replaceDocument(document, "user", {
            message: `导入总图 JSON：${basename(sourcePath)}`,
            ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
        });
        this.record(open.path, result);
        return { ...toView(result), sourcePath };
    }

    private service(path: string): MapService {
        return new MapService(path, this.now ? { now: this.now } : {});
    }

    private record(workspacePath: string, result: PatchResult): void {
        this.historyBridge?.record(workspacePath, {
            kind: "map",
            path: this.service(workspacePath).paths.mapFile,
            label: result.message ?? `总图修改 rev ${result.revision}`,
            before: JSON.stringify(result.before),
            after: JSON.stringify(result.after),
        });
    }

    private requireDesign(path: string): OpenWorkspaceInfo {
        const open = this.workspace.getOpenWorkspace(path);
        if (!open) {
            throw new MapError("E_MAP_LOCKED", "工作区未打开或锁已被其他实例接管");
        }
        if (open.kind !== "design") {
            throw new MapError("E_MAP_READ_ONLY", "当前工作区不是设计工作区，不能读写总图");
        }
        return open;
    }

    private requireWritable(path: string): OpenWorkspaceInfo {
        const open = this.requireDesign(path);
        if (!isWritable(open)) {
            throw new MapError("E_MAP_READ_ONLY", "当前工作区只读，不能修改总图");
        }
        return open;
    }
}

function toView(result: PatchResult): MapPatchView {
    return {
        revision: result.revision,
        document: result.after,
        diff: result.diff,
        errors: result.errors,
        warnings: result.warnings,
        actor: result.actor,
        ...(result.message ? { message: result.message } : {}),
    };
}
