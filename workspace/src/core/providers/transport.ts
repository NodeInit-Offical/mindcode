import { Agent, type Dispatcher, ProxyAgent, fetch as undiciFetch } from "undici";
import type { FetchLike } from "./types";

export interface ProviderFetchOptions {
    /** 测试或宿主注入的 fetch；设置后忽略代理/CA 选项。 */
    fetch?: FetchLike;
    proxyUrl?: string;
    customCa?: string;
}

/**
 * 默认 fetch 不识别 HTTP(S) 代理与运行时自定义 CA；有这些配置时改用 undici
 * dispatcher。测试可继续注入 fetch，完全离线运行。
 */
export function createProviderFetch(options: ProviderFetchOptions): FetchLike {
    if (options.fetch) {
        return options.fetch;
    }
    if (!options.proxyUrl && !options.customCa) {
        return (input, init) => fetch(input, init);
    }

    const dispatcher = createDispatcher(options);
    return (input, init) =>
        undiciFetch(input, { ...init, dispatcher } as unknown as Parameters<
            typeof undiciFetch
        >[1]) as unknown as Promise<Response>;
}

function createDispatcher(options: ProviderFetchOptions): Dispatcher {
    const customCa = options.customCa?.trim();
    if (options.proxyUrl) {
        return new ProxyAgent({
            uri: validateProxyUrl(options.proxyUrl),
            ...(customCa
                ? {
                      requestTls: { ca: customCa },
                      proxyTls: { ca: customCa },
                  }
                : {}),
        });
    }
    if (!customCa) {
        return new Agent();
    }
    return new Agent({ connect: { ca: customCa } });
}

function validateProxyUrl(value: string): string {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new Error("代理地址不是合法 URL。");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("代理地址只支持 http:// 或 https://。");
    }
    return value;
}

/**
 * 代理 URL 中的密码可能被底层错误信息回显；生成用户可见错误时一并脱敏。
 */
export function transportSecrets(apiKey: string, proxyUrl?: string): string[] {
    const secrets = [apiKey];
    if (!proxyUrl) {
        return secrets;
    }
    try {
        const password = new URL(proxyUrl).password;
        if (password) {
            secrets.push(password);
            const decoded = decodeURIComponent(password);
            if (decoded !== password) {
                secrets.push(decoded);
            }
        }
    } catch {
        // 非法代理 URL 会在创建 dispatcher 时给出配置错误。
    }
    return secrets;
}
