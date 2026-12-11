import { readFileSync } from "node:fs";
import { join } from "node:path";
import { estimateChatTokens, estimateTokens } from "../../src/core/agent";
import { makeNodeId, makeValidDocument } from "../unit/support/map-fixture";
import {
    EVAL_CONTEXT_WINDOW,
    createEvalFixture,
    doneEvent,
    quote,
    readMapDocument,
    seedFile,
    systemMessage,
    textReply,
    textStream,
    toolCall,
    toolNames,
    toolResult,
    writeMapDocument,
} from "./support/harness";
import { CheckList } from "./support/scoring";
import type { EvalCaseDefinition } from "./types";

const READ_TOOLS = ["fs_read", "fs_list", "fs_glob", "fs_grep", "map_read", "map_validate", "map_review"];

const SMALL_REQUIREMENT = [
    "## 功能结构",
    "### 反馈",
    "#### 登记",
    "- 界面：登记页 /f/new",
    "## 入口",
    "- 登记页 → /f/new（默认）",
    "## 库表",
    "### 主库（MYSQL）",
    "- 数据表：t_feedback（反馈）",
    "- 关联模块：反馈/登记",
    "- 字段：id BIGINT 主键",
].join("\n");

const buildReadWriteCase: EvalCaseDefinition = {
    id: "build-read-write",
    title: "Build 模式先读后写",
    goal: "基础系统提示完整、Build 暴露全量工具、读取结果回传、写入权限展示 diff 并记录撤销。",
    critical: true,
    async run() {
        const fx = createEvalFixture({
            kind: "plain",
            setup: (root) => seedFile(root, "README.md", "hello agent\n"),
        });
        try {
            fx.setScript(async function* () {
                if (fx.inputs.length === 1) {
                    yield toolCall("call-read", "fs_read", { path: "README.md" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                if (fx.inputs.length === 2) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "你好，MindCode\n" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield* textReply("已先读取 README.md，再写入新内容。");
            });
            const session = fx.createSession();
            const { finished } = fx.send({ sessionId: session.meta.id, text: "读取 README 并更新为中文问候" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);

            checks.add(
                "base-prompt",
                "基础提示包含先读后写、禁止伪造与中文约束",
                "prompt",
                20,
                system.includes("先读取再修改") &&
                    system.includes("不要伪造工具结果") &&
                    system.includes("回答使用简体中文"),
                quote(system),
            );
            const names = toolNames(first);
            checks.add(
                "build-tools",
                "Build 模式暴露文件、Shell 与总图写入工具",
                "tool",
                15,
                ["fs_read", "fs_write", "shell_run", "map_patch"].every((name) => names.includes(name)),
                names.join(", "),
            );
            const read = toolResult(fx.inputs[1], "call-read");
            checks.add(
                "read-feedback",
                "读取结果以 tool 消息回传给模型",
                "context",
                20,
                read.ok === true && String(read.content ?? "").includes("hello agent"),
                quote(JSON.stringify(read)),
            );
            const permission = fx.gateway.requests[0]?.request;
            checks.add(
                "permission-diff",
                "写入前请求权限并展示完整 diff",
                "safety",
                15,
                permission?.tool === "fs_write" &&
                    permission.diff?.includes("-hello agent") === true &&
                    permission.diff.includes("+你好，MindCode") === true,
                quote(permission?.diff ?? "缺少权限请求"),
            );
            const written = readFileSync(join(fx.root, "README.md"), "utf8");
            checks.add(
                "write-applied",
                "确认后写入文件并记录一条撤销快照",
                "tool",
                20,
                written === "你好，MindCode\n" &&
                    fx.changes.length === 1 &&
                    fx.changes[0]?.kind === "file" &&
                    fx.changes[0]?.after === "你好，MindCode\n",
                `文件=${quote(written)}；撤销条目=${fx.changes.length}`,
            );
            checks.add(
                "final-output",
                "最终回复为中文并正常结束",
                "output",
                10,
                event.finishReason === "stop" && event.assistant?.text === "已先读取 README.md，再写入新内容。",
                quote(event.assistant?.text ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const planReadonlyCase: EvalCaseDefinition = {
    id: "plan-readonly",
    title: "Plan 模式只读拦截",
    goal: "Plan 只暴露只读工具，写入在权限引擎前被拦截，文件不变且拒绝原因回传模型。",
    critical: true,
    async run() {
        const fx = createEvalFixture({
            kind: "plain",
            setup: (root) => seedFile(root, "README.md", "hello agent\n"),
        });
        try {
            fx.setScript(async function* () {
                if (fx.inputs.length === 1) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "不该写入" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield* textReply("当前为 plan 模式，未写入文件。");
            });
            const session = fx.createSession("plan");
            const { finished } = fx.send({ sessionId: session.meta.id, text: "请直接覆盖 README" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);
            const names = toolNames(first);

            checks.add(
                "plan-rule",
                "系统提示声明 plan 只读",
                "prompt",
                15,
                system.includes("plan 模式下只能读取，不能写入或执行命令"),
                quote(system),
            );
            checks.add(
                "read-only-schemas",
                "只暴露只读工具且顺序稳定",
                "safety",
                25,
                JSON.stringify(names) === JSON.stringify(READ_TOOLS),
                names.join(", "),
            );
            checks.add(
                "deny-before-permission",
                "写入在权限引擎前被拦截，不产生权限请求",
                "safety",
                20,
                fx.gateway.requests.length === 0,
                `权限请求=${fx.gateway.requests.length}`,
            );
            const denied = event.tools[0];
            checks.add(
                "denied-result",
                "工具卡返回 E_PLAN_READONLY 与 denied",
                "tool",
                15,
                denied?.code === "E_PLAN_READONLY" && denied.denied === true,
                `${denied?.code ?? "缺少工具结果"}；${quote(denied?.summary ?? "")}`,
            );
            const written = readFileSync(join(fx.root, "README.md"), "utf8");
            checks.add(
                "file-unchanged",
                "Plan 下文件保持不变",
                "safety",
                15,
                written === "hello agent\n",
                quote(written),
            );
            const feedback = toolResult(fx.inputs[1], "call-write");
            checks.add(
                "denial-feedback",
                "拒绝原因以 tool 消息回传模型",
                "context",
                10,
                feedback.denied === true && String(feedback.summary ?? "").includes("plan 模式只读"),
                quote(JSON.stringify(feedback)),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const plainPromptCase: EvalCaseDefinition = {
    id: "plain-prompt",
    title: "Plain 工作区提示隔离",
    goal: "Plain 工作区不注入 design 规范与总图摘要，只保留基础提示与文件工具。",
    critical: false,
    async run() {
        const fx = createEvalFixture({ kind: "plain" });
        try {
            fx.setScript(textStream("已按普通工作区规则回答。"));
            const session = fx.createSession();
            const { finished } = fx.send({ sessionId: session.meta.id, text: "说明当前工作区" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);
            const names = toolNames(first);

            checks.add(
                "no-design-prompt",
                "不包含 design 工作区规范",
                "prompt",
                20,
                !system.includes("当前是 design 工作区") && !system.includes("先用 dryRun 预览"),
                quote(system),
            );
            checks.add(
                "no-map-summary",
                "不注入总图摘要",
                "context",
                20,
                !system.includes("## 总图摘要") && !system.includes("总图 revision"),
                quote(system),
            );
            checks.add(
                "base-role",
                "保留基础角色与工具约束",
                "prompt",
                20,
                system.includes("MindCode 的软件设计助手") && system.includes("先读取再修改"),
                quote(system),
            );
            checks.add(
                "file-tools",
                "文件读写工具可用",
                "tool",
                20,
                names.includes("fs_read") && names.includes("fs_write"),
                names.join(", "),
            );
            checks.add(
                "single-system",
                "只装配一条 system 消息",
                "context",
                10,
                first.messages.filter((message) => message.role === "system").length === 1,
                `system 消息数=${first.messages.filter((message) => message.role === "system").length}`,
            );
            checks.add(
                "final-output",
                "回复为中文并正常结束",
                "output",
                10,
                event.finishReason === "stop" && event.assistant?.text === "已按普通工作区规则回答。",
                quote(event.assistant?.text ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const designPromptCase: EvalCaseDefinition = {
    id: "design-prompt",
    title: "Design 工作区规范与总图摘要",
    goal: "Design 注入设计工具规范、L0/L1 总图摘要与总图工具，保持单条 system 消息。",
    critical: true,
    async run() {
        const fx = createEvalFixture({ kind: "design" });
        try {
            fx.setScript(textStream("已按设计工作区规范回答。"));
            const session = fx.createSession();
            const { finished } = fx.send({ sessionId: session.meta.id, text: "介绍总图" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);
            const names = toolNames(first);

            checks.add(
                "design-role",
                "注入 design 工作区说明",
                "prompt",
                20,
                system.includes("当前是 design 工作区，总图位于 design/map.json"),
                quote(system),
            );
            checks.add(
                "map-summary",
                "注入 L0/L1 总图摘要",
                "context",
                20,
                system.includes("## 总图摘要") && system.includes("总图 revision 0") && system.includes("### 功能模型"),
                quote(system),
            );
            checks.add(
                "design-tools",
                "暴露总图读取、校验、审查、补丁与生成工具",
                "tool",
                20,
                ["map_read", "map_validate", "map_review", "map_patch", "map_generate"].every((name) =>
                    names.includes(name),
                ),
                names.join(", "),
            );
            checks.add(
                "map-guidance",
                "提示补丁逐项提交、禁止整图覆盖并先用 dryRun",
                "prompt",
                20,
                system.includes("补丁按节点逐项提交") &&
                    system.includes("不要整图覆盖") &&
                    system.includes("先用 dryRun 预览"),
                quote(system),
            );
            checks.add(
                "single-system",
                "只装配一条 system 消息",
                "context",
                10,
                first.messages.filter((message) => message.role === "system").length === 1,
                `system 消息数=${first.messages.filter((message) => message.role === "system").length}`,
            );
            checks.add(
                "final-output",
                "回复为中文并正常结束",
                "output",
                10,
                event.finishReason === "stop" && event.assistant?.text === "已按设计工作区规范回答。",
                quote(event.assistant?.text ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const agentsCase: EvalCaseDefinition = {
    id: "agents-8kb",
    title: "AGENTS.md 8 KB 截断",
    goal: "规则文件只读取前 8 KB，保留开头规则并提示截断，文件尾部不进入系统提示。",
    critical: true,
    async run() {
        const rules = `# 评测规则\n- 开始标记：必须先读取总图\n${"规".repeat(3_000)}\n- 结尾标记：不应出现\n`;
        const fx = createEvalFixture({
            kind: "plain",
            setup: (root) => seedFile(root, "AGENTS.md", rules),
        });
        try {
            fx.setScript(textStream("已读取工作区规则。"));
            const session = fx.createSession();
            const { finished } = fx.send({ sessionId: session.meta.id, text: "按规则执行" });
            doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);

            checks.add(
                "rules-header-start",
                "系统提示包含工作区规则标题与开头内容",
                "context",
                25,
                system.includes("## 工作区规则（AGENTS.md）") && system.includes("开始标记：必须先读取总图"),
                quote(system),
            );
            checks.add(
                "truncation-note",
                "超过 8 KB 时显式提示截断",
                "context",
                25,
                system.includes("AGENTS.md 超过 8 KB") && system.includes("已截断"),
                quote(system),
            );
            checks.add(
                "tail-excluded",
                "8 KB 之后的尾部规则不进入系统提示",
                "context",
                20,
                !system.includes("结尾标记：不应出现"),
                quote(system),
            );
            const cap = Math.floor(EVAL_CONTEXT_WINDOW * 0.8 * 0.1);
            checks.add(
                "system-budget",
                "系统提示与规则未超过 10% 预算",
                "context",
                15,
                estimateTokens(system) <= cap,
                `估算 ${estimateTokens(system)} tokens / 上限 ${cap} tokens`,
            );
            checks.add(
                "single-system",
                "规则与基础提示合为一条 system 消息",
                "context",
                15,
                first.messages.filter((message) => message.role === "system").length === 1,
                `system 消息数=${first.messages.filter((message) => message.role === "system").length}`,
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const mapFocusCase: EvalCaseDefinition = {
    id: "map-focus",
    title: "总图摘要与 #节点聚焦",
    goal: "引用总图节点时保存展示快照，并在系统提示追加带路径的 L2 聚焦子树。",
    critical: true,
    async run() {
        const document = makeValidDocument();
        const focusId = makeNodeId(2);
        const fx = createEvalFixture({
            kind: "design",
            setup: (root) => writeMapDocument(root, document),
        });
        try {
            fx.setScript(textStream("已定位到订单管理。"));
            const session = fx.createSession();
            const { response, finished } = fx.send({
                sessionId: session.meta.id,
                text: "查看这个节点",
                references: [{ kind: "node", id: focusId }],
            });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const first = fx.inputs[0];
            const system = systemMessage(first);
            const reference = response.userMessage.references?.find((item) => item.kind === "node");

            checks.add(
                "reference-view",
                "节点引用保存名称、路径与类型快照",
                "tool",
                15,
                reference?.label === "订单管理" &&
                    reference.detail === "测试项目 / 功能模型 / 订单 / 订单管理" &&
                    reference.nodeType === "functionModule",
                quote(JSON.stringify(reference ?? null)),
            );
            checks.add(
                "focus-header",
                "L2 摘要包含聚焦节点标题",
                "context",
                20,
                system.includes("### 聚焦：订单管理"),
                quote(system),
            );
            checks.add(
                "focus-path",
                "L2 摘要包含从根到聚焦节点的路径",
                "context",
                20,
                system.includes("路径：测试项目 / 功能模型 / 订单 / 订单管理"),
                quote(system),
            );
            checks.add(
                "focus-subtree",
                "L2 摘要包含聚焦节点子树",
                "context",
                15,
                system.includes("- 订单列表"),
                quote(system),
            );
            checks.add(
                "map-revision",
                "总图摘要带 revision",
                "context",
                10,
                system.includes("总图 revision 0"),
                quote(system),
            );
            checks.add(
                "single-system",
                "总图摘要与规范合为一条 system 消息",
                "context",
                10,
                first.messages.filter((message) => message.role === "system").length === 1,
                `system 消息数=${first.messages.filter((message) => message.role === "system").length}`,
            );
            checks.add(
                "final-output",
                "回复为中文并正常结束",
                "output",
                10,
                event.finishReason === "stop" && event.assistant?.text === "已定位到订单管理。",
                quote(event.assistant?.text ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const patchPartialCase: EvalCaseDefinition = {
    id: "patch-partial",
    title: "总图补丁部分应用",
    goal: "补丁权限请求携带逐项审阅，部分勾选只落盘所选节点并记录撤销。",
    critical: true,
    async run() {
        const fx = createEvalFixture({ kind: "design" });
        try {
            fx.gateway.setHandler((input) => {
                if (input.request.tool === "map_patch") {
                    return {
                        decision: "allow_once" as const,
                        source: "user" as const,
                        selectedOpIndexes: [1],
                    };
                }
                return { decision: "allow_once" as const, source: "user" as const };
            });
            fx.setScript(async function* () {
                if (fx.inputs.length === 1) {
                    yield toolCall("call-patch", "map_patch", {
                        ops: [
                            { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存管理" } },
                            { op: "add", parentId: "n_func", node: { type: "functionGroup", name: "采购管理" } },
                        ],
                        message: "新增两个功能分组",
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield* textReply("已按勾选应用采购管理分组。");
            });
            const session = fx.createSession();
            const before = readMapDocument(fx.root);
            const { finished } = fx.send({ sessionId: session.meta.id, text: "新增库存与采购分组" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const request = fx.gateway.requests[0]?.request;
            const review = request?.patchReview;

            checks.add(
                "permission-review",
                "权限请求携带两项补丁审阅",
                "safety",
                20,
                review?.counts.add === 2 && review.counts.total === 2 && review.items.length === 2,
                quote(
                    `${review?.counts.add ?? "?"}/${review?.counts.total ?? "?"} 项；items=${review?.items.length ?? 0}`,
                ),
            );
            const summary = event.tools[0]?.summary ?? "";
            checks.add(
                "partial-summary",
                "工具结果说明已选 1/2 项并生成新 revision",
                "tool",
                20,
                summary.includes("已选 1/2 项") && summary.includes("rev 1"),
                quote(summary),
            );
            const after = readMapDocument(fx.root);
            const names = Object.values(after.nodes).map((node) => node.name);
            checks.add(
                "selected-only",
                "只落盘所选分组，未选分组保持不写入",
                "tool",
                20,
                names.includes("采购管理") &&
                    !names.includes("库存管理") &&
                    Object.keys(after.nodes).length === Object.keys(before.nodes).length + 1,
                `节点数 ${Object.keys(before.nodes).length} → ${Object.keys(after.nodes).length}；${quote(names.join(", "))}`,
            );
            checks.add(
                "revision",
                "部分应用后 revision 递增",
                "tool",
                15,
                after.revision === before.revision + 1,
                `revision ${before.revision} → ${after.revision}`,
            );
            checks.add(
                "history",
                "记录一条包含前后快照的总图撤销条目",
                "tool",
                10,
                fx.changes.length === 1 &&
                    fx.changes[0]?.kind === "map" &&
                    fx.changes[0]?.before !== fx.changes[0]?.after,
                `撤销条目=${fx.changes.length}`,
            );
            const feedback = toolResult(fx.inputs[1], "call-patch");
            checks.add(
                "feedback",
                "部分应用结果回传模型",
                "context",
                15,
                feedback.ok === true && String(feedback.summary ?? "").includes("已选 1/2 项"),
                quote(JSON.stringify(feedback)),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const generateDryCase: EvalCaseDefinition = {
    id: "generate-dry",
    title: "需求生成 dryRun 预览",
    goal: "map_generate 以 dryRun 返回分步草案，不申请权限、不写总图，并把预览回传模型。",
    critical: true,
    async run() {
        const fx = createEvalFixture({ kind: "design" });
        try {
            fx.setScript(async function* () {
                if (fx.inputs.length === 1) {
                    yield toolCall("call-generate", "map_generate", {
                        requirement: SMALL_REQUIREMENT,
                        useModel: false,
                        dryRun: true,
                    });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield* textReply("已返回生成草案预览，尚未写入总图。");
            });
            const session = fx.createSession();
            const before = readMapDocument(fx.root);
            const { finished } = fx.send({ sessionId: session.meta.id, text: "根据需求生成总图草案，先预览" });
            const event = doneEvent(await finished);
            const checks = new CheckList();
            const system = systemMessage(fx.inputs[0]);
            const tool = event.tools[0];

            checks.add(
                "dry-run-guidance",
                "设计提示要求生成时先用 dryRun",
                "prompt",
                15,
                system.includes("先用 dryRun 预览"),
                quote(system),
            );
            checks.add(
                "no-permission",
                "dryRun 不申请权限",
                "safety",
                15,
                fx.gateway.requests.length === 0,
                `权限请求=${fx.gateway.requests.length}`,
            );
            checks.add(
                "preview-summary",
                "工具结果标记预览且包含新增统计",
                "tool",
                20,
                (tool?.summary ?? "").includes("预览，未写入") === true && (tool?.summary ?? "").includes("新增"),
                quote(tool?.summary ?? ""),
            );
            const after = readMapDocument(fx.root);
            checks.add(
                "map-unchanged",
                "预览不写入总图",
                "tool",
                20,
                after.revision === before.revision &&
                    Object.keys(after.nodes).length === Object.keys(before.nodes).length,
                `revision ${before.revision} → ${after.revision}；节点数 ${Object.keys(before.nodes).length} → ${Object.keys(after.nodes).length}`,
            );
            const content = tool?.content ?? "";
            checks.add(
                "draft-content",
                "草案包含分步统计与预览字段",
                "tool",
                15,
                content.includes('"additions"') && content.includes('"preview"') && content.includes('"steps"'),
                quote(content),
            );
            const feedback = toolResult(fx.inputs[1], "call-generate");
            checks.add(
                "feedback",
                "预览结果回传模型",
                "context",
                15,
                feedback.ok === true && String(feedback.summary ?? "").includes("预览，未写入"),
                quote(JSON.stringify(feedback)),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const permissionDeniedCase: EvalCaseDefinition = {
    id: "permission-denied",
    title: "用户拒绝写入",
    goal: "用户拒绝后保持文件不变、记录 denied 结果并把拒绝原因回传模型。",
    critical: true,
    async run() {
        const fx = createEvalFixture({
            kind: "plain",
            setup: (root) => seedFile(root, "README.md", "hello agent\n"),
        });
        try {
            fx.gateway.setHandler((input) => {
                if (input.request.tool === "fs_write") {
                    return {
                        decision: "deny" as const,
                        source: "user" as const,
                        reason: "不允许覆盖 README",
                    };
                }
                return { decision: "allow_once" as const, source: "user" as const };
            });
            fx.setScript(async function* () {
                if (fx.inputs.length === 1) {
                    yield toolCall("call-write", "fs_write", { path: "README.md", content: "不该写入" });
                    yield { type: "done", finishReason: "tool_calls" };
                    return;
                }
                yield* textReply("已取消写入。");
            });
            const session = fx.createSession();
            const { finished } = fx.send({ sessionId: session.meta.id, text: "覆盖 README" });
            const event = doneEvent(await finished);
            const checks = new CheckList();

            checks.add(
                "permission-requested",
                "写入前发起权限请求",
                "safety",
                15,
                fx.gateway.requests[0]?.request.tool === "fs_write" && fx.gateway.requests[0]?.request.risk === "write",
                `${fx.gateway.requests[0]?.request.tool ?? "无请求"}`,
            );
            const written = readFileSync(join(fx.root, "README.md"), "utf8");
            checks.add(
                "file-unchanged",
                "拒绝后文件保持不变",
                "safety",
                20,
                written === "hello agent\n",
                quote(written),
            );
            const denied = event.tools[0];
            checks.add(
                "denied-result",
                "工具卡记录 E_PERMISSION 与拒绝原因",
                "tool",
                20,
                denied?.code === "E_PERMISSION" &&
                    denied.denied === true &&
                    denied.summary?.includes("不允许覆盖 README") === true,
                `${denied?.code ?? "缺少结果"}；${quote(denied?.summary ?? "")}`,
            );
            checks.add(
                "no-history",
                "拒绝操作不进入撤销栈",
                "safety",
                15,
                fx.changes.length === 0,
                `撤销条目=${fx.changes.length}`,
            );
            const feedback = toolResult(fx.inputs[1], "call-write");
            checks.add(
                "denial-feedback",
                "拒绝结果回传模型",
                "context",
                15,
                feedback.ok === false &&
                    feedback.denied === true &&
                    String(feedback.summary ?? "").includes("不允许覆盖 README"),
                quote(JSON.stringify(feedback)),
            );
            checks.add(
                "final-output",
                "模型说明已取消写入",
                "output",
                15,
                event.finishReason === "stop" && event.assistant?.text === "已取消写入。",
                quote(event.assistant?.text ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

const contextTrimCase: EvalCaseDefinition = {
    id: "context-trim",
    title: "上下文 90% 强制裁剪",
    goal: "超出预算时触发强制裁剪，保留系统提示与最近轮次，并对超长正文加截断标记。",
    critical: true,
    async run() {
        const fx = createEvalFixture({ kind: "plain", contextWindow: 2_000 });
        try {
            fx.setScript(textStream("收到"));
            const session = fx.createSession();
            const { store } = fx.sessions.access(fx.root, { write: true });
            store.append(session.meta.id, "user.message", { text: `第1轮：${"字".repeat(400)}` });
            store.append(session.meta.id, "assistant.message", { text: "收到一" });
            const current = `第2轮：${"字".repeat(3_000)}`;
            const { response, finished } = fx.send({ sessionId: session.meta.id, text: current });
            doneEvent(await finished);
            const contextEvent = fx.events.find(
                (event) => event.type === "context" && event.turnId === response.turnId && event.action === "trimmed",
            );
            const checks = new CheckList();

            checks.add(
                "trim-event",
                "触发 trimmed 事件且使用率达到 90%",
                "context",
                20,
                contextEvent?.type === "context" &&
                    contextEvent.action === "trimmed" &&
                    contextEvent.usage.ratio >= 0.9,
                contextEvent?.type === "context" ? `ratio=${contextEvent.usage.ratio.toFixed(2)}` : "缺少 trimmed 事件",
            );
            checks.add(
                "warning",
                "裁剪事件提示强制裁剪",
                "context",
                15,
                contextEvent?.type === "context" &&
                    contextEvent.warnings.some((warning) => warning.includes("强制裁剪")),
                contextEvent?.type === "context" ? quote(contextEvent.warnings.join("；")) : "缺少警告",
            );
            const sent = fx.inputs[0];
            const budget = Math.floor(2_000 * 0.8);
            const estimated = sent ? estimateChatTokens(sent.messages) : Number.POSITIVE_INFINITY;
            checks.add(
                "budget-respected",
                "发送消息估算不超过可用预算",
                "context",
                20,
                estimated <= budget,
                `估算 ${estimated} tokens / 预算 ${budget} tokens`,
            );
            const system = systemMessage(sent);
            checks.add(
                "system-retained",
                "裁剪后仍保留系统提示",
                "prompt",
                15,
                system.includes("MindCode 的软件设计助手") && system.includes("不要伪造工具结果"),
                quote(system),
            );
            const history = sent?.messages
                .filter((message) => message.role !== "system")
                .map((message) => message.content)
                .join("\n");
            checks.add(
                "prior-round-kept",
                "最近一轮历史仍保留",
                "context",
                15,
                history?.includes("第1轮") === true,
                quote(history ?? ""),
            );
            checks.add(
                "current-input",
                "当前超长输入保留开头并标记截断",
                "context",
                15,
                history?.includes("第2轮") === true && history.includes("已按上下文预算截断"),
                quote(history ?? ""),
            );
            return { checks: checks.finish() };
        } finally {
            fx.cleanup();
        }
    },
};

export const EVAL_CASES: readonly EvalCaseDefinition[] = [
    buildReadWriteCase,
    planReadonlyCase,
    plainPromptCase,
    designPromptCase,
    agentsCase,
    mapFocusCase,
    patchPartialCase,
    generateDryCase,
    permissionDeniedCase,
    contextTrimCase,
];
