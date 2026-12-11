import { IpcCallError } from "../../../shared/ipc";
import type { ShellError } from "./types";

export function toShellError(error: unknown): ShellError {
    if (error instanceof IpcCallError) {
        const issues = error.details?.issues?.map((issue) => `${issue.path || "(root)"}: ${issue.message}`);
        return {
            code: error.code,
            message: error.message,
            detail: issues?.length ? issues.join("\n") : error.details?.path,
        };
    }
    if (error instanceof Error) {
        return { code: "E_RENDERER", message: error.message || "界面操作失败" };
    }
    return { code: "E_UNKNOWN", message: "未知错误" };
}

/** Windows 路径比较忽略大小写与分隔符；POSIX 也按忽略大小写处理，避免重复会话。 */
export function sameWorkspacePath(a: string | null | undefined, b: string | null | undefined): boolean {
    const normalize = (value: string | null | undefined): string =>
        (value ?? "").replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
    const left = normalize(a);
    return left.length > 0 && left === normalize(b);
}

export function errorNotice(
    title: string,
    error: unknown,
    retry?: () => void,
): {
    tone: "danger";
    title: string;
    detail: string;
    actionLabel?: string;
    action?: () => void;
} {
    const detail = toShellError(error);
    return {
        tone: "danger",
        title,
        detail: detail.detail ? `${detail.message}\n${detail.detail}` : detail.message,
        ...(retry ? { actionLabel: "重试", action: retry } : {}),
    };
}
