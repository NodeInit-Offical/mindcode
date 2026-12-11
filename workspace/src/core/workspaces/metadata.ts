import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { atomicWriteFile } from "../../util/atomic-write";
import { detectWorkspaceKind, resolveWorkspaceLayout } from "./layout";
import { defaultWorkspaceName } from "./paths";
import {
    WORKSPACE_METADATA_VERSION,
    type WorkspaceKind,
    type WorkspaceWarning,
    isoDateTimeSchema,
    normalizeTags,
    workspaceDescriptionSchema,
    workspaceKindSchema,
    workspaceNameSchema,
    workspaceTagsSchema,
    workspaceWarning,
} from "./schema";
import { stripControlCharacters } from "./text";

export const workspaceMetadataSchema = z.object({
    schemaVersion: z.literal(WORKSPACE_METADATA_VERSION),
    kind: workspaceKindSchema,
    name: workspaceNameSchema,
    description: workspaceDescriptionSchema.default(""),
    tags: workspaceTagsSchema.default([]),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    settings: z.record(z.string(), z.unknown()).default({}),
});
export type WorkspaceMetadata = z.output<typeof workspaceMetadataSchema>;

export type WorkspaceMetadataStatus = "missing" | "loaded" | "repaired" | "corrupt" | "future";

export interface WorkspaceMetadataState {
    status: WorkspaceMetadataStatus;
    metadata: WorkspaceMetadata | null;
    /** 原始对象，升级/保存时用于保留未知字段。 */
    raw: Record<string, unknown> | null;
    readOnly: boolean;
    warnings: WorkspaceWarning[];
}

