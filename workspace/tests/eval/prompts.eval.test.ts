import { describe, expect, it } from "vitest";
import { EVAL_CASES } from "./cases";
import { BASELINE_PATH, buildReport, compareBaseline, readBaseline, writeBaseline, writeReports } from "./report";
import { failedCase, summarizeCase } from "./support/scoring";
import type { EvalCaseObservation, EvalCaseResult } from "./types";

const UPDATE_BASELINE = process.env.MINDCODE_EVAL_UPDATE === "1";

function failureMessage(report: ReturnType<typeof buildReport>): string {
    const lines = [`总分 ${report.overall.toFixed(1)}，结论未通过。`];
    for (const failure of report.failedChecks) {
        lines.push(`${failure.caseId}/${failure.checkId}：${failure.detail ?? failure.label}`);
    }
    if (!report.updateBaseline) {
        for (const issue of report.regression.issues) {
            lines.push(`回归 ${issue.caseId}：${issue.message}`);
        }
    }
    return lines.join("\n");
}

describe("T5-06 提示词评测", () => {
    it("10 条脚本化用例达到基线且关键用例不回归", async () => {
        expect(EVAL_CASES).toHaveLength(10);
        const startedAt = Date.now();
        const results: EvalCaseResult[] = [];
        for (const definition of EVAL_CASES) {
            const caseStartedAt = Date.now();
            let observation: EvalCaseObservation;
            try {
                observation = await definition.run();
            } catch (error) {
                results.push(failedCase(definition, error, Date.now() - caseStartedAt));
                continue;
            }
            results.push(summarizeCase(definition, observation, Date.now() - caseStartedAt));
        }

        const baseline = readBaseline();
        const regression = compareBaseline(results, baseline);
        const report = buildReport({
            results,
            regression,
            updateBaseline: UPDATE_BASELINE,
            durationMs: Date.now() - startedAt,
        });
        writeReports(report);
        if (UPDATE_BASELINE && report.pass) {
            writeBaseline(report);
        }

        expect(EVAL_CASES).toHaveLength(10);
        expect(report.acceptance.criticalPass, failureMessage(report)).toBe(true);
        expect(report.acceptance.lowScoreCases, failureMessage(report)).toEqual([]);
        expect(report.overall, failureMessage(report)).toBeGreaterThanOrEqual(report.acceptance.minSuiteScore);
        if (!UPDATE_BASELINE) {
            expect(report.regression.ok, failureMessage(report)).toBe(true);
        }
        expect(report.pass, `${failureMessage(report)}\n基线：${BASELINE_PATH}`).toBe(true);
    });
});
