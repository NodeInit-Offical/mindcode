import { z } from "zod";
import { parseJsonResponse } from "../core/providers/json";
import { createUlid } from "../util/ulid";
import { MapError } from "./errors";
import {
    isChildTypeAllowed,
    isLinkEndpointAllowed,
    normalizeNodeName,
    normalizePhysicalName,
    normalizeRoute,
} from "./rules";
import { mapNodeIdSchema } from "./schema";
import type { MapService } from "./service";
import type { MapDocument, MapLinkType, MapNode, MapNodeType, MapOp } from "./types";
import { MAP_INSTANCE_BRANCH_ID } from "./types";

/**
 * 需求 → 总图生成（T5-02）。
 *
 * 分层：
 * 1. 提纲解析：模型返回 JSON 或本地确定性解析 Markdown；
 * 2. 计划构建：把提纲展开为按逻辑分组、每步 ≤200 个操作的 add/link 补丁；
 * 3. 计划应用：逐步骤调用 MapService.preview/apply，复用 revision/hash 冲突检查。
 *
 * 这里不提供整图覆盖：生成计划只产生 `add` 与 `link`，已有节点只复用、不修改或删除。
 */

export const GENERATION_VERSION = 1 as const;
export const GENERATION_MAX_NODES = 120;
export const GENERATION_MAX_LINKS = 60;
export const GENERATION_MAX_OPS = 200;
export const GENERATION_MAX_REQUIREMENT_CHARS = 24_000;
export const GENERATION_MAX_ATTEMPTS = 2;

export type GenerationPromptRole = "system" | "user" | "assistant";

export interface GenerationPromptMessage {
    role: GenerationPromptRole;
    content: string;
}

export interface GenerationUsage {
    inputTokens: number;
    outputTokens: number;
}

export interface GenerationUi {
    name: string;
    route: string;
    description?: string;
}

export interface GenerationModule {
    name: string;
    description?: string;
    modules: GenerationModule[];
    uis: GenerationUi[];
    /** 该模块关联的物理表名，用于生成 crud 链接。 */
    tables: string[];
}

export interface GenerationFunction {
    name: string;
    description?: string;
    modules: GenerationModule[];
}

export interface GenerationEntry {
    name: string;
    /** 目标 UI 路由；优先于 uiName/route。 */
    uiRoute?: string;
    /** 目标 UI 名称；在路由缺失时使用。 */
    uiName?: string;
    /** 兼容旧提纲：与 uiRoute 二选一。 */
    route?: string;
    /** 入口分组（业务入口，如“管理后台”“移动客户端”）；缺省归入「入口分组」。 */
    group?: string;
    description?: string;
}

export interface GenerationColumn {
    name: string;
    dataType?: string;
    primaryKey?: boolean;
    nullable?: boolean;
    description?: string;
}

export interface GenerationTable {
    name: string;
    physicalName?: string;
    description?: string;
    columns: GenerationColumn[];
    /** 关联功能模块路径（如 `客户反馈/反馈登记`）或唯一模块名。 */
    relatedModules: string[];
}

export interface GenerationDatabase {
    name: string;
    dbms?: string;
    code?: string;
    description?: string;
    tables: GenerationTable[];
}

export interface GenerationOutline {
    version: typeof GENERATION_VERSION;
    title: string;
    summary?: string;
    functions: GenerationFunction[];
    entries: GenerationEntry[];
    databases: GenerationDatabase[];
}

const generationNameSchema = zStringName();
const generationRouteSchema = z
    .string()
    .trim()
    .min(1, "路由不能为空")
    .max(300, "路由不能超过 300 个字符")
    .refine((value) => value.startsWith("/"), "路由必须以 / 开头");

function zStringName() {
    return z.string().trim().min(1, "名称不能为空").max(120, "名称不能超过 120 个字符");
}

const generationUiSchema = z
    .object({
        name: generationNameSchema,
        route: generationRouteSchema,
        description: z.string().trim().max(1000).optional(),
    })
    .passthrough();

const generationModuleSchema: z.ZodType<GenerationModule> = z.lazy(() =>
    z
        .object({
            name: generationNameSchema,
            description: z.string().trim().max(1000).optional(),
            modules: z.array(generationModuleSchema).max(12).default([]),
            uis: z.array(generationUiSchema).max(12).default([]),
            tables: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
        })
        .passthrough(),
);

const generationFunctionSchema = z
    .object({
        name: generationNameSchema,
        description: z.string().trim().max(1000).optional(),
        modules: z.array(generationModuleSchema).min(1).max(12),
    })
    .passthrough();

const generationEntrySchema = z
    .object({
        name: generationNameSchema,
        uiRoute: generationRouteSchema.optional(),
        uiName: generationNameSchema.optional(),
        route: generationRouteSchema.optional(),
        group: generationNameSchema.optional(),
        description: z.string().trim().max(1000).optional(),
    })
    .passthrough();

const generationColumnSchema = z
    .object({
        name: generationNameSchema,
        dataType: z.string().trim().max(80).optional(),
        primaryKey: z.boolean().optional(),
        nullable: z.boolean().optional(),
        description: z.string().trim().max(1000).optional(),
    })
    .passthrough();

const generationTableSchema = z
    .object({
        name: generationNameSchema,
        physicalName: z.string().trim().min(1).max(120).optional(),
        description: z.string().trim().max(1000).optional(),
        columns: z.array(generationColumnSchema).max(60).default([]),
        relatedModules: z.array(z.string().trim().min(1).max(160)).max(20).default([]),
    })
    .passthrough();

const generationDatabaseSchema = z
    .object({
        name: generationNameSchema,
        dbms: z.string().trim().max(40).optional(),
        code: z.string().trim().max(80).optional(),
        description: z.string().trim().max(1000).optional(),
        tables: z.array(generationTableSchema).max(40).default([]),
    })
    .passthrough();

export const generationOutlineSchema = z
    .object({
        version: z.literal(GENERATION_VERSION).default(GENERATION_VERSION),
        title: generationNameSchema,
        summary: z.string().trim().max(2000).optional(),
        functions: z.array(generationFunctionSchema).min(1, "至少提供一个功能结构").max(30),
        entries: z.array(generationEntrySchema).max(60).default([]),
        databases: z.array(generationDatabaseSchema).max(12).default([]),
    })
    .passthrough();

export type GenerationOutlineParseResult =
    | { ok: true; outline: GenerationOutline; warnings: string[] }
    | { ok: false; code: "E_GENERATION_JSON" | "E_GENERATION_INVALID"; message: string; errors: string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function firstArray(record: Record<string, unknown>, keys: readonly string[]): unknown {
    for (const key of keys) {
        if (Array.isArray(record[key])) {
            return record[key];
        }
    }
    return undefined;
}

/** 兼容常见字段别名；不改变主结构，只把顶层别名搬到标准字段。 */
function normalizeOutlineAliases(value: unknown): unknown {
    if (!isRecord(value)) {
        return value;
    }
    const copy: Record<string, unknown> = { ...value };
    if (!Array.isArray(copy.functions)) {
        const functions = firstArray(copy, ["features", "functionGroups", "functionModels", "modules"]);
        if (functions) {
            copy.functions = functions;
        }
    }
    if (!Array.isArray(copy.entries)) {
        const entries = firstArray(copy, ["entryPoints", "entryModels", "screens"]);
        if (entries) {
            copy.entries = entries;
        }
    }
    if (!Array.isArray(copy.databases)) {
        const databases = firstArray(copy, ["db", "schemas", "dataModels"]);
        if (databases) {
            copy.databases = databases;
        }
    }
    return copy;
}

function formatZodIssues(error: z.ZodError): string[] {
    return error.issues.slice(0, 12).map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
        return `${path}: ${issue.message}`;
    });
}

/**
 * 解析模型输出的提纲。字符串会先经过 `parseJsonResponse` 剥离代码块与前后说明；
 * 解析失败不抛异常，由 `requestGenerationOutlineWithRetry` 决定是否重试一次。
 */
