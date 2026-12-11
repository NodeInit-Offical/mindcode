import { z } from "zod";
import type { ToolDef, ToolSchema } from "./types";

export interface ToolValidationIssue {
    tool: string;
    message: string;
}

export class ToolRegistryError extends Error {
    readonly code = "E_TOOL_REGISTRY" as const;
    readonly issues: ToolValidationIssue[];

    constructor(issues: ToolValidationIssue[]) {
        super(`工具注册失败：${issues.map((issue) => `${issue.tool}: ${issue.message}`).join("；")}`);
        this.name = "ToolRegistryError";
        this.issues = issues;
    }
}

const TOOL_NAME_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const DESCRIPTION_MAX = 200;

function charLength(value: string): number {
    return Array.from(value).length;
}

function toSchema(tool: ToolDef): Record<string, unknown> {
    const schema = z.toJSONSchema(tool.parameters, { io: "input" });
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) {
        throw new Error("Zod schema 无法转换为 JSON Schema 对象");
    }
    const record = schema as Record<string, unknown>;
    if (record.type !== "object") {
        throw new Error("工具参数 schema 根节点必须是 object");
    }
    return record;
}

/**
 * 工具注册表（03 §12.1）：
 * - 启动时校验名称唯一、snake_case、描述长度与 JSON Schema 可导出；
 * - 任一条失败直接抛错阻止启动，避免模型看到半套工具。
 */
export class ToolRegistry {
    private readonly tools = new Map<string, ToolDef>();
    private readonly schemas = new Map<string, ToolSchema>();

    constructor(defs: readonly ToolDef[]) {
        const issues: ToolValidationIssue[] = [];
        for (const tool of defs) {
            const toolIssues = validateToolDefinition(tool, this.tools.has(tool.name));
            if (toolIssues.length > 0) {
                issues.push(...toolIssues.map((message) => ({ tool: tool.name || "(unnamed)", message })));
                continue;
            }
            let parameters: Record<string, unknown>;
            try {
                parameters = toSchema(tool);
            } catch (error) {
                issues.push({
                    tool: tool.name,
                    message: error instanceof Error ? error.message : "schema 转换失败",
                });
                continue;
            }
            this.tools.set(tool.name, tool);
            this.schemas.set(tool.name, {
                name: tool.name,
                description: tool.description,
                parameters,
            });
        }
        if (issues.length > 0) {
            throw new ToolRegistryError(issues);
        }
    }

    get(name: string): ToolDef | undefined {
        return this.tools.get(name);
    }

    has(name: string): boolean {
        return this.tools.has(name);
    }

    list(): ToolDef[] {
        return Array.from(this.tools.values());
    }

    /** 传给 Provider 的工具清单；顺序稳定，便于测试与审计。 */
    schemaList(): ToolSchema[] {
        return Array.from(this.schemas.values()).map((schema) => ({
            name: schema.name,
            description: schema.description,
            parameters: structuredClone(schema.parameters),
        }));
    }
}

function validateToolDefinition(tool: ToolDef, duplicate: boolean): string[] {
    const issues: string[] = [];
    if (!tool.name || !TOOL_NAME_PATTERN.test(tool.name)) {
        issues.push("名称必须是 snake_case，且以字母开头");
    }
    if (duplicate) {
        issues.push("名称重复");
    }
    if (!tool.description.trim()) {
        issues.push("描述不能为空");
    } else if (charLength(tool.description) > DESCRIPTION_MAX) {
        issues.push(`描述不能超过 ${DESCRIPTION_MAX} 个字符`);
    }
    if (!tool.parameters) {
        issues.push("缺少参数 schema");
    }
    if (tool.timeoutMs !== undefined && (!Number.isFinite(tool.timeoutMs) || tool.timeoutMs <= 0)) {
        issues.push("超时时间必须是正数");
    }
    return issues;
}
