import { spawn, spawnSync } from "node:child_process";
import { z } from "zod";
import { assertDirectory, resolveSandboxPath, resolveWorkspaceDirectory } from "./sandbox";
import { type ToolDef, type ToolResult, defineTool, throwIfAborted } from "./types";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const MAX_OUTPUT_CHARS = 200_000;
const MAX_COMMAND_CHARS = 4_000;

/** 交互式命令会占住终端，Agent 无法继续；直接拒绝并提示改用非交互参数。 */
const INTERACTIVE_COMMANDS = new Set([
    "vim",
    "vi",
    "nvim",
    "nano",
    "emacs",
    "less",
    "more",
    "top",
    "htop",
    "glances",
    "man",
    "watch",
    "tmux",
    "screen",
    "ssh",
    "ftp",
    "telnet",
    "nc",
    "ncat",
    "sftp",
    "start",
]);

interface ShellOutcome {
    code: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    cancelled: boolean;
    truncated: boolean;
    durationMs: number;
    error?: string;
}

function killProcessTree(pid: number | undefined): void {
    if (!pid) {
        return;
    }
    if (process.platform === "win32") {
        spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
        });
        return;
    }
    try {
        process.kill(-pid, "SIGKILL");
    } catch {
        try {
            process.kill(pid, "SIGKILL");
        } catch {
            // 进程可能已退出。
        }
    }
}

function runCommand(command: string, cwd: string, timeoutMs: number, signal: AbortSignal): Promise<ShellOutcome> {
    return new Promise((resolve) => {
        const startedAt = Date.now();
        const shell = process.platform === "win32" ? "powershell.exe" : process.env.SHELL || "/bin/sh";
        const args =
            process.platform === "win32" ? ["-NoProfile", "-NonInteractive", "-Command", command] : ["-lc", command];
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        let cancelled = false;
        let truncated = false;
        let settled = false;
        let timer: ReturnType<typeof setTimeout> | null = null;

        const child = spawn(shell, args, {
            cwd,
            env: process.env,
            windowsHide: true,
            detached: process.platform !== "win32",
            stdio: ["ignore", "pipe", "pipe"],
        });

        const finish = (outcome: Omit<ShellOutcome, "stdout" | "stderr" | "durationMs">): void => {
            if (settled) {
                return;
            }
            settled = true;
            if (timer) {
                clearTimeout(timer);
            }
            signal.removeEventListener("abort", onAbort);
            resolve({
                ...outcome,
                stdout,
                stderr,
                durationMs: Date.now() - startedAt,
            });
        };

        const onAbort = (): void => {
            cancelled = true;
            killProcessTree(child.pid);
        };

        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
            cancelled = true;
            killProcessTree(child.pid);
        }

        timer = setTimeout(() => {
            timedOut = true;
            killProcessTree(child.pid);
        }, timeoutMs);

        child.stdout?.setEncoding("utf8");
        child.stderr?.setEncoding("utf8");
        child.stdout?.on("data", (chunk: string) => {
            if (stdout.length + chunk.length > MAX_OUTPUT_CHARS) {
                stdout += chunk.slice(0, Math.max(0, MAX_OUTPUT_CHARS - stdout.length));
                truncated = true;
                return;
            }
            stdout += chunk;
        });
        child.stderr?.on("data", (chunk: string) => {
            if (stderr.length + chunk.length > MAX_OUTPUT_CHARS) {
                stderr += chunk.slice(0, Math.max(0, MAX_OUTPUT_CHARS - stderr.length));
                truncated = true;
                return;
            }
            stderr += chunk;
        });
        child.on("error", (error) => {
            finish({
                code: null,
                timedOut,
                cancelled,
                truncated,
                error: error.message,
            });
        });
        child.on("close", (code) => {
            finish({ code, timedOut, cancelled, truncated });
        });
    });
}

