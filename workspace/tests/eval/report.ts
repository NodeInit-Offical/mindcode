import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { failedCheckCount, overallScore, summarizeDimensions } from "./support/scoring";
import {
    CASE_PASS_SCORE,
    DIMENSION_LABELS,
    type EvalBaselineFile,
    type EvalCaseResult,
    type EvalDimensionSummary,
    type EvalRegressionResult,
    SUITE_PASS_SCORE,
} from "./types";

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
export const BASELINE_PATH = join(EVAL_DIR, "baseline.json");
export const REPORT_DIR = join(EVAL_DIR, "reports");
export const REPORT_JSON_PATH = join(REPORT_DIR, "latest.json");
export const REPORT_MARKDOWN_PATH = join(REPORT_DIR, "latest.md");

export interface EvalReport {
    suite: "T5-06";
    generatedAt: string;
    durationMs: number;
    pass: boolean;
    overall: number;
    updateBaseline: boolean;
    acceptance: {
        minCaseScore: number;
        minSuiteScore: number;
        caseCount: number;
        casePassCount: number;
        criticalCount: number;
        criticalPass: boolean;
        criticalFailures: string[];
        lowScoreCases: string[];
    };
    regression: EvalRegressionResult;
    dimensions: EvalDimensionSummary[];
    cases: EvalCaseResult[];
    failedChecks: Array<{
        caseId: string;
        checkId: string;
        label: string;
        detail?: string;
    }>;
}

export interface BuildReportInput {
    results: readonly EvalCaseResult[];
    regression: EvalRegressionResult;
    updateBaseline: boolean;
    durationMs: number;
    now?: Date;
}

export function buildReport(input: BuildReportInput): EvalReport {
    const results = [...input.results];
    const overall = overallScore(results);
    const criticalFailures = results
        .filter((result) => result.critical && result.checks.some((check) => !check.passed))
        .map((result) => result.id);
    const lowScoreCases = results
        .filter((result) => result.score < CASE_PASS_SCORE)
        .map((result) => `${result.id}（${result.score.toFixed(1)}）`);
    const acceptancePass = criticalFailures.length === 0 && lowScoreCases.length === 0 && overall >= SUITE_PASS_SCORE;
    const pass = acceptancePass && (input.updateBaseline || input.regression.ok);
    const cases = results.map((result) => ({
        ...result,
        checks: result.checks.map((check) => ({ ...check })),
        notes: [...result.notes],
    }));
    const failedChecks = cases.flatMap((result) =>
        result.checks
            .filter((check) => !check.passed)
            .map((check) => ({
                caseId: result.id,
                checkId: check.id,
                label: check.label,
                ...(check.detail ? { detail: check.detail } : {}),
            })),
    );
    return {
        suite: "T5-06",
        generatedAt: (input.now ?? new Date()).toISOString(),
        durationMs: input.durationMs,
        pass,
        overall,
        updateBaseline: input.updateBaseline,
        acceptance: {
            minCaseScore: CASE_PASS_SCORE,
            minSuiteScore: SUITE_PASS_SCORE,
            caseCount: results.length,
            casePassCount: results.filter((result) => result.passed).length,
            criticalCount: results.filter((result) => result.critical).length,
            criticalPass: criticalFailures.length === 0,
            criticalFailures,
            lowScoreCases,
        },
        regression: input.regression,
        dimensions: summarizeDimensions(cases),
        cases,
        failedChecks,
    };
}

export function readBaseline(): EvalBaselineFile | null {
    try {
        const parsed: unknown = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
            return null;
        }
        const record = parsed as Record<string, unknown>;
        if (record.version !== 1 || record.suite !== "T5-06") {
            return null;
        }
        if (typeof record.overall !== "number" || typeof record.cases !== "object" || record.cases === null) {
            return null;
        }
        return parsed as EvalBaselineFile;
    } catch {
        return null;
    }
}

export function compareBaseline(
    results: readonly EvalCaseResult[],
    baseline: EvalBaselineFile | null,
): EvalRegressionResult {
    if (!baseline) {
        return {
            ok: false,
            issues: [
                {
                    caseId: "suite",
                    message: "未找到可用的 T5-06 基线；请先运行 npm run eval:prompts:update 记录基线。",
                },
            ],
        };
    }
    const issues: Array<{ caseId: string; message: string }> = [];
    const current = new Map(results.map((result) => [result.id, result]));
    for (const [caseId, baselineCase] of Object.entries(baseline.cases)) {
        const result = current.get(caseId);
        if (!result) {
            issues.push({ caseId, message: "基线中的用例在当前评测集中缺失。" });
            continue;
        }
        if (baselineCase.critical !== result.critical) {
            issues.push({
                caseId,
                message: `关键标记变化：基线 ${baselineCase.critical ? "关键" : "非关键"}，当前 ${result.critical ? "关键" : "非关键"}。`,
            });
        }
        for (const [checkId, passed] of Object.entries(baselineCase.checks)) {
            if (passed && result.checks.find((check) => check.id === checkId)?.passed !== true) {
                issues.push({ caseId, message: `检查项 ${checkId} 由通过变为失败。` });
            }
        }
        if (result.score < baselineCase.score) {
            issues.push({
                caseId,
                message: `用例得分下降：基线 ${baselineCase.score.toFixed(1)}，当前 ${result.score.toFixed(1)}。`,
            });
        }
    }
    const overall = overallScore(results);
    if (overall < baseline.overall) {
        issues.push({
            caseId: "suite",
            message: `总分下降：基线 ${baseline.overall.toFixed(1)}，当前 ${overall.toFixed(1)}。`,
        });
    }
    return {
        ok: issues.length === 0,
        issues,
        baselineRecordedAt: baseline.recordedAt,
        baselineOverall: baseline.overall,
    };
}

