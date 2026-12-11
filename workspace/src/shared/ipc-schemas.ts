import { z } from "zod";
import { mapNodeIdSchema, mapOpSchema, mapWriteScopeSchema } from "../design/schema";

export const pingRequestSchema = z.object({
    message: z.string().trim().max(200).default(""),
});

export type PingPayload = z.output<typeof pingRequestSchema>;

const ipcPathSchema = z
    .string()
    .trim()
    .min(1, "路径不能为空")
    .max(32_767, "路径过长")
    .refine((value) => !value.includes("\0"), "路径不能包含空字符");

const workspaceIdSchema = z.string().regex(/^ws_[0-9A-HJKMNP-TV-Z]{26}$/, "工作区 id 必须是 ws_ 前缀的 26 位 ULID");

const workspaceDisplayNameSchema = z
    .string()
    .trim()
    .min(1, "显示名不能为空")
    .max(120, "显示名不能超过 120 个字符")
    .refine((value) => !/\p{Cc}/u.test(value), "显示名不能包含控制字符");

const workspaceTagsSchema = z
    .array(z.string().trim().min(1, "标签不能为空").max(40, "标签过长"))
    .max(20, "标签数量不能超过 20 个");

export const getInfoRequestSchema = z.undefined();

export const configGetRequestSchema = z.undefined();

export const exportDiagnosticsRequestSchema = z.undefined();

const providerIdSchema = z
    .string()
    .trim()
    .min(1, "Provider id 不能为空")
    .max(64, "Provider id 过长")
    .regex(/^[A-Za-z0-9._-]+$/, "Provider id 只能包含字母、数字、点、下划线和短横线");

const modelIdSchema = z.string().trim().min(1, "模型名不能为空").max(200, "模型名过长");

const providerPatchSchema = z
    .object({
        type: z.enum(["openai-compatible", "anthropic"]).optional(),
        baseUrl: z
            .union([z.string().trim().url("Base URL 必须是合法 URL").max(2048, "Base URL 过长"), z.null()])
            .optional(),
        models: z
            .array(modelIdSchema)
            .min(1, "至少保留一个模型")
            .max(50, "模型数量不能超过 50 个")
            .transform((values) => [...new Set(values)])
            .optional(),
        apiKeyEnv: z
            .union([
                z
                    .string()
                    .trim()
                    .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "环境变量名只能包含字母、数字和下划线")
                    .max(128, "环境变量名过长"),
                z.null(),
            ])
            .optional(),
        enabled: z.boolean().optional(),
    })
    .strict();

const permissionsPatchSchema = z
    .object({
        mode: z.enum(["ask", "auto", "yolo"]).optional(),
        allowPaths: z.array(ipcPathSchema).max(50, "允许目录不能超过 50 个").optional(),
        allow: z.array(z.string().trim().min(1).max(200)).max(100, "允许规则不能超过 100 条").optional(),
        deny: z.array(z.string().trim().min(1).max(200)).max(100, "拒绝规则不能超过 100 条").optional(),
    })
    .strict();

const providerApiKeyUpdateSchema = z
    .object({
        providerId: providerIdSchema,
        action: z.enum(["set", "clear"]),
        value: z
            .string()
            .trim()
            .min(1, "密钥不能为空")
            .max(4096, "密钥过长")
            .refine((value) => !/\p{Cc}/u.test(value), "密钥不能包含控制字符")
            .optional(),
    })
    .strict()
    .superRefine((value, context) => {
        if (value.action === "set" && !value.value) {
            context.addIssue({
                code: "custom",
                path: ["value"],
                message: "保存密钥时必须提供密钥内容",
            });
        }
        if (value.action === "clear" && value.value !== undefined) {
            context.addIssue({
                code: "custom",
                path: ["value"],
                message: "清除密钥时不能同时提供新值",
            });
        }
    });

export const configUpdateRequestSchema = z
    .object({
        defaultProvider: providerIdSchema.optional(),
        defaultModel: modelIdSchema.optional(),
        providers: z.record(providerIdSchema, providerPatchSchema).optional(),
        permissions: permissionsPatchSchema.optional(),
        apiKey: providerApiKeyUpdateSchema.optional(),
    })
    .strict()
    .refine((value) => Object.keys(value).length > 0, "至少提交一项配置修改");

export const configTestProviderRequestSchema = z
    .object({
        providerId: providerIdSchema,
        model: z.string().trim().min(1).max(200).optional(),
    })
    .strict();

