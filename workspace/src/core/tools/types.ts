import type { z } from "zod";
import type { GenerationOutlineResponse } from "../../design";
import type { MapPatchReview } from "../../design/patch-review";

/** 工具风险分级（03 §12.1 / §15.2）。 */
export type ToolRisk = "read" | "write" | "danger";

export type PermissionDecision = "allow_once" | "allow_session" | "deny";

/** 权限判定来源，用于会话事件留痕与 UI 解释。 */
export type PermissionSource = "auto" | "session" | "rule" | "user" | "plan" | "timeout" | "abort";

export interface PermissionDecisionResult {
    decision: PermissionDecision;
    /** 拒绝原因；允许时可选。 */
    reason?: string;
    source: PermissionSource;
    /**
     * 补丁审阅面板回传的操作索引；仅 `map_patch` / `map_generate` 使用。
     * 省略表示应用全部操作；空数组表示用户未选中任何变更。
     */
    selectedOpIndexes?: number[];
}

export interface ToolPermissionRequest {
    tool: string;
    risk: ToolRisk;
    /** 一句话说明，例如“写入 src/a.ts（+18 -3）”。 */
    summary: string;
    scopeKey: string;
    /** 文件写入/编辑的完整 unified diff。 */
    diff?: string;
    /** Shell 命令原文。 */
    command?: string;
    cwd?: string;
    /** 工作区外写入等需要按 danger 对待的操作。 */
    danger?: boolean;
    /** 需要用户输入确认短语（目前仅 yolo 首次启用）。 */
    requirePhrase?: string;
    /** 总图补丁审阅数据；仅总图写入工具提供，用于逐项勾选与部分应用。 */
    patchReview?: MapPatchReview;
}

export interface ToolPermissionView extends ToolPermissionRequest {
    id: string;
    turnId: string;
    sessionId: string;
    toolCallId: string;
    /** ISO 时间；超时后后端自动拒绝。 */
    expiresAt?: string;
}

export interface ToolWorkspace {
    path: string;
    kind: "design" | "plain";
}

/** 需求 → 提纲的模型请求；由主进程注入真实 Provider，工具本身不持有密钥。 */
export interface ToolGenerationOutlineRequest {
    requirement: string;
    title?: string;
    existingSummary?: string;
    maxNodes?: number;
    signal: AbortSignal;
}

/** 写入前快照；用于文件/总图统一撤销栈。 */
export interface ToolFileChange {
    kind: "file" | "map";
    /** 绝对路径。 */
    path: string;
    label: string;
    /** null 表示文件原本不存在。 */
    before: string | null;
    /** null 表示操作后文件不存在（当前文件工具不会产生）。 */
    after: string | null;
}

export interface ToolContext {
    workspace: ToolWorkspace;
    /** `permissions.allowPaths` 中的额外可读目录；写入仍按 danger 逐次确认。 */
    allowPaths?: readonly string[];
    artifactsDir: string;
    signal: AbortSignal;
    requestPermission(request: ToolPermissionRequest): Promise<PermissionDecisionResult>;
    recordChange(change: ToolFileChange): void;
    /** 可选：注入模型提纲生成；缺省时 `map_generate` 使用本地确定性解析。 */
    generateMapOutline?(request: ToolGenerationOutlineRequest): Promise<GenerationOutlineResponse>;
    redact(text: string): string;
    now(): Date;
}

export interface ToolResult {
    ok: boolean;
    /** ≤200 字，供模型与卡片使用。 */
    summary: string;
    /** 默认 ≤4000 字；超出后由执行器写入 artifact。 */
    content?: string;
    data?: unknown;
    artifactPath?: string;
    truncated?: boolean;
    /** 权限拒绝或 plan 模式拦截。 */
    denied?: boolean;
    /** 用户停止/超时导致的取消。 */
    cancelled?: boolean;
    /** 结构化错误码，例如 `E_TOOL_TIMEOUT`、`E_TOOL_EDIT_MULTIPLE`。 */
    code?: string;
}

/** 工具作者使用的强类型定义；注册表内部通过 `defineTool` 擦除泛型。 */
export interface ToolSpec<I> {
    name: string;
    description: string;
    parameters: z.ZodType<I>;
    risk: ToolRisk;
    timeoutMs?: number;
    execute(input: I, ctx: ToolContext): Promise<ToolResult>;
}

/** 注册表保存的类型擦除工具定义。 */
export interface ToolDef {
    name: string;
    description: string;
    parameters: z.ZodType<unknown>;
    risk: ToolRisk;
    timeoutMs?: number;
    execute(input: unknown, ctx: ToolContext): Promise<ToolResult>;
}

export function defineTool<I>(spec: ToolSpec<I>): ToolDef {
    return {
        name: spec.name,
        description: spec.description,
        parameters: spec.parameters as z.ZodType<unknown>,
        risk: spec.risk,
        ...(spec.timeoutMs !== undefined ? { timeoutMs: spec.timeoutMs } : {}),
        execute: (input, ctx) => spec.execute(input as I, ctx),
    };
}

export interface ToolSchema {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
}

export function abortError(): Error {
    const error = new Error("操作已取消");
    error.name = "AbortError";
    return error;
}

export function throwIfAborted(signal: AbortSignal): void {
    if (signal.aborted) {
        throw abortError();
    }
}
