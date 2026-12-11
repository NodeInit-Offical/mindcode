import { z } from "zod";
import { createUlid } from "../../util/ulid";
import { hasControlCharacters } from "./text";

export const WORKSPACE_REGISTRY_VERSION = 1;
export const WORKSPACE_METADATA_VERSION = 1;
export const TRUST_INDEX_VERSION = 1;
export const TRASH_INDEX_VERSION = 1;
export const RECENT_WORKSPACE_LIMIT = 12;
export const MAX_WORKSPACE_TAGS = 20;
export const MAX_TAG_LENGTH = 40;

export type WorkspaceWarningCode =
    | "WS_REGISTRY_CORRUPT"
    | "WS_REGISTRY_FUTURE_VERSION"
    | "WS_REGISTRY_BACKUP_FAILED"
    | "WS_REGISTRY_WRITE_FAILED"
    | "WS_ENTRY_INVALID"
    | "WS_ENTRY_REPAIRED"
    | "WS_DUPLICATE_ENTRY"
    | "WS_TRASH_CORRUPT"
    | "WS_TRASH_FUTURE_VERSION"
    | "WS_TRASH_BACKUP_FAILED"
    | "WS_TRASH_WRITE_FAILED"
    | "WS_TRASH_ENTRY_INVALID"
    | "WS_TRASH_DUPLICATE_ENTRY"
    | "WS_TRASH_PATH_MISSING"
    | "WS_PATH_MISSING"
    | "WS_METADATA_CORRUPT"
    | "WS_METADATA_FUTURE_VERSION"
    | "WS_METADATA_INVALID"
    | "WS_METADATA_REPAIRED"
    | "WS_TRUST_CORRUPT"
    | "WS_TRUST_FUTURE_VERSION"
    | "WS_TRUST_BACKUP_FAILED"
    | "WS_TRUST_WRITE_FAILED"
    | "WS_TRUST_ENTRY_INVALID";

export interface WorkspaceWarning {
    code: WorkspaceWarningCode;
    message: string;
    path?: string;
}

export function workspaceWarning(code: WorkspaceWarningCode, message: string, path?: string): WorkspaceWarning {
    return path ? { code, message, path } : { code, message };
}

function noControlCharacters(value: string): boolean {
    return !hasControlCharacters(value);
}

export const workspaceKindSchema = z.enum(["design", "plain"]);
export type WorkspaceKind = z.output<typeof workspaceKindSchema>;

/** 新建 design 工作区时可选的初始总图模板；plain 工作区忽略该字段。 */
export const workspaceTemplateIdSchema = z.enum(["blank", "web-admin", "mobile-app"]);
export type WorkspaceTemplateId = z.output<typeof workspaceTemplateIdSchema>;

export const workspaceIdSchema = z
    .string()
    .regex(/^ws_[0-9A-HJKMNP-TV-Z]{26}$/, "工作区 id 必须是 ws_ 前缀的 26 位 ULID");

export const workspacePathSchema = z
    .string()
    .trim()
    .min(1, "工作区路径不能为空")
    .max(32_767, "工作区路径过长")
    .refine((value) => !value.includes("\0"), "工作区路径不能包含空字符");

export const workspaceNameSchema = z
    .string()
    .trim()
    .min(1, "工作区名称不能为空")
    .max(120, "工作区名称不能超过 120 个字符")
    .refine(noControlCharacters, "工作区名称不能包含控制字符");

export const workspaceDescriptionSchema = z
    .string()
    .trim()
    .max(2000, "工作区说明不能超过 2000 个字符")
    .refine(noControlCharacters, "工作区说明不能包含控制字符");

const workspaceTagSchema = z
    .string()
    .trim()
    .min(1, "标签不能为空")
    .max(MAX_TAG_LENGTH, `标签不能超过 ${MAX_TAG_LENGTH} 个字符`)
    .refine(noControlCharacters, "标签不能包含控制字符");

export const workspaceTagsSchema = z.array(workspaceTagSchema).max(MAX_WORKSPACE_TAGS, "标签数量不能超过 20 个");

/** 接受带 Z 或 ±hh:mm 偏移的 ISO8601 时间。 */
export const isoDateTimeSchema = z.iso.datetime({ offset: true });

export const workspaceEntrySchema = z.object({
    id: workspaceIdSchema,
    name: workspaceNameSchema,
    path: workspacePathSchema,
    kind: workspaceKindSchema,
    description: workspaceDescriptionSchema.default(""),
    tags: workspaceTagsSchema.default([]),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    lastOpenedAt: isoDateTimeSchema.nullable().default(null),
});
export type WorkspaceEntry = z.output<typeof workspaceEntrySchema>;

export const workspaceAddInputSchema = z
    .object({
        path: workspacePathSchema,
        name: workspaceNameSchema.optional(),
        kind: workspaceKindSchema.default("plain"),
        description: workspaceDescriptionSchema.default(""),
        tags: workspaceTagsSchema.default([]),
    })
    .strict();
export type WorkspaceAddInput = z.input<typeof workspaceAddInputSchema>;

export const workspaceUpdateInputSchema = z
    .object({
        name: workspaceNameSchema,
        description: workspaceDescriptionSchema,
        tags: workspaceTagsSchema,
        kind: workspaceKindSchema,
    })
    .partial()
    .strict();
export type WorkspaceUpdateInput = z.input<typeof workspaceUpdateInputSchema>;

export const workspaceRegistryFileSchema = z
    .object({
        version: z.literal(WORKSPACE_REGISTRY_VERSION),
        items: z.array(workspaceEntrySchema),
    })
    .strict();

export const trashEntrySchema = z
    .object({
        entry: workspaceEntrySchema,
        originalPath: workspacePathSchema,
        trashPath: workspacePathSchema,
        deletedAt: isoDateTimeSchema,
    })
    .strict();
export type TrashEntry = z.output<typeof trashEntrySchema>;

export const trashIndexFileSchema = z
    .object({
        version: z.literal(TRASH_INDEX_VERSION),
        items: z.array(trashEntrySchema),
    })
    .strict();

export function formatWorkspaceIssues(error: z.ZodError): string {
    return error.issues
        .map((issue) => {
            const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
            return `${path}: ${issue.message}`;
        })
        .join("; ");
}

/** 标签去空白、去 # 前缀、忽略大小写去重，最多保留 20 个。 */
export function normalizeTags(tags: readonly string[]): string[] {
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const raw of tags) {
        const tag = raw.trim().replace(/^#+/, "").trim();
        if (!tag) {
            continue;
        }
        const key = tag.toLowerCase();
        if (seen.has(key)) {
            continue;
        }
        seen.add(key);
        normalized.push(tag.slice(0, MAX_TAG_LENGTH));
        if (normalized.length >= MAX_WORKSPACE_TAGS) {
            break;
        }
    }
    return normalized;
}

/**
 * 生成 `ws_` + 26 位 Crockford Base32（48 位时间 + 80 位随机数），
 * 与 03 §9.1 的 `ws_01J...` 口径一致，不引入额外依赖。
 */
export function createWorkspaceId(nowMs: number = Date.now(), random?: Uint8Array): string {
    return createUlid("ws", nowMs, random);
}
