import type { z } from "zod";
import { finalizeToolResult } from "./result";
import type { ToolContext, ToolDef, ToolResult } from "./types";

export const DEFAULT_TOOL_TIMEOUT_MS = 60_000;

function formatIssues(error: z.ZodError): string {
    return error.issues
        .slice(0, 5)
        .map((issue) => {
            const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
            return `${path}: ${issue.message}`;
        })
        .join("; ");
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return "未知错误";
}

/** 保留沙箱、撤销等模块主动抛出的 E_* 错误码，其余统一为 E_TOOL。 */
function errorCode(error: unknown): string {
    if (typeof error === "object" && error !== null && "code" in error) {
        const code = (error as { code?: unknown }).code;
        if (typeof code === "string" && /^E_[A-Z_]+$/.test(code)) {
            return code;
        }
    }
    return "E_TOOL";
}

/**
 * 工具执行器：
 * - 统一做 Zod 参数校验、超时与取消；
 * - 所有结果经 `finalizeToolResult` 截断、脱敏并写 artifact；
 * - 工具内部错误转换为结构化 `ToolResult`，不向 Agent 抛堆栈。
 */
export async function executeTool(
    tool: ToolDef,
    input: unknown,
    context: ToolContext,
    toolCallId: string,
): Promise<ToolResult> {
    if (context.signal.aborted) {
        return finalizeToolResult(
            {
                ok: false,
                cancelled: true,
                code: "E_CANCELLED",
                summary: `工具已取消：${tool.name}`,
            },
            context,
            toolCallId,
        );
    }

    const parsed = tool.parameters.safeParse(input);
    if (!parsed.success) {
        return finalizeToolResult(
            {
                ok: false,
                code: "E_TOOL_ARGS",
                summary: `参数校验失败：${formatIssues(parsed.error)}`,
            },
            context,
            toolCallId,
        );
    }

    const controller = new AbortController();
    const forwardAbort = (): void => controller.abort();
    context.signal.addEventListener("abort", forwardAbort, { once: true });
    const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    let timedOut = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const timeout = new Promise<ToolResult>((resolve) => {
        timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
            resolve({
                ok: false,
                code: "E_TOOL_TIMEOUT",
                summary: `工具执行超时（${Math.round(timeoutMs / 1000)}s）：${tool.name}`,
            });
        }, timeoutMs);
    });
    let resolveAborted: ((result: ToolResult) => void) | null = null;
    const onAbort = (): void => {
        cancelled = true;
        controller.abort();
        resolveAborted?.({
            ok: false,
            cancelled: true,
            code: "E_CANCELLED",
            summary: `工具已取消：${tool.name}`,
        });
    };
    const aborted = new Promise<ToolResult>((resolve) => {
        resolveAborted = resolve;
        if (context.signal.aborted) {
            onAbort();
            return;
        }
        context.signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
        const execution = tool.execute(parsed.data, { ...context, signal: controller.signal });
        const result = await Promise.race([execution, timeout, aborted]);
        if (timedOut) {
            result.code = "E_TOOL_TIMEOUT";
            result.cancelled = false;
        }
        if (cancelled) {
            result.cancelled = true;
        }
        return finalizeToolResult(result, context, toolCallId);
    } catch (error) {
        if (timedOut) {
            return finalizeToolResult(
                {
                    ok: false,
                    code: "E_TOOL_TIMEOUT",
                    summary: `工具执行超时（${Math.round(timeoutMs / 1000)}s）：${tool.name}`,
                },
                context,
                toolCallId,
            );
        }
        if (cancelled || context.signal.aborted || (error as { name?: string }).name === "AbortError") {
            return finalizeToolResult(
                {
                    ok: false,
                    cancelled: true,
                    code: "E_CANCELLED",
                    summary: `工具已取消：${tool.name}`,
                },
                context,
                toolCallId,
            );
        }
        return finalizeToolResult(
            {
                ok: false,
                code: errorCode(error),
                summary: `工具执行失败：${errorMessage(error)}`,
            },
            context,
            toolCallId,
        );
    } finally {
        if (timer) {
            clearTimeout(timer);
        }
        context.signal.removeEventListener("abort", forwardAbort);
        context.signal.removeEventListener("abort", onAbort);
    }
}
