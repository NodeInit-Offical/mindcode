import { cpSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { ExampleWorkspaceId, PrepareExampleResult } from "../shared/ipc";

/** 示例副本中不随包的设计运行目录；design/history 不进入安装包，也不进入用户副本。 */
const EXCLUDED_DESIGN_DIRECTORIES = new Set(["history", ".mindcode", ".trash"]);

export interface PrepareExampleOptions {
    name: ExampleWorkspaceId;
    /** 随包示例根目录；开发环境为 resources/examples，打包后为 resources/examples。 */
    examplesRoot: string;
    /** 用户文档目录，示例复制到其下的 MindCode Examples/<name>。 */
    documentsDirectory: string;
}

function shouldCopyDesignEntry(sourceDesign: string, source: string): boolean {
    const relativePath = relative(sourceDesign, source);
    if (!relativePath) {
        return true;
    }
    const [first] = relativePath.split(sep);
    return !EXCLUDED_DESIGN_DIRECTORIES.has(first);
}

/**
 * 把随包示例的 workspace.json 与 design/ 复制到用户可写目录。
 * 目标已存在时直接复用，不覆盖用户修改；先写临时目录再重命名，避免留下半成品。
 */
export function prepareExample(options: PrepareExampleOptions): PrepareExampleResult {
    const source = join(options.examplesRoot, options.name);
    const sourceManifest = join(source, "workspace.json");
    const sourceDesign = join(source, "design");
    if (!existsSync(sourceManifest) || !existsSync(sourceDesign) || !statSync(sourceDesign).isDirectory()) {
        throw new Error(`示例资源缺失或不完整：${source}`);
    }

    const target = join(options.documentsDirectory, "MindCode Examples", options.name);
    if (existsSync(target)) {
        return { path: target, created: false };
    }

    mkdirSync(dirname(target), { recursive: true });
    const staging = join(dirname(target), `.${options.name}.tmp-${process.pid}-${Date.now()}`);
    try {
        mkdirSync(staging, { recursive: true });
        cpSync(sourceManifest, join(staging, "workspace.json"));
        cpSync(sourceDesign, join(staging, "design"), {
            recursive: true,
            filter: (entry) => shouldCopyDesignEntry(sourceDesign, entry),
        });
        renameSync(staging, target);
    } catch (error) {
        rmSync(staging, { recursive: true, force: true });
        throw error;
    }
    return { path: target, created: true };
}
