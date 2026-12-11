import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
    DEFAULT_TOOL_DEFS,
    ToolRegistry,
    ToolRegistryError,
    createDefaultToolRegistry,
    defineTool,
} from "../../src/core/tools";

function makeTool(name: string, overrides: Partial<Parameters<typeof defineTool>[0]> = {}) {
    return defineTool({
        name,
        description: `${name} 测试工具`,
        parameters: z.object({ path: z.string() }).strict(),
        risk: "read",
        execute: async () => ({ ok: true, summary: "ok" }),
        ...overrides,
    });
}

describe("工具注册表", () => {
    it("默认注册表包含文件、Shell 与总图工具，并输出可用的 JSON Schema", () => {
        const registry = createDefaultToolRegistry();
        expect(registry.list().map((tool) => tool.name)).toEqual([
            "fs_read",
            "fs_list",
            "fs_glob",
            "fs_grep",
            "fs_write",
            "fs_edit",
            "shell_run",
            "map_read",
            "map_validate",
            "map_review",
            "map_patch",
            "map_generate",
            "map_export",
        ]);
        expect(DEFAULT_TOOL_DEFS).toHaveLength(13);

        const schemas = registry.schemaList();
        const read = schemas.find((schema) => schema.name === "fs_read");
        expect(read?.parameters).toMatchObject({
            type: "object",
            properties: expect.objectContaining({ path: expect.objectContaining({ type: "string" }) }),
        });
        expect(read?.parameters.required).toContain("path");
        expect(read?.description.length).toBeGreaterThan(0);

        const write = registry.get("fs_write");
        expect(write?.risk).toBe("write");
        expect(registry.get("map_generate")?.risk).toBe("write");
        expect(registry.get("shell_run")?.risk).toBe("danger");
        expect(registry.get("missing")).toBeUndefined();
        expect(registry.has("fs_read")).toBe(true);
    });

    it("schemaList 返回副本，调用方修改不会污染注册表", () => {
        const registry = new ToolRegistry([makeTool("fs_read")]);
        const first = registry.schemaList();
        const properties = first[0]?.parameters.properties as Record<string, unknown>;
        properties.injected = { type: "string" };

        const second = registry.schemaList();
        expect(second[0]?.parameters.properties).not.toHaveProperty("injected");
    });

    it("拒绝重复名称、非 snake_case、空描述与非法超时", () => {
        const cases: Array<[string, ReturnType<typeof makeTool>]> = [
            ["bad-name", makeTool("fs-read")],
            ["uppercase", makeTool("FsRead")],
            ["leading-digit", makeTool("1read")],
            ["empty-name", makeTool("")],
            ["empty-description", makeTool("fs_read", { description: "   " })],
            ["long-description", makeTool("fs_read", { description: "长".repeat(201) })],
            ["zero-timeout", makeTool("fs_read", { timeoutMs: 0 })],
            ["negative-timeout", makeTool("fs_read", { timeoutMs: -1 })],
            ["nan-timeout", makeTool("fs_read", { timeoutMs: Number.NaN })],
        ];
        for (const [label, tool] of cases) {
            expect(() => new ToolRegistry([tool]), label).toThrow(ToolRegistryError);
        }

        expect(() => new ToolRegistry([makeTool("fs_read"), makeTool("fs_read")])).toThrow(/名称重复/);
    });

    it("参数 schema 根节点必须是 object", () => {
        const tool = defineTool({
            name: "bad_schema",
            description: "根节点不是对象",
            parameters: z.string(),
            risk: "read",
            execute: async () => ({ ok: true, summary: "ok" }),
        });
        expect(() => new ToolRegistry([tool])).toThrow(/根节点必须是 object/);
    });

    it("一次性报告全部问题，便于启动时修复", () => {
        try {
            new ToolRegistry([makeTool("Bad-Name"), makeTool("other", { description: "" })]);
            throw new Error("应当抛出 ToolRegistryError");
        } catch (error) {
            expect(error).toBeInstanceOf(ToolRegistryError);
            const issues = (error as ToolRegistryError).issues;
            expect(issues.map((issue) => issue.tool)).toEqual(["Bad-Name", "other"]);
            expect(issues).toHaveLength(2);
        }
    });
});
