import { readFileSync, statSync } from "node:fs";
import { relative } from "node:path";
import { z } from "zod";
import {
    GENERATION_MAX_NODES,
    type GenerationOutline,
    type GenerationPlan,
    MAP_EXPORT_LABELS,
    MAP_REVIEW_CATEGORY_LABELS,
    MapError,
    type MapPatchPreview,
    MapService,
    type MapTextExportFormat,
    type MapTreeNode,
    applyGenerationPlan,
    buildGenerationExistingSummary,
    buildGenerationPlan,
    buildMapPatchReview,
    buildMapReview,
    completeMapPatchOpIndexes,
    formatMapDiffSummary,
    formatMapDiffText,
    parseRequirementDocument,
    summarizeMapDiff,
} from "../../design";
import {
    mapPatchInputSchema,
    mapReadInputSchema,
    mapReviewInputSchema,
    mapValidateInputSchema,
} from "../../design/schema";
import { assertFile, resolveSandboxPath } from "./sandbox";
import { type ToolContext, type ToolResult, defineTool, throwIfAborted } from "./types";

const MAX_READ_MATCHES = 20;
const MAX_REQUIREMENT_FILE_BYTES = 512 * 1024;

const mapGenerateInputSchema = z
    .object({
        requirement: z
            .string()
            .trim()
            .min(1, "需求内容不能为空")
            .max(24_000, "需求内容不能超过 24000 字")
            .optional()
            .describe("直接提供的需求文本"),
        requirementPath: z
            .string()
            .trim()
            .min(1)
            .max(1024)
            .optional()
            .describe("工作区内的需求文档路径（Markdown/txt）"),
        title: z.string().trim().min(1).max(120).optional().describe("草案标题；缺省使用文档标题"),
        maxNodes: z
            .number()
            .int()
            .min(1)
            .max(GENERATION_MAX_NODES)
            .optional()
            .describe(`最多新增节点数（上限 ${GENERATION_MAX_NODES}）`),
        useModel: z.boolean().default(true).describe("是否先用模型生成提纲；失败会降级为本地解析"),
        dryRun: z.boolean().default(false).describe("只返回草案与 diff 预览，不申请权限、不写入总图"),
    })
    .strict()
    .refine((value) => Boolean(value.requirement) !== Boolean(value.requirementPath), {
        message: "requirement 与 requirementPath 必须且只能提供一个",
        path: ["requirement"],
    });

const mapExportInputSchema = z
    .object({
        format: z.enum(["json", "markdown", "mermaid", "ddl"]).describe("导出格式"),
        outPath: z.string().trim().min(1).max(1024).optional().describe("工作区内输出路径；默认 design/exports/"),
    })
    .strict();

function failureResult(summary: string, code: string, data?: unknown): ToolResult {
    return { ok: false, code, summary, ...(data !== undefined ? { data } : {}) };
}

function deniedResult(summary: string, reason: string | undefined, plan: boolean): ToolResult {
    return {
        ok: false,
        denied: true,
        code: plan ? "E_PLAN_READONLY" : "E_PERMISSION",
        summary: `${summary}${reason ? `：${reason}` : ""}`,
    };
}

function mapFailure(error: unknown): ToolResult {
    if (error instanceof MapError) {
        return failureResult(error.message, error.code, {
            ...(error.path ? { path: error.path } : {}),
            ...(error.issues.length > 0 ? { issues: error.issues } : {}),
        });
    }
    throw error;
}

async function runMap(
    ctx: ToolContext,
    action: (service: MapService) => Promise<ToolResult> | ToolResult,
): Promise<ToolResult> {
    if (ctx.workspace.kind !== "design") {
        return failureResult("当前工作区不是设计工作区，不能读写总图", "E_MAP_READ_ONLY");
    }
    try {
        return await action(new MapService(ctx.workspace.path));
    } catch (error) {
        return mapFailure(error);
    }
}

function countTree(node: MapTreeNode): number {
    return 1 + node.children.reduce((total, child) => total + countTree(child), 0);
}

function jsonContent(value: unknown): string {
    return JSON.stringify(value, null, 2);
}

function displayPath(ctx: ToolContext, path: string): string {
    const relativePath = relative(ctx.workspace.path, path).replaceAll("\\", "/");
    return relativePath || path;
}

