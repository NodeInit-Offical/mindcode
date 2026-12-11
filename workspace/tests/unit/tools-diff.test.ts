import { describe, expect, it } from "vitest";
import { buildUnifiedDiff } from "../../src/core/tools";

describe("统一 diff", () => {
    it("内容一致时返回空 patch", () => {
        expect(buildUnifiedDiff("a.txt", "same", "same")).toEqual({
            patch: "",
            additions: 0,
            deletions: 0,
            truncated: false,
        });
    });

    it("新增、删除与替换统计正确并包含 hunk 头", () => {
        const added = buildUnifiedDiff("src/a.ts", "a\nb", "a\nb\nc");
        expect(added.additions).toBe(1);
        expect(added.deletions).toBe(0);
        expect(added.patch).toContain("--- a/src/a.ts");
        expect(added.patch).toContain("+++ b/src/a.ts");
        expect(added.patch).toContain("@@ -1,2 +1,3 @@");
        expect(added.patch).toContain("+c");

        const removed = buildUnifiedDiff("a.txt", "a\nb\nc", "a\nc");
        expect(removed.additions).toBe(0);
        expect(removed.deletions).toBe(1);
        expect(removed.patch).toContain("-b");

        const replaced = buildUnifiedDiff("a.txt", "one\ntwo\nthree", "one\nTWO\nthree");
        expect(replaced).toMatchObject({ additions: 1, deletions: 1 });
        expect(replaced.patch).toContain("-two");
        expect(replaced.patch).toContain("+TWO");
    });

    it("相距较远的修改拆成多个 hunk，并保留上下文", () => {
        const before = Array.from({ length: 20 }, (_, index) => `line-${index + 1}`).join("\n");
        const after = before.replace("line-2", "line-two").replace("line-19", "line-nineteen");
        const diff = buildUnifiedDiff("long.txt", before, after);
        expect(diff.patch.match(/^@@/gm)).toHaveLength(2);
        expect(diff.patch).toContain(" line-1");
        expect(diff.patch).toContain("-line-2");
        expect(diff.patch).toContain("+line-two");
        expect(diff.patch).toContain("-line-19");
        expect(diff.patch).toContain("+line-nineteen");
    });

    it("CRLF 与 LF 混合输入按行比较", () => {
        const before = "a\r\nb\r\nc";
        const after = "a\nb\nc\nd";
        const diff = buildUnifiedDiff("mixed.txt", before, after);
        expect(diff.additions).toBe(1);
        expect(diff.deletions).toBe(0);
        expect(diff.patch).toContain("+d");
    });

    it("超出字符上限时截断并标记", () => {
        const before = Array.from({ length: 100 }, (_, index) => `old-${index}`).join("\n");
        const after = Array.from({ length: 100 }, (_, index) => `new-${index}`).join("\n");
        const diff = buildUnifiedDiff("big.txt", before, after, { maxChars: 120 });
        expect(diff.truncated).toBe(true);
        expect(diff.patch.length).toBeLessThanOrEqual(160);
        expect(diff.patch).toContain("diff 过长，已截断");
    });

    it("LCS 单元超限时退化为全删全增", () => {
        const diff = buildUnifiedDiff("big.txt", "a\nb\nc", "x\ny", { maxCells: 1 });
        expect(diff).toMatchObject({ additions: 2, deletions: 3 });
        expect(diff.patch).toContain("-a");
        expect(diff.patch).toContain("-c");
        expect(diff.patch).toContain("+x");
        expect(diff.patch).toContain("+y");
    });
});
