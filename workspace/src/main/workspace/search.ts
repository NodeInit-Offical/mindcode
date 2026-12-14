import { type Dirent, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { WorkspaceError } from "../../core/workspaces/errors";
import { resolveMapPaths } from "../../design/paths";
import { readMapStorage } from "../../design/storage";
import type { MapDocument, MapNodeMeta } from "../../design/types";
import type { WorkspaceFileEntryView, WorkspaceNodeEntryView } from "../../shared/ipc";

const MAX_VISITED = 4_000;
const MAX_DEPTH = 8;
const MAX_MAP_BYTES = 20 * 1024 * 1024;
const EXCLUDED_DIRECTORIES = new Set([".git", ".hg", ".mindcode", ".svn", "node_modules", "sessions"]);
const EXCLUDED_DESIGN_DIRECTORIES = new Set(["exports", "history"]);

export interface ResolvedWorkspaceFile {
    absolutePath: string;
    entry: WorkspaceFileEntryView;
}

export interface RawMapNode {
    id: string;
    name: string;
    type: string;
    parentId: string | null;
    order: number;
    props: Record<string, unknown>;
    meta: MapNodeMeta;
}

function canonicalPath(value: string): string {
    try {
        return realpathSync.native(value);
    } catch {
        return resolve(value);
    }
}

function assertInside(root: string, candidate: string, displayPath: string): void {
    const rel = relative(root, candidate);
    if (rel === "" || rel.startsWith("..") || isAbsolute(rel)) {
        throw new WorkspaceError("E_WS_INVALID", `引用路径不在当前工作区内：${displayPath}`, displayPath);
    }
}

function toPosix(value: string): string {
    return value.split(sep).join("/");
}

function modifiedAtOf(value: number): string {
    try {
        return new Date(value).toISOString();
    } catch {
        return new Date(0).toISOString();
    }
}

function viewFor(absolutePath: string, relativePath: string): WorkspaceFileEntryView | null {
    try {
        const info = statSync(absolutePath);
        const directory = info.isDirectory();
        return {
            kind: directory ? "directory" : "file",
            path: relativePath,
            name: basename(absolutePath),
            size: directory ? null : info.size,
            modifiedAt: modifiedAtOf(info.mtimeMs),
        };
    } catch {
        return null;
    }
}

function excludedDirectory(relativePath: string): boolean {
    const segments = relativePath.split("/").filter(Boolean);
    const first = segments[0];
    if (first && EXCLUDED_DIRECTORIES.has(first)) {
        return true;
    }
    return segments.length === 2 && segments[0] === "design" && EXCLUDED_DESIGN_DIRECTORIES.has(segments[1] ?? "");
}

function matchScore(entry: WorkspaceFileEntryView, query: string): number {
    if (!query) {
        return entry.kind === "directory" ? 0 : 1;
    }
    const name = entry.name.toLocaleLowerCase();
    const path = entry.path.toLocaleLowerCase();
    if (name.startsWith(query)) {
        return 0;
    }
    if (name.includes(query)) {
        return 1;
    }
    if (path.includes(query)) {
        return 2;
    }
    return Number.POSITIVE_INFINITY;
}

/**
 * 搜索工作区文件与目录。空搜索词只列根目录，输入搜索词后按深度优先枚举；
 * `sessions/`、`.mindcode/`、`.git/` 与依赖目录不会出现在选择器中。
 */
export function searchWorkspaceFiles(root: string, query: string, limit: number): WorkspaceFileEntryView[] {
    const normalized = query.trim().toLocaleLowerCase();
    const results: WorkspaceFileEntryView[] = [];
    let visited = 0;

    const walk = (directory: string, relativeDirectory: string, depth: number): void => {
        if (results.length >= limit || visited >= MAX_VISITED) {
            return;
        }
        let entries: Dirent[];
        try {
            entries = readdirSync(directory, { withFileTypes: true });
        } catch {
            return;
        }
        entries.sort((left, right) => {
            if (left.isDirectory() !== right.isDirectory()) {
                return left.isDirectory() ? -1 : 1;
            }
            return left.name.localeCompare(right.name, "zh-CN");
        });

        for (const dirent of entries) {
            if (results.length >= limit || visited >= MAX_VISITED) {
                return;
            }
            if (dirent.isSymbolicLink()) {
                continue;
            }
            const relativePath = relativeDirectory ? `${relativeDirectory}/${dirent.name}` : dirent.name;
            if (dirent.isDirectory() && excludedDirectory(relativePath)) {
                continue;
            }
            if (!dirent.isFile() && !dirent.isDirectory()) {
                continue;
            }
            visited += 1;
            const absolutePath = join(directory, dirent.name);
            const view = viewFor(absolutePath, relativePath);
            if (!view) {
                continue;
            }
            if (!normalized) {
                // 未输入搜索词时保持轻量：只浏览根目录。
                if (depth === 0) {
                    results.push(view);
                }
                continue;
            }
            if (matchScore(view, normalized) !== Number.POSITIVE_INFINITY) {
                results.push(view);
            }
            if (view.kind === "directory" && depth + 1 < MAX_DEPTH) {
                walk(absolutePath, relativePath, depth + 1);
            }
        }
    };

    walk(canonicalPath(root), "", 0);
    results.sort((left, right) => {
        const score = matchScore(left, normalized) - matchScore(right, normalized);
        if (score !== 0) {
            return score;
        }
        return left.path.localeCompare(right.path, "zh-CN");
    });
    return results.slice(0, limit);
}

/** 把绝对路径或工作区相对路径解析为条目；越界、缺失或符号链接逃逸都会被拒绝。 */
export function resolveWorkspaceFile(root: string, pathValue: string): ResolvedWorkspaceFile {
    const rootPath = canonicalPath(root);
    const candidate = isAbsolute(pathValue) ? resolve(pathValue) : resolve(rootPath, pathValue);
    assertInside(rootPath, canonicalPath(candidate), pathValue);

    let absolutePath: string;
    try {
        absolutePath = realpathSync.native(candidate);
    } catch {
        throw new WorkspaceError("E_WS_NOT_FOUND", `找不到文件或目录：${pathValue}`, pathValue);
    }
    assertInside(rootPath, absolutePath, pathValue);
    if (absolutePath === rootPath) {
        throw new WorkspaceError("E_WS_INVALID", "不能引用工作区根目录", pathValue);
    }

    const relativePath = toPosix(relative(rootPath, absolutePath));
    if (!relativePath || relativePath.startsWith("..")) {
        throw new WorkspaceError("E_WS_INVALID", `引用路径不在当前工作区内：${pathValue}`, pathValue);
    }
    const entry = viewFor(absolutePath, relativePath);
    if (!entry) {
        throw new WorkspaceError("E_WS_NOT_FOUND", `无法读取文件或目录：${pathValue}`, pathValue);
    }
    return { absolutePath, entry };
}

export function describeWorkspaceFiles(root: string, paths: readonly string[]): WorkspaceFileEntryView[] {
    const seen = new Set<string>();
    const entries: WorkspaceFileEntryView[] = [];
    for (const pathValue of paths) {
        const resolved = resolveWorkspaceFile(root, pathValue);
        if (seen.has(resolved.entry.path)) {
            continue;
        }
        seen.add(resolved.entry.path);
        entries.push(resolved.entry);
    }
    return entries;
}

/** 读取 manifest 指向的三图存储并装配为完整总图；缺失或损坏时返回 null。 */
export function readDesignMapDocument(mapFile: string): MapDocument | null {
    try {
        const info = statSync(mapFile);
        if (!info.isFile() || info.size > MAX_MAP_BYTES) {
            return null;
        }
        return readMapStorage(resolveMapPaths(dirname(dirname(mapFile)))).document;
    } catch {
        return null;
    }
}

/** 读取总图节点索引；只关心选择器/引用需要的字段，损坏时返回空表。 */
export function readMapNodeIndex(mapFile: string): Map<string, RawMapNode> {
    const document = readDesignMapDocument(mapFile);
    if (!document) {
        return new Map();
    }

    const index = new Map<string, RawMapNode>();
    for (const [id, node] of Object.entries(document.nodes)) {
        if (!node.name || node.name.trim().length === 0) {
            continue;
        }
        index.set(id, {
            id,
            name: node.name.trim(),
            type: node.type,
            parentId: node.parentId ?? null,
            order: node.order ?? 0,
            props: node.props ?? {},
            meta: node.meta ?? {},
        });
    }
    return index;
}

export function mapNodePath(index: Map<string, RawMapNode>, nodeId: string): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    let current: string | null = nodeId;
    let guard = 0;
    while (current && guard < 1_000 && !seen.has(current)) {
        const node = index.get(current);
        if (!node) {
            break;
        }
        seen.add(current);
        names.push(node.name);
        current = node.parentId;
        guard += 1;
    }
    return names.reverse();
}