export interface ReadWorkspaceMetadataOptions {
    now?: Date;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizedIso(value: unknown, fallback: string): { value: string; repaired: boolean } {
    if (typeof value === "string") {
        const trimmed = value.trim();
        if (isoDateTimeSchema.safeParse(trimmed).success) {
            return { value: trimmed, repaired: trimmed !== value };
        }
    }
    return { value: fallback, repaired: true };
}

/**
 * 读取 `workspace.json`。
 * - 缺失：返回 missing，由创建/接管流程初始化；
 * - 损坏或更高版本：只读，不覆盖用户文件；
 * - 字段缺失：内存中补默认值并标 repaired，写回由调用方决定。
 */
export function readWorkspaceMetadata(
    root: string,
    options: ReadWorkspaceMetadataOptions = {},
): WorkspaceMetadataState {
    const paths = resolveWorkspaceLayout(root);
    const now = options.now ?? new Date();
    let rawText: string;
    try {
        rawText = readFileSync(paths.metadataFile, "utf8").replace(/^\uFEFF/, "");
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return { status: "missing", metadata: null, raw: null, readOnly: false, warnings: [] };
        }
        return {
            status: "corrupt",
            metadata: null,
            raw: null,
            readOnly: true,
            warnings: [
                workspaceWarning(
                    "WS_METADATA_CORRUPT",
                    `无法读取 workspace.json：${(error as Error).message}`,
                    paths.metadataFile,
                ),
            ],
        };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawText);
    } catch (error) {
        return {
            status: "corrupt",
            metadata: null,
            raw: null,
            readOnly: true,
            warnings: [
                workspaceWarning(
                    "WS_METADATA_CORRUPT",
                    `workspace.json 不是合法 JSON：${(error as Error).message}`,
                    paths.metadataFile,
                ),
            ],
        };
    }
    if (!isPlainObject(parsed)) {
        return {
            status: "corrupt",
            metadata: null,
            raw: null,
            readOnly: true,
            warnings: [
                workspaceWarning("WS_METADATA_CORRUPT", "workspace.json 根节点必须是 JSON 对象", paths.metadataFile),
            ],
        };
    }

    const version = parsed.schemaVersion;
    if (typeof version === "number" && Number.isInteger(version) && version > WORKSPACE_METADATA_VERSION) {
        return {
            status: "future",
            metadata: null,
            raw: parsed,
            readOnly: true,
            warnings: [
                workspaceWarning(
                    "WS_METADATA_FUTURE_VERSION",
                    `workspace.json 版本 ${version} 高于当前支持的 ${WORKSPACE_METADATA_VERSION}，已按只读处理`,
                    paths.metadataFile,
                ),
            ],
        };
    }
    if (version !== undefined && (typeof version !== "number" || !Number.isInteger(version) || version < 0)) {
        return {
            status: "corrupt",
            metadata: null,
            raw: parsed,
            readOnly: true,
            warnings: [
                workspaceWarning(
                    "WS_METADATA_INVALID",
                    "workspace.json 的 schemaVersion 必须是非负整数",
                    paths.metadataFile,
                ),
            ],
        };
    }

    let repaired = version !== WORKSPACE_METADATA_VERSION;
    const fallbackTime = now.toISOString();

    const kind: WorkspaceKind =
        parsed.kind === "design" || parsed.kind === "plain" ? parsed.kind : detectWorkspaceKind(root);
    repaired ||= kind !== parsed.kind;

    const name = (() => {
        if (typeof parsed.name === "string") {
            const trimmed = stripControlCharacters(parsed.name).trim().slice(0, 120);
            if (trimmed) {
                return { value: trimmed, repaired: trimmed !== parsed.name };
            }
        }
        return { value: defaultWorkspaceName(root), repaired: true };
    })();
    repaired ||= name.repaired;

    const description = (() => {
        if (typeof parsed.description === "string") {
            const trimmed = parsed.description.trim().slice(0, 2000);
            return { value: trimmed, repaired: trimmed !== parsed.description };
        }
        return { value: "", repaired: parsed.description !== undefined };
    })();
    repaired ||= description.repaired;

    const tags = (() => {
        const rawTags = parsed.tags;
        if (!Array.isArray(rawTags)) {
            return { value: [], repaired: rawTags !== undefined };
        }
        const strings = rawTags.filter((item): item is string => typeof item === "string");
        const normalized = normalizeTags(strings);
        const changed =
            strings.length !== rawTags.length ||
            normalized.length !== rawTags.length ||
            normalized.some((tag, index) => tag !== rawTags[index]);
        return { value: normalized, repaired: changed };
    })();
    repaired ||= tags.repaired;

    const createdAt = normalizedIso(parsed.createdAt, fallbackTime);
    repaired ||= createdAt.repaired;
    const updatedAt = normalizedIso(parsed.updatedAt, createdAt.value);
    repaired ||= updatedAt.repaired;

    const settings = isPlainObject(parsed.settings) ? parsed.settings : {};
    repaired ||= !isPlainObject(parsed.settings);

    const candidate = {
        schemaVersion: WORKSPACE_METADATA_VERSION,
        kind,
        name: name.value,
        description: description.value,
        tags: tags.value,
        createdAt: createdAt.value,
        updatedAt: updatedAt.value,
        settings,
    };
    const validated = workspaceMetadataSchema.safeParse(candidate);
    if (!validated.success) {
        return {
            status: "corrupt",
            metadata: null,
            raw: parsed,
            readOnly: true,
            warnings: [
                workspaceWarning(
                    "WS_METADATA_INVALID",
                    `workspace.json 字段校验失败：${validated.error.issues
                        .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
                        .join("; ")}`,
                    paths.metadataFile,
                ),
            ],
        };
    }

    return {
        status: repaired ? "repaired" : "loaded",
        metadata: validated.data,
        raw: parsed,
        readOnly: false,
        warnings: repaired
            ? [
                  workspaceWarning(
                      "WS_METADATA_REPAIRED",
                      "workspace.json 缺少或非法字段已按默认值修复",
                      paths.metadataFile,
                  ),
              ]
            : [],
    };
}

export interface WriteWorkspaceMetadataOptions {
    /** 原始对象，用于保留未知字段。 */
    extra?: Record<string, unknown> | null;
}

export function writeWorkspaceMetadata(
    root: string,
    metadata: WorkspaceMetadata,
    options: WriteWorkspaceMetadataOptions = {},
): void {
    const validated = workspaceMetadataSchema.parse(metadata);
    const paths = resolveWorkspaceLayout(root);
    atomicWriteFile(paths.metadataFile, `${JSON.stringify({ ...options.extra, ...validated }, null, 2)}\n`);
}

/** 升级前备份 workspace.json；失败时调用方必须中止。 */
export function backupWorkspaceMetadata(root: string): string {
    const paths = resolveWorkspaceLayout(root);
    copyFileSync(paths.metadataFile, paths.metadataBackupFile);
    return paths.metadataBackupFile;
}

export function workspaceMetadataPath(root: string): string {
    return join(root, "workspace.json");
}
