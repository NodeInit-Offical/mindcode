import type { ZodType } from "zod";
import { ZodError } from "zod";
import { ConfigError } from "../../core/config/update";
import { SessionError } from "../../core/sessions";
import { HistoryError } from "../../core/tools";
import { WorkspaceError } from "../../core/workspaces";
import { MapError } from "../../design";
import type { IpcError, IpcIssue, IpcResult } from "../../shared/ipc";
import { ChatError } from "../chat";

function zodIssues(error: ZodError): IpcIssue[] {
    return error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        message: issue.message,
    }));
}

/** 把主进程异常转换为可跨进程传输的错误信封，不泄漏堆栈。 */
export function toIpcError(error: unknown): IpcError {
    if (error instanceof ZodError) {
        return {
            code: "E_IPC",
            message: "IPC 参数校验失败",
            details: { issues: zodIssues(error) },
        };
    }
    if (error instanceof WorkspaceError) {
        return {
            code: error.code,
            message: error.message,
            ...(error.path ? { details: { path: error.path } } : {}),
        };
    }
    if (error instanceof MapError) {
        return {
            code: error.code,
            message: error.message,
            ...(error.path || error.issues.length > 0
                ? {
                      details: {
                          ...(error.path ? { path: error.path } : {}),
                          ...(error.issues.length > 0
                              ? {
                                    issues: error.issues.map((issue) => ({
                                        path: issue.path,
                                        message: `${issue.rule}：${issue.message}`,
                                    })),
                                }
                              : {}),
                      },
                  }
                : {}),
        };
    }
    if (error instanceof SessionError) {
        return {
            code: error.code,
            message: error.message,
            ...(error.path ? { details: { path: error.path } } : {}),
        };
    }
    if (error instanceof ChatError) {
        return {
            code: error.code,
            message: error.message,
        };
    }
    if (error instanceof HistoryError) {
        return {
            code: error.code,
            message: error.message,
        };
    }
    if (error instanceof ConfigError) {
        return {
            code: error.code,
            message: error.message,
            ...(error.path ? { details: { path: error.path } } : {}),
        };
    }
    if (error instanceof Error) {
        return { code: "E_INTERNAL", message: error.message || "主进程内部错误" };
    }
    return { code: "E_INTERNAL", message: "主进程内部错误" };
}

/**
 * 校验 → 执行 → 信封。非法参数不会进入业务处理。
 * 该函数不依赖 Electron，便于单测。
 */
export async function handleIpcRequest<Request, Response>(
    schema: ZodType<Request, unknown>,
    raw: unknown,
    handler: (request: Request) => Response | Promise<Response>,
): Promise<IpcResult<Response>> {
    try {
        const request = schema.parse(raw);
        const data = await handler(request);
        return { ok: true, data };
    } catch (error) {
        return { ok: false, error: toIpcError(error) };
    }
}
