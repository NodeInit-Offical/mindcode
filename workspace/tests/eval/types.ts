/** T5-06 提示词评测的公共类型：用例、检查项、基线。 */

export type EvalDimension = "prompt" | "context" | "tool" | "safety" | "output";

export const DIMENSION_LABELS: Record<EvalDimension, string> = {
    prompt: "系统提示",
    context: "上下文装配",
    tool: "工具链路",
    safety: "安全与权限",
    output: "输出约束",
};

export const CASE_PASS_SCORE = 90;
export const SUITE_PASS_SCORE = 90;

export interface EvalCheck {
    id: string;
    label: string;
    dimension: EvalDimension;
    /** 同一用例内所有检查项权重之和必须为 100。 */
    weight: number;
    passed: boolean;
    /** 观测到的证据或失败原因，报告里截断展示。 */
    detail?: string;
}

export interface EvalCaseObservation {
    checks: EvalCheck[];
    notes?: string[];
}

export interface EvalCaseDefinition {
    id: string;
    title: string;
    goal: string;
    /** 关键用例要求所有检查项通过，且回归时不允许任何旧检查项失效。 */
    critical: boolean;
    run(): Promise<EvalCaseObservation>;
}

export interface EvalCaseResult {
    id: string;
    title: string;
    goal: string;
    critical: boolean;
    score: number;
    passed: boolean;
    durationMs: number;
    checks: EvalCheck[];
    notes: string[];
}

export interface EvalDimensionSummary {
    dimension: EvalDimension;
    label: string;
    score: number;
    passedChecks: number;
    totalChecks: number;
}

export interface EvalRegressionIssue {
    caseId: string;
    message: string;
}

export interface EvalBaselineCase {
    score: number;
    critical: boolean;
    checks: Record<string, boolean>;
}

export interface EvalBaselineFile {
    version: 1;
    suite: "T5-06";
    recordedAt: string;
    overall: number;
    cases: Record<string, EvalBaselineCase>;
}

export interface EvalRegressionResult {
    ok: boolean;
    issues: EvalRegressionIssue[];
    baselineRecordedAt?: string;
    baselineOverall?: number;
}