const themePreferenceSchema = z.enum(["system", "light", "dark"]);
const densityPreferenceSchema = z.enum(["comfortable", "compact"]);
const mapViewPreferenceSchema = z.enum(["overview", "function", "entry", "table"]);

export const setPreferencesRequestSchema = z
    .object({
        theme: themePreferenceSchema.optional(),
        density: densityPreferenceSchema.optional(),
        sidebarCollapsed: z.boolean().optional(),
        inspectorOpen: z.boolean().optional(),
        mapView: mapViewPreferenceSchema.optional(),
    })
    .strict();

export const chooseDirectoryRequestSchema = z
    .object({
        title: z.string().trim().max(120).optional(),
        defaultPath: z.string().trim().max(32_767).optional(),
    })
    .strict()
    .default({});

const chooseFileFilterSchema = z
    .object({
        name: z.string().trim().min(1).max(120),
        extensions: z
            .array(
                z
                    .string()
                    .trim()
                    .regex(/^[a-z0-9*]+$/i, "扩展名不能带点号"),
            )
            .min(1)
            .max(20),
    })
    .strict();

export const chooseFileRequestSchema = z
    .object({
        title: z.string().trim().max(120).optional(),
        defaultPath: z.string().trim().max(32_767).optional(),
        filters: z.array(chooseFileFilterSchema).max(10).optional(),
    })
    .strict()
    .default({});

export const showItemRequestSchema = z
    .object({
        path: ipcPathSchema,
    })
    .strict();

export const prepareExampleRequestSchema = z
    .object({
        name: z.enum(["cfuq-demo"]),
    })
    .strict();

export const workspaceListRequestSchema = z
    .object({
        query: z.string().trim().max(200).optional(),
        tag: z.string().trim().max(40).optional(),
        sort: z.enum(["recent", "name", "created"]).optional(),
        limit: z.number().int().min(1).max(1000).optional(),
    })
    .strict()
    .default({});

export const workspaceCreateRequestSchema = z
    .object({
        path: ipcPathSchema,
        name: z.string().trim().min(1, "名称不能为空").max(120, "名称过长").optional(),
        description: z.string().trim().max(2000, "说明过长").default(""),
        tags: workspaceTagsSchema.default([]),
        settings: z.record(z.string(), z.unknown()).default({}),
        template: z.enum(["blank", "web-admin", "mobile-app"]).default("blank"),
    })
    .strict();

export const workspaceOpenRequestSchema = z
    .object({
        target: ipcPathSchema,
        trust: z.enum(["prompt", "trust", "read-only"]).default("prompt"),
    })
    .strict();

export const workspaceCloseRequestSchema = z
    .object({
        path: ipcPathSchema,
    })
    .strict();

export const workspaceRemoveRequestSchema = z
    .object({
        id: workspaceIdSchema,
        moveToTrash: z.boolean().default(true),
    })
    .strict();

export const workspaceRenameRequestSchema = z
    .object({
        id: workspaceIdSchema,
        name: workspaceDisplayNameSchema,
    })
    .strict();

export const workspaceRevokeTrustRequestSchema = z
    .object({
        path: ipcPathSchema,
    })
    .strict();

const workspaceSearchQuerySchema = z.string().trim().max(200, "搜索词过长").default("");

export const workspaceSearchFilesRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        query: workspaceSearchQuerySchema,
        limit: z.number().int().min(1).max(200).default(50),
    })
    .strict();

export const workspaceSearchNodesRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        query: workspaceSearchQuerySchema,
        limit: z.number().int().min(1).max(200).default(50),
    })
    .strict();

export const workspaceDescribeFilesRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        paths: z
            .array(ipcPathSchema)
            .min(1, "至少提供一个路径")
            .max(20, "一次最多解析 20 个路径")
            .transform((values) => [...new Set(values)]),
    })
    .strict();

const sessionIdSchema = z.string().regex(/^ses_[0-9A-HJKMNP-TV-Z]{26}$/, "会话 id 必须是 ses_ 前缀的 26 位 ULID");

const sessionModeSchema = z.enum(["build", "plan"]);

const sessionModelSchema = z
    .object({
        providerId: providerIdSchema,
        modelId: modelIdSchema,
    })
    .strict();

const sessionTitleSchema = z
    .string()
    .trim()
    .min(1, "会话标题不能为空")
    .max(120, "会话标题不能超过 120 个字符")
    .refine((value) => !/\p{Cc}/u.test(value), "会话标题不能包含控制字符");

