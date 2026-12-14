import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    type ToolResult,
    executeTool,
    fsEditTool,
    fsGlobTool,
    fsGrepTool,
    fsListTool,
    fsReadTool,
    fsWriteTool,
} from "../../src/core/tools";
import { type ToolsFixture, createToolsFixture } from "./support/tools-fixture";

const fixtures: ToolsFixture[] = [];

function fixture(options: Parameters<typeof createToolsFixture>[0] = {}): ToolsFixture {
    const created = createToolsFixture(options);
    fixtures.push(created);
    mkdirSync(join(created.root, "docs"), { recursive: true });
    mkdirSync(join(created.root, "src"), { recursive: true });
    mkdirSync(join(created.root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(created.root, "docs", "a.txt"), "alpha\nbeta\ngamma\n", "utf8");
    writeFileSync(join(created.root, "docs", "b.md"), "Hello World\nsecond line\n", "utf8");
    writeFileSync(join(created.root, "docs", "dup.txt"), "foo and foo", "utf8");
    writeFileSync(join(created.root, "src", "app.ts"), "export const value = 1;\n", "utf8");
    writeFileSync(join(created.root, "node_modules", "pkg", "index.js"), "ignored", "utf8");
    writeFileSync(join(created.root, "bin.dat"), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(created.root, "empty.txt"), "", "utf8");
    writeFileSync(join(created.root, "large.txt"), "a".repeat(300 * 1024), "utf8");
    return created;
}

function run(
    tool: Parameters<typeof executeTool>[0],
    input: unknown,
    ctx: ToolsFixture["context"],
): Promise<ToolResult> {
    return executeTool(tool, input, ctx, "call-fs");
}

function expectFailure(result: ToolResult, code: string): void {
    expect(result).toMatchObject({ ok: false, code });
}

afterEach(() => {
    for (const created of fixtures.splice(0).reverse()) {
        created.cleanup();
    }
});

describe("文件工具 · 读取", () => {
    it("fs_read 读取文本并支持 offset/limit", async () => {
        const { context, root } = fixture();
        const full = await run(fsReadTool, { path: "docs/a.txt" }, context);
        expect(full.ok).toBe(true);
        expect(full.content).toBe("alpha\nbeta\ngamma");
        expect(full.summary).toContain("第 1-3 行，共 3 行");
        expect(full.data).toMatchObject({ path: "docs/a.txt", lines: 3, start: 1, end: 3 });

        const partial = await run(fsReadTool, { path: "docs/a.txt", offset: 2, limit: 1 }, context);
        expect(partial.ok).toBe(true);
        expect(partial.content).toBe("beta");
        expect(partial.summary).toContain("第 2-2 行");
        expect(partial.data).toMatchObject({ start: 2, end: 2 });

        const absolute = await run(fsReadTool, { path: join(root, "docs", "a.txt") }, context);
        expect(absolute.content).toBe(full.content);
    });

    it("fs_read 拒绝二进制、越界与不存在的文件", async () => {
        const { context } = fixture();
        expectFailure(await run(fsReadTool, { path: "bin.dat" }, context), "E_TOOL_BINARY");
        expectFailure(await run(fsReadTool, { path: "../secret.txt" }, context), "E_TOOL_NOT_FOUND");

        const outside = fixture();
        writeFileSync(join(outside.home, "secret.txt"), "secret", "utf8");
        expectFailure(await run(fsReadTool, { path: "../secret.txt" }, outside.context), "E_TOOL_SANDBOX");
    });

    it("fs_read 截断超大文件并写入 artifact", async () => {
        const { context, root } = fixture();
        const result = await run(fsReadTool, { path: "large.txt", limit: 5_000 }, context);
        expect(result.ok).toBe(true);
        expect(result.truncated).toBe(true);
        expect(Array.from(result.content ?? "").length).toBe(4_000);
        expect(result.artifactPath).toBe("artifacts/tool-call-fs.txt");
        expect(readFileSync(join(root, "artifacts", "tool-call-fs.txt"), "utf8")).toHaveLength(256 * 1024);
        expect(result.summary).toContain("已截断");
    });

    it("fs_read 处理空文件", async () => {
        const { context } = fixture();
        const result = await run(fsReadTool, { path: "empty.txt" }, context);
        expect(result).toMatchObject({ ok: true, content: "" });
        expect(result.summary).toContain("空文件");
    });
});

describe("文件工具 · 浏览与搜索", () => {
    it("fs_list 默认深度 1，忽略依赖目录并优先目录", async () => {
        const { context } = fixture();
        const result = await run(fsListTool, { path: "." }, context);
        expect(result.ok).toBe(true);
        const lines = (result.content ?? "").split("\n");
        expect(lines.slice(0, 2)).toEqual(["docs/", "src/"]);
        expect(lines).toContain("bin.dat (4 B)");
        expect(lines).not.toContain("node_modules/");
        expect(lines).not.toContain("docs/a.txt (18 B)");

        const deep = await run(fsListTool, { path: "docs", depth: 2 }, context);
        expect(deep.content).toContain("a.txt (17 B)");
        expect(deep.content).toContain("b.md (24 B)");
    });

    it("fs_glob 支持 ** 与限流", async () => {
        const { context } = fixture();
        const docs = await run(fsGlobTool, { pattern: "docs/**/*.md" }, context);
        expect(docs.ok).toBe(true);
        expect(docs.content).toBe("docs/b.md");

        const allMarkdown = await run(fsGlobTool, { pattern: "*.md" }, context);
        expect(allMarkdown.content).toBe("docs/b.md");

        const limited = await run(fsGlobTool, { pattern: "**/*.txt", limit: 1 }, context);
        expect(limited.truncated).toBe(true);
        expect((limited.content ?? "").split("\n")).toHaveLength(1);

        const none = await run(fsGlobTool, { pattern: "*.lock" }, context);
        expect(none.content).toBe("没有匹配的文件。");
    });

    it("fs_grep 输出文件与行号，支持 glob、大小写与非法正则", async () => {
        const { context } = fixture();
        const insensitive = await run(fsGrepTool, { pattern: "hello", glob: "docs/**/*.md" }, context);
        expect(insensitive.ok).toBe(true);
        expect(insensitive.content).toBe("docs/b.md:1: Hello World");

        const sensitive = await run(fsGrepTool, { pattern: "hello", caseSensitive: true }, context);
        expect(sensitive.content).toBe("没有匹配的内容。");

        const replaced = await run(fsGrepTool, { pattern: "beta|gamma", glob: "docs/*.txt" }, context);
        expect(replaced.content).toContain("docs/a.txt:2: beta");
        expect(replaced.content).toContain("docs/a.txt:3: gamma");

        expectFailure(await run(fsGrepTool, { pattern: "([" }, context), "E_TOOL_ARGS");
    });
});

describe("文件工具 · 写入与编辑", () => {
    it("fs_write 新建文件前请求确认并记录撤销快照", async () => {
        const { context, root, permissionRequests, changes } = fixture();
        const result = await run(fsWriteTool, { path: "notes/new.txt", content: "line1\nline2" }, context);
        expect(result.ok).toBe(true);
        expect(result.summary).toContain("已写入 notes/new.txt（+2 -0）");
        expect(readFileSync(join(root, "notes", "new.txt"), "utf8")).toBe("line1\nline2");

        expect(permissionRequests).toHaveLength(1);
        expect(permissionRequests[0]).toMatchObject({
            tool: "fs_write",
            risk: "write",
            scopeKey: "fs_write:notes/new.txt",
        });
        expect(permissionRequests[0]?.diff).toContain("+++ b/notes/new.txt");
        expect(permissionRequests[0]?.diff).toContain("+line1");

        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({
            kind: "file",
            path: realpathSync.native(join(root, "notes", "new.txt")),
            before: null,
            after: "line1\nline2",
        });
    });

    it("fs_write 覆盖文件展示完整 diff 并记录 before", async () => {
        const { context, root, permissionRequests, changes } = fixture();
        const result = await run(fsWriteTool, { path: "docs/a.txt", content: "alpha\nBETA\ngamma\n" }, context);
        expect(result.ok).toBe(true);
        expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");

        const diff = permissionRequests[0]?.diff ?? "";
        expect(diff).toContain("-beta");
        expect(diff).toContain("+BETA");
        expect(changes[0]).toMatchObject({ before: "alpha\nbeta\ngamma\n", after: "alpha\nBETA\ngamma\n" });
    });

    it("fs_write 拒绝时保持文件不变且不记录撤销", async () => {
        const { context, root, changes } = fixture({
            permission: () => ({ decision: "deny", source: "user", reason: "用户拒绝" }),
        });
        const result = await run(fsWriteTool, { path: "docs/a.txt", content: "changed" }, context);
        expect(result).toMatchObject({ ok: false, denied: true, code: "E_PERMISSION" });
        expect(result.summary).toContain("用户拒绝");
        expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
        expect(changes).toHaveLength(0);
    });

    it("plan 拒绝映射为 E_PLAN_READONLY", async () => {
        const { context } = fixture({
            permission: () => ({ decision: "deny", source: "plan", reason: "plan 模式只读" }),
        });
        const result = await run(fsWriteTool, { path: "docs/b.md", content: "x" }, context);
        expect(result).toMatchObject({ ok: false, denied: true, code: "E_PLAN_READONLY" });
    });

    it("允许目录写入按 danger 确认", async () => {
        const allowDir = join(fixture().home, "shared");
        mkdirSync(allowDir, { recursive: true });
        const { context, permissionRequests } = fixture({ allowPaths: [allowDir] });
        const target = join(allowDir, "shared.txt");
        const result = await run(fsWriteTool, { path: target, content: "共享内容" }, context);
        expect(result.ok).toBe(true);
        expect(readFileSync(target, "utf8")).toBe("共享内容");
        expect(permissionRequests[0]).toMatchObject({ risk: "danger", danger: true });
    });

    it("fs_write 拒绝目录、二进制与超大现有文件", async () => {
        const { context, root } = fixture();
        expectFailure(await run(fsWriteTool, { path: "docs", content: "x" }, context), "E_TOOL_NOT_FILE");
        expectFailure(await run(fsWriteTool, { path: "bin.dat", content: "x" }, context), "E_TOOL_BINARY");

        writeFileSync(join(root, "huge.txt"), "a".repeat(1_000_001), "utf8");
        expectFailure(await run(fsWriteTool, { path: "huge.txt", content: "x" }, context), "E_TOOL_TOO_LARGE");
    });

    it("fs_edit 唯一匹配并记录 before/after", async () => {
        const { context, root, permissionRequests, changes } = fixture();
        const result = await run(fsEditTool, { path: "docs/a.txt", oldString: "beta", newString: "BETA" }, context);
        expect(result.ok).toBe(true);
        expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("alpha\nBETA\ngamma\n");
        expect(permissionRequests[0]?.diff).toContain("-beta");
        expect(changes[0]).toMatchObject({ before: "alpha\nbeta\ngamma\n", after: "alpha\nBETA\ngamma\n" });
    });

    it("fs_edit 多处匹配默认拒绝，replaceAll 可全部替换", async () => {
        const { context, root, permissionRequests } = fixture();
        expectFailure(
            await run(fsEditTool, { path: "docs/dup.txt", oldString: "foo", newString: "bar" }, context),
            "E_TOOL_EDIT_MULTIPLE",
        );
        expect(permissionRequests).toHaveLength(0);
        expect(readFileSync(join(root, "docs", "dup.txt"), "utf8")).toBe("foo and foo");

        const replaced = await run(
            fsEditTool,
            { path: "docs/dup.txt", oldString: "foo", newString: "bar", replaceAll: true },
            context,
        );
        expect(replaced.ok).toBe(true);
        expect(readFileSync(join(root, "docs", "dup.txt"), "utf8")).toBe("bar and bar");
    });

    it("fs_edit 未命中与内容未变化", async () => {
        const { context, root, changes } = fixture();
        expectFailure(
            await run(fsEditTool, { path: "docs/a.txt", oldString: "missing", newString: "x" }, context),
            "E_TOOL_EDIT_NOT_FOUND",
        );
        const same = await run(fsEditTool, { path: "docs/a.txt", oldString: "alpha", newString: "alpha" }, context);
        expect(same).toMatchObject({ ok: true });
        expect(same.summary).toContain("内容未变化");
        expect(changes).toHaveLength(0);
        expect(readFileSync(join(root, "docs", "a.txt"), "utf8")).toBe("alpha\nbeta\ngamma\n");
    });

    it("fs_edit 拒绝二进制文件", async () => {
        const { context } = fixture();
        expectFailure(
            await run(fsEditTool, { path: "bin.dat", oldString: "a", newString: "b" }, context),
            "E_TOOL_BINARY",
        );
    });
});
