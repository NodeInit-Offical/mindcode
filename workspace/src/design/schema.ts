import { z } from "zod";
import {
    MAP_SCHEMA_VERSION,
    MAP_STORAGE_VERSION,
    type MapLinkType,
    type MapNodeType,
    type MapValidationIssue,
} from "./types";

export const MAP_NODE_TYPES = [
    "project",
    "functionModel",
    "functionGroup",
    "functionModule",
    "functionModuleRef",
    "functionPoint",
    "functionBrief",
    "acceptanceCriteria",
    "functionPointText",
    "processingLogic",
    "processingInput",
    "processingOutput",
    "processingStep",
    "functionPointRef",
    "ui",
    "uiRef",
    "uiParams",
    "uiInputParam",
    "uiOutputParam",
    "uiVariable",
    "uiRules",
    "uiEvents",
    "uiMethod",
    "uiLayout",
    "uiText",
    "entryModel",
    "entryGroup",
    "instanceModel",
    "dbModel",
    "database",
    "table",
    "column",
    "index",
] as const satisfies readonly MapNodeType[];

export const MAP_LINK_TYPES = ["navigates", "reads", "writes", "crud", "fk"] as const satisfies readonly MapLinkType[];

/** v1 节点 id：固定节点、ULID 节点与旧模板节点（t_）均保留兼容。 */
export const mapNodeIdSchema = z
    .string()
    .regex(
        /^(?:n_(?:root|func|entry|db|instances|[0-9A-HJKMNP-TV-Z]{26})|t_[a-z0-9_]{1,60})$/,
        "节点 id 必须是 n_ 前缀的 26 位 ULID（固定节点除外）",
    );

export const mapLinkIdSchema = z.string().regex(/^l_[0-9A-HJKMNP-TV-Z]{26}$/, "链接 id 必须是 l_ 前缀的 26 位 ULID");

export const mapNodeTypeSchema = z.enum(MAP_NODE_TYPES);
export const mapLinkTypeSchema = z.enum(MAP_LINK_TYPES);

/** 除制表、换行与回车外的 C0 控制字符和 DEL；用于名称/描述输入校验。 */
function hasControlCharacters(value: string): boolean {
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        if (code === 0x7f || (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
            return true;
        }
    }
    return false;
}

const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const mapNodeNameSchema = z
    .string()
    .trim()
    .min(1, "节点名称不能为空")
    .max(120, "节点名称不能超过 120 个字符")
    .refine((value) => !hasControlCharacters(value), "节点名称不能包含控制字符");

export const mapNodeMetaSchema = z
    .object({
        code: z.string().trim().max(80, "编码不能超过 80 个字符").default(""),
        status: z.string().trim().max(40, "状态不能超过 40 个字符").default("draft"),
        version: z.string().trim().max(40, "版本不能超过 40 个字符").default(""),
        description: z
            .string()
            .max(2000, "节点说明不能超过 2000 个字符")
            .refine((value) => !hasControlCharacters(value), "节点说明不能包含控制字符")
            .default(""),
        tags: z.array(z.string().trim().min(1).max(40)).max(20, "标签数量不能超过 20 个").default([]),
    })
    .passthrough();

export const mapNodeMetaPatchSchema = z
    .object({
        code: z.string().trim().max(80).optional(),
        status: z.string().trim().max(40).optional(),
        version: z.string().trim().max(40).optional(),
        description: z
            .string()
            .max(2000)
            .refine((value) => !hasControlCharacters(value), "节点说明不能包含控制字符")
            .optional(),
        tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
    })
    .passthrough();

export const mapNodeSchema = z
    .object({
        id: mapNodeIdSchema,
        type: mapNodeTypeSchema,
        name: mapNodeNameSchema,
        parentId: mapNodeIdSchema.nullable(),
        order: z.number().int().min(0, "排序必须是非负整数"),
        fixed: z.boolean(),
        props: z.record(z.string(), z.unknown()).default({}),
        meta: mapNodeMetaSchema.default({
            code: "",
            status: "draft",
            version: "",
            description: "",
            tags: [],
        }),
        createdAt: isoDateTimeSchema,
        updatedAt: isoDateTimeSchema,
    })
    .passthrough();

export const mapLinkSchema = z
    .object({
        id: mapLinkIdSchema,
        type: mapLinkTypeSchema,
        from: mapNodeIdSchema,
        to: mapNodeIdSchema,
        props: z.record(z.string(), z.unknown()).default({}),
        createdAt: isoDateTimeSchema,
        updatedAt: isoDateTimeSchema,
    })
    .passthrough();