export function writeBaseline(report: EvalReport): void {
    const baseline: EvalBaselineFile = {
        version: 1,
        suite: "T5-06",
        recordedAt: report.generatedAt,
        overall: report.overall,
        cases: Object.fromEntries(
            report.cases.map((result) => [
                result.id,
                {
                    score: result.score,
                    critical: result.critical,
                    checks: Object.fromEntries(result.checks.map((check) => [check.id, check.passed])),
                },
            ]),
        ),
    };
    writeFileSync(BASELINE_PATH, `${JSON.stringify(baseline, null, 4)}\n`, "utf8");
}

export function writeReports(report: EvalReport): void {
    mkdirSync(REPORT_DIR, { recursive: true });
    writeFileSync(REPORT_JSON_PATH, `${JSON.stringify(report, null, 4)}\n`, "utf8");
    writeFileSync(REPORT_MARKDOWN_PATH, buildMarkdown(report), "utf8");
}

function formatScore(value: number): string {
    return value.toFixed(1);
}

function buildMarkdown(report: EvalReport): string {
    const lines: string[] = [
        "# T5-06 提示词评测报告",
        "",
        "- 生成时间：",
        `  ${report.generatedAt}`,
        `- 总分：**${formatScore(report.overall)} / 100**`,
        `- 结论：**${report.pass ? "通过" : "未通过"}**`,
        "- 模式：**脚本化离线评测**（不调用真实模型，不使用任何 API Key）",
        `- 用例：${report.acceptance.casePassCount}/${report.acceptance.caseCount} 通过；关键用例 ${
            report.acceptance.criticalCount - report.acceptance.criticalFailures.length
        }/${report.acceptance.criticalCount} 通过`,
        `- 基线：${
            report.regression.baselineRecordedAt
                ? `已记录（${report.regression.baselineRecordedAt}，总分 ${formatScore(
                      report.regression.baselineOverall ?? 0,
                  )}）`
                : "未找到"
        }`,
        `- 回归：${report.updateBaseline ? "本次更新基线，不阻断" : report.regression.ok ? "无回归" : `${report.regression.issues.length} 项回归`}`,
        "",
        "## 用例结果",
        "",
        "| 用例 | 关键 | 分数 | 结果 | 用时 | 失败项 |",
        "| --- | :---: | ---: | :---: | ---: | --- |",
    ];
    for (const result of report.cases) {
        const failures = result.checks.filter((check) => !check.passed).map((check) => check.id);
        lines.push(
            `| ${result.title}<br><code>${result.id}</code> | ${result.critical ? "是" : "否"} | ${formatScore(
                result.score,
            )} | ${result.passed ? "通过" : "失败"} | ${result.durationMs} ms | ${
                failures.length > 0 ? failures.join("<br>") : "—"
            } |`,
        );
    }
    lines.push("", "## 维度得分", "", "| 维度 | 分数 | 通过检查 |", "| --- | ---: | ---: |");
    for (const dimension of report.dimensions) {
        lines.push(
            `| ${dimension.label}（<code>${dimension.dimension}</code>） | ${formatScore(
                dimension.score,
            )} | ${dimension.passedChecks}/${dimension.totalChecks} |`,
        );
    }
    lines.push("", "## 失败检查", "");
    if (report.failedChecks.length === 0) {
        lines.push("无。");
    } else {
        lines.push("| 用例 | 检查项 | 说明 | 观测 |", "| --- | --- | --- | --- |");
        for (const failure of report.failedChecks) {
            lines.push(
                `| <code>${failure.caseId}</code> | <code>${failure.checkId}</code> | ${failure.label} | ${
                    failure.detail ? failure.detail.replaceAll("|", "\\|") : "—"
                } |`,
            );
        }
    }
    lines.push("", "## 回归对比", "");
    if (report.updateBaseline) {
        lines.push("本次运行以更新基线模式执行，结果已写入 `tests/eval/baseline.json`。");
    } else if (report.regression.ok) {
        lines.push("与基线相比，没有检查项失效，也没有用例或总分下降。");
    } else {
        for (const issue of report.regression.issues) {
            lines.push(`- <code>${issue.caseId}</code>：${issue.message}`);
        }
    }
    lines.push(
        "",
        "## 方法与归档",
        "",
        "- 评测由 `ChatBridge`、真实工具注册表、真实上下文装配与脚本化 `ChatStream` 组成；脚本只模拟模型输出，不验证模型本身的语言能力。",
        "- 覆盖 Build/Plan、plain/design、AGENTS.md 8 KB 截断、总图摘要与 `#节点` 聚焦、补丁部分应用、`map_generate` dryRun、权限拒绝与上下文强制裁剪。",
        "- 评分维度：系统提示、上下文装配、工具链路、安全与权限、输出约束；关键用例要求所有检查项通过。",
        "- 机器可读结果：`tests/eval/reports/latest.json`；基线：`tests/eval/baseline.json`。",
        "- 真实 Provider 的人工抽查不在此脚本内，发布前仍需按 07 的 live 清单执行；本报告不包含任何密钥。",
        "",
    );
    return lines.join("\n");
}

export function failedChecksCount(report: EvalReport): number {
    return failedCheckCount(report.cases);
}

/** 供报告模板或调试脚本使用的维度标签。 */
export const EVAL_DIMENSION_LABELS = DIMENSION_LABELS;