export function parseGenerationOutline(raw: unknown): GenerationOutlineParseResult {
    let value = raw;
    if (typeof raw === "string") {
        const parsed = parseJsonResponse(raw);
        if (!parsed.ok) {
            return {
                ok: false,
                code: "E_GENERATION_JSON",
                message: parsed.error,
                errors: [parsed.error],
            };
        }
        value = parsed.value;
    }
    const result = generationOutlineSchema.safeParse(normalizeOutlineAliases(value));
    if (!result.success) {
        const errors = formatZodIssues(result.error);
        return {
            ok: false,
            code: "E_GENERATION_INVALID",
            message: errors[0] ?? "提纲结构不合法",
            errors,
        };
    }
    return { ok: true, outline: result.data, warnings: [] };
}

export interface GenerationPromptInput {
    requirement: string;
    existingSummary?: string;
    title?: string;
    maxNodes?: number;
}

const GENERATION_OUTLINE_EXAMPLE = `{
  "version": 1,
  "title": "项目/需求名称",
  "summary": "一句话说明",
  "functions": [
    {
      "name": "一级功能结构",
      "modules": [
        {
          "name": "功能模块",
          "uis": [{ "name": "界面名称", "route": "/module/screen" }],
          "tables": ["t_example"]
        }
      ]
    }
  ],
  "entries": [
    { "name": "界面名称", "uiRoute": "/module/screen", "group": "管理后台" }
  ],
  "databases": [
    {
      "name": "主库",
      "dbms": "MYSQL",
      "code": "main",
      "tables": [
        {
          "name": "示例表",
          "physicalName": "t_example",
          "relatedModules": ["一级功能结构/功能模块"],
          "columns": [
            { "name": "id", "dataType": "BIGINT", "primaryKey": true, "nullable": false },
            { "name": "title", "dataType": "VARCHAR(200)" }
          ]
        }
      ]
    }
  ]
}`;

export const GENERATION_SYSTEM_PROMPT = `你是 MindCode 的软件总图建模助手。请阅读需求文档，输出一个 JSON 提纲，不要输出 Markdown 代码块或解释文字。
输出必须符合下面的结构（字段名与层级保持一致，可省略可选字段）：
${GENERATION_OUTLINE_EXAMPLE}

规则：
- functions 表示功能结构（菜单）；modules 可递归嵌套，非末级 modules 会生成子菜单。
- 末级 modules 生成功能模块实例（后端 Controller）与模块引用；uis 生成界面实例并在同一菜单下生成界面引用，route 必须以 / 开头。
- entries 只生成入口分组与界面引用，不再生成独立入口节点；uiRoute 必须指向上面已经声明的 UI 路由，group 是业务入口分组名称（可省略）。
- databases 会自动生成数据库节点，表直接写在数据库下；databases[].tables[].physicalName 使用小写字母、数字与下划线；相关模块用 "功能结构/模块" 路径填写。
- 只输出提纲，不要输出完整 map.json，不要包含已有节点 id，不要产生删除/覆盖操作。
- 节点名称使用简体中文；避免与“已有总图”中的名称、路由和表名重复。`;

function truncateChars(value: string, max: number): string {
    const characters = Array.from(value);
    if (characters.length <= max) {
        return value;
    }
    return `${characters.slice(0, max).join("")}\n…（已按生成预算截断）`;
}

export function buildGenerationMessages(input: GenerationPromptInput): GenerationPromptMessage[] {
    const requirement = truncateChars(input.requirement.trim(), GENERATION_MAX_REQUIREMENT_CHARS);
    const sections = [
        `需求名称：${input.title?.trim() || "未提供（请从文档中提取）"}`,
        `最多新增节点：${input.maxNodes ?? GENERATION_MAX_NODES}`,
        input.existingSummary?.trim()
            ? `已有总图（避免重复；只能复用，不能改写）：\n${truncateChars(input.existingSummary.trim(), 4000)}`
            : "已有总图：空（仅有根节点和四个固定分支）",
        `需求文档：\n<<<需求开始\n${requirement}\n需求结束>>>`,
    ];
    return [
        { role: "system", content: GENERATION_SYSTEM_PROMPT },
        { role: "user", content: sections.join("\n\n") },
    ];
}

export interface GenerationRequestOutput {
    text: string;
    usage?: GenerationUsage;
}

export interface RequestGenerationOutlineInput extends GenerationPromptInput {
    signal: AbortSignal;
    maxAttempts?: number;
    request(messages: GenerationPromptMessage[], signal: AbortSignal): Promise<GenerationRequestOutput>;
    /** 每次模型请求结束后回调，便于主进程把嵌套调用用量计入当前轮。 */
    onUsage?(usage: GenerationUsage): void;
}

export type GenerationOutlineResponse =
    | {
          ok: true;
          outline: GenerationOutline;
          attempts: number;
          warnings: string[];
          usage?: GenerationUsage;
      }
    | {
          ok: false;
          code: "E_GENERATION_JSON" | "E_GENERATION_REQUEST" | "E_GENERATION_ABORTED";
          message: string;
          errors: string[];
          attempts: number;
          warnings: string[];
          usage?: GenerationUsage;
      };

function addGenerationUsage(
    total: GenerationUsage | undefined,
    delta: GenerationUsage | undefined,
): GenerationUsage | undefined {
    if (!delta) {
        return total;
    }
    return {
        inputTokens: (total?.inputTokens ?? 0) + delta.inputTokens,
        outputTokens: (total?.outputTokens ?? 0) + delta.outputTokens,
    };
}

function errorMessage(error: unknown): string {
    if (error instanceof Error) {
        return error.message;
    }
    return typeof error === "string" ? error : "模型请求失败";
}

/**
 * 请求提纲 JSON，解析失败时附带错误与原文重试一次（FR-LLM-08）。
 * 网络/Provider 错误不在这里重试，由 Provider 的 429/5xx 退避与上层决定。
 */
export async function requestGenerationOutlineWithRetry(
    input: RequestGenerationOutlineInput,
): Promise<GenerationOutlineResponse> {
    const maxAttempts = Math.max(1, Math.min(3, input.maxAttempts ?? GENERATION_MAX_ATTEMPTS));
    const warnings: string[] = [];
    let usage: GenerationUsage | undefined;
    let messages = buildGenerationMessages(input);

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        let output: GenerationRequestOutput;
        try {
            output = await input.request(messages, input.signal);
        } catch (error) {
            if (input.signal.aborted) {
                return {
                    ok: false,
                    code: "E_GENERATION_ABORTED",
                    message: "提纲生成已取消",
                    errors: [],
                    attempts: attempt,
                    warnings,
                    ...(usage ? { usage } : {}),
                };
            }
            return {
                ok: false,
                code: "E_GENERATION_REQUEST",
                message: errorMessage(error),
                errors: [errorMessage(error)],
                attempts: attempt,
                warnings,
                ...(usage ? { usage } : {}),
            };
        }
        usage = addGenerationUsage(usage, output.usage);
        if (output.usage) {
            input.onUsage?.(output.usage);
        }

        const parsed = parseGenerationOutline(output.text);
        if (parsed.ok) {
            return {
                ok: true,
                outline: parsed.outline,
                attempts: attempt,
                warnings,
                ...(usage ? { usage } : {}),
            };
        }

        const detail = parsed.errors.slice(0, 4).join("；");
        warnings.push(`第 ${attempt} 次提纲 JSON 解析失败：${parsed.message}`);
        if (attempt >= maxAttempts) {
            return {
                ok: false,
                code: "E_GENERATION_JSON",
                message: `提纲 JSON 解析失败（已尝试 ${attempt} 次）：${detail}`,
                errors: parsed.errors,
                attempts: attempt,
                warnings,
                ...(usage ? { usage } : {}),
            };
        }

        messages = [
            ...messages,
            { role: "assistant", content: truncateChars(output.text, 6000) },
            {
                role: "user",
                content: `上一条输出无法作为总图提纲 JSON 解析：${detail}\n请修正 JSON 结构后只返回完整对象，不要 Markdown、注释或解释。`,
            },
        ];
    }

    return {
        ok: false,
        code: "E_GENERATION_JSON",
        message: "提纲 JSON 解析失败",
        errors: [],
        attempts: maxAttempts,
        warnings,
        ...(usage ? { usage } : {}),
    };
}

