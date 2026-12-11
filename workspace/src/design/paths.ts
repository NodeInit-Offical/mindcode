import { join } from "node:path";

export interface MapPaths {
    root: string;
    designDir: string;
    /** 总图清单（manifest）：根节点 + 三张图文件引用 + 实例索引。 */
    mapFile: string;
    lockFile: string;
    historyDir: string;
    historyIndexFile: string;
    exportsDir: string;
    /** 功能图：功能树骨架 + 模块/界面引用。 */
    modelDir: string;
    modelFile: string;
    /** 入口图：入口分组 + 界面引用。 */
    entryDir: string;
    entryFile: string;
    /** 独立实例：modules/ 下模块目录，uis/ 下界面文件。 */
    instancesDir: string;
    modulesDir: string;
    uisDir: string;
    /** 库表图：数据库 + 每库目录下的表明细。 */
    dbDir: string;
    dbFile: string;
}

/** 总图路径（02 §4.1）：<workspace>/design 下；不依赖 Electron。 */
export function resolveMapPaths(root: string): MapPaths {
    const designDir = join(root, "design");
    const historyDir = join(designDir, "history");
    const modelDir = join(designDir, "model");
    const entryDir = join(designDir, "entry");
    const instancesDir = join(designDir, "instances");
    const modulesDir = join(instancesDir, "modules");
    const dbDir = join(designDir, "db");
    return {
        root,
        designDir,
        mapFile: join(designDir, "map.json"),
        lockFile: join(designDir, "map.lock"),
        historyDir,
        historyIndexFile: join(historyDir, "index.json"),
        exportsDir: join(designDir, "exports"),
        modelDir: modulesDir,
        modelFile: join(modelDir, "model.json"),
        entryDir,
        entryFile: join(entryDir, "entry.json"),
        instancesDir,
        modulesDir,
        uisDir: join(instancesDir, "uis"),
        dbDir,
        dbFile: join(dbDir, "db.json"),
    };
}

/** 快照文件名固定为 rev-<6 位以上 revision>.json，便于按文件名恢复。 */
export function mapSnapshotFile(historyDir: string, revision: number): string {
    return join(historyDir, `rev-${String(revision).padStart(6, "0")}.json`);
}

export function parseSnapshotRevision(fileName: string): number | null {
    const match = /^rev-(\d{6,})\.json$/.exec(fileName);
    if (!match?.[1]) {
        return null;
    }
    const revision = Number(match[1]);
    return Number.isSafeInteger(revision) ? revision : null;
}