export const mapReadTool = defineTool({
    name: "map_read",
    description:
        "读取总图。view=summary 返回 L0/L1 摘要，tree 返回子树，node 返回节点详情，links 返回关联链接；query 可搜索名称/编码/路由。",
    parameters: mapReadInputSchema.strict(),
    risk: "read",
    timeoutMs: 20_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, (service) => {
            if (input.query) {
                const matches = service.searchNodes(input.query, MAX_READ_MATCHES);
                return {
                    ok: true,
                    summary: `总图搜索「${input.query}」命中 ${matches.length} 个节点`,
                    content: jsonContent(
                        matches.map((node) => ({
                            id: node.id,
                            type: node.type,
                            name: node.name,
                            code: node.meta.code,
                            route: typeof node.props.route === "string" ? node.props.route : undefined,
                        })),
                    ),
                    data: { matches: matches.map((node) => node.id) },
                };
            }

            switch (input.view) {
                case "summary": {
                    const summary = service.summary(1);
                    const report = service.validate();
                    const payload = {
                        ...summary,
                        validation: { errors: report.errors.length, warnings: report.warnings.length },
                    };
                    return {
                        ok: true,
                        summary: `总图 rev ${summary.revision}：${summary.nodeCount} 节点 / ${summary.linkCount} 链接，${report.errors.length} 错误 / ${report.warnings.length} 警告`,
                        content: jsonContent(payload),
                        data: { revision: summary.revision },
                    };
                }
                case "tree": {
                    const tree = service.tree(input.id, input.depth);
                    if (!tree) {
                        return failureResult(`节点不存在：${input.id ?? "n_root"}`, "E_MAP_OP");
                    }
                    const total = countTree(tree);
                    return {
                        ok: true,
                        summary: `总图子树：${tree.node.name}，共 ${total} 个节点（深度 ${input.depth}）`,
                        content: jsonContent(tree),
                        data: { rootId: tree.node.id, nodeCount: total },
                    };
                }
                case "node": {
                    if (!input.id) {
                        return failureResult("view=node 需要提供节点 id", "E_MAP_OP");
                    }
                    const detail = service.nodeDetail(input.id);
                    if (!detail) {
                        return failureResult(`节点不存在：${input.id}`, "E_MAP_OP");
                    }
                    return {
                        ok: true,
                        summary: `节点「${detail.node.name}」（${detail.node.type}），${detail.children.length} 个子节点，${detail.incoming.length + detail.outgoing.length} 条链接`,
                        content: jsonContent(detail),
                        data: { id: detail.node.id, revision: service.load().document.revision },
                    };
                }
                case "links": {
                    if (input.id) {
                        const detail = service.nodeDetail(input.id);
                        if (!detail) {
                            return failureResult(`节点不存在：${input.id}`, "E_MAP_OP");
                        }
                        return {
                            ok: true,
                            summary: `节点「${detail.node.name}」：${detail.incoming.length} 条入链、${detail.outgoing.length} 条出链`,
                            content: jsonContent({ incoming: detail.incoming, outgoing: detail.outgoing }),
                            data: { id: detail.node.id },
                        };
                    }
                    const document = service.load().document;
                    const links = Object.values(document.links);
                    return {
                        ok: true,
                        summary: `总图共 ${links.length} 条链接`,
                        content: jsonContent(links),
                        data: { linkCount: links.length },
                    };
                }
            }
        });
    },
});

export const mapValidateTool = defineTool({
    name: "map_validate",
    description:
        "校验总图并返回 E-01~E-19 / W-03~W-07 明细与统计；strict=true 时警告也会导致不通过，用于发布或导出前门禁。",
    parameters: mapValidateInputSchema.strict(),
    risk: "read",
    timeoutMs: 20_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, (service) => {
            const report = service.validate({ strict: input.strict });
            return {
                ok: report.ok,
                summary: `总图校验${report.ok ? "通过" : "未通过"}：${report.errors.length} 个错误、${report.warnings.length} 个警告${report.strict ? "（strict）" : ""}`,
                content: jsonContent(report),
                data: {
                    ok: report.ok,
                    errors: report.errors.length,
                    warnings: report.warnings.length,
                    counts: report.counts,
                },
                ...(report.ok ? {} : { code: "E_MAP_VALIDATION" }),
            };
        });
    },
});