// ---------------------------------------------------------------------------
// 本地需求解析（模型不可用或 JSON 重试失败时的确定性降级）
// ---------------------------------------------------------------------------

export interface RequirementParseOptions {
    title?: string;
    maxNodes?: number;
}

export interface RequirementParseResult {
    outline: GenerationOutline;
    warnings: string[];
}

function normalizedLines(text: string): string[] {
    return text
        .replace(/^\uFEFF/, "")
        .replace(/\r\n?/g, "\n")
        .split("\n");
}

function parseHeading(line: string): { level: number; text: string } | null {
    const match = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (!match?.[1] || !match[2]) {
        return null;
    }
    return { level: match[1].length, text: match[2].trim() };
}

function parseBullet(line: string): { indent: number; text: string } | null {
    const match = /^(\s*)[-*+]\s+(.+?)\s*$/.exec(line);
    if (!match?.[2]) {
        return null;
    }
    return { indent: (match[1] ?? "").replaceAll("\t", "    ").length, text: match[2].trim() };
}

function cleanName(value: string): string {
    let withoutControls = "";
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        withoutControls += code === 0x7f || code <= 0x1f ? " " : char;
    }
    return withoutControls.replace(/\s+/g, " ").trim().slice(0, 120);
}

function cleanRoute(value: string | undefined): string | undefined {
    if (!value) {
        return undefined;
    }
    const route = value.trim().replace(/[，。；;,、]+$/, "");
    return route.startsWith("/") ? route.slice(0, 300) : undefined;
}

function splitNameRoute(value: string): { name: string; route?: string } {
    const text = value.trim();
    const bracket = /^(.*?)[（(]\s*(\/[^）)]*)\s*[）)]\s*$/.exec(text);
    if (bracket?.[1] && bracket[2]) {
        return { name: cleanName(bracket[1]), route: cleanRoute(bracket[2]) };
    }
    const arrow = /^(.*?)\s*(?:->|→|=>)\s*(\/\S*)\s*$/.exec(text);
    if (arrow?.[1] && arrow[2]) {
        return { name: cleanName(arrow[1]), route: cleanRoute(arrow[2]) };
    }
    const spaced = /^(.*?)\s+(\/\S*)\s*$/.exec(text);
    if (spaced?.[1] && spaced[2]) {
        return { name: cleanName(spaced[1]), route: cleanRoute(spaced[2]) };
    }
    return { name: cleanName(text) };
}

function parseEntryLines(lines: string[], warnings: string[]): GenerationEntry[] {
    const entries: GenerationEntry[] = [];
    let group: string | undefined;
    for (const line of lines) {
        const bullet = parseBullet(line);
        if (!bullet) {
            continue;
        }
        const text = bullet.text
            .replace(/^(?:入口|entry)\s*[:：]\s*/i, "")
            .replace(/[（(]\s*默认\s*[）)]/g, "")
            .trim();
        if (!text) {
            continue;
        }
        const groupMatch = /^(?:入口分组|分组|group)\s*[:：]\s*(.+)$/i.exec(text);
        if (groupMatch?.[1]) {
            group = cleanName(groupMatch[1]) || undefined;
            continue;
        }
        const split = splitNameRoute(text);
        const name = cleanName(split.name || `入口 ${entries.length + 1}`);
        if (!name || entries.some((item) => normalizeNodeName(item.name) === normalizeNodeName(name))) {
            continue;
        }
        entries.push({
            name,
            ...(split.route ? { uiRoute: split.route } : { uiName: name.replace(/入口$/, "") }),
            ...(group ? { group } : {}),
        });
    }
    if (entries.length === 0) {
        warnings.push("需求文档未识别到入口，入口分组可能需要手动补充。");
    }
    return entries;
}

function splitRelatedModules(value: string): string[] {
    return value
        .split(/[,，、;；]/)
        .map((item) => item.trim())
        .filter(Boolean)
        .slice(0, 20);
}

function parseColumnBullet(text: string): GenerationColumn | null {
    const content = text.replace(/^(?:字段|列|column)\s*[:：]\s*/i, "").trim();
    if (!content) {
        return null;
    }
    const tokens = content.split(/\s+/).filter(Boolean);
    const name = tokens.shift();
    if (!name) {
        return null;
    }
    const primaryKey = /主键|primary\s*key|\bpk\b/i.test(content);
    const nullable = /可空|nullable|允许空/i.test(content);
    const dataTypeToken = tokens.find((token) => !/主键|primary|pk|可空|nullable|允许空|非空|not\s*null/i.test(token));
    return {
        name: cleanName(name),
        ...(dataTypeToken ? { dataType: dataTypeToken.slice(0, 80) } : {}),
        ...(primaryKey ? { primaryKey: true } : {}),
        ...(nullable ? { nullable: true } : {}),
    };
}

function parseTableBullet(text: string): { name: string; physicalName?: string } | null {
    const content = text.replace(/^(?:数据表|表|table)\s*[:：]\s*/i, "").trim();
    if (!content) {
        return null;
    }
    const bracket = /^(.*?)[（(]\s*([^）)]+)\s*[）)]\s*$/.exec(content);
    if (bracket?.[1] && bracket[2]) {
        const left = bracket[1].trim();
        const right = bracket[2].trim();
        if (/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(left)) {
            return { physicalName: left, name: cleanName(right) };
        }
        return { name: cleanName(left), physicalName: right };
    }
    const tokens = content.split(/\s+/).filter(Boolean);
    if (tokens.length >= 2) {
        const [first, ...rest] = tokens;
        if (first && /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(first)) {
            return { physicalName: first, name: cleanName(rest.join(" ")) };
        }
        return { name: cleanName(tokens[0] ?? content), physicalName: tokens.at(-1) };
    }
    return { name: cleanName(content) };
}

function parseUiBullet(text: string): { name: string; route?: string } | null {
    const content = text.replace(/^(?:界面|页面|UI|ui|screen)\s*[:：]\s*/, "").trim();
    if (!content) {
        return null;
    }
    return splitNameRoute(content);
}

function parseModuleBullet(text: string): string | null {
    const match = /^(?:功能模块|子模块|模块)\s*[:：]\s*(.+)$/.exec(text);
    return match?.[1] ? cleanName(match[1]) : null;
}

function parseGroupBullet(text: string): string | null {
    const match = /^(?:功能结构|功能组|分组)\s*[:：]\s*(.+)$/.exec(text);
    return match?.[1] ? cleanName(match[1]) : null;
}

type SectionKind = "functions" | "entries" | "databases" | "other";

function sectionKind(headingText: string): SectionKind {
    if (/功能|模块|业务|feature|function/i.test(headingText)) {
        return "functions";
    }
    if (/入口|界面|页面|entry|screen|\bui\b/i.test(headingText)) {
        return "entries";
    }
    if (/库表|数据库|数据模型|table|database|schema|\bdb\b/i.test(headingText)) {
        return "databases";
    }
    return "other";
}

interface RequirementSections {
    title: string;
    functions: string[];
    entries: string[];
    databases: string[];
    all: string[];
}

function splitSections(text: string): RequirementSections {
    const lines = normalizedLines(text);
    const sections: RequirementSections = {
        title: "",
        functions: [],
        entries: [],
        databases: [],
        all: [],
    };
    let current: { kind: SectionKind; lines: string[] } = { kind: "other", lines: [] };
    const flush = (): void => {
        if (current.kind !== "other") {
            sections[current.kind].push(...current.lines);
        }
        sections.all.push(...current.lines);
    };
    for (const line of lines) {
        const heading = parseHeading(line);
        if (heading) {
            if (heading.level >= 3) {
                // 深层标题属于当前一级章节，保留给对应解析器识别分组/模块/表。
                current.lines.push(line);
                continue;
            }
            flush();
            if (!sections.title && heading.level === 1 && sectionKind(heading.text) === "other") {
                sections.title = heading.text;
                current = { kind: "other", lines: [] };
                continue;
            }
            current = { kind: sectionKind(heading.text), lines: [] };
            continue;
        }
        current.lines.push(line);
    }
    flush();
    if (!sections.title) {
        const firstHeading = lines.map(parseHeading).find((item) => item !== null && item.level === 1);
        sections.title = firstHeading?.text ?? "";
    }
    return sections;
}

