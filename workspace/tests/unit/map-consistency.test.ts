import { describe, expect, it } from "vitest";
import { MAP_REVIEW_CATEGORY_ORDER, buildMapReview } from "../../src/design";
import { makeValidDocument } from "./support/map-fixture";
import { REVIEW_SAMPLES } from "./support/review-samples";

function issueIdSet(ids: readonly string[]): Set<string> {
    return new Set(ids);
}

describe("总图一致性审查 · buildMapReview", () => {
    it("干净总图不产生误报", () => {
        const report = buildMapReview(makeValidDocument());

        expect(report.ok).toBe(true);
        expect(report.counts.total).toBe(0);
        expect(report.summary).toContain("未发现一致性问题");
    });

    for (const sample of REVIEW_SAMPLES) {
        it(`${sample.title}：命中 ≥5 个问题且误报 ≤10%`, () => {
            const report = buildMapReview(sample.document);
            const actual = issueIdSet(report.issues.map((issue) => issue.id));
            const expected = issueIdSet(sample.expectedIssueIds);
            const extra = [...actual].filter((id) => !expected.has(id));
            const missing = [...expected].filter((id) => !actual.has(id));

            expect(report.issues.length).toBeGreaterThanOrEqual(5);
            expect(missing).toEqual([]);
            expect(extra).toEqual([]);
            expect(actual.size).toBe(sample.expectedIssueIds.length);
            expect(extra.length / Math.max(1, actual.size)).toBeLessThanOrEqual(0.1);

            expect(report.counts.total).toBe(report.issues.length);
            expect(report.ok).toBe(false);
            expect(report.summary).toContain(`${report.issues.length} 个问题`);
        });
    }

    it("按类别排序，并提供可定位的主要节点与涉及节点", () => {
        const sample = REVIEW_SAMPLES.find((item) => item.id === "ops-backoffice");
        if (!sample) {
            throw new Error("缺少 ops-backoffice 样例");
        }
        const report = buildMapReview(sample.document);

        const categoryRanks = report.issues.map((issue) => MAP_REVIEW_CATEGORY_ORDER.indexOf(issue.category));
        expect([...categoryRanks].sort((left, right) => left - right)).toEqual(categoryRanks);

        for (const issue of report.issues) {
            expect(issue.nodeIds).toContain(issue.primaryNodeId);
            expect(sample.document.nodes[issue.primaryNodeId]).toBeDefined();
            expect(issue.evidence.length).toBeGreaterThan(0);
            expect(issue.suggestion.length).toBeGreaterThan(0);
        }

        expect(report.counts.byCategory).toEqual({
            "module-unreferenced": 3,
            "ui-unreferenced": 1,
            "table-unused": 3,
            "name-duplicate": 1,
        });
        expect(report.counts.bySeverity).toEqual({ warning: 3, info: 5 });
    });
});
