import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { prepareExample } from "../../src/main/examples";

const temporaryDirectories: string[] = [];
const EXAMPLES_ROOT = join(process.cwd(), "resources", "examples");

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-example-"));
    temporaryDirectories.push(directory);
    return directory;
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("随包示例复制", () => {
    it("复制 CFUQ 示例时只保留 workspace.json 与 design/", () => {
        const documents = createTemporaryDirectory();
        const result = prepareExample({
            name: "cfuq-demo",
            examplesRoot: EXAMPLES_ROOT,
            documentsDirectory: documents,
        });

        expect(result.created).toBe(true);
        expect(result.path).toBe(join(documents, "MindCode Examples", "cfuq-demo"));
        expect(existsSync(join(result.path, "workspace.json"))).toBe(true);
        expect(existsSync(join(result.path, "design", "map.json"))).toBe(true);
        expect(existsSync(join(result.path, "sessions"))).toBe(false);
        expect(existsSync(join(result.path, "artifacts"))).toBe(false);
        expect(existsSync(join(result.path, ".mindcode"))).toBe(false);
        expect(existsSync(join(result.path, "design", "history"))).toBe(false);
    });

    it("排除 design/history 与隐藏运行目录", () => {
        const root = createTemporaryDirectory();
        const examplesRoot = join(root, "examples");
        const source = join(examplesRoot, "cfuq-demo");
        mkdirSync(join(source, "design", "model"), { recursive: true });
        mkdirSync(join(source, "design", "history"), { recursive: true });
        mkdirSync(join(source, "design", ".mindcode"), { recursive: true });
        writeFileSync(join(source, "workspace.json"), JSON.stringify({ name: "示例" }), "utf8");
        writeFileSync(join(source, "design", "map.json"), JSON.stringify({ schemaVersion: 3 }), "utf8");
        writeFileSync(join(source, "design", "model", "a.json"), "{}", "utf8");
        writeFileSync(join(source, "design", "history", "rev.json"), "{}", "utf8");
        writeFileSync(join(source, "design", ".mindcode", "cache.json"), "{}", "utf8");
        writeFileSync(join(source, "sessions.jsonl"), "{}", "utf8");

        const result = prepareExample({
            name: "cfuq-demo",
            examplesRoot,
            documentsDirectory: join(root, "documents"),
        });

        expect(existsSync(join(result.path, "design", "map.json"))).toBe(true);
        expect(existsSync(join(result.path, "design", "model", "a.json"))).toBe(true);
        expect(existsSync(join(result.path, "design", "history"))).toBe(false);
        expect(existsSync(join(result.path, "design", ".mindcode"))).toBe(false);
        expect(existsSync(join(result.path, "sessions.jsonl"))).toBe(false);
    });

    it("目标已存在时复用且不覆盖用户修改", () => {
        const documents = createTemporaryDirectory();
        const target = join(documents, "MindCode Examples", "cfuq-demo");
        mkdirSync(target, { recursive: true });
        writeFileSync(join(target, "workspace.json"), "user-content", "utf8");

        const result = prepareExample({
            name: "cfuq-demo",
            examplesRoot: EXAMPLES_ROOT,
            documentsDirectory: documents,
        });

        expect(result).toEqual({ path: target, created: false });
        expect(readFileSync(join(target, "workspace.json"), "utf8")).toBe("user-content");
    });

    it("源示例缺失时给出明确错误", () => {
        const root = createTemporaryDirectory();
        expect(() =>
            prepareExample({
                name: "cfuq-demo",
                examplesRoot: join(root, "missing"),
                documentsDirectory: join(root, "documents"),
            }),
        ).toThrow(/示例资源缺失或不完整/);
    });
});