function nodeCode(node: RawMapNode): string {
    return typeof node.meta.code === "string" ? node.meta.code : "";
}

function nodeDescription(node: RawMapNode): string {
    return typeof node.meta.description === "string" ? node.meta.description : "";
}

function toNodeView(index: Map<string, RawMapNode>, node: RawMapNode): WorkspaceNodeEntryView {
    return {
        id: node.id,
        name: node.name,
        type: node.type,
        code: nodeCode(node),
        path: mapNodePath(index, node.id).join(" / "),
        description: nodeDescription(node),
    };
}

/** 按名称、编码、id 与路径搜索总图节点；空搜索词按路径返回前 limit 项。 */
export function searchWorkspaceNodes(mapFile: string, query: string, limit: number): WorkspaceNodeEntryView[] {
    const index = readMapNodeIndex(mapFile);
    if (index.size === 0) {
        return [];
    }
    const normalized = query.trim().toLocaleLowerCase();
    const views = Array.from(index.values()).map((node) => toNodeView(index, node));
    const matched = normalized
        ? views.filter((view) =>
              [view.name, view.code, view.id, view.path, view.type].some((value) =>
                  value.toLocaleLowerCase().includes(normalized),
              ),
          )
        : views;
    matched.sort((left, right) => {
        if (normalized) {
            const leftName = left.name.toLocaleLowerCase();
            const rightName = right.name.toLocaleLowerCase();
            const leftScore = leftName.startsWith(normalized) ? 0 : leftName.includes(normalized) ? 1 : 2;
            const rightScore = rightName.startsWith(normalized) ? 0 : rightName.includes(normalized) ? 1 : 2;
            if (leftScore !== rightScore) {
                return leftScore - rightScore;
            }
        }
        return left.path.localeCompare(right.path, "zh-CN");
    });
    return matched.slice(0, limit);
}

export function nodeChildren(index: Map<string, RawMapNode>, nodeId: string): RawMapNode[] {
    const children: RawMapNode[] = [];
    for (const node of index.values()) {
        if (node.parentId === nodeId) {
            children.push(node);
        }
    }
    children.sort((left, right) => left.order - right.order || left.name.localeCompare(right.name, "zh-CN"));
    return children;
}

export function nodeMetaText(node: RawMapNode): string {
    const parts: string[] = [];
    const code = nodeCode(node);
    if (code) {
        parts.push(`编码：${code}`);
    }
    const status = typeof node.meta.status === "string" ? node.meta.status : "";
    if (status) {
        parts.push(`状态：${status}`);
    }
    const version = typeof node.meta.version === "string" ? node.meta.version : "";
    if (version) {
        parts.push(`版本：${version}`);
    }
    const description = nodeDescription(node);
    if (description) {
        parts.push(`描述：${description}`);
    }
    const tags = Array.isArray(node.meta.tags) ? node.meta.tags.filter((tag) => typeof tag === "string") : [];
    if (tags.length > 0) {
        parts.push(`标签：${tags.join("、")}`);
    }
    return parts.join("\n");
}
