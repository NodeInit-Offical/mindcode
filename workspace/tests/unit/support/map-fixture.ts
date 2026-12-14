import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInitialMapDocument } from "../../../src/core/workspaces";
import { readMapStorage, resolveMapPaths, writeMapStorage } from "../../../src/design";
import type { MapDocument, MapLink, MapNode, MapNodeMeta, MapNodeType } from "../../../src/design";

const ULID_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function makeNodeId(index: number): string {
    const suffix = String(index).padStart(4, "0");
    return `n_${suffix}${ULID_ALPHABET.repeat(3).slice(0, 22)}`;
}

export function makeLinkId(index: number): string {
    const suffix = String(index).padStart(4, "0");
    return `l_${suffix}${ULID_ALPHABET.repeat(3).slice(0, 22)}`;
}

export function makeMeta(overrides: Partial<MapNodeMeta> = {}): MapNodeMeta {
    return {
        code: "",
        status: "draft",
        version: "1.0",
        description: "",
        tags: [],
        ...overrides,
    };
}

export function makeNode(input: {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string | null;
    order: number;
    fixed?: boolean;
    props?: Record<string, unknown>;
    meta?: Partial<MapNodeMeta>;
    timestamp?: string;
}): MapNode {
    const timestamp = input.timestamp ?? "2026-12-03T00:00:00.000Z";
    return {
        id: input.id,
        type: input.type,
        name: input.name,
        parentId: input.parentId,
        order: input.order,
        fixed: input.fixed ?? false,
        props: input.props ?? {},
        meta: makeMeta(input.meta),
        createdAt: timestamp,
        updatedAt: timestamp,
    };
}

export function makeLink(input: {
    id: string;
    type: MapLink["type"];
    from: string;
    to: string;
    props?: Record<string, unknown>;
    timestamp?: string;
}): MapLink {
    const timestamp = input.timestamp ?? "2026-12-03T00:00:00.000Z";
    return {
        id: input.id,
        type: input.type,
        from: input.from,
        to: input.to,
        props: input.props ?? {},
        createdAt: timestamp,
        updatedAt: timestamp,
    };
}

/** 一份结构合法、无 error 的最小总图：固定分支 + 模块/界面实例 + 功能/入口引用 + 表。 */
export function makeValidDocument(timestamp = "2026-12-03T00:00:00.000Z"): MapDocument {
    const group = makeNodeId(1);
    const module = makeNodeId(2);
    const ui = makeNodeId(3);
    const entryGroup = makeNodeId(4);
    const database = makeNodeId(5);
    const table = makeNodeId(7);
    const columnId = makeNodeId(8);
    const moduleRef = makeNodeId(9);
    const functionUiRef = makeNodeId(10);
    const entryUiRef = makeNodeId(11);
    const nodes: Record<string, MapNode> = {
        n_root: makeNode({
            id: "n_root",
            type: "project",
            name: "测试项目",
            parentId: null,
            order: 0,
            fixed: true,
            timestamp,
        }),
        n_func: makeNode({
            id: "n_func",
            type: "functionModel",
            name: "功能模型",
            parentId: "n_root",
            order: 0,
            fixed: true,
            timestamp,
        }),
        n_entry: makeNode({
            id: "n_entry",
            type: "entryModel",
            name: "入口模型",
            parentId: "n_root",
            order: 1,
            fixed: true,
            timestamp,
        }),
        n_db: makeNode({
            id: "n_db",
            type: "dbModel",
            name: "库表模型",
            parentId: "n_root",
            order: 2,
            fixed: true,
            timestamp,
        }),
        n_instances: makeNode({
            id: "n_instances",
            type: "instanceModel",
            name: "设计实例",
            parentId: "n_root",
            order: 3,
            fixed: true,
            timestamp,
        }),
        [group]: makeNode({
            id: group,
            type: "functionGroup",
            name: "订单",
            parentId: "n_func",
            order: 0,
            timestamp,
        }),
        [module]: makeNode({
            id: module,
            type: "functionModule",
            name: "订单管理",
            parentId: "n_instances",
            order: 0,
            meta: { code: "OrderController" },
            timestamp,
        }),
        [moduleRef]: makeNode({
            id: moduleRef,
            type: "functionModuleRef",
            name: "订单管理",
            parentId: group,
            order: 0,
            props: { instanceId: module },
            timestamp,
        }),
        [ui]: makeNode({
            id: ui,
            type: "ui",
            name: "订单列表",
            parentId: "n_instances",
            order: 1,
            props: { route: "/orders", layout: "table", auth: "login" },
            meta: { code: "OrderList" },
            timestamp,
        }),
        [functionUiRef]: makeNode({
            id: functionUiRef,
            type: "uiRef",
            name: "订单列表",
            parentId: group,
            order: 1,
            props: { instanceId: ui },
            timestamp,
        }),
        [entryGroup]: makeNode({
            id: entryGroup,
            type: "entryGroup",
            name: "管理后台",
            parentId: "n_entry",
            order: 0,
            timestamp,
        }),
        [entryUiRef]: makeNode({
            id: entryUiRef,
            type: "uiRef",
            name: "订单列表",
            parentId: entryGroup,
            order: 0,
            props: { instanceId: ui },
            timestamp,
        }),
        [database]: makeNode({
            id: database,
            type: "database",
            name: "主库",
            parentId: "n_db",
            order: 0,
            props: { code: "main", dbms: "MYSQL" },
            timestamp,
        }),
        [table]: makeNode({
            id: table,
            type: "table",
            name: "订单表",
            parentId: database,
            order: 0,
            props: { physicalName: "t_order" },
            meta: { code: "t_order" },
            timestamp,
        }),
        [columnId]: makeNode({
            id: columnId,
            type: "column",
            name: "id",
            parentId: table,
            order: 0,
            props: { name: "id", dataType: "bigint", primaryKey: true, nullable: false },
            timestamp,
        }),
    };
    return {
        schemaVersion: 3,
        revision: 0,
        rootId: "n_root",
        updatedAt: timestamp,
        nodes,
        links: {
            [makeLinkId(1)]: makeLink({
                id: makeLinkId(1),
                type: "reads",
                from: ui,
                to: table,
                timestamp,
            }),
            [makeLinkId(2)]: makeLink({
                id: makeLinkId(2),
                type: "crud",
                from: module,
                to: table,
                props: { create: true, read: true, update: true, delete: false },
                timestamp,
            }),
        },
    };
}

