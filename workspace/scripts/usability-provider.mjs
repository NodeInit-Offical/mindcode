import { createServer } from "node:http";

/**
 * T6-03 可用性测试专用的本地 OpenAI 兼容服务。
 *
 * 只返回脚本化数据，不访问外网，也不需要真实 API Key：
 * - 第一轮按需求返回一个 `map_patch` 工具调用（20 个节点：功能分组、模块实例、模块引用
 *   与名称近似的分组各 1 个，其余 16 个分组；用于触发 W-06 警告）；
 * - 工具结果回传后返回文字总结；
 * - 其他提问返回固定说明文本。
 *
 * 启动：node scripts/usability-provider.mjs
 * 默认地址：http://127.0.0.1:3210/v1
 */

const port = Number(process.env.MINDCODE_USABILITY_PORT ?? 3210);
const orderGroupId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const orderModuleId = "n_01ARZ3NDEKTSV4RRFFQ69G5FAW";
const generatedNames = [
    "客户关系维护",
    "商品信息发布",
    "库存实时查询",
    "采购申请审批",
    "供应合作评估",
    "财务对账处理",
    "电子发票开具",
    "经营报表分析",
    "角色权限配置",
    "站内消息通知",
    "业务流程审批",
    "物流轨迹跟踪",
    "售后工单处理",
    "数据质量分析",
    "风险规则控制",
    "合同签署管理",
];
const generatedOps = [
    {
        op: "add",
        parentId: "n_func",
        node: { id: orderGroupId, type: "functionGroup", name: "订单管理" },
    },
    {
        op: "add",
        parentId: "n_instances",
        node: { id: orderModuleId, type: "functionModule", name: "订单处理", meta: { code: "OrderModule" } },
    },
    {
        op: "add",
        parentId: orderGroupId,
        node: { type: "functionModuleRef", name: "订单处理", props: { instanceId: orderModuleId } },
    },
    {
        op: "add",
        parentId: "n_func",
        node: { type: "functionGroup", name: "订单管里" },
    },
    ...generatedNames.map((name) => ({
        op: "add",
        parentId: "n_func",
        node: { type: "functionGroup", name },
    })),
];

function lastUserPrompt(messages) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
        const message = messages[index];
        if (message?.role === "user") {
            return String(message.content ?? "");
        }
    }
    return "";
}

function toolResultsAfterLastUser(messages) {
    let index = messages.length - 1;
    for (; index >= 0; index -= 1) {
        if (messages[index]?.role === "user") {
            break;
        }
    }
    return messages.slice(index + 1).filter((message) => message.role === "tool").length;
}

function scriptedReply(body) {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const prompt = lastUserPrompt(messages);
    const toolResults = toolResultsAfterLastUser(messages);
    const wantsPatch = /生成|设计|订单|需求/.test(prompt);

    if (wantsPatch && toolResults === 0) {
        return {
            toolCalls: [
                {
                    id: "call_usability_patch",
                    name: "map_patch",
                    arguments: {
                        message: "可用性测试脚本补丁",
                        scope: "function",
                        ops: generatedOps,
                    },
                },
            ],
        };
    }

    return {
        text: [
            "已生成 20 个节点，并放入补丁审阅（含 1 条命名近似警告 W-06）。",
            "",
            "1. 在右侧审阅面板确认变更后应用；",
            "2. 点击「校验总图」查看警告（功能分组「订单管里」与「订单管理」名称近似）；",
            "3. 在导出中心选择 Mermaid 或 PNG 生成评审稿。",
        ].join("\n"),
    };
}

const server = createServer((request, response) => {
    if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(
            JSON.stringify({
                object: "list",
                data: [{ id: "usability-scripted", object: "model", owned_by: "mindcode-test" }],
            }),
        );
        return;
    }
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
    }

    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
        let body;
        try {
            body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        } catch {
            response.writeHead(400).end();
            return;
        }

        response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache",
            connection: "keep-alive",
        });

        const send = (payload) => {
            if (!response.writableEnded && !response.destroyed) {
                response.write(`data: ${JSON.stringify(payload)}\n\n`);
            }
        };
        const finish = () => {
            if (!response.writableEnded && !response.destroyed) {
                response.write("data: [DONE]\n\n");
                response.end();
            }
        };

        const reply = scriptedReply(body);
        if (reply.text) {
            send({ choices: [{ index: 0, delta: { content: reply.text } }] });
        }
        if (reply.toolCalls) {
            send({
                choices: [
                    {
                        index: 0,
                        delta: {
                            tool_calls: reply.toolCalls.map((call, index) => ({
                                index,
                                id: call.id,
                                type: "function",
                                function: {
                                    name: call.name,
                                    arguments: JSON.stringify(call.arguments),
                                },
                            })),
                        },
                    },
                ],
            });
        }
        send({
            choices: [
                {
                    index: 0,
                    delta: {},
                    finish_reason: reply.toolCalls ? "tool_calls" : "stop",
                },
            ],
        });
        finish();
    });
});

server.listen(port, "127.0.0.1", () => {
    console.log(`[usability] scripted provider: http://127.0.0.1:${port}/v1`);
    console.log("[usability] API Key 可填写任意伪造值，例如 test-dummy-key");
});