const turnIdSchema = z.string().uuid("turnId 必须是 UUID");

export const sessionListRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
    })
    .strict();

export const sessionCreateRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        title: sessionTitleSchema.optional(),
        mode: sessionModeSchema.optional(),
        model: sessionModelSchema.optional(),
    })
    .strict();

export const sessionGetRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
    })
    .strict();

export const sessionSetModelRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        model: sessionModelSchema,
    })
    .strict();

export const sessionRenameRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        title: sessionTitleSchema,
    })
    .strict();

export const sessionSetModeRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        mode: sessionModeSchema,
    })
    .strict();

export const sessionRemoveRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
    })
    .strict();

export const sessionExportRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        format: z.enum(["markdown", "json"]),
    })
    .strict();

export const sessionCompactRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
    })
    .strict();

const chatReferenceInputSchema = z
    .object({
        kind: z.enum(["file", "image", "node"]),
        id: z
            .string()
            .trim()
            .min(1, "引用标识不能为空")
            .max(32_767, "引用标识过长")
            .refine((value) => !value.includes("\0"), "引用标识不能包含空字符"),
    })
    .strict();

export const chatSendRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        text: z
            .string()
            .min(1, "消息不能为空")
            .max(100_000, "单条消息不能超过 100000 个字符")
            .refine((value) => value.trim().length > 0, "消息不能只包含空白"),
        model: sessionModelSchema,
        turnId: turnIdSchema,
        references: z
            .array(chatReferenceInputSchema)
            .max(20, "单条消息最多引用 20 项")
            .transform((values) => {
                const seen = new Set<string>();
                return values.filter((value) => {
                    const key = `${value.kind}:${value.id}`;
                    if (seen.has(key)) {
                        return false;
                    }
                    seen.add(key);
                    return true;
                });
            })
            .optional(),
    })
    .strict();

export const chatRegenerateRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        sessionId: sessionIdSchema,
        model: sessionModelSchema,
        turnId: turnIdSchema,
    })
    .strict();

export const chatStopRequestSchema = z
    .object({
        turnId: turnIdSchema,
    })
    .strict();

export const chatRespondPermissionRequestSchema = z
    .object({
        requestId: z.string().trim().min(1, "requestId 不能为空").max(200, "requestId 过长"),
        decision: z.enum(["allow_once", "allow_session", "deny"]),
        reason: z.string().trim().max(2_000, "拒绝原因不能超过 2000 个字符").optional(),
        selectedOpIndexes: z.array(z.number().int().min(0).max(199)).max(200, "勾选的补丁项不能超过 200 个").optional(),
    })
    .strict();

export const historyRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
    })
    .strict();

export const mapLoadRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
    })
    .strict();

export const mapApplyPatchRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        ops: z.array(mapOpSchema).min(1, "补丁至少包含一个操作").max(200, "单个补丁最多 200 个操作"),
        scope: mapWriteScopeSchema,
        message: z.string().trim().max(500, "补丁说明不能超过 500 个字符").optional(),
        expectedRevision: z.number().int().min(0).optional(),
        expectedHash: z
            .string()
            .regex(/^[a-f0-9]{64}$/, "expectedHash 必须是 64 位小写十六进制")
            .optional(),
    })
    .strict();

export const mapValidateRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        strict: z.boolean().default(false),
    })
    .strict();

export const mapHistoryRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        limit: z.number().int().min(1).max(200).default(50),
    })
    .strict();

export const mapNodeHistoryRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        nodeId: mapNodeIdSchema,
        limit: z.number().int().min(1).max(200).default(50),
    })
    .strict();

export const mapRestoreRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        revision: z.number().int().min(0),
    })
    .strict();

export const mapExportRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        format: z.enum(["json", "markdown", "mermaid", "ddl", "png"]),
        outPath: z.string().trim().min(1, "导出路径不能为空").max(1024, "导出路径过长").optional(),
        scope: z.enum(["all", "function", "entry", "table"]).optional(),
        tableId: z.string().trim().min(1).max(128).optional(),
        pngBase64: z.string().min(1).max(48_000_000, "PNG 数据过大").optional(),
    })
    .strict();

export const mapImportRequestSchema = z
    .object({
        workspacePath: ipcPathSchema,
        filePath: z.string().trim().min(1, "导入文件不能为空").max(1024, "导入文件路径过长"),
        expectedRevision: z.number().int().min(0).optional(),
    })
    .strict();
