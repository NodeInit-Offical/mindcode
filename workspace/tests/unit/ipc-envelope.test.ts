import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ConfigError } from "../../src/core/config";
import { WorkspaceError } from "../../src/core/workspaces";
import { handleIpcRequest, toIpcError } from "../../src/main/ipc/envelope";
import { IPC_VERSION, IpcCallError, isIpcVersionCompatible, unwrapIpcResult } from "../../src/shared/ipc";
import { type IpcEventSource, subscribeIpcEvent } from "../../src/shared/ipc-events";

type Listener = (event: unknown, payload: unknown) => void;

function createEventSource(): {
    source: IpcEventSource;
    emit(channel: string, payload: unknown): void;
    count(channel: string): number;
} {
    const listeners = new Map<string, Set<Listener>>();
    return {
        source: {
            on(channel, listener) {
                const set = listeners.get(channel) ?? new Set<Listener>();
                set.add(listener);
                listeners.set(channel, set);
            },
            removeListener(channel, listener) {
                listeners.get(channel)?.delete(listener);
            },
        },
        emit(channel, payload) {
            for (const listener of listeners.get(channel) ?? []) {
                listener(undefined, payload);
            }
        },
        count(channel) {
            return listeners.get(channel)?.size ?? 0;
        },
    };
}

describe("IPC 信封", () => {
    it("成功时返回 { ok: true, data }", async () => {
        const schema = z.object({ value: z.number() }).strict();

        const result = await handleIpcRequest(schema, { value: 3 }, (request) => request.value * 2);

        expect(result).toEqual({ ok: true, data: 6 });
    });

    it("非法参数返回 E_IPC 且不进入业务处理", async () => {
        const schema = z.object({ name: z.string().min(1) }).strict();
        let called = false;

        const result = await handleIpcRequest(schema, { name: "" }, () => {
            called = true;
            return "should-not-run";
        });

        expect(called).toBe(false);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.code).toBe("E_IPC");
            expect(result.error.details?.issues?.[0]?.path).toBe("name");
        }
    });

    it("工作区错误保留 E_WS_* 与路径", () => {
        const error = toIpcError(new WorkspaceError("E_WS_LOCKED", "工作区被占用", "C:\\design"));

        expect(error).toEqual({
            code: "E_WS_LOCKED",
            message: "工作区被占用",
            details: { path: "C:\\design" },
        });
    });

    it("配置错误保留 E_CONFIG_* 与字段路径", () => {
        const error = toIpcError(new ConfigError("E_CONFIG_SECRET_UNAVAILABLE", "安全存储不可用", "apiKey"));

        expect(error).toEqual({
            code: "E_CONFIG_SECRET_UNAVAILABLE",
            message: "安全存储不可用",
            details: { path: "apiKey" },
        });
    });

    it("未知异常收敛为 E_INTERNAL，不携带堆栈", () => {
        const error = toIpcError(new Error("磁盘不可用"));

        expect(error.code).toBe("E_INTERNAL");
        expect(error.message).toBe("磁盘不可用");
        expect(error).not.toHaveProperty("stack");
    });
});

describe("IPC 客户端工具", () => {
    it("unwrapIpcResult 成功取值，失败抛 IpcCallError", () => {
        expect(unwrapIpcResult({ ok: true, data: 42 })).toBe(42);

        try {
            unwrapIpcResult({ ok: false, error: { code: "E_WS_READ_ONLY", message: "只读" } });
            throw new Error("应当抛错");
        } catch (error) {
            expect(error).toBeInstanceOf(IpcCallError);
            expect((error as IpcCallError).code).toBe("E_WS_READ_ONLY");
        }
    });

    it("版本握手只接受完全匹配", () => {
        expect(isIpcVersionCompatible({ ipcVersion: IPC_VERSION })).toBe(true);
        expect(isIpcVersionCompatible({ ipcVersion: IPC_VERSION + 1 })).toBe(false);
    });

    it("事件订阅只推送 payload，解绑后不再触发且可重复调用", () => {
        const events = createEventSource();
        const received: unknown[] = [];
        const unsubscribe = subscribeIpcEvent(events.source, "workspace:event", (payload) => {
            received.push(payload);
        });

        events.emit("workspace:event", { type: "opened" });
        expect(received).toEqual([{ type: "opened" }]);
        expect(events.count("workspace:event")).toBe(1);

        unsubscribe();
        expect(events.count("workspace:event")).toBe(0);
        events.emit("workspace:event", { type: "closed" });
        expect(received).toHaveLength(1);

        unsubscribe();
        expect(events.count("workspace:event")).toBe(0);
    });
});
