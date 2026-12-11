import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import type { WorkspaceKind } from "./schema";

export interface WorkspaceLayout {
    root: string;
    metadataFile: string;
    metadataBackupFile: string;
    agentsFile: string;
    sessionsDir: string;
    artifactsDir: string;
    localDir: string;
    localTmpDir: string;
    workspaceLockFile: string;
    designDir: string;
    mapFile: string;
    mapLockFile: string;
    mapHistoryDir: string;
    mapExportsDir: string;
}

/** 工作区目录布局（03 §9.2）。design 相关路径仅在 design 工作区使用。 */
export function resolveWorkspaceLayout(root: string): WorkspaceLayout {
    const designDir = join(root, "design");
    return {
        root,
        metadataFile: join(root, "workspace.json"),
        metadataBackupFile: join(root, "workspace.json.bak"),
        agentsFile: join(root, "AGENTS.md"),
        sessionsDir: join(root, "sessions"),
        artifactsDir: join(root, "artifacts"),
        localDir: join(root, ".mindcode"),
        localTmpDir: join(root, ".mindcode", "tmp"),
        workspaceLockFile: join(root, ".mindcode", "workspace.lock"),
        designDir,
        mapFile: join(designDir, "map.json"),
        mapLockFile: join(designDir, "map.lock"),
        mapHistoryDir: join(designDir, "history"),
        mapExportsDir: join(designDir, "exports"),
    };
}

/** 已有目录没有 workspace.json 时，用 design/map.json 是否存在推断形态。 */
export function detectWorkspaceKind(root: string): WorkspaceKind {
    return existsSync(join(root, "design", "map.json")) ? "design" : "plain";
}

export function isDirectory(pathValue: string): boolean {
    try {
        return statSync(pathValue).isDirectory();
    } catch {
        return false;
    }
}