function parseFunctionLines(lines: string[], warnings: string[]): GenerationFunction[] {
    const groups: GenerationFunction[] = [];
    let group: GenerationFunction | null = null;
    let moduleStack: GenerationModule[] = [];
    let pendingGroupName: string | null = null;

    const ensureGroup = (name: string): GenerationFunction => {
        const existing = groups.find((item) => normalizeNodeName(item.name) === normalizeNodeName(name));
        if (existing) {
            return existing;
        }
        const created: GenerationFunction = { name: cleanName(name) || "核心功能", modules: [] };
        groups.push(created);
        return created;
    };

    const ensureModule = (parent: GenerationFunction | GenerationModule, name: string): GenerationModule => {
        const list = parent === group ? (parent as GenerationFunction).modules : parent.modules;
        const existing = list.find((item) => normalizeNodeName(item.name) === normalizeNodeName(name));
        if (existing) {
            return existing;
        }
        const created: GenerationModule = { name: cleanName(name) || "未命名模块", modules: [], uis: [], tables: [] };
        list.push(created);
        return created;
    };

    const attachUi = (owner: GenerationModule | null, content: { name: string; route?: string }): void => {
        if (!owner) {
            if (!group) {
                return;
            }
            const fallback = ensureModule(group, `${group.name}界面`);
            attachUi(fallback, content);
            return;
        }
        const name = cleanName(content.name);
        if (!name || owner.uis.some((item) => normalizeNodeName(item.name) === normalizeNodeName(name))) {
            return;
        }
        owner.uis.push({ name, route: content.route ?? `/generated/ui-${owner.uis.length + 1}` });
    };

    for (const line of lines) {
        const heading = parseHeading(line);
        if (heading) {
            if (heading.level <= 2) {
                continue;
            }
            if (heading.level === 3) {
                group = ensureGroup(heading.text);
                moduleStack = [];
                pendingGroupName = null;
                continue;
            }
            if (!group) {
                group = ensureGroup(pendingGroupName ?? "核心功能");
            }
            const depth = Math.max(0, heading.level - 4);
            const parentModule = depth > 0 ? moduleStack[depth - 1] : null;
            const created = ensureModule(parentModule ?? group, heading.text);
            moduleStack[depth] = created;
            moduleStack.length = depth + 1;
            continue;
        }

        const bullet = parseBullet(line);
        if (!bullet) {
            continue;
        }
        const text = bullet.text;
        const groupName = parseGroupBullet(text);
        if (groupName) {
            group = ensureGroup(groupName);
            moduleStack = [];
            continue;
        }
        const moduleName = parseModuleBullet(text);
        if (moduleName) {
            if (!group) {
                group = ensureGroup(pendingGroupName ?? "核心功能");
            }
            const owner = moduleStack[Math.max(0, moduleStack.length - 1)] ?? null;
            const created = ensureModule(owner ?? group, moduleName);
            if (owner) {
                moduleStack[moduleStack.length - 1] = owner;
            } else {
                moduleStack = [created];
            }
            continue;
        }
        const ui = parseUiBullet(text);
        if (ui && (bullet.indent > 0 || /^(?:界面|页面|UI|ui|screen)/.test(text))) {
            attachUi(moduleStack.at(-1) ?? null, ui);
            continue;
        }
        if (!group) {
            group = ensureGroup(pendingGroupName ?? "核心功能");
        }
        const owner = moduleStack.at(-1) ?? null;
        if (owner) {
            // 末级模块下的普通条目视为说明文字；只有带路由的才补充为界面。
            if (ui?.route) {
                attachUi(owner, ui);
            }
        } else if (ui?.route) {
            attachUi(null, ui);
        } else {
            const created = ensureModule(group, text);
            moduleStack = [created];
        }
    }

    if (groups.length === 0) {
        warnings.push("需求文档未识别到功能结构，已生成占位功能组。");
        groups.push({ name: "核心功能", modules: [{ name: "需求整理", modules: [], uis: [], tables: [] }] });
    }
    for (const item of groups) {
        if (item.modules.length === 0) {
            item.modules.push({ name: "需求整理", modules: [], uis: [], tables: [] });
        }
    }
    return groups;
}

function parseDatabaseLines(lines: string[], warnings: string[]): GenerationDatabase[] {
    const databases: GenerationDatabase[] = [];
    let database: GenerationDatabase | null = null;
    let table: GenerationTable | null = null;

    const ensureDatabase = (name: string, dbms?: string): GenerationDatabase => {
        const normalized = normalizeNodeName(name);
        const existing = databases.find((item) => normalizeNodeName(item.name) === normalized);
        if (existing) {
            return existing;
        }
        const created: GenerationDatabase = {
            name: cleanName(name) || "主库",
            ...(dbms ? { dbms } : {}),
            code: deriveCode(cleanName(name) || "main"),
            tables: [],
        };
        databases.push(created);
        return created;
    };

    for (const line of lines) {
        const heading = parseHeading(line);
        if (heading) {
            const content = heading.text.replace(/^(?:数据库|database|schema)\s*[:：]\s*/i, "").trim();
            const bracket = /^(.*?)[（(]\s*([^）)]+)\s*[）)]\s*$/.exec(content);
            const name = bracket?.[1]?.trim() || content;
            const dbms = bracket?.[2]?.trim();
            database = ensureDatabase(name, dbms);
            table = null;
            continue;
        }
        const bullet = parseBullet(line);
        if (!bullet) {
            continue;
        }
        const text = bullet.text;
        if (!database && /^(?:数据表|表|table)\s*[:：]/i.test(text)) {
            database = ensureDatabase("主库", "MYSQL");
        }
        if (/^(?:数据表|表|table)\s*[:：]/i.test(text)) {
            const parsed = parseTableBullet(text);
            if (!parsed || !database) {
                continue;
            }
            const physicalName = parsed.physicalName ?? derivePhysicalName(parsed.name, database.tables.length + 1);
            const created: GenerationTable = {
                name: parsed.name || physicalName,
                physicalName,
                columns: [],
                relatedModules: [],
            };
            database.tables.push(created);
            table = created;
            continue;
        }
        if (!table) {
            continue;
        }
        if (/^(?:关联模块|模块|related)\s*[:：]/i.test(text)) {
            const related = splitRelatedModules(text.replace(/^(?:关联模块|模块|related)\s*[:：]\s*/i, ""));
            for (const item of related) {
                if (!table.relatedModules.includes(item)) {
                    table.relatedModules.push(item);
                }
            }
            continue;
        }
        if (/^(?:物理名|physical)\s*[:：]/i.test(text)) {
            const value = text.replace(/^(?:物理名|physical)\s*[:：]\s*/i, "").trim();
            if (value) {
                table.physicalName = value;
            }
            continue;
        }
        if (/^(?:字段|列|column)\s*[:：]/i.test(text) || bullet.indent > 0) {
            const column = parseColumnBullet(text);
            if (
                column &&
                !table.columns.some((item) => normalizeNodeName(item.name) === normalizeNodeName(column.name))
            ) {
                table.columns.push(column);
            }
        }
    }

    for (const item of databases) {
        if (item.tables.length === 0) {
            warnings.push(`数据库「${item.name}」没有识别到表。`);
        }
    }
    return databases;
}

function deriveCode(name: string): string {
    const ascii = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return ascii.slice(0, 80) || "main";
}

function derivePhysicalName(name: string, index: number): string {
    const ascii = name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "");
    return `t_${ascii || `table_${index}`}`.slice(0, 120);
}

/**
 * 确定性解析 Markdown 需求：识别功能结构/模块/界面、入口与库表。
 * 用于无模型、模型提纲失败后的降级，以及 T5-02 样例回归。
 */