export const mapReviewTool = defineTool({
    name: "map_review",
    description:
        "只读审查总图的设计闭环：未挂 UI、未引用界面、未使用表、命名重复；可用 categories 过滤类别、nodeId 聚焦节点，返回可定位的问题清单。",
    parameters: mapReviewInputSchema.strict(),
    risk: "read",
    timeoutMs: 20_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, (service) => {
            const report = buildMapReview(service.load().document);
            const categories = input.categories ? new Set(input.categories) : null;
            const matched = report.issues.filter((issue) => {
                if (categories && !categories.has(issue.category)) {
                    return false;
                }
                if (input.nodeId && !issue.nodeIds.includes(input.nodeId)) {
                    return false;
                }
                return true;
            });
            const issues = matched.slice(0, input.limit);
            const byCategory: Record<string, number> = {};
            for (const issue of matched) {
                byCategory[issue.category] = (byCategory[issue.category] ?? 0) + 1;
            }
            const categoryText = Object.entries(byCategory)
                .map(
                    ([category, count]) =>
                        `${MAP_REVIEW_CATEGORY_LABELS[category as keyof typeof MAP_REVIEW_CATEGORY_LABELS]} ${count}`,
                )
                .join("、");
            const filters = {
                ...(input.categories ? { categories: input.categories } : {}),
                ...(input.nodeId ? { nodeId: input.nodeId } : {}),
                limit: input.limit,
            };
            return {
                ok: true,
                summary: `一致性审查 rev ${report.revision}：${matched.length} 个问题${
                    categoryText ? `（${categoryText}）` : ""
                }${issues.length < matched.length ? `，返回前 ${issues.length} 条` : ""}`,
                content: jsonContent({
                    ...report,
                    issues,
                    filters,
                    matched: matched.length,
                }),
                data: {
                    revision: report.revision,
                    total: report.counts.total,
                    matched: matched.length,
                    returned: issues.length,
                    byCategory,
                },
            };
        });
    },
});

export const mapPatchTool = defineTool({
    name: "map_patch",
    description:
        "以事务方式修改总图：支持 add/update/move/remove/link/unlink。先返回预览并通过校验与用户确认，成功后写入 revision+1 并返回 diff。",
    parameters: mapPatchInputSchema.strict(),
    risk: "write",
    timeoutMs: 30_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, async (service) => {
            const preview = service.preview(input.ops, input.scope);
            if (preview.introducedErrors.length > 0) {
                return failureResult(
                    `补丁被拒绝：引入 ${preview.introducedErrors.length} 个新错误（${preview.introducedErrors[0]?.message ?? ""}）`,
                    "E_MAP_VALIDATION",
                    { errors: preview.introducedErrors },
                );
            }
            const summary = summarizeMapDiff(preview.diff);
            const message = input.message?.trim();
            const review = buildMapPatchReview({
                before: preview.before,
                after: preview.after,
                ops: input.ops,
                warnings: preview.warnings,
            });
            const decision = await ctx.requestPermission({
                tool: "map_patch",
                risk: "write",
                summary: `应用总图补丁 rev ${preview.before.revision} → ${preview.revision}（${formatMapDiffSummary(preview.diff)}）`,
                scopeKey: `map_patch:${ctx.workspace.path}`,
                diff: formatMapDiffText(preview.before, preview.after),
                patchReview: review,
            });
            if (decision.decision === "deny") {
                return deniedResult("已拒绝应用总图补丁", decision.reason, decision.source === "plan");
            }
            throwIfAborted(ctx.signal);

            const selectedIndexes = new Set(
                decision.selectedOpIndexes
                    ? completeMapPatchOpIndexes(review, decision.selectedOpIndexes)
                    : input.ops.map((_, index) => index),
            );
            const selectedOps = input.ops.filter((_, index) => selectedIndexes.has(index));
            if (selectedOps.length === 0) {
                return failureResult("未应用任何变更：未选中补丁项", "E_MAP_OP");
            }
            const selectedPreview = service.preview(selectedOps, input.scope);
            if (selectedPreview.introducedErrors.length > 0) {
                return failureResult(
                    `所选补丁被拒绝：引入 ${selectedPreview.introducedErrors.length} 个新错误（${selectedPreview.introducedErrors[0]?.message ?? ""}）`,
                    "E_MAP_VALIDATION",
                    { errors: selectedPreview.introducedErrors },
                );
            }
            const result = service.apply(selectedOps, "agent", {
                scope: input.scope,
                expectedHash: preview.stamp.hash,
                ...(message ? { message } : {}),
            });
            ctx.recordChange({
                kind: "map",
                path: service.paths.mapFile,
                label: result.message ?? `总图补丁 rev ${result.revision}`,
                before: jsonContent(result.before),
                after: jsonContent(result.after),
            });
            return {
                ok: true,
                summary: `已应用总图补丁 rev ${result.revision}（${formatMapDiffSummary(result.diff)}${
                    selectedOps.length < input.ops.length ? `，已选 ${selectedOps.length}/${input.ops.length} 项` : ""
                }）`,
                content: formatMapDiffText(result.before, result.after),
                data: {
                    revision: result.revision,
                    diff: summary,
                    errors: result.errors.length,
                    warnings: result.warnings.length,
                    applied: selectedOps.length,
                    total: input.ops.length,
                },
            };
        });
    },
});