/** 1000+ 节点的总图夹具：20 个功能分组 × 10 个模块 × 4 个界面。 */
export function makeLargeDocument(): MapDocument {
    const document = makeValidDocument();
    const groupCount = 20;
    const moduleCount = 10;
    const uiCount = 4;
    let nodeIndex = 100;
    for (let groupIndex = 0; groupIndex < groupCount; groupIndex += 1) {
        const groupId = makeNodeId(nodeIndex);
        nodeIndex += 1;
        document.nodes[groupId] = makeNode({
            id: groupId,
            type: "functionGroup",
            name: `性能分组 ${groupIndex}`,
            parentId: "n_func",
            order: groupIndex + 1,
        });
        for (let moduleIndex = 0; moduleIndex < moduleCount; moduleIndex += 1) {
            const moduleId = makeNodeId(nodeIndex);
            nodeIndex += 1;
            document.nodes[moduleId] = makeNode({
                id: moduleId,
                type: "functionModule",
                name: `性能模块 ${groupIndex}-${moduleIndex}`,
                parentId: groupId,
                order: moduleIndex,
            });
            for (let uiIndex = 0; uiIndex < uiCount; uiIndex += 1) {
                const uiId = makeNodeId(nodeIndex);
                nodeIndex += 1;
                document.nodes[uiId] = makeNode({
                    id: uiId,
                    type: "ui",
                    name: `性能界面 ${groupIndex}-${moduleIndex}-${uiIndex}`,
                    parentId: groupId,
                    order: moduleCount + moduleIndex * uiCount + uiIndex,
                    props: { route: `/perf/${groupIndex}/${moduleIndex}/${uiIndex}` },
                });
            }
        }
    }
    return document;
}

export interface TemporaryMap {
    root: string;
    mapFile: string;
    document: MapDocument;
    cleanup(): void;
}

export function createTemporaryMap(document: MapDocument = makeValidDocument()): TemporaryMap {
    const root = mkdtempSync(join(tmpdir(), "mindcode-map-"));
    const paths = resolveMapPaths(root);
    writeMapStorage(paths, document);
    return {
        root,
        mapFile: paths.mapFile,
        document,
        cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
}

export function readMapFile(mapFile: string): MapDocument {
    const root = dirname(dirname(mapFile));
    return readMapStorage(resolveMapPaths(root)).document;
}

export function makeInitialDocument(): MapDocument {
    return createInitialMapDocument({
        name: "存储测试",
        now: new Date("2026-12-03T00:00:00.000Z"),
    }) as MapDocument;
}