export const mapDocumentSchema = z
    .object({
        schemaVersion: z.literal(MAP_SCHEMA_VERSION),
        revision: z.number().int().min(0, "revision 必须是非负整数"),
        rootId: mapNodeIdSchema,
        updatedAt: isoDateTimeSchema,
        nodes: z.record(mapNodeIdSchema, mapNodeSchema),
        links: z.record(mapLinkIdSchema, mapLinkSchema),
    })
    .passthrough()
    .superRefine((document, context) => {
        for (const [key, node] of Object.entries(document.nodes)) {
            if (node.id !== key) {
                context.addIssue({
                    code: "custom",
                    path: ["nodes", key, "id"],
                    message: `节点键 ${key} 与 id ${node.id} 不一致`,
                });
            }
        }
        for (const [key, link] of Object.entries(document.links)) {
            if (link.id !== key) {
                context.addIssue({
                    code: "custom",
                    path: ["links", key, "id"],
                    message: `链接键 ${key} 与 id ${link.id} 不一致`,
                });
            }
        }
        if (!document.nodes[document.rootId]) {
            context.addIssue({
                code: "custom",
                path: ["rootId"],
                message: `rootId 指向的根节点不存在：${document.rootId}`,
            });
        }
    });

export type ParsedMapDocument = z.output<typeof mapDocumentSchema>;

const storageFileSchema = z
    .string()
    .trim()
    .min(1, "文件引用不能为空")
    .max(500, "文件引用过长")
    .refine((value) => !value.includes("\\"), "文件引用必须使用 / 分隔")
    .refine((value) => !value.startsWith("/") && !/^[a-zA-Z]:/.test(value), "文件引用必须是相对路径")
    .refine((value) => !value.split("/").includes(".."), "文件引用不能包含 ..");

export const mapDetailRefSchema = z.object({
    nodeId: mapNodeIdSchema,
    file: storageFileSchema,
});

const fragmentBaseShape = {
    schemaVersion: z.literal(MAP_SCHEMA_VERSION),
    storageVersion: z.literal(MAP_STORAGE_VERSION),
    nodes: z.record(mapNodeIdSchema, mapNodeSchema).default({}),
    details: z.array(mapDetailRefSchema).max(10_000).default([]),
    links: z.record(mapLinkIdSchema, mapLinkSchema).default({}),
};

export const mapManifestSchema = z
    .object({
        schemaVersion: z.literal(MAP_SCHEMA_VERSION),
        storageVersion: z.literal(MAP_STORAGE_VERSION),
        revision: z.number().int().min(0, "revision 必须是非负整数"),
        updatedAt: isoDateTimeSchema,
        root: mapNodeSchema,
        graphs: z.object({
            function: storageFileSchema,
            entry: storageFileSchema,
            database: storageFileSchema,
        }),
        instances: z.object({
            branch: mapNodeSchema,
            items: z.array(mapDetailRefSchema).max(10_000).default([]),
        }),
    })
    .passthrough()
    .superRefine((manifest, context) => {
        if (manifest.root.id !== "n_root") {
            context.addIssue({
                code: "custom",
                path: ["root", "id"],
                message: `根节点 id 必须是 n_root：${manifest.root.id}`,
            });
        }
        if (manifest.root.type !== "project") {
            context.addIssue({ code: "custom", path: ["root", "type"], message: "根节点类型必须是 project" });
        }
        if (manifest.root.parentId !== null) {
            context.addIssue({ code: "custom", path: ["root", "parentId"], message: "根节点 parentId 必须为 null" });
        }
        if (manifest.instances.branch.id !== "n_instances") {
            context.addIssue({
                code: "custom",
                path: ["instances", "branch", "id"],
                message: `实例分支 id 必须是 n_instances：${manifest.instances.branch.id}`,
            });
        }
        if (manifest.instances.branch.type !== "instanceModel") {
            context.addIssue({
                code: "custom",
                path: ["instances", "branch", "type"],
                message: "实例分支类型必须是 instanceModel",
            });
        }
        if (manifest.instances.branch.parentId !== "n_root") {
            context.addIssue({
                code: "custom",
                path: ["instances", "branch", "parentId"],
                message: "实例分支必须直接挂在根节点下",
            });
        }
    });

export const mapGraphFragmentSchema = z
    .object({
        ...fragmentBaseShape,
        kind: z.enum(["function", "entry", "database"]),
        branch: mapNodeSchema,
    })
    .passthrough();

export const mapDetailFragmentSchema = z
    .object({
        ...fragmentBaseShape,
        kind: z.enum(["module", "functionPoint", "ui", "database", "table"]),
        node: mapNodeSchema,
    })
    .passthrough();