type RequirementReadResult = { ok: true; text: string; source: string } | { ok: false; result: ToolResult };

function readRequirementInput(
    input: { requirement?: string; requirementPath?: string },
    ctx: ToolContext,
): RequirementReadResult {
    if (input.requirement !== undefined) {
        return { ok: true, text: input.requirement, source: "内联需求" };
    }
    const requested = input.requirementPath ?? "";
    const sandbox = resolveSandboxPath(ctx.workspace.path, requested, {
        ...(ctx.allowPaths ? { allowPaths: ctx.allowPaths } : {}),
        mustExist: true,
    });
    assertFile(sandbox);
    const size = statSync(sandbox.absolute).size;
    if (size > MAX_REQUIREMENT_FILE_BYTES) {
        return {
            ok: false,
            result: failureResult(`需求文档过大（${Math.ceil(size / 1024)} KB），请拆分后再生成`, "E_TOOL_OUTPUT"),
        };
    }
    const text = readFileSync(sandbox.absolute, "utf8");
    if (text.includes("\0")) {
        return { ok: false, result: failureResult("需求文档不是纯文本文件", "E_TOOL_ARGS") };
    }
    return { ok: true, text, source: sandbox.display };
}

function generationPayload(plan: GenerationPlan, warnings: readonly string[]) {
    return {
        title: plan.title,
        ...(plan.summary ? { summary: plan.summary } : {}),
        stats: plan.stats,
        steps: plan.steps.map((step) => ({
            id: step.id,
            title: step.title,
            nodeCount: step.nodeCount,
            linkCount: step.linkCount,
        })),
        conflictCount: plan.conflicts.length,
        conflicts: plan.conflicts.slice(0, 40),
        warnings: Array.from(new Set(warnings)).slice(0, 40),
    };
}

function generationPreviewPayload(preview: MapPatchPreview) {
    return {
        revision: preview.before.revision,
        nextRevision: preview.revision,
        diff: formatMapDiffSummary(preview.diff),
        errors: preview.introducedErrors.length,
        warnings: preview.warnings.length,
    };
}

