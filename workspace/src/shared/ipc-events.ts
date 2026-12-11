export interface IpcEventSource {
    on(channel: string, listener: (event: unknown, payload: unknown) => void): void;
    removeListener(channel: string, listener: (event: unknown, payload: unknown) => void): void;
}

/**
 * 订阅主进程事件并返回幂等解绑函数。
 * 只把 payload 交给渲染进程，不暴露 Electron 的 event 对象。
 */
export function subscribeIpcEvent<T>(
    source: IpcEventSource,
    channel: string,
    listener: (payload: T) => void,
): () => void {
    let active = true;
    const handler = (_event: unknown, payload: unknown): void => {
        if (active) {
            listener(payload as T);
        }
    };

    source.on(channel, handler);
    return () => {
        if (!active) {
            return;
        }
        active = false;
        source.removeListener(channel, handler);
    };
}