/** 单图写入范围：功能、入口、库表；总览不提供 scope。 */
export const mapWriteScopeSchema = z.enum(["function", "entry", "table"]);

export const newMapNodeSchema = z.object({
    id: mapNodeIdSchema.optional(),
    type: mapNodeTypeSchema,
    name: mapNodeNameSchema,
    props: z.record(z.string(), z.unknown()).optional(),
    meta: mapNodeMetaPatchSchema.optional(),
    fixed: z.boolean().optional(),
    order: z.number().int().min(0).optional(),
});

export const mapNodeUpdateSchema = z.object({
    name: mapNodeNameSchema.optional(),
    type: mapNodeTypeSchema.optional(),
    props: z.record(z.string(), z.unknown()).optional(),
    meta: mapNodeMetaPatchSchema.optional(),
    order: z.number().int().min(0).optional(),
});

export const newMapLinkSchema = z.object({
    id: mapLinkIdSchema.optional(),
    type: mapLinkTypeSchema,
    from: mapNodeIdSchema,
    to: mapNodeIdSchema,
    props: z.record(z.string(), z.unknown()).optional(),
});

export const mapOpSchema = z.discriminatedUnion("op", [
    z.object({
        op: z.literal("add"),
        parentId: mapNodeIdSchema,
        node: newMapNodeSchema,
        index: z.number().int().min(0).optional(),
    }),
    z.object({
        op: z.literal("update"),
        id: mapNodeIdSchema,
        set: mapNodeUpdateSchema,
    }),
    z.object({
        op: z.literal("move"),
        id: mapNodeIdSchema,
        parentId: mapNodeIdSchema,
        index: z.number().int().min(0).optional(),
    }),
    z.object({
        op: z.literal("remove"),
        id: mapNodeIdSchema,
        cascade: z.boolean().optional(),
    }),
    z.object({
        op: z.literal("link"),
        link: newMapLinkSchema,
    }),
    z.object({
        op: z.literal("unlink"),
        id: mapLinkIdSchema,
    }),
]);

export const mapPatchInputSchema = z.object({
    ops: z.array(mapOpSchema).min(1, "补丁至少包含一个操作").max(200, "单个补丁最多 200 个操作"),
    message: z.string().trim().max(500, "补丁说明不能超过 500 个字符").optional(),
    scope: mapWriteScopeSchema.describe("单图写入范围：function=功能图，entry=入口图，table=库表图"),
});

export const mapReadInputSchema = z.object({
    view: z.enum(["summary", "tree", "node", "links"]).default("summary"),
    id: mapNodeIdSchema.optional(),
    depth: z.number().int().min(1).max(10).default(2),
    query: z.string().trim().max(120).optional(),
});

export const mapValidateInputSchema = z.object({
    strict: z.boolean().default(false),
});

export const mapReviewCategorySchema = z.enum([
    "module-unreferenced",
    "ui-unreferenced",
    "table-unused",
    "name-duplicate",
]);

export const mapReviewInputSchema = z.object({
    categories: z.array(mapReviewCategorySchema).max(4).optional(),
    nodeId: mapNodeIdSchema.optional(),
    limit: z.number().int().min(1).max(200).default(100),
});

export const mapExportInputSchema = z.object({
    format: z.enum(["json", "markdown", "mermaid", "ddl"]),
    outPath: z.string().trim().min(1).max(1024).optional(),
});

export const mapHistoryInputSchema = z.object({
    limit: z.number().int().min(1).max(200).default(50),
});

export const mapRestoreInputSchema = z.object({
    revision: z.number().int().min(0),
});

/** 把 Zod issue 转成可读路径，供加载失败与表单错误展示。 */
export function formatMapIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => {
            const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
            return `${path}: ${issue.message}`;
        })
        .join("; ");
}

/** 把 schema issue 转成总图校验问题，定位到字段路径。 */
export function zodIssuesToMapIssues(error: z.ZodError): MapValidationIssue[] {
    return error.issues.map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
        const nodeId = issue.path[0] === "nodes" && typeof issue.path[1] === "string" ? issue.path[1] : undefined;
        const linkId = issue.path[0] === "links" && typeof issue.path[1] === "string" ? issue.path[1] : undefined;
        const field = typeof issue.path.at(-1) === "string" ? String(issue.path.at(-1)) : undefined;
        return {
            rule: "E-03",
            severity: "error",
            message: `${path}: ${issue.message}`,
            path,
            ...(nodeId ? { nodeId } : {}),
            ...(linkId ? { linkId } : {}),
            ...(field ? { field } : {}),
        };
    });
}