export const mapGenerateTool = defineTool({
    name: "map_generate",
    description:
        "把需求文档转换为总图草案：先用模型（或本地规则）解析提纲，再生成只含 add/link 的分步补丁并预览。确认后逐步应用，绝不整图覆盖或改写已有节点。",
    parameters: mapGenerateInputSchema.strict(),
    risk: "write",
    timeoutMs: 180_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, async (service) => {
            const requirement = readRequirementInput(input, ctx);
            if (!requirement.ok) {
                return requirement.result;
            }

            const document = service.load().document;
            const warnings: string[] = [];
            let outline: GenerationOutline | undefined;
            let modelInfo: { used: boolean; attempts?: number; code?: string; message?: string } = { used: false };

            if (input.useModel && ctx.generateMapOutline) {
                const response = await ctx.generateMapOutline({
                    requirement: requirement.text,
                    ...(input.title ? { title: input.title } : {}),
                    existingSummary: buildGenerationExistingSummary(document),
                    ...(input.maxNodes ? { maxNodes: input.maxNodes } : {}),
                    signal: ctx.signal,
                });
                throwIfAborted(ctx.signal);
                warnings.push(...response.warnings);
                if (response.ok) {
                    outline = response.outline;
                    modelInfo = { used: true, attempts: response.attempts };
                } else {
                    modelInfo = {
                        used: false,
                        attempts: response.attempts,
                        code: response.code,
                        message: response.message,
                    };
                    warnings.push(`模型提纲失败（${response.code}）：${response.message}，已改用本地解析。`);
                }
            } else if (input.useModel) {
                warnings.push("当前环境未接入模型提纲生成，已使用本地规则解析需求。");
            }

            if (!outline) {
                const parsed = parseRequirementDocument(requirement.text, {
                    ...(input.title ? { title: input.title } : {}),
                });
                outline = parsed.outline;
                warnings.push(...parsed.warnings);
            }

            const plan = buildGenerationPlan(outline, document, {
                ...(input.maxNodes ? { maxNodes: input.maxNodes } : {}),
            });
            warnings.push(...plan.warnings);
            const payload = generationPayload(plan, warnings);

            if (plan.stats.additions === 0 && plan.stats.links === 0) {
                return {
                    ok: true,
                    summary: `需求「${plan.title}」未产生新的总图节点（${plan.conflicts.length} 条复用/冲突说明）`,
                    content: jsonContent({ ...payload, source: requirement.source, model: modelInfo }),
                    data: { additions: 0, links: 0, conflicts: plan.conflicts.length, revision: document.revision },
                };
            }

            const allOps = plan.steps.flatMap((step) => step.ops);
            const preview = service.preview(allOps);
            if (preview.introducedErrors.length > 0) {
                return failureResult(
                    `生成草案被拒绝：引入 ${preview.introducedErrors.length} 个新错误（${preview.introducedErrors[0]?.message ?? ""}）`,
                    "E_MAP_VALIDATION",
                    { errors: preview.introducedErrors, ...payload },
                );
            }
            const previewPayload = generationPreviewPayload(preview);
            const summaryText = `生成总图草案 rev ${preview.before.revision} → ${preview.revision}：新增 ${plan.stats.additions} 节点 / ${plan.stats.links} 链接，分 ${plan.steps.length} 步`;

            if (input.dryRun) {
                return {
                    ok: true,
                    summary: `${summaryText}（预览，未写入）`,
                    content: jsonContent({
                        ...payload,
                        source: requirement.source,
                        model: modelInfo,
                        preview: previewPayload,
                    }),
                    data: {
                        additions: plan.stats.additions,
                        links: plan.stats.links,
                        steps: plan.steps.length,
                        conflicts: plan.conflicts.length,
                        revision: preview.before.revision,
                        dryRun: true,
                    },
                };
            }

            const review = buildMapPatchReview({
                before: preview.before,
                after: preview.after,
                ops: allOps,
                warnings: preview.warnings,
            });
            const decision = await ctx.requestPermission({
                tool: "map_generate",
                risk: "write",
                summary: `${summaryText}（${formatMapDiffSummary(preview.diff)}）`,
                scopeKey: `map_generate:${ctx.workspace.path}`,
                diff: formatMapDiffText(preview.before, preview.after),
                patchReview: review,
            });
            if (decision.decision === "deny") {
                return deniedResult("已拒绝应用生成的总图草案", decision.reason, decision.source === "plan");
            }
            throwIfAborted(ctx.signal);

            const selectedIndexes = new Set(
                decision.selectedOpIndexes
                    ? completeMapPatchOpIndexes(review, decision.selectedOpIndexes)
                    : allOps.map((_, index) => index),
            );
            const selectedOps = allOps.filter((_, index) => selectedIndexes.has(index));
            if (selectedOps.length === 0) {
                return failureResult("未应用任何变更：未选中生成项", "E_MAP_OP");
            }
            const selectedPreview = service.preview(selectedOps);
            if (selectedPreview.introducedErrors.length > 0) {
                return failureResult(
                    `所选生成项被拒绝：引入 ${selectedPreview.introducedErrors.length} 个新错误（${selectedPreview.introducedErrors[0]?.message ?? ""}）`,
                    "E_MAP_VALIDATION",
                    { errors: selectedPreview.introducedErrors, ...payload },
                );
            }

            let selectedPlan = plan;
            if (selectedOps.length < allOps.length) {
                let cursor = 0;
                const steps: GenerationPlan["steps"] = [];
                for (const step of plan.steps) {
                    const ops: GenerationPlan["steps"][number]["ops"] = [];
                    for (const op of step.ops) {
                        if (selectedIndexes.has(cursor)) {
                            ops.push(op);
                        }
                        cursor += 1;
                    }
                    if (ops.length === 0) {
                        continue;
                    }
                    steps.push({
                        ...step,
                        ops,
                        nodeCount: ops.filter((item) => item.op === "add").length,
                        linkCount: ops.filter((item) => item.op === "link").length,
                    });
                }
                selectedPlan = { ...plan, steps };
            }
            const selectedAdditions = selectedOps.filter((op) => op.op === "add").length;
            const selectedLinks = selectedOps.filter((op) => op.op === "link").length;
            const partialNote =
                selectedOps.length < allOps.length ? `，已选 ${selectedOps.length}/${allOps.length} 项` : "";

            const applied = applyGenerationPlan(service, selectedPlan, "AI 生成总图草案");
            const after = service.load().document;
            if (applied.steps.length > 0) {
                ctx.recordChange({
                    kind: "map",
                    path: service.paths.mapFile,
                    label: `AI 生成总图草案：${plan.title}（${applied.steps.length}/${selectedPlan.steps.length} 步${partialNote}）`,
                    before: jsonContent(selectedPreview.before),
                    after: jsonContent(after),
                });
            }

            if (!applied.ok) {
                return failureResult(
                    `生成草案在第 ${applied.error?.stepId ?? "未知"} 步失败：${applied.error?.message ?? "未知错误"}${
                        applied.steps.length > 0 ? `；已保留前 ${applied.steps.length} 步` : ""
                    }`,
                    applied.error?.code ?? "E_MAP_OP",
                    {
                        ...payload,
                        source: requirement.source,
                        model: modelInfo,
                        preview: previewPayload,
                        revisions: applied.revisions,
                        appliedSteps: applied.steps,
                        error: applied.error,
                    },
                );
            }

            return {
                ok: true,
                summary: `已应用生成草案「${plan.title}」rev ${applied.beforeRevision} → ${applied.revision}：+${selectedAdditions} 节点 / ${selectedLinks} 链接（${applied.steps.length} 步${partialNote}）`,
                content: jsonContent({
                    ...payload,
                    source: requirement.source,
                    model: modelInfo,
                    preview: previewPayload,
                    revisions: applied.revisions,
                    appliedSteps: applied.steps,
                }),
                data: {
                    revision: applied.revision,
                    additions: selectedAdditions,
                    links: selectedLinks,
                    steps: applied.steps.length,
                    conflicts: plan.conflicts.length,
                    applied: selectedOps.length,
                    total: allOps.length,
                },
            };
        });
    },
});