export function parseRequirementDocument(text: string, options: RequirementParseOptions = {}): RequirementParseResult {
    const sections = splitSections(text);
    const warnings: string[] = [];
    const outlineTitle = cleanName(options.title?.trim() || sections.title || "需求总图") || "需求总图";
    const functions = parseFunctionLines(sections.functions.length > 0 ? sections.functions : sections.all, warnings);
    const entries = parseEntryLines(sections.entries, warnings);
    const databases = parseDatabaseLines(sections.databases, warnings);
    const outline: GenerationOutline = {
        version: GENERATION_VERSION,
        title: outlineTitle,
        functions,
        entries,
        databases,
    };
    return { outline, warnings };
}

// ---------------------------------------------------------------------------
// 分步补丁计划
// ---------------------------------------------------------------------------

export type GenerationConflictSeverity = "info" | "warning" | "error";

export interface GenerationConflict {
    code:
        | "reused"
        | "name-exists"
        | "route-exists"
        | "entry-exists"
        | "ui-missing"
        | "ui-nonleaf"
        | "table-exists"
        | "table-missing"
        | "invalid-parent"
        | "limit-exceeded"
        | "invalid-node"
        | "module-missing";
    severity: GenerationConflictSeverity;
    message: string;
    /** 提纲中的位置，例如 `functions[0].modules[1].uis[0]`。 */
    path?: string;
    existingId?: string;
}

export interface GenerationPlanStep {
    id: string;
    title: string;
    ops: MapOp[];
    nodeCount: number;
    linkCount: number;
}

export interface GenerationPlanStats {
    additions: number;
    links: number;
    steps: number;
    byType: Partial<Record<MapNodeType, number>>;
    functions: number;
    modules: number;
    uis: number;
    entries: number;
    databases: number;
    tables: number;
    columns: number;
}

export interface GenerationPlan {
    version: typeof GENERATION_VERSION;
    title: string;
    summary?: string;
    steps: GenerationPlanStep[];
    conflicts: GenerationConflict[];
    warnings: string[];
    stats: GenerationPlanStats;
}

export interface BuildGenerationPlanOptions {
    maxNodes?: number;
    maxLinks?: number;
    /** 测试可注入确定性 id；默认 `n_` + ULID。 */
    newId?: () => string;
}

interface PlanNodeRef {
    id: string;
    type: MapNodeType;
    name: string;
    parentId: string;
    props: Record<string, unknown>;
    added: boolean;
}

function nodeRoute(node: MapNode | PlanNodeRef): string | undefined {
    const value = node.props.route;
    return typeof value === "string" && value.trim() ? normalizeRoute(value) : undefined;
}

