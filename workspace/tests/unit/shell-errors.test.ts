import { describe, expect, it } from "vitest";
import { errorNotice, sameWorkspacePath, toShellError } from "../../src/renderer/src/shell/errors";
import { IpcCallError } from "../../src/shared/ipc";

describe("渲染层错误归一化", () => {
    it("IpcCallError 保留错误码与参数问题", () => {
        const error = new IpcCallError({
            code: "E_IPC",
            message: "IPC 参数校验失败",
            details: {
                path: "D:\\design\\demo",
                issues: [
                    { path: "path", message: "不能为空" },
                    { path: "kind", message: "类型非法" },
                ],
            },
        });

        expect(toShellError(error)).toEqual({
            code: "E_IPC",
            message: "IPC 参数校验失败",
            detail: "path: 不能为空\nkind: 类型非法",
        });
    });

    it("没有 issues 时使用路径作为详情", () => {
        const error = new IpcCallError({
            code: "E_WS_LOCKED",
            message: "工作区已被占用",
            details: { path: "D:\\design\\demo" },
        });
        expect(toShellError(error)).toEqual({
            code: "E_WS_LOCKED",
            message: "工作区已被占用",
            detail: "D:\\design\\demo",
        });
    });

    it("普通 Error 与未知值有稳定兜底", () => {
        expect(toShellError(new Error("")).code).toBe("E_RENDERER");
        expect(toShellError(new Error("")).message).toBe("界面操作失败");
        expect(toShellError("boom")).toEqual({ code: "E_UNKNOWN", message: "未知错误" });
    });

    it("errorNotice 合并消息与详情", () => {
        const error = new IpcCallError({
            code: "E_IPC",
            message: "IPC 参数校验失败",
            details: { issues: [{ path: "name", message: "过长" }] },
        });
        expect(errorNotice("创建工作区失败", error)).toEqual({
            tone: "danger",
            title: "创建工作区失败",
            detail: "IPC 参数校验失败\nname: 过长",
        });
    });

    it("errorNotice 可附带可点击的重试", () => {
        const retry = (): void => undefined;
        const notice = errorNotice("打开工作区失败", new Error("磁盘不可用"), retry);
        expect(notice.actionLabel).toBe("重试");
        expect(notice.action).toBe(retry);
    });
});

describe("工作区路径比较", () => {
    it("忽略 Windows 大小写、分隔符与尾部分隔符", () => {
        expect(sameWorkspacePath("D:\\Design\\CFUQ\\", "d:/design/cfuq")).toBe(true);
        expect(sameWorkspacePath("D:\\design\\demo", "D:\\design\\demo\\")).toBe(true);
    });

    it("不同路径不相等", () => {
        expect(sameWorkspacePath("D:\\design\\a", "D:\\design\\b")).toBe(false);
    });
});
