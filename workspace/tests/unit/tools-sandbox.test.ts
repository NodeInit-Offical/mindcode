import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    SandboxError,
    assertDirectory,
    assertFile,
    isInsideRoot,
    resolveSandboxPath,
    resolveWorkspaceDirectory,
    toPosix,
} from "../../src/core/tools";

const cleanups: Array<() => void> = [];

function createRoot(): string {
    const home = mkdtempSync(join(tmpdir(), "mindcode-sandbox-"));
    const root = join(home, "workspace");
    mkdirSync(root, { recursive: true });
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    return root;
}

function expectSandboxError(action: () => unknown, code = "E_TOOL_SANDBOX"): void {
    try {
        action();
    } catch (error) {
        expect(error).toBeInstanceOf(SandboxError);
        expect((error as SandboxError).code).toBe(code);
        return;
    }
    throw new Error(`应当抛出 ${code}`);
}

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

describe("工具沙箱", () => {
    it("解析工作区相对与绝对路径并使用 POSIX 展示", () => {
        const root = createRoot();
        mkdirSync(join(root, "docs"));
        writeFileSync(join(root, "docs", "a.md"), "a", "utf8");

        const relativePath = resolveSandboxPath(root, "docs/a.md", { mustExist: true });
        expect(relativePath).toMatchObject({
            display: "docs/a.md",
            insideWorkspace: true,
            insideAllowPath: false,
            externalWrite: false,
        });

        const absolutePath = resolveSandboxPath(root, join(root, "docs", "a.md"), { mustExist: true });
        expect(absolutePath.display).toBe("docs/a.md");
        expect(absolutePath.absolute).toBe(relativePath.absolute);

        const rootPath = resolveSandboxPath(root, ".", { mustExist: true });
        expect(rootPath.display).toBe(".");

        expect(toPosix("a\\b\\c")).toBe("a/b/c");
        expect(isInsideRoot(root, join(root, "docs", "a.md"))).toBe(true);
        expect(isInsideRoot(root, join(root, "..", "x"))).toBe(false);
    });

    it("拒绝 .. 逃逸、绝对路径越界与非法字符", () => {
        const root = createRoot();
        const outside = join(root, "..", "outside.txt");
        writeFileSync(outside, "secret", "utf8");

        expectSandboxError(() => resolveSandboxPath(root, "../outside.txt", { mustExist: true }));
        expectSandboxError(() => resolveSandboxPath(root, outside, { mustExist: true }));
        expectSandboxError(() => resolveSandboxPath(root, ""));
        expectSandboxError(() => resolveSandboxPath(root, "bad\0path"));
    });

    it("允许目录只读访问，并标记外部写入", () => {
        const root = createRoot();
        const allowDir = join(root, "..", "shared");
        mkdirSync(allowDir, { recursive: true });
        writeFileSync(join(allowDir, "shared.txt"), "共享", "utf8");

        const allowed = resolveSandboxPath(root, join(allowDir, "shared.txt"), {
            allowPaths: [allowDir],
            mustExist: true,
        });
        expect(allowed).toMatchObject({
            insideWorkspace: false,
            insideAllowPath: true,
            externalWrite: true,
        });
        expect(allowed.display).toBe(toPosix(realpathSync.native(join(allowDir, "shared.txt"))));

        expectSandboxError(() => resolveSandboxPath(root, join(allowDir, "..", "elsewhere.txt")));
    });

    it("mustExist 与文件/目录断言返回结构化错误", () => {
        const root = createRoot();
        writeFileSync(join(root, "file.txt"), "x", "utf8");
        mkdirSync(join(root, "dir"));

        expectSandboxError(() => resolveSandboxPath(root, "missing.txt", { mustExist: true }), "E_TOOL_NOT_FOUND");
        expectSandboxError(
            () => assertFile(resolveSandboxPath(root, "missing.txt", { mustExist: false })),
            "E_TOOL_NOT_FOUND",
        );
        expectSandboxError(() => assertFile(resolveSandboxPath(root, "dir", { mustExist: true })), "E_TOOL_NOT_FILE");
        expectSandboxError(
            () => assertDirectory(resolveSandboxPath(root, "file.txt", { mustExist: true })),
            "E_TOOL_NOT_DIRECTORY",
        );
        expectSandboxError(
            () => assertDirectory(resolveSandboxPath(root, "missing", { mustExist: false })),
            "E_TOOL_NOT_DIRECTORY",
        );

        expect(() => assertFile(resolveSandboxPath(root, "file.txt", { mustExist: true }))).not.toThrow();
        expect(() => assertDirectory(resolveSandboxPath(root, "dir", { mustExist: true }))).not.toThrow();
    });

    it("Shell 工作目录必须位于工作区内，允许目录不能作为 cwd", () => {
        const root = createRoot();
        const allowDir = join(root, "..", "shared");
        mkdirSync(allowDir, { recursive: true });
        mkdirSync(join(root, "src"));

        expect(resolveWorkspaceDirectory(root, "src").display).toBe("src");
        expectSandboxError(() => resolveWorkspaceDirectory(root, allowDir), "E_TOOL_SANDBOX");
        expectSandboxError(() => resolveWorkspaceDirectory(root, "missing"), "E_TOOL_NOT_FOUND");
    });

    it("拒绝指向工作区外部的 junction/符号链接", () => {
        const root = createRoot();
        const outside = join(root, "..", "outside-dir");
        mkdirSync(outside, { recursive: true });
        writeFileSync(join(outside, "secret.txt"), "secret", "utf8");
        const link = join(root, "link");
        try {
            symlinkSync(outside, link, "junction");
        } catch {
            // 某些 Windows 环境不允许创建链接；此时跳过该用例。
            return;
        }

        expectSandboxError(() => resolveSandboxPath(root, "link/secret.txt", { mustExist: true }));
        expectSandboxError(() => resolveSandboxPath(root, "link", { mustExist: true }));
    });
});
