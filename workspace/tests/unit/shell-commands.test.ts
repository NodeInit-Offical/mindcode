import { describe, expect, it } from "vitest";
import { filterCommands } from "../../src/renderer/src/shell/commands";
import type { ShellCommand } from "../../src/renderer/src/shell/types";

const commands: ShellCommand[] = [
    {
        id: "app.theme",
        group: "外观",
        title: "切换主题",
        hint: "Ctrl+T",
        keywords: ["theme", "dark", "light"],
        run: () => undefined,
    },
    {
        id: "app.settings",
        group: "应用",
        title: "打开设置",
        hint: "Ctrl+,",
        keywords: ["settings", "preferences"],
        run: () => undefined,
    },
    {
        id: "workspace.create",
        group: "工作区",
        title: "新建工作区…",
        keywords: ["new", "创建", "design"],
        run: () => undefined,
    },
];

describe("命令面板过滤", () => {
    it("空查询返回全部命令", () => {
        expect(filterCommands(commands, "")).toEqual(commands);
        expect(filterCommands(commands, "   ")).toEqual(commands);
    });

    it("匹配标题、分组、提示与关键词，忽略大小写", () => {
        expect(filterCommands(commands, "主题").map((command) => command.id)).toEqual(["app.theme"]);
        expect(filterCommands(commands, "应用").map((command) => command.id)).toEqual(["app.settings"]);
        expect(filterCommands(commands, "ctrl+,").map((command) => command.id)).toEqual(["app.settings"]);
        expect(filterCommands(commands, "THEME").map((command) => command.id)).toEqual(["app.theme"]);
    });

    it("多个关键词按 AND 组合", () => {
        expect(filterCommands(commands, "new design").map((command) => command.id)).toEqual(["workspace.create"]);
        expect(filterCommands(commands, "new settings")).toEqual([]);
    });

    it("没有匹配时返回空数组", () => {
        expect(filterCommands(commands, "不存在的命令")).toEqual([]);
    });
});
