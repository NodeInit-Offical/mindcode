import { type IpcMainInvokeEvent, ipcMain } from "electron";
import type { ZodType } from "zod";
import type { IpcInvokeChannel, IpcRequest, IpcResponse } from "../../shared/ipc";
import { handleIpcRequest } from "./envelope";

export interface IpcRouter {
    handle<K extends IpcInvokeChannel>(
        channel: K,
        schema: ZodType<IpcRequest<K>, unknown>,
        handler: (request: IpcRequest<K>, event: IpcMainInvokeEvent) => IpcResponse<K> | Promise<IpcResponse<K>>,
    ): void;
    dispose(): void;
}

/**
 * Electron 侧薄适配层：通道注册、信封、错误转换与解绑。
 * 业务语义全部在 `handleIpcRequest` 和工作区服务桥中，便于单测。
 */
export function createIpcRouter(): IpcRouter {
    const channels: string[] = [];
    const registered = new Set<string>();

    return {
        handle(channel, schema, handler): void {
            if (registered.has(channel)) {
                throw new Error(`IPC 通道重复注册：${channel}`);
            }
            registered.add(channel);
            channels.push(channel);

            ipcMain.handle(channel, async (event, raw: unknown) => {
                const result = await handleIpcRequest(schema, raw, (request) => handler(request, event));
                if (!result.ok && result.error.code === "E_INTERNAL") {
                    console.error(`[mindcode] IPC ${channel} 处理失败：${result.error.message}`);
                }
                return result;
            });
        },
        dispose(): void {
            for (const channel of channels) {
                ipcMain.removeHandler(channel);
            }
            channels.length = 0;
            registered.clear();
        },
    };
}