function nodePropString(node: MapNode | PlanNodeRef, key: string): string | undefined {
    const value = node.props[key];
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function toPlanRef(node: MapNode): PlanNodeRef {
    return {
        id: node.id,
        type: node.type,
        name: node.name,
        parentId: node.parentId ?? "",
        props: node.props,
        added: false,
    };
}

function makeDefaultNodeId(): string {
    return createUlid("n");
}

class GenerationPlanner {
    private readonly document: MapDocument;
    private readonly maxNodes: number;
    private readonly maxLinks: number;
    private readonly newId: () => string;
    private readonly usedIds = new Set<string>();
    private readonly children = new Map<string, Map<string, PlanNodeRef>>();
    private readonly planned = new Map<string, PlanNodeRef>();
    private readonly uiByRoute = new Map<string, PlanNodeRef>();
    private readonly uiByName = new Map<string, PlanNodeRef[]>();
    private readonly modulesByName = new Map<string, PlanNodeRef[]>();
    private readonly modulesByPath = new Map<string, PlanNodeRef>();
    private readonly moduleTables = new Map<string, string[]>();
    private readonly linkKeys = new Set<string>();
    private readonly usedCodes = new Set<string>();
    private readonly functionOps: MapOp[] = [];
    private readonly instanceOps: MapOp[] = [];
    private readonly entryOps: MapOp[] = [];
    private readonly databaseOps: MapOp[] = [];
    private readonly linkOps: MapOp[] = [];
    private sink: MapOp[] = this.functionOps;
    private addedNodes = 0;
    private addedLinks = 0;
    private addedEntryRefs = 0;
    private limitNoted = false;
    private codeSeq = 0;
    private readonly byType: Partial<Record<MapNodeType, number>> = {};
    readonly conflicts: GenerationConflict[] = [];
    readonly warnings: string[] = [];

    constructor(document: MapDocument, options: BuildGenerationPlanOptions = {}) {
        this.document = document;
        this.maxNodes = Math.max(1, Math.min(GENERATION_MAX_NODES, options.maxNodes ?? GENERATION_MAX_NODES));
        this.maxLinks = Math.max(0, Math.min(GENERATION_MAX_LINKS, options.maxLinks ?? GENERATION_MAX_LINKS));
        this.newId = options.newId ?? makeDefaultNodeId;

        for (const node of Object.values(document.nodes)) {
            this.usedIds.add(node.id);
            if (node.meta.code.trim()) {
                this.usedCodes.add(node.meta.code.trim());
            }
            const propCode = node.props.code;
            if (typeof propCode === "string" && propCode.trim()) {
                this.usedCodes.add(propCode.trim());
            }
            const physicalName = node.props.physicalName;
            if (typeof physicalName === "string" && physicalName.trim()) {
                this.usedCodes.add(physicalName.trim());
            }
            if (node.parentId) {
                this.indexChild(node.parentId, node);
            }
            if (node.type === "ui") {
                const route = nodeRoute(node);
                const ref = toPlanRef(node);
                if (route) {
                    this.uiByRoute.set(normalizeRoute(route), ref);
                }
                const list = this.uiByName.get(normalizeNodeName(node.name)) ?? [];
                list.push(ref);
                this.uiByName.set(normalizeNodeName(node.name), list);
            }
            if (node.type === "functionGroup" || node.type === "functionModule") {
                this.indexModule(node);
            }
        }
        for (const link of Object.values(document.links)) {
            this.linkKeys.add(this.linkKey(link.type, link.from, link.to));
        }
    }

    private indexChild(parentId: string, node: MapNode | PlanNodeRef): void {
        const list = this.children.get(parentId) ?? new Map<string, PlanNodeRef>();
        list.set(
            normalizeNodeName(node.name),
            "added" in node
                ? node
                : {
                      id: node.id,
                      type: node.type,
                      name: node.name,
                      parentId,
                      props: node.props,
                      added: false,
                  },
        );
        this.children.set(parentId, list);
    }

    private indexModule(node: MapNode | PlanNodeRef, path?: string): void {
        const name = normalizeNodeName(node.name);
        const list = this.modulesByName.get(name) ?? [];
        const ref = "added" in node ? node : toPlanRef(node);
        list.push(ref);
        this.modulesByName.set(name, list);
        const resolvedPath = path ?? this.buildPath(node.id);
        if (resolvedPath) {
            this.modulesByPath.set(normalizeNodeName(resolvedPath), ref);
        }
    }

    private buildPath(nodeId: string): string {
        const names: string[] = [];
        let current: string | null = nodeId;
        const seen = new Set<string>();
        while (current && !seen.has(current)) {
            seen.add(current);
            const node: MapNode | PlanNodeRef | undefined = this.document.nodes[current] ?? this.planned.get(current);
            if (!node || node.type === "functionModel" || node.type === "project") {
                break;
            }
            names.unshift(node.name);
            current = node.parentId || null;
        }
        return names.join("/");
    }

    private linkKey(type: MapLinkType, from: string, to: string): string {
        return `${type}|${from}|${to}`;
    }

    private addConflict(conflict: GenerationConflict): void {
        this.conflicts.push(conflict);
    }

    private parentRef(parentId: string): PlanNodeRef | undefined {
        const node = this.document.nodes[parentId];
        if (node) {
            return {
                id: node.id,
                type: node.type,
                name: node.name,
                parentId: node.parentId ?? "",
                props: node.props,
                added: false,
            };
        }
        return this.planned.get(parentId);
    }

    private childRef(parentId: string, name: string): PlanNodeRef | undefined {
        return this.children.get(parentId)?.get(normalizeNodeName(name));
    }

    private nextNodeId(): string | null {
        for (let attempt = 0; attempt < 12; attempt += 1) {
            const candidate = this.newId();
            if (mapNodeIdSchema.safeParse(candidate).success && !this.usedIds.has(candidate)) {
                this.usedIds.add(candidate);
                return candidate;
            }
        }
        return null;
    }

    /** 为新生成的模块/界面分配稳定且唯一的 CODE，满足三图存储的文件命名要求。 */
    private nextCode(prefix: string): string {
        for (;;) {
            this.codeSeq += 1;
            const code = `${prefix}${String(this.codeSeq).padStart(4, "0")}`;
            if (!this.usedCodes.has(code)) {
                this.usedCodes.add(code);
                return code;
            }
        }
    }

    private addNode(input: {
        parentId: string;
        type: MapNodeType;
        name: string;
        props?: Record<string, unknown>;
        description?: string;
        code?: string;
        path?: string;
        /** 指定落点步骤；默认使用当前阶段的 sink。 */
        sink?: MapOp[];
    }): PlanNodeRef | null {
        const parent = this.parentRef(input.parentId);
        if (!parent) {
            this.addConflict({
                code: "invalid-parent",
                severity: "error",
                message: `父节点不存在：${input.parentId}`,
                ...(input.path ? { path: input.path } : {}),
            });
            return null;
        }
        const name = cleanName(input.name);
        if (!name) {
            this.addConflict({
                code: "invalid-node",
                severity: "warning",
                message: "节点名称为空，已跳过",
                ...(input.path ? { path: input.path } : {}),
            });
            return null;
        }
        if (!isChildTypeAllowed(parent.type, input.type)) {
            this.addConflict({
                code: "invalid-parent",
                severity: "error",
                message: `节点「${name}」类型 ${input.type} 不能作为 ${parent.type}（${parent.name}）的子节点`,
                ...(input.path ? { path: input.path } : {}),
            });
            return null;
        }
        const isRef = input.type === "functionModuleRef" || input.type === "uiRef" || input.type === "functionPointRef";
        const existing = isRef ? undefined : this.childRef(input.parentId, name);
        if (existing) {
            if (existing.type === input.type) {
                this.addConflict({
                    code: "reused",
                    severity: "info",
                    message: `「${name}」已存在于 ${parent.name} 下（${existing.id}），复用该节点。`,
                    existingId: existing.id,
                    ...(input.path ? { path: input.path } : {}),
                });
                return existing;
            }
            // 实例库下模块与界面允许同名，按类型区分。
            const pair =
                input.parentId === MAP_INSTANCE_BRANCH_ID &&
                ((existing.type === "functionModule" && input.type === "ui") ||
                    (existing.type === "ui" && input.type === "functionModule"));
            if (!pair) {
                this.addConflict({
                    code: "name-exists",
                    severity: "warning",
                    message: `「${name}」已存在且类型不同（${existing.type}），已跳过。`,
                    existingId: existing.id,
                    ...(input.path ? { path: input.path } : {}),
                });
                return null;
            }
        }
        if (this.addedNodes >= this.maxNodes) {
            if (!this.limitNoted) {
                this.limitNoted = true;
                this.addConflict({
                    code: "limit-exceeded",
                    severity: "warning",
                    message: `达到单次生成上限 ${this.maxNodes} 个节点，后续内容已截断。`,
                });
            }
            return null;
        }
        const id = this.nextNodeId();
        if (!id) {
            this.addConflict({
                code: "invalid-node",
                severity: "error",
                message: "无法生成唯一节点 id，已跳过",
                ...(input.path ? { path: input.path } : {}),
            });
            return null;
        }
        const node: PlanNodeRef = {
            id,
            type: input.type,
            name,
            parentId: input.parentId,
            props: { ...(input.props ?? {}) },
            added: true,
        };
        const meta: Record<string, string> = {};
        if (input.code?.trim()) {
            meta.code = input.code.trim();
        }
        if (input.description?.trim()) {
            meta.description = input.description.trim().slice(0, 2000);
        }
        const sink = input.sink ?? this.sink;
        sink.push({
            op: "add",
            parentId: input.parentId,
            node: {
                id,
                type: input.type,
                name,
                props: node.props,
                ...(Object.keys(meta).length > 0 ? { meta } : {}),
            },
        });
        this.planned.set(id, node);
        if (!isRef) {
            this.indexChild(input.parentId, node);
        }
        this.addedNodes += 1;
        this.byType[input.type] = (this.byType[input.type] ?? 0) + 1;
        if (input.type === "ui") {
            const route = nodeRoute(node);
            if (route) {
                this.uiByRoute.set(normalizeRoute(route), node);
            }
            const key = normalizeNodeName(node.name);
            const list = this.uiByName.get(key) ?? [];
            list.push(node);
            this.uiByName.set(key, list);
        }
        if (input.type === "functionGroup" || input.type === "functionModule") {
            this.indexModule(node);
        }
        return node;
    }

    private addLink(type: MapLinkType, from: PlanNodeRef, to: PlanNodeRef, path?: string): void {
        if (!isLinkEndpointAllowed(type, from.type, to.type)) {
            this.addConflict({
                code: "invalid-node",
                severity: "warning",
                message: `链接 ${type} 不能连接 ${from.type} → ${to.type}，已跳过。`,
                ...(path ? { path } : {}),
            });
            return;
        }
        const key = this.linkKey(type, from.id, to.id);
        if (this.linkKeys.has(key)) {
            return;
        }
        if (this.addedLinks >= this.maxLinks) {
            this.addConflict({
                code: "limit-exceeded",
                severity: "warning",
                message: `达到单次生成链接上限 ${this.maxLinks}，后续链接已截断。`,
            });
            return;
        }
        this.linkKeys.add(key);
        this.linkOps.push({ op: "link", link: { type, from: from.id, to: to.id } });
        this.addedLinks += 1;
    }

    planFunctions(outline: GenerationOutline): void {
        this.sink = this.functionOps;
        outline.functions.forEach((group, groupIndex) => {
            const groupRef = this.addNode({
                parentId: "n_func",
                type: "functionGroup",
                name: group.name,
                description: group.description,
                path: `functions[${groupIndex}]`,
            });
            if (!groupRef) {
                return;
            }
            this.planModules(groupRef, group.modules, `functions[${groupIndex}]`);
        });
    }

    private planModules(parent: PlanNodeRef, modules: readonly GenerationModule[], path: string): void {
        modules.forEach((module, index) => {
            const modulePath = `${path}.modules[${index}]`;
            const hasChildModules = module.modules.length > 0;
            if (hasChildModules) {
                const groupRef = this.addNode({
                    parentId: parent.id,
                    type: "functionGroup",
                    name: module.name,
                    description: module.description,
                    path: modulePath,
                });
                if (!groupRef) {
                    return;
                }
                if (module.uis.length > 0) {
                    this.addConflict({
                        code: "ui-nonleaf",
                        severity: "warning",
                        message: `菜单「${module.name}」还有子菜单，界面只能挂在末级菜单，已跳过 ${module.uis.length} 个界面。`,
                        path: modulePath,
                    });
                }
                if (module.tables.length > 0) {
                    this.addConflict({
                        code: "invalid-node",
                        severity: "warning",
                        message: `菜单「${module.name}」还有子菜单，关联表只在末级功能模块生成 crud 链接，已跳过。`,
                        path: modulePath,
                    });
                }
                this.planModules(groupRef, module.modules, modulePath);
                return;
            }

            // 末级菜单：功能模块是独立实例，功能图里只放模块引用。
            const moduleInstance = this.addNode({
                parentId: MAP_INSTANCE_BRANCH_ID,
                type: "functionModule",
                name: module.name,
                description: module.description,
                code: this.nextCode("M"),
                path: modulePath,
                sink: this.instanceOps,
            });
            if (!moduleInstance) {
                return;
            }
            if (module.tables.length > 0) {
                this.moduleTables.set(moduleInstance.id, [...module.tables]);
            }
            const groupPath = this.buildPath(parent.id);
            const relatedPath = [groupPath, moduleInstance.name].filter(Boolean).join("/");
            if (relatedPath) {
                this.modulesByPath.set(normalizeNodeName(relatedPath), moduleInstance);
            }
            this.addNode({
                parentId: parent.id,
                type: "functionModuleRef",
                name: moduleInstance.name,
                props: { instanceId: moduleInstance.id },
                description: module.description,
                path: modulePath,
            });

            module.uis.forEach((ui, uiIndex) => {
                const uiPath = `${modulePath}.uis[${uiIndex}]`;
                const route = cleanRoute(ui.route);
                if (!route) {
                    this.addConflict({
                        code: "invalid-node",
                        severity: "warning",
                        message: `界面「${ui.name}」缺少合法路由，已跳过。`,
                        path: uiPath,
                    });
                    return;
                }
                let uiInstance: PlanNodeRef | null = null;
                const routeOwner = this.uiByRoute.get(normalizeRoute(route));
                if (routeOwner) {
                    if (normalizeNodeName(routeOwner.name) === normalizeNodeName(ui.name)) {
                        this.addConflict({
                            code: "reused",
                            severity: "info",
                            message: `界面「${routeOwner.name}」已存在于设计实例库（${routeOwner.id}），复用该实例。`,
                            existingId: routeOwner.id,
                            path: uiPath,
                        });
                        uiInstance = routeOwner;
                    } else {
                        this.addConflict({
                            code: "route-exists",
                            severity: "warning",
                            message: `路由 ${route} 已被节点 ${routeOwner.id}「${routeOwner.name}」占用，界面「${ui.name}」已跳过。`,
                            existingId: routeOwner.id,
                            path: uiPath,
                        });
                        return;
                    }
                } else {
                    uiInstance = this.addNode({
                        parentId: MAP_INSTANCE_BRANCH_ID,
                        type: "ui",
                        name: ui.name,
                        props: { route },
                        description: ui.description,
                        code: this.nextCode("UI"),
                        path: uiPath,
                        sink: this.instanceOps,
                    });
                }
                if (!uiInstance) {
                    return;
                }
                this.addNode({
                    parentId: parent.id,
                    type: "uiRef",
                    name: uiInstance.name,
                    props: { instanceId: uiInstance.id },
                    description: ui.description,
                    path: uiPath,
                });
            });
        });
    }

    private ensureEntryGroup(name: string, path: string): PlanNodeRef | null {
        const existing = this.childRef("n_entry", name);
        if (existing) {
            return existing;
        }
        return this.addNode({ parentId: "n_entry", type: "entryGroup", name, path });
    }

    private findEntryRef(groupId: string, instanceId: string): PlanNodeRef | undefined {
        const matches = (node: MapNode | PlanNodeRef): boolean =>
            node.type === "uiRef" && node.parentId === groupId && nodePropString(node, "instanceId") === instanceId;
        for (const node of this.planned.values()) {
            if (matches(node)) {
                return node;
            }
        }
        for (const node of Object.values(this.document.nodes)) {
            if (matches(node)) {
                return toPlanRef(node);
            }
        }
        return undefined;
    }

    planEntries(outline: GenerationOutline): void {
        this.sink = this.entryOps;
        outline.entries.forEach((entry, index) => {
            const entryPath = `entries[${index}]`;
            const ui = this.resolveUi(entry);
            if (!ui) {
                this.addConflict({
                    code: "ui-missing",
                    severity: "warning",
                    message: `入口「${entry.name}」找不到目标界面（${entry.uiRoute ?? entry.uiName ?? entry.route ?? "未提供路由"}），已跳过。`,
                    path: entryPath,
                });
                return;
            }
            const groupName = cleanName(entry.group ?? "") || "入口分组";
            const group = this.ensureEntryGroup(groupName, entryPath);
            if (!group) {
                return;
            }
            const existing = this.findEntryRef(group.id, ui.id);
            if (existing) {
                this.addConflict({
                    code: "entry-exists",
                    severity: "info",
                    message: `入口分组「${group.name}」已引用界面「${ui.name}」（${existing.id}），保留原引用，不覆盖。`,
                    existingId: existing.id,
                    path: entryPath,
                });
                return;
            }
            const created = this.addNode({
                parentId: group.id,
                type: "uiRef",
                name: ui.name,
                props: { instanceId: ui.id },
                description: entry.description,
                path: entryPath,
            });
            if (created) {
                this.addedEntryRefs += 1;
            }
        });
    }

    private resolveUi(entry: GenerationEntry): PlanNodeRef | undefined {
        const route = cleanRoute(entry.uiRoute ?? entry.route);
        if (route) {
            const byRoute = this.uiByRoute.get(normalizeRoute(route));
            if (byRoute) {
                return this.asRef(byRoute);
            }
        }
        const name = entry.uiName?.trim() || entry.name.replace(/入口$/, "").trim();
        if (name) {
            const matches = this.uiByName.get(normalizeNodeName(name));
            const only = matches?.[0];
            if (matches?.length === 1 && only) {
                return this.asRef(only);
            }
        }
        return undefined;
    }

    private asRef(node: PlanNodeRef): PlanNodeRef {
        return node;
    }

    planDatabases(outline: GenerationOutline): void {
        this.sink = this.databaseOps;
        outline.databases.forEach((database, dbIndex) => {
            const dbPath = `databases[${dbIndex}]`;
            const databaseRef = this.addNode({
                parentId: "n_db",
                type: "database",
                name: database.name,
                props: {
                    dbms: database.dbms?.trim() || "MYSQL",
                    code: database.code?.trim() || deriveCode(database.name),
                },
                description: database.description,
                path: dbPath,
            });
            if (!databaseRef) {
                return;
            }
            database.tables.forEach((table, tableIndex) => {
                const tablePath = `${dbPath}.tables[${tableIndex}]`;
                const physicalName = table.physicalName?.trim() || derivePhysicalName(table.name, tableIndex + 1);
                const existingTable = this.findTable(databaseRef.id, physicalName, table.name);
                if (existingTable) {
                    this.addConflict({
                        code: "table-exists",
                        severity: "info",
                        message: `数据表「${table.name}」（${physicalName}）已存在于「${database.name}」（${existingTable.id}），复用该表并补充关联链接。`,
                        existingId: existingTable.id,
                        path: tablePath,
                    });
                    this.planTableLinks(existingTable, table, tablePath);
                    return;
                }
                const tableRef = this.addNode({
                    parentId: databaseRef.id,
                    type: "table",
                    name: table.name || physicalName,
                    props: { physicalName },
                    description: table.description,
                    path: tablePath,
                });
                if (!tableRef) {
                    return;
                }
                table.columns.forEach((column, columnIndex) => {
                    const columnPath = `${tablePath}.columns[${columnIndex}]`;
                    const columnName = cleanName(column.name);
                    if (!columnName) {
                        return;
                    }
                    this.addNode({
                        parentId: tableRef.id,
                        type: "column",
                        name: columnName,
                        props: {
                            name: columnName,
                            dataType: column.dataType?.trim() || "VARCHAR(255)",
                            primaryKey: column.primaryKey === true,
                            nullable: column.nullable !== false,
                        },
                        description: column.description,
                        path: columnPath,
                    });
                });
                this.planTableLinks(tableRef, table, tablePath);
            });
        });
    }

    private findTable(databaseId: string, physicalName: string, name: string): PlanNodeRef | undefined {
        const children = this.children.get(databaseId);
        if (!children) {
            return undefined;
        }
        const physicalKey = normalizePhysicalName(physicalName);
        const nameKey = normalizeNodeName(name);
        for (const child of children.values()) {
            if (child.type !== "table") {
                continue;
            }
            if (normalizePhysicalName(nodePropString(child, "physicalName") ?? "") === physicalKey) {
                return child;
            }
            if (normalizeNodeName(child.name) === nameKey) {
                return child;
            }
        }
        return undefined;
    }

    private planTableLinks(table: PlanNodeRef, outline: GenerationTable, path: string): void {
        for (const modulePath of outline.relatedModules) {
            const module = this.resolveModule(modulePath);
            if (!module) {
                this.addConflict({
                    code: "module-missing",
                    severity: "warning",
                    message: `表「${outline.name}」关联的模块「${modulePath}」不存在，未生成 crud 链接。`,
                    path,
                });
                continue;
            }
            this.addLink("crud", module, table, path);
        }
    }

    private planModuleTableLinks(): void {
        if (this.moduleTables.size === 0) {
            return;
        }
        const tables = new Map<string, PlanNodeRef>();
        const register = (node: MapNode | PlanNodeRef): void => {
            if (node.type !== "table") {
                return;
            }
            const physical = nodePropString(node, "physicalName");
            if (physical) {
                tables.set(normalizePhysicalName(physical), node as PlanNodeRef);
            }
        };
        for (const node of Object.values(this.document.nodes)) {
            register(node);
        }
        for (const node of this.planned.values()) {
            register(node);
        }
        for (const [moduleId, tableNames] of this.moduleTables) {
            const module = this.planned.get(moduleId) ?? undefined;
            if (!module) {
                continue;
            }
            for (const name of tableNames) {
                const table = tables.get(normalizePhysicalName(name));
                if (!table) {
                    this.addConflict({
                        code: "table-missing",
                        severity: "warning",
                        message: `模块「${module.name}」关联的表「${name}」不存在，未生成 crud 链接。`,
                        path: this.buildPath(module.id) || module.name,
                    });
                    continue;
                }
                this.addLink("crud", module, table);
            }
        }
    }

    private resolveModule(value: string): PlanNodeRef | undefined {
        const key = normalizeNodeName(value);
        const byPath = this.modulesByPath.get(key);
        if (byPath) {
            return this.asRef(byPath);
        }
        const byName = this.modulesByName.get(key);
        const only = byName?.[0];
        if (byName?.length === 1 && only) {
            return this.asRef(only);
        }
        const last = value.split("/").at(-1)?.trim();
        if (last) {
            const matches = this.modulesByName.get(normalizeNodeName(last));
            const match = matches?.[0];
            if (matches?.length === 1 && match) {
                return this.asRef(match);
            }
        }
        return undefined;
    }

    private buildSteps(): GenerationPlanStep[] {
        const steps: GenerationPlanStep[] = [];
        const append = (id: string, title: string, ops: readonly MapOp[]): void => {
            if (ops.length === 0) {
                return;
            }
            const chunks: MapOp[][] = [];
            for (let index = 0; index < ops.length; index += GENERATION_MAX_OPS) {
                chunks.push(ops.slice(index, index + GENERATION_MAX_OPS));
            }
            chunks.forEach((chunk, chunkIndex) => {
                const chunkTitle = chunks.length > 1 ? `${title}（${chunkIndex + 1}/${chunks.length}）` : title;
                steps.push({
                    id: chunks.length > 1 ? `${id}-${chunkIndex + 1}` : id,
                    title: chunkTitle,
                    ops: chunk,
                    nodeCount: chunk.filter((op) => op.op === "add").length,
                    linkCount: chunk.filter((op) => op.op === "link").length,
                });
            });
        };
        append("instances", "模块与界面实例", this.instanceOps);
        append("functions", "功能结构与引用", this.functionOps);
        append("entries", "入口分组与引用", this.entryOps);
        append("databases", "库表结构", this.databaseOps);
        append("links", "关系链接", this.linkOps);
        return steps;
    }

    build(outline: GenerationOutline): GenerationPlan {
        this.planFunctions(outline);
        this.planEntries(outline);
        this.planDatabases(outline);
        this.planModuleTableLinks();
        const steps = this.buildSteps();
        const stats: GenerationPlanStats = {
            additions: this.addedNodes,
            links: this.addedLinks,
            steps: steps.length,
            byType: { ...this.byType },
            functions: this.byType.functionGroup ?? 0,
            modules: this.byType.functionModule ?? 0,
            uis: this.byType.ui ?? 0,
            entries: this.addedEntryRefs,
            databases: this.byType.database ?? 0,
            tables: this.byType.table ?? 0,
            columns: this.byType.column ?? 0,
        };
        return {
            version: GENERATION_VERSION,
            title: outline.title,
            ...(outline.summary ? { summary: outline.summary } : {}),
            steps,
            conflicts: this.conflicts,
            warnings: [...this.warnings],
            stats,
        };
    }
}

export function buildGenerationPlan(
    outline: GenerationOutline,
    document: MapDocument,
    options: BuildGenerationPlanOptions = {},
): GenerationPlan {
    return new GenerationPlanner(document, options).build(outline);
}

/** 供模型提示使用：只列出已有结构、路由与表名，避免重复生成。 */
export function buildGenerationExistingSummary(document: MapDocument, limit = 80): string {
    const nodes = Object.values(document.nodes);
    const groups = nodes.filter((node) => node.type === "functionGroup");
    const modules = nodes.filter((node) => node.type === "functionModule");
    const uis = nodes.filter((node) => node.type === "ui");
    const tables = nodes.filter((node) => node.type === "table");
    const lines: string[] = [`总图 revision ${document.revision}，现有 ${nodes.length} 个节点。`];
    const push = (label: string, values: string[]): void => {
        if (lines.length >= limit) {
            return;
        }
        if (values.length > 0) {
            lines.push(`${label}：${values.slice(0, limit - lines.length).join("、")}`);
        }
    };
    push(
        "功能结构",
        groups.map((node) => node.name),
    );
    push(
        "功能模块",
        modules.map((node) => node.name),
    );
    push(
        "界面路由",
        uis.map((node) => {
            const route = nodeRoute(node);
            return route ? `${node.name} ${route}` : node.name;
        }),
    );
    push(
        "数据表",
        tables.map((node) => {
            const physical = nodePropString(node, "physicalName");
            return physical ? `${node.name}（${physical}）` : node.name;
        }),
    );
    return lines.join("\n");
}

export interface GenerationApplyStepResult {
    id: string;
    title: string;
    revision: number;
    nodeCount: number;
    linkCount: number;
}

export interface GenerationApplyResult {
    ok: boolean;
    beforeRevision: number;
    revision: number;
    revisions: number[];
    steps: GenerationApplyStepResult[];
    error?: { code: string; message: string; stepId?: string };
}

/**
 * 逐步骤应用生成计划。每一步都重新 preview 校验并带 expectedHash 提交，
 * 避免确认期间被外部修改；任何一步引入新错误即停止，之前步骤保留。
 */
export function applyGenerationPlan(
    service: MapService,
    plan: GenerationPlan,
    message = "AI 生成总图草案",
): GenerationApplyResult {
    const beforeRevision = service.load().document.revision;
    const revisions: number[] = [];
    const steps: GenerationApplyStepResult[] = [];

    for (const step of plan.steps) {
        if (step.ops.length === 0) {
            continue;
        }
        let preview: ReturnType<MapService["preview"]>;
        try {
            preview = service.preview(step.ops);
        } catch (error) {
            return {
                ok: false,
                beforeRevision,
                revision: revisions.at(-1) ?? beforeRevision,
                revisions,
                steps,
                error: {
                    code: error instanceof MapError ? error.code : "E_MAP_OP",
                    message: error instanceof Error ? error.message : "补丁预览失败",
                    stepId: step.id,
                },
            };
        }
        if (preview.introducedErrors.length > 0) {
            return {
                ok: false,
                beforeRevision,
                revision: revisions.at(-1) ?? beforeRevision,
                revisions,
                steps,
                error: {
                    code: "E_MAP_VALIDATION",
                    message: `步骤「${step.title}」引入 ${preview.introducedErrors.length} 个错误：${preview.introducedErrors[0]?.message ?? "未知错误"}`,
                    stepId: step.id,
                },
            };
        }
        try {
            const result = service.apply(step.ops, "agent", {
                expectedHash: preview.stamp.hash,
                message: `${message}：${step.title}`,
            });
            revisions.push(result.revision);
            steps.push({
                id: step.id,
                title: step.title,
                revision: result.revision,
                nodeCount: step.nodeCount,
                linkCount: step.linkCount,
            });
        } catch (error) {
            return {
                ok: false,
                beforeRevision,
                revision: revisions.at(-1) ?? beforeRevision,
                revisions,
                steps,
                error: {
                    code: error instanceof MapError ? error.code : "E_MAP_OP",
                    message: error instanceof Error ? error.message : "应用补丁失败",
                    stepId: step.id,
                },
            };
        }
    }

    return {
        ok: true,
        beforeRevision,
        revision: revisions.at(-1) ?? beforeRevision,
        revisions,
        steps,
    };
}
