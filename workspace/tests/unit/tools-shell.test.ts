import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { executeTool, shellRunTool } from "../../src/core/tools";
import { type ToolsFixture, createToolsFixture } from "./support/tools-fixture";

const fixtures: ToolsFixture[] = [];
const isWindows = process.platform === "win32";

function fixture(options: Parameters<typeof createToolsFixture>[0] = {}): ToolsFixture {
    const created = createToolsFixture(options);
    mkdirSync(join(created.root, "docs"), { recursive: true });
    fixtures.push(created);
    return created;
}

async function runShell(input: Record<string, unknown>, ctx: ToolsFixture["context"], signal?: AbortSignal) {
    return executeTool(shellRunTool, input, signal ? { ...ctx, signal } : ctx, "call-shell");
}

afterEach(() => {
    for (const created of fixtures.splice(0).reverse()) {
        created.cleanup();
    }
});

describe("Shell 工具", () => {
    it("拒绝交互式命令且不请求权限", async () => {
        const { context, permissionRequests } = fixture();
        const result = await runShell({ command: "vim note.txt" }, context);
        expect(result).toMatchObject({ ok: false, code: "E_TOOL_INTERACTIVE" });
        expect(result.summary).toContain("交互式命令");
        expect(permissionRequests).toHaveLength(0);
    });

    it("权限拒绝时不执行命令", async () => {
        const { context } = fixture({
            permission: () => ({ decision: "deny", source: "user", reason: "不允许执行" }),
        });
        const result = await runShell({ command: "exit 0" }, context);
        expect(result).toMatchObject({ ok: false, denied: true, code: "E_PERMISSION" });
        expect(result.summary).toContain("不允许执行");
    });

    it("在工作区目录执行命令并返回 stdout", async () => {
        const { context, permissionRequests } = fixture();
        const script = isWindows ? "Write-Output (Get-Location).Path" : "pwd";
        const result = await runShell({ command: script, cwd: "docs" }, context);
        expect(result.ok).toBe(true);
        expect(result.content).toContain("docs");
        expect(result.summary).toContain("命令成功");
        expect(result.data).toMatchObject({ exitCode: 0, timedOut: false });
        expect(permissionRequests[0]).toMatchObject({ tool: "shell_run", risk: "danger", danger: true });
        expect(permissionRequests[0]?.cwd).toBe("docs");
    });

    it("非零退出码返回失败与退出码", async () => {
        const { context } = fixture();
        const result = await runShell({ command: "exit 3" }, context);
        expect(result).toMatchObject({ ok: false, code: "E_TOOL_EXIT" });
        expect(result.summary).toContain("退出码 3");
        expect(result.data).toMatchObject({ exitCode: 3 });
    });

    it("超时终止命令并返回 E_TOOL_TIMEOUT", async () => {
        const { context } = fixture();
        const script = isWindows ? "Start-Sleep -Seconds 15" : "sleep 15";
        const started = Date.now();
        const result = await runShell({ command: script, timeoutMs: 1_000 }, context);
        expect(result).toMatchObject({ ok: false, code: "E_TOOL_TIMEOUT" });
        expect(result.summary).toContain("进程树已终止");
        expect(Date.now() - started).toBeLessThan(8_000);
    }, 20_000);

    it("取消信号终止命令并返回 cancelled", async () => {
        const { context } = fixture();
        const controller = new AbortController();
        const script = isWindows ? "Start-Sleep -Seconds 10" : "sleep 10";
        const pending = runShell({ command: script }, context, controller.signal);
        setTimeout(() => controller.abort(), 150);
        const result = await pending;
        expect(result.ok).toBe(false);
        expect(result.cancelled).toBe(true);
        expect(result.code).toBe("E_CANCELLED");
    });

    it("工作目录越界被拒绝，允许目录不能作为 cwd", async () => {
        const allowDir = join(fixture().home, "shared");
        mkdirSync(allowDir, { recursive: true });
        const { context } = fixture({ allowPaths: [allowDir] });
        const up = await runShell({ command: "exit 0", cwd: ".." }, context);
        expect(up).toMatchObject({ ok: false, code: "E_TOOL_SANDBOX" });

        const external = await runShell({ command: "exit 0", cwd: allowDir }, context);
        expect(external).toMatchObject({ ok: false, code: "E_TOOL_SANDBOX" });
    });

    it("超长输出截断并写入 artifact", async () => {
        const { context, root } = fixture();
        const script = isWindows
            ? 'node -e "process.stdout.write(String.fromCharCode(97).repeat(250000))"'
            : "node -e \"process.stdout.write('a'.repeat(250000))\"";
        const result = await runShell({ command: script }, context);
        expect(result.ok).toBe(true);
        expect(result.truncated).toBe(true);
        expect(Array.from(result.content ?? "")).toHaveLength(4_000);
        expect(result.artifactPath).toBe("artifacts/tool-call-shell.txt");
        const artifact = readFileSync(join(root, "artifacts", "tool-call-shell.txt"), "utf8");
        expect(artifact.startsWith("[stdout]\n")).toBe(true);
        expect(artifact.length).toBe("[stdout]\n".length + 200_000);
    }, 20_000);
});
