import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { AGENTS_MAX_BYTES, readAgentsFile, readWorkspaceContext } from "../../src/main/chat/context-files";
import { createTemporaryMap, makeValidDocument } from "./support/map-fixture";

const cleanups: Array<() => void> = [];

afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) {
        cleanup();
    }
});

function createRoot(): string {
    const root = mkdtempSync(join(tmpdir(), "mindcode-context-files-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    return root;
}

describe("工作区上下文文件", () => {
    it("AGENTS.md 超过 8 KB 时按字节截断并提示，且不截断多字节字符", () => {
        const root = createRoot();
        writeFileSync(join(root, "AGENTS.md"), `${"规".repeat(3_000)}\n尾巴`, "utf8");

        const agents = readAgentsFile(root);
        expect(agents.exists).toBe(true);
        expect(agents.truncated).toBe(true);
        expect(agents.bytes).toBeLessThanOrEqual(AGENTS_MAX_BYTES);
        expect(agents.text).toContain("AGENTS.md 超过 8 KB");
        expect(agents.text).not.toContain("\uFFFD");
    });

    it("小文件原样读取；缺失时返回空内容", () => {
        const root = createRoot();
        writeFileSync(join(root, "AGENTS.md"), "\uFEFF# 规则\n- 先读取再修改\n", "utf8");

        const agents = readAgentsFile(root);
        expect(agents.truncated).toBe(false);
        expect(agents.text).toBe("# 规则\n- 先读取再修改");

        expect(readAgentsFile(join(root, "missing"))).toMatchObject({ exists: false, text: "" });
    });

    it("生成 L0/L1 摘要并追加聚焦节点 L2", () => {
        const temp = createTemporaryMap(makeValidDocument());
        cleanups.push(temp.cleanup);

        const result = readWorkspaceContext({ path: temp.root }, ["n_func"]);
        expect(result.mapRevision).toBe(0);
        expect(result.mapErrors).toBe(0);
        expect(result.mapWarnings).toBe(0);
        expect(result.mapSummary).toContain("总图 revision 0");
        expect(result.mapSummary).toContain("### 功能模型");
        expect(result.mapSummary).toContain("### 聚焦：功能模型");
        expect(result.mapSummary).toContain("路径：测试项目 / 功能模型");
    });
});
