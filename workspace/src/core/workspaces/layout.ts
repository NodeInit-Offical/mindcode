import { statSync } from "node:fs";
import { join } from "node:path";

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

/** 工作区目录布局（03 §9.2）。每个工作区都包含 design/ 总图目录。 */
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

export function isDirectory(pathValue: string): boolean {
    try {
        return statSync(pathValue).isDirectory();
    } catch {
        return false;
    }
}