export const mapExportTool = defineTool({
    name: "map_export",
    description:
        "导出总图到工作区 design/exports/（或工作区内指定路径）：json 可回导，markdown 供评审，mermaid 关系图，ddl 为 MySQL 方言。",
    parameters: mapExportInputSchema.strict(),
    risk: "write",
    timeoutMs: 60_000,
    async execute(input, ctx) {
        throwIfAborted(ctx.signal);
        return runMap(ctx, async (service) => {
            const format = input.format as MapTextExportFormat;
            const report = service.validate();
            if (report.errors.length > 0) {
                return failureResult(`导出前请先修复 ${report.errors.length} 个错误`, "E_MAP_VALIDATION", {
                    errors: report.errors,
                });
            }
            const label = MAP_EXPORT_LABELS[format];
            const decision = await ctx.requestPermission({
                tool: "map_export",
                risk: "write",
                summary: `导出总图 ${label}${input.outPath ? ` 到 ${input.outPath}` : " 到 design/exports/"}`,
                scopeKey: `map_export:${ctx.workspace.path}`,
            });
            if (decision.decision === "deny") {
                return deniedResult("已拒绝导出总图", decision.reason, decision.source === "plan");
            }
            throwIfAborted(ctx.signal);
            const result = service.exportToFile(format, {
                ...(input.outPath ? { outPath: input.outPath } : {}),
                generatedAt: ctx.now().toISOString(),
            });
            const display = displayPath(ctx, result.path);
            ctx.recordChange({
                kind: "file",
                path: result.path,
                label: `导出总图 ${label}：${display}`,
                before: result.before,
                after: result.content,
            });
            return {
                ok: true,
                summary: `已导出总图 ${label}：${display}（${Math.max(1, Math.round(result.bytes / 1024))} KB）`,
                data: {
                    path: display,
                    format: result.format,
                    bytes: result.bytes,
                    warnings: report.warnings.length,
                },
            };
        });
    },
});

export const MAP_TOOLS = [
    mapReadTool,
    mapValidateTool,
    mapReviewTool,
    mapPatchTool,
    mapGenerateTool,
    mapExportTool,
] as const;
