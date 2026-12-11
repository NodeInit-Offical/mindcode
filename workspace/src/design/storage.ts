import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { atomicWriteFile } from "../util/atomic-write";
import { MapError } from "./errors";
import { resolveNodeArea } from "./graph-ownership";
import type { MapPaths } from "./paths";
import { formatMapIssues, mapDetailFragmentSchema, mapGraphFragmentSchema, mapManifestSchema } from "./schema";
import {
    MAP_INSTANCE_BRANCH_ID,
    MAP_SCHEMA_VERSION,
    MAP_STORAGE_VERSION,
    type MapDetailFragment,
    type MapDetailKind,
    type MapDetailRef,
    type MapDocument,
    type MapGraphFragment,
    type MapGraphKind,
    type MapInstanceIndex,
    type MapLink,
    type MapManifest,
    type MapNode,
    type MapNodeType,
    type MapStorageSnapshot,
} from "./types";

const MAX_DETAIL_DEPTH = 12;

interface GraphDefinition {
    branchId: string;
    branchType: MapNodeType;
    file: string;
}

/** 三张图的固定分支与清单引用路径；路径相对 design 目录。 */
export const MAP_GRAPH_DEFINITIONS: Record<MapGraphKind, GraphDefinition> = {
    function: { branchId: "n_func", branchType: "functionModel", file: "model/model.json" },
    entry: { branchId: "n_entry", branchType: "entryModel", file: "entry/entry.json" },
    database: { branchId: "n_db", branchType: "dbModel", file: "db/db.json" },
};

export const MAP_GRAPH_ORDER: readonly MapGraphKind[] = ["function", "entry", "database"];

const DETAIL_KIND_BY_TYPE: Partial<Record<MapNodeType, MapDetailKind>> = {
    functionModule: "module",
    functionPoint: "functionPoint",
    ui: "ui",
    database: "database",
    table: "table",
};

export function isMapStorageDetailType(type: MapNodeType): boolean {
    return DETAIL_KIND_BY_TYPE[type] !== undefined;
}

