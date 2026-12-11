import {
    CASE_PASS_SCORE,
    DIMENSION_LABELS,
    type EvalCaseDefinition,
    type EvalCaseObservation,
    type EvalCaseResult,
    type EvalCheck,
    type EvalDimension,
    type EvalDimensionSummary,
} from "../types";

const DETAIL_MAX = 240;

function truncate(value: string, max = DETAIL_MAX): string {
    return Array.from(value).length <= max ? value : `${Array.from(value).slice(0, max).join("")}…`;
}

/** 用例内检查项收集器：统一去重、权重校验与评分。 */
export class CheckList {
    private readonly items: EvalCheck[] = [];

    add(id: string, label: string, dimension: EvalDimension, weight: number, passed: boolean, detail?: string): void {
        if (this.items.some((item) => item.id === id)) {
            throw new Error(`重复的检查项：${id}`);
        }
        if (!Number.isFinite(weight) || weight <= 0) {
            throw new Error(`检查项权重必须为正数：${id}`);
        }
        this.items.push({
            id,
            label,
            dimension,
            weight,
            passed,
            ...(detail ? { detail: truncate(detail) } : {}),
        });
    }

    finish(): EvalCheck[] {
        const total = this.items.reduce((sum, item) => sum + item.weight, 0);
        if (Math.abs(total - 100) > 0.01) {
            throw new Error(`检查项权重之和必须为 100，实际为 ${total}`);
        }
        return [...this.items];
    }
}

export function caseScore(checks: readonly EvalCheck[]): number {
    const total = checks.reduce((sum, check) => sum + check.weight, 0);
    if (total <= 0) {
        return 0;
    }
    const earned = checks.filter((check) => check.passed).reduce((sum, check) => sum + check.weight, 0);
    return Math.round((earned / total) * 1_000) / 10;
}

export function summarizeCase(
    definition: EvalCaseDefinition,
    observation: EvalCaseObservation,
    durationMs: number,
): EvalCaseResult {
    const score = caseScore(observation.checks);
    const criticalPass = !definition.critical || observation.checks.every((check) => check.passed);
    return {
        id: definition.id,
        title: definition.title,
        goal: definition.goal,
        critical: definition.critical,
        score,
        passed: score >= CASE_PASS_SCORE && criticalPass,
        durationMs,
        checks: observation.checks,
        notes: observation.notes ? [...observation.notes] : [],
    };
}

export function failedCase(definition: EvalCaseDefinition, error: unknown, durationMs: number): EvalCaseResult {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return {
        id: definition.id,
        title: definition.title,
        goal: definition.goal,
        critical: definition.critical,
        score: 0,
        passed: false,
        durationMs,
        checks: [
            {
                id: "case-crash",
                label: "用例执行未抛出异常",
                dimension: "tool",
                weight: 100,
                passed: false,
                detail: truncate(message),
            },
        ],
        notes: ["用例执行中断，报告保留错误信息。"],
    };
}

export function overallScore(results: readonly EvalCaseResult[]): number {
    if (results.length === 0) {
        return 0;
    }
    const sum = results.reduce((total, result) => total + result.score, 0);
    return Math.round((sum / results.length) * 10) / 10;
}

export function summarizeDimensions(results: readonly EvalCaseResult[]): EvalDimensionSummary[] {
    return (Object.keys(DIMENSION_LABELS) as EvalDimension[]).map((dimension) => {
        const checks = results.flatMap((result) => result.checks.filter((check) => check.dimension === dimension));
        const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
        const earned = checks.filter((check) => check.passed).reduce((sum, check) => sum + check.weight, 0);
        return {
            dimension,
            label: DIMENSION_LABELS[dimension],
            score: totalWeight > 0 ? Math.round((earned / totalWeight) * 1_000) / 10 : 100,
            passedChecks: checks.filter((check) => check.passed).length,
            totalChecks: checks.length,
        };
    });
}

/** 断言失败的检查项数量，便于报告快速定位。 */
export function failedCheckCount(results: readonly EvalCaseResult[]): number {
    return results.reduce((sum, result) => sum + result.checks.filter((check) => !check.passed).length, 0);
}
