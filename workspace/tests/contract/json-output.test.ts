import { describe, expect, it } from "vitest";
import { parseJsonResponse } from "../../src/core/providers/json";

describe("结构化输出解析", () => {
    it("解析纯 JSON 对象", () => {
        expect(parseJsonResponse('{"ops":[{"op":"add"}]}')).toEqual({
            ok: true,
            value: { ops: [{ op: "add" }] },
        });
    });

    it("剥离 Markdown 代码块", () => {
        const result = parseJsonResponse('```json\n{"message":"补丁"}\n```');
        expect(result).toEqual({ ok: true, value: { message: "补丁" } });
    });

    it("跳过前后说明并按括号配对提取 JSON", () => {
        const result = parseJsonResponse('好的，补丁如下：{"text":"含 } 与 \\" 引号","nested":{"a":[1,2]}} 请审阅。');
        expect(result).toEqual({
            ok: true,
            value: { text: '含 } 与 " 引号', nested: { a: [1, 2] } },
        });
    });

    it("支持数组根节点", () => {
        expect(parseJsonResponse("说明在前 [1,2,3] 说明在后")).toEqual({ ok: true, value: [1, 2, 3] });
    });

    it("非法或空响应返回可降级的错误", () => {
        expect(parseJsonResponse("")).toMatchObject({ ok: false, error: /为空/ });
        expect(parseJsonResponse("这不是 JSON")).toMatchObject({ ok: false, error: /不是合法 JSON/ });
        expect(parseJsonResponse('{"unterminated": true')).toMatchObject({ ok: false });
    });
});