/** 模块与界面是独立实例根，必须直接挂在 n_instances 下。 */
export function isMapInstanceRootType(type: MapNodeType): boolean {
    return type === "functionModule" || type === "ui";
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

/** 存储文件名使用的 CODE：表用物理表名、数据库用 props.code，其余用 meta.code。 */
export function mapStorageCode(node: MapNode): string {
    if (node.type === "table") {
        return stringValue(node.props.physicalName) || node.meta.code.trim();
    }
    if (node.type === "database") {
        return stringValue(node.props.code) || node.meta.code.trim();
    }
    return node.meta.code.trim();
}

/** 通过祖先链判断节点归属哪张图；根节点与实例库返回 null。 */
export { resolveNodeGraph } from "./graph-ownership";

/** 名称/CODE 直接拼接为文件或目录名；非法路径字符直接剔除。 */
export function mapStorageSegment(name: string, code: string): string {
    const clean = (value: string): string =>
        value
            .trim()
            .normalize("NFC")
            .replace(/[<>:"/\\|?*\p{Cc}]/gu, "")
            .replace(/\s+/g, "");
    const segment = `${clean(name)}${clean(code)}`;
    if (!segment || segment === "." || segment === ".." || /[. ]$/.test(segment)) {
        throw new MapError("E_MAP_STORAGE", `名称与 CODE 无法组成合法文件名：「${name}」+「${code}」`);
    }
    if (Buffer.byteLength(segment, "utf8") > 180) {
        throw new MapError("E_MAP_STORAGE", `名称与 CODE 组成的文件名过长：「${name}」+「${code}」`);
    }
    return segment;
}

/** 明细文件固定名：模块目录与数据库目录使用固定文件名。 */
function detailFixedFileName(kind: MapDetailKind): string | null {
    if (kind === "module") {
        return "module.json";
    }
    if (kind === "database") {
        return "database.json";
    }
    return null;
}

export function mapStorageFilePath(paths: MapPaths, relativePath: string): string {
    const parts = relativePath.split("/");
    if (
        !relativePath ||
        relativePath.startsWith("/") ||
        /^[A-Za-z]:/.test(relativePath) ||
        parts.some((part) => !part || part === "." || part === "..")
    ) {
        throw new MapError("E_MAP_INVALID", `总图文件引用非法：${relativePath}`);
    }
    return join(paths.designDir, ...parts);
}

function describeJsonError(text: string, error: Error): string {
    const message = error.message;
    const match = /position (\d+)/i.exec(message);
    if (!match?.[1]) {
        return message;
    }
    const position = Number(match[1]);
    if (!Number.isSafeInteger(position) || position < 0 || position > text.length) {
        return message;
    }
    const before = text.slice(0, position);
    const line = before.split(/\r\n|\r|\n/).length;
    const lastBreak = Math.max(before.lastIndexOf("\n"), before.lastIndexOf("\r"));
    const column = position - lastBreak;
    return `${message}（第 ${line} 行第 ${column} 列）`;
}

function parseJson(text: string, filePath: string): unknown {
    try {
        return JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
        throw new MapError("E_MAP_INVALID", `总图文件不是合法 JSON：${describeJsonError(text, error as Error)}`, {
            path: filePath,
        });
    }
}

function schemaError(label: string, error: Parameters<typeof formatMapIssues>[0], filePath: string): MapError {
    return new MapError("E_MAP_INVALID", `${label}结构校验失败：${formatMapIssues(error)}`, { path: filePath });
}

function readTextFile(filePath: string, label: string): string {
    try {
        return readFileSync(filePath, "utf8");
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
            throw new MapError("E_MAP_NOT_FOUND", `${label}不存在：${filePath}`, { path: filePath });
        }
        throw new MapError("E_MAP_INVALID", `无法读取${label}：${(error as Error).message}`, { path: filePath });
    }
}

/**
 * 读取存储：清单（map.json）+ 三张图 + 独立实例文件 + 数据库/表明细，
 * 装配为完整 MapDocument。旧版存储不再迁移，直接报错提示重建。
 */
export function readMapStorage(paths: MapPaths): MapStorageSnapshot {
    const files: Record<string, string> = {};
    const stats: Array<{ size: number; mtimeMs: number }> = [];
    const readRelative = (relativePath: string, label: string): string => {
        const absolutePath = mapStorageFilePath(paths, relativePath);
        const text = readTextFile(absolutePath, label);
        files[relativePath] = text;
        try {
            const info = statSync(absolutePath);
            stats.push({ size: info.size, mtimeMs: info.mtimeMs });
        } catch {
            // 读取成功后 stat 失败极罕见；仅影响 stamp，不阻断加载。
        }
        return text;
    };

    const manifestPath = paths.mapFile;
    const manifestText = readRelative("map.json", "总图清单");
    const manifestJson = parseJson(manifestText, manifestPath);
    if (isPlainObject(manifestJson)) {
        const version = manifestJson.schemaVersion;
        if (typeof version === "number" && Number.isInteger(version) && version > MAP_SCHEMA_VERSION) {
            throw new MapError(
                "E_MAP_VERSION",
                `总图版本 ${version} 高于当前支持的 ${MAP_SCHEMA_VERSION}，请升级 MindCode 或导出备份`,
                { path: manifestPath },
            );
        }
        if (manifestJson.storageVersion === 1) {
            throw new MapError(
                "E_MAP_VERSION",
                "检测到旧版三图存储。该格式已不再支持，请删除 design 目录后重新创建示例项目。",
                { path: manifestPath },
            );
        }
    }
    if (isPlainObject(manifestJson) && manifestJson.storageVersion === undefined && isPlainObject(manifestJson.nodes)) {
        throw new MapError(
            "E_MAP_VERSION",
            "检测到旧版单文件总图（design/map.json）。该格式已不再支持，请删除 design 目录后重新创建示例项目。",
            { path: manifestPath },
        );
    }
    const manifestParsed = mapManifestSchema.safeParse(manifestJson);
    if (!manifestParsed.success) {
        throw schemaError("总图清单", manifestParsed.error, manifestPath);
    }
    const manifest = manifestParsed.data as MapManifest;

    const nodes = new Map<string, MapNode>();
    const links = new Map<string, MapLink>();
    const nodeFile = new Map<string, string>();
    const linkFile = new Map<string, string>();

    const addNode = (node: MapNode, file: string): void => {
        const existing = nodes.get(node.id);
        if (existing) {
            throw new MapError("E_MAP_INVALID", `节点 ${node.id} 重复定义：${nodeFile.get(node.id)} 与 ${file}`, {
                path: file,
            });
        }
        nodes.set(node.id, node);
        nodeFile.set(node.id, file);
    };
    const addLink = (link: MapLink, file: string): void => {
        const existing = links.get(link.id);
        if (existing) {
            throw new MapError("E_MAP_INVALID", `链接 ${link.id} 重复定义：${linkFile.get(link.id)} 与 ${file}`, {
                path: file,
            });
        }
        links.set(link.id, link);
        linkFile.set(link.id, file);
    };

    addNode(manifest.root, "map.json");
    addNode(manifest.instances.branch, "map.json");

    const readDetail = (relativePath: string, expectedNodeId: string, depth: number): void => {
        if (depth > MAX_DETAIL_DEPTH) {
            throw new MapError("E_MAP_INVALID", `明细文件嵌套超过 ${MAX_DETAIL_DEPTH} 层：${relativePath}`);
        }
        const absolutePath = mapStorageFilePath(paths, relativePath);
        const text = readRelative(relativePath, "总图明细");
        const parsed = mapDetailFragmentSchema.safeParse(parseJson(text, absolutePath));
        if (!parsed.success) {
            throw schemaError(`明细文件 ${relativePath} `, parsed.error, absolutePath);
        }
        const fragment = parsed.data as MapDetailFragment;
        if (fragment.node.id !== expectedNodeId) {
            throw new MapError(
                "E_MAP_INVALID",
                `明细文件 ${relativePath} 的 node.id 是 ${fragment.node.id}，清单引用为 ${expectedNodeId}`,
                { path: absolutePath },
            );
        }
        const expectedKind = DETAIL_KIND_BY_TYPE[fragment.node.type];
        if (expectedKind !== fragment.kind) {
            throw new MapError(
                "E_MAP_INVALID",
                `明细文件 ${relativePath} 的 kind（${fragment.kind}）与节点类型（${fragment.node.type}）不一致`,
                { path: absolutePath },
            );
        }
        addNode(fragment.node, relativePath);
        for (const node of Object.values(fragment.nodes)) {
            addNode(node, relativePath);
        }
        for (const link of Object.values(fragment.links)) {
            addLink(link, relativePath);
        }
        for (const detail of fragment.details) {
            readDetail(detail.file, detail.nodeId, depth + 1);
        }
    };

    for (const kind of MAP_GRAPH_ORDER) {
        const definition = MAP_GRAPH_DEFINITIONS[kind];
        const relativePath = manifest.graphs[kind];
        if (relativePath !== definition.file) {
            throw new MapError(
                "E_MAP_INVALID",
                `清单中的${kind}图文件必须是 ${definition.file}，当前为 ${relativePath}`,
                { path: manifestPath },
            );
        }
        const absolutePath = mapStorageFilePath(paths, relativePath);
        const text = readRelative(relativePath, "总图");
        const parsed = mapGraphFragmentSchema.safeParse(parseJson(text, absolutePath));
        if (!parsed.success) {
            throw schemaError(`${kind}图 ${relativePath} `, parsed.error, absolutePath);
        }
        const fragment = parsed.data as MapGraphFragment;
        if (fragment.kind !== kind) {
            throw new MapError("E_MAP_INVALID", `图文件 ${relativePath} 的 kind 应为 ${kind}`, { path: absolutePath });
        }
        if (fragment.branch.id !== definition.branchId || fragment.branch.type !== definition.branchType) {
            throw new MapError(
                "E_MAP_INVALID",
                `图文件 ${relativePath} 的分支节点必须是 ${definition.branchId}（${definition.branchType}）`,
                { path: absolutePath },
            );
        }
        addNode(fragment.branch, relativePath);
        for (const node of Object.values(fragment.nodes)) {
            addNode(node, relativePath);
        }
        for (const link of Object.values(fragment.links)) {
            addLink(link, relativePath);
        }
        for (const detail of fragment.details) {
            readDetail(detail.file, detail.nodeId, 1);
        }
    }

    for (const item of manifest.instances.items) {
        readDetail(item.file, item.nodeId, 1);
    }

    const instanceRootIds = new Set(manifest.instances.items.map((item) => item.nodeId));
    for (const node of nodes.values()) {
        if (isMapInstanceRootType(node.type)) {
            if (node.parentId !== MAP_INSTANCE_BRANCH_ID) {
                throw new MapError(
                    "E_MAP_INVALID",
                    `${node.type === "ui" ? "界面" : "功能模块"}「${node.name}」必须直接挂在设计实例库 ${MAP_INSTANCE_BRANCH_ID} 下`,
                    { path: nodeFile.get(node.id) },
                );
            }
            if (!instanceRootIds.has(node.id)) {
                throw new MapError(
                    "E_MAP_INVALID",
                    `${node.type === "ui" ? "界面" : "功能模块"}「${node.name}」未登记在清单 instances.items 中`,
                    { path: nodeFile.get(node.id) },
                );
            }
        }
        if (node.type === "functionPoint") {
            const parent = node.parentId ? nodes.get(node.parentId) : undefined;
            if (parent?.type !== "functionModule") {
                throw new MapError("E_MAP_INVALID", `功能点「${node.name}」必须直接挂在功能模块下`, {
                    path: nodeFile.get(node.id),
                });
            }
        }
    }
    for (const item of manifest.instances.items) {
        const node = nodes.get(item.nodeId);
        if (!node || !isMapInstanceRootType(node.type)) {
            throw new MapError("E_MAP_INVALID", `清单 instances.items 指向的不是模块/界面实例：${item.nodeId}`, {
                path: item.file,
            });
        }
    }

    const document: MapDocument = {
        schemaVersion: MAP_SCHEMA_VERSION,
        revision: manifest.revision,
        rootId: manifest.root.id,
        updatedAt: manifest.updatedAt,
        nodes: Object.fromEntries(nodes),
        links: Object.fromEntries(links),
    };

    let size = 0;
    let mtimeMs = 0;
    const hash = createHash("sha256");
    for (const relativePath of Object.keys(files).sort()) {
        const text = files[relativePath] ?? "";
        hash.update(relativePath);
        hash.update("\n");
        hash.update(text);
        hash.update("\n");
    }
    for (const stat of stats) {
        size += stat.size;
        mtimeMs = Math.max(mtimeMs, stat.mtimeMs);
    }

    return {
        document,
        files,
        stamp: {
            mtimeMs: mtimeMs || Date.now(),
            size,
            hash: hash.digest("hex"),
        },
    };
}

/**
 * 把完整 MapDocument 拆成清单 + 三图 + 独立实例 + 数据库/表明细。
 * 返回值为「相对 design 的 POSIX 路径 → JSON 文本」。
 */
export function planMapStorage(document: MapDocument): Map<string, string> {
    const root = document.nodes[document.rootId];
    if (!root) {
        throw new MapError("E_MAP_INVALID", `根节点不存在：${document.rootId}`, { path: "design/map.json" });
    }
    const instanceBranch = document.nodes[MAP_INSTANCE_BRANCH_ID];
    if (!instanceBranch) {
        throw new MapError("E_MAP_STORAGE", `缺少固定分支 ${MAP_INSTANCE_BRANCH_ID}，无法写入实例索引`);
    }

    const fileByNode = new Map<string, string>();
    const occupiedFile = new Map<string, string>();
    const detailInfoByFile = new Map<string, DetailNodeInfo>();
    const detailNodeByFile = new Map<string, MapNode>();

    const reserveFile = (relativePath: string, node: MapNode): string => {
        const key = relativePath.toLowerCase();
        const existing = occupiedFile.get(key);
        if (existing && existing !== node.id) {
            const other = document.nodes[existing];
            throw new MapError(
                "E_MAP_STORAGE",
                `文件名冲突：${relativePath}（${node.name} 与 ${other?.name ?? existing}）`,
            );
        }
        occupiedFile.set(key, node.id);
        return relativePath;
    };

    const fileOf = (id: string): string => {
        const cached = fileByNode.get(id);
        if (cached) {
            return cached;
        }
        const node = document.nodes[id];
        if (!node) {
            throw new MapError("E_MAP_INVALID", `节点不存在：${id}`);
        }
        if (id === document.rootId) {
            fileByNode.set(id, "map.json");
            return "map.json";
        }
        if (id === MAP_INSTANCE_BRANCH_ID || node.type === "instanceModel") {
            if (id !== MAP_INSTANCE_BRANCH_ID) {
                throw new MapError("E_MAP_STORAGE", `只能有一个实例库分支：${id}`);
            }
            fileByNode.set(id, "map.json");
            return "map.json";
        }
        const area = resolveNodeArea(document, id);
        let file: string;
        if (area === "instances") {
            const segment = mapStorageSegment(node.name, mapStorageCode(node));
            if (node.type === "functionModule") {
                if (node.parentId !== MAP_INSTANCE_BRANCH_ID) {
                    throw new MapError("E_MAP_STORAGE", `功能模块「${node.name}」必须直接挂在设计实例库下`);
                }
                file = `instances/modules/${segment}/module.json`;
            } else if (node.type === "ui") {
                if (node.parentId !== MAP_INSTANCE_BRANCH_ID) {
                    throw new MapError("E_MAP_STORAGE", `界面「${node.name}」必须直接挂在设计实例库下`);
                }
                file = `instances/uis/${segment}.json`;
            } else if (node.type === "functionPoint") {
                const parent = node.parentId ? document.nodes[node.parentId] : undefined;
                if (parent?.type !== "functionModule") {
                    throw new MapError("E_MAP_STORAGE", `功能点「${node.name}」必须直接挂在功能模块下`);
                }
                const moduleFile = fileOf(parent.id);
                const moduleDir = moduleFile.split("/").slice(0, -1).join("/");
                file = `${moduleDir}/points/${segment}.json`;
            } else {
                // 模块/界面的内部结构节点跟随所属实例文件，不单独占用文件名。
                const parentId = node.parentId;
                if (!parentId) {
                    throw new MapError("E_MAP_INVALID", `节点 ${id} 没有父节点，无法确定所属文件`);
                }
                file = fileOf(parentId);
                fileByNode.set(id, file);
                return file;
            }
            file = reserveFile(file, node);
            if (DETAIL_KIND_BY_TYPE[node.type]) {
                const kind = DETAIL_KIND_BY_TYPE[node.type] as MapDetailKind;
                detailInfoByFile.set(file, { kind });
                detailNodeByFile.set(file, node);
            }
            fileByNode.set(id, file);
            return file;
        }
        if (!area) {
            throw new MapError("E_MAP_INVALID", `节点 ${id} 不属于任何一张图或实例库`);
        }
        const definition = MAP_GRAPH_DEFINITIONS[area];
        if (id === definition.branchId) {
            const file = definition.file;
            fileByNode.set(id, file);
            return file;
        }
        const parentId = node.parentId;
        if (!parentId) {
            throw new MapError("E_MAP_INVALID", `节点 ${id} 没有父节点，无法确定所属文件`);
        }
        const parent = document.nodes[parentId];
        const parentFile = fileOf(parentId);
        const parentDir = parentFile.split("/").slice(0, -1).join("/");
        const kind = DETAIL_KIND_BY_TYPE[node.type];
        if (kind) {
            if (kind === "database" && area !== "database") {
                throw new MapError("E_MAP_STORAGE", `数据库「${node.name}」必须位于库表图`);
            }
            if (kind === "table" && parent?.type !== "database") {
                throw new MapError("E_MAP_STORAGE", `数据表「${node.name}」必须直接挂在数据库下`);
            }
            const segment = mapStorageSegment(node.name, mapStorageCode(node));
            const fixedName = detailFixedFileName(kind);
            if (kind === "database") {
                file = `${parentDir}/${segment}/${fixedName ?? "detail.json"}`;
            } else {
                file = `${parentDir}/${segment}.json`;
            }
            file = reserveFile(file, node);
            detailInfoByFile.set(file, { kind });
            detailNodeByFile.set(file, node);
        } else {
            file = parentFile;
        }
        fileByNode.set(id, file);
        return file;
    };

    const nodesByFile = new Map<string, MapNode[]>();
    const linksByFile = new Map<string, MapLink[]>();
    const detailsByFile = new Map<string, MapDetailRef[]>();
    const instanceItems: MapDetailRef[] = [];

    const pushNode = (file: string, node: MapNode): void => {
        const list = nodesByFile.get(file);
        if (list) {
            list.push(node);
        } else {
            nodesByFile.set(file, [node]);
        }
    };
    const pushDetail = (ownerFile: string, detail: MapDetailRef): void => {
        const list = detailsByFile.get(ownerFile);
        if (list) {
            list.push(detail);
        } else {
            detailsByFile.set(ownerFile, [detail]);
        }
    };

    for (const node of Object.values(document.nodes)) {
        const file = fileOf(node.id);
        if (file === "map.json" && node.id !== document.rootId && node.id !== MAP_INSTANCE_BRANCH_ID) {
            throw new MapError("E_MAP_STORAGE", `节点 ${node.id} 不能写入总图清单`);
        }
        pushNode(file, node);
        if (!isMapStorageDetailType(node.type) || !node.parentId) {
            continue;
        }
        const ownerFile = fileOf(node.parentId);
        pushDetail(ownerFile, { nodeId: node.id, file });
        if (isMapInstanceRootType(node.type)) {
            instanceItems.push({ nodeId: node.id, file });
        }
    }

    for (const link of Object.values(document.links)) {
        const from = document.nodes[link.from];
        if (!from) {
            throw new MapError("E_MAP_INVALID", `链接 ${link.id} 的起点不存在：${link.from}`);
        }
        const file = fileOf(link.from);
        if (file === "map.json") {
            throw new MapError("E_MAP_STORAGE", `链接 ${link.id} 不能从项目根或实例库分支发出`);
        }
        const list = linksByFile.get(file);
        if (list) {
            list.push(link);
        } else {
            linksByFile.set(file, [link]);
        }
    }

    const sortedNodes = (file: string, excludeId?: string): Record<string, MapNode> => {
        const list = [...(nodesByFile.get(file) ?? [])]
            .filter((node) => node.id !== excludeId)
            .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
        return Object.fromEntries(list.map((node) => [node.id, node]));
    };
    const sortedLinks = (file: string): Record<string, MapLink> => {
        const list = [...(linksByFile.get(file) ?? [])].sort((left, right) => left.id.localeCompare(right.id));
        return Object.fromEntries(list.map((link) => [link.id, link]));
    };
    const sortedDetails = (file: string): MapDetailRef[] =>
        [...(detailsByFile.get(file) ?? [])].sort((left, right) => {
            const leftNode = document.nodes[left.nodeId];
            const rightNode = document.nodes[right.nodeId];
            return (leftNode?.order ?? 0) - (rightNode?.order ?? 0) || left.nodeId.localeCompare(right.nodeId);
        });

    const files = new Map<string, string>();
    const writeJson = (relativePath: string, value: unknown): void => {
        files.set(relativePath, `${JSON.stringify(value, null, 2)}\n`);
    };

    const instances: MapInstanceIndex = {
        branch: instanceBranch,
        items: instanceItems.sort((left, right) => {
            const leftNode = document.nodes[left.nodeId];
            const rightNode = document.nodes[right.nodeId];
            return (leftNode?.order ?? 0) - (rightNode?.order ?? 0) || left.nodeId.localeCompare(right.nodeId);
        }),
    };

    const manifest: MapManifest = {
        schemaVersion: MAP_SCHEMA_VERSION,
        storageVersion: MAP_STORAGE_VERSION,
        revision: document.revision,
        updatedAt: document.updatedAt,
        root,
        graphs: {
            function: MAP_GRAPH_DEFINITIONS.function.file,
            entry: MAP_GRAPH_DEFINITIONS.entry.file,
            database: MAP_GRAPH_DEFINITIONS.database.file,
        },
        instances,
    };
    writeJson("map.json", manifest);

    for (const kind of MAP_GRAPH_ORDER) {
        const definition = MAP_GRAPH_DEFINITIONS[kind];
        const branch = document.nodes[definition.branchId];
        if (!branch) {
            throw new MapError("E_MAP_STORAGE", `缺少固定分支 ${definition.branchId}，无法写入${kind}图`);
        }
        const fragment: MapGraphFragment = {
            schemaVersion: MAP_SCHEMA_VERSION,
            storageVersion: MAP_STORAGE_VERSION,
            kind,
            branch,
            nodes: sortedNodes(definition.file, branch.id),
            details: sortedDetails(definition.file),
            links: sortedLinks(definition.file),
        };
        writeJson(definition.file, fragment);
    }

    for (const [file, info] of detailInfoByFile) {
        const node = detailNodeByFile.get(file);
        if (!node) {
            continue;
        }
        const fragment: MapDetailFragment = {
            schemaVersion: MAP_SCHEMA_VERSION,
            storageVersion: MAP_STORAGE_VERSION,
            kind: info.kind,
            node,
            nodes: sortedNodes(file, node.id),
            details: sortedDetails(file),
            links: sortedLinks(file),
        };
        writeJson(file, fragment);
    }

    return files;
}

interface DetailNodeInfo {
    kind: MapDetailKind;
}

function ensureDirectoryForFile(filePath: string): void {
    mkdirSync(dirname(filePath), { recursive: true });
}

/** 初始化/导入时一次性写入完整结构（不做增量删除）。 */
export function writeMapStorage(paths: MapPaths, document: MapDocument): void {
    const planned = planMapStorage(document);
    for (const [relativePath, text] of planned) {
        const absolutePath = mapStorageFilePath(paths, relativePath);
        ensureDirectoryForFile(absolutePath);
        atomicWriteFile(absolutePath, text);
    }
}

/** 判断文件内容是否与期望一致；用于增量提交跳过未变化文件。 */
export function storageTextEquals(filePath: string, text: string): boolean {
    if (!existsSync(filePath)) {
        return false;
    }
    try {
        return readFileSync(filePath, "utf8") === text;
    } catch {
        return false;
    }
}