function outputContent(outcome: ShellOutcome): string {
    const parts: string[] = [];
    if (outcome.stdout.trim().length > 0) {
        parts.push(`[stdout]\n${outcome.stdout.trimEnd()}`);
    }
    if (outcome.stderr.trim().length > 0) {
        parts.push(`[stderr]\n${outcome.stderr.trimEnd()}`);
    }
    if (parts.length === 0) {
        return outcome.error ?? "（命令没有输出）";
    }
    return parts.join("\n\n");
}

function seconds(durationMs: number): string {
    return `${(durationMs / 1000).toFixed(1)}s`;
}

function buildResult(outcome: ShellOutcome): ToolResult {
    const content = outputContent(outcome);
    const data = {
        exitCode: outcome.code,
        timedOut: outcome.timedOut,
        durationMs: outcome.durationMs,
    };
    if (outcome.cancelled) {
        return {
            ok: false,
            cancelled: true,
            code: "E_CANCELLED",
            summary: `命令已取消（${seconds(outcome.durationMs)}）`,
            content,
            data,
        };
    }
    if (outcome.timedOut) {
        return {
            ok: false,
            code: "E_TOOL_TIMEOUT",
            summary: `命令超时（${seconds(outcome.durationMs)}），进程树已终止`,
            content,
            ...(outcome.truncated ? { truncated: true } : {}),
            data,
        };
    }
    if (outcome.error) {
        return {
            ok: false,
            code: "E_TOOL",
            summary: `命令启动失败：${outcome.error}`,
            data,
        };
    }
    const ok = outcome.code === 0;
    return {
        ok,
        ...(!ok ? { code: "E_TOOL_EXIT" } : {}),
        summary: ok
            ? `命令成功（退出码 0，${seconds(outcome.durationMs)}）`
            : `命令失败（退出码 ${outcome.code ?? "未知"}，${seconds(outcome.durationMs)}）`,
        content,
        ...(outcome.truncated ? { truncated: true } : {}),
        data,
    };
}

export const shellRunTool = defineTool({
    name: "shell_run",
    description:
        "在工作区内执行非交互式命令；默认 120 秒超时，超时会终止整个进程树。交互式命令（vim、top 等）会被拒绝。",
    parameters: z
        .object({
            command: z.string().trim().min(1).max(MAX_COMMAND_CHARS).describe("要执行的命令"),
            cwd: z.string().trim().min(1).max(32_767).optional().describe("工作区内的相对目录"),
            timeoutMs: z.number().int().min(1_000).max(MAX_TIMEOUT_MS).optional().describe("超时毫秒数，默认 120000"),
        })
        .strict(),
    risk: "danger",
    timeoutMs: MAX_TIMEOUT_MS + 10_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        const first = input.command
            .trim()
            .split(/\s+/)[0]
            ?.replace(/^["']|["']$/g, "")
            .toLowerCase();
        if (first && INTERACTIVE_COMMANDS.has(first)) {
            return {
                ok: false,
                code: "E_TOOL_INTERACTIVE",
                summary: `不支持交互式命令 ${first}；请改用非交互参数或脚本。`,
            };
        }
        const directory = input.cwd
            ? resolveWorkspaceDirectory(ctx.workspace.path, input.cwd)
            : resolveSandboxPath(ctx.workspace.path, ".", { mustExist: true });
        assertDirectory(directory);
        const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;

        const decision = await ctx.requestPermission({
            tool: "shell_run",
            risk: "danger",
            summary: `运行命令：${input.command}`,
            scopeKey: `shell_run:${directory.display}:${input.command}`,
            command: input.command,
            cwd: directory.display,
            danger: true,
        });
        if (decision.decision === "deny") {
            return {
                ok: false,
                denied: true,
                code: decision.source === "plan" ? "E_PLAN_READONLY" : "E_PERMISSION",
                summary: `已拒绝执行命令${decision.reason ? `：${decision.reason}` : ""}`,
            };
        }
        throwIfAborted(ctx.signal);

        const outcome = await runCommand(input.command, directory.absolute, timeoutMs, ctx.signal);
        return buildResult(outcome);
    },
});

export const SHELL_TOOLS: readonly ToolDef[] = [shellRunTool];
