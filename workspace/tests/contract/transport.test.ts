import { readFileSync } from "node:fs";
import { type Server, createServer as createHttpServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { type AddressInfo, type Socket, connect as netConnect } from "node:net";
import { describe, expect, it } from "vitest";
import { OpenAICompatibleProvider } from "../../src/core/providers/openai-compatible";
import { chatRequest, collectEvents, loadSseFixture } from "./support/fixtures";

const cert = readFileSync(new URL("../fixtures/tls/cert.pem", import.meta.url), "utf8");
const key = readFileSync(new URL("../fixtures/tls/key.pem", import.meta.url), "utf8");

interface ManagedServer {
    port: number;
    close(): Promise<void>;
}

/**
 * 启动测试服务器并跟踪原始 socket。
 * CONNECT 隧道会把 socket 从 HTTP 服务器的连接表里摘掉，`closeAllConnections()`
 * 管不到它，不显式销毁会让 `close()` 一直等到客户端 keep-alive 超时（约 3s）。
 */
async function startServer(server: Server): Promise<ManagedServer> {
    const sockets = new Set<Socket>();
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    return {
        port: (server.address() as AddressInfo).port,
        async close() {
            for (const socket of sockets) {
                socket.destroy();
            }
            await new Promise<void>((resolve) => {
                server.close(() => resolve());
            });
        },
    };
}

function createProvider(baseUrl: string, options: { proxyUrl?: string; customCa?: string }): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
        baseUrl,
        apiKey: "sk-transport-secret",
        retry: { maxRetries: 0 },
        timeoutMs: 5_000,
        ...options,
    });
}

describe("Provider 传输层（代理与自定义 CA）", () => {
    it("自定义 CA 可访问自签名 HTTPS 服务", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const server = await startServer(
            createHttpsServer({ cert, key }, (_request, response) => {
                response.writeHead(200, { "content-type": "text/event-stream" });
                response.end(raw);
            }),
        );
        try {
            const withCa = await collectEvents(
                createProvider(`https://127.0.0.1:${server.port}/v1`, { customCa: cert }).stream(chatRequest()),
            );
            expect(withCa.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });

            const withoutCa = await collectEvents(
                createProvider(`https://127.0.0.1:${server.port}/v1`, {}).stream(chatRequest()),
            );
            expect(withoutCa).toHaveLength(1);
            expect(withoutCa[0]).toMatchObject({ type: "error", code: "E_NETWORK" });
        } finally {
            await server.close();
        }
    });

    it("通过 HTTP 代理转发请求", async () => {
        const raw = loadSseFixture("openai-text-tool.jsonl");
        const target = await startServer(
            createHttpServer((_request, response) => {
                response.writeHead(200, { "content-type": "text/event-stream" });
                response.end(raw);
            }),
        );

        let proxyHits = 0;
        const proxyServer = createHttpServer((request, response) => {
            proxyHits += 1;
            const targetUrl = new URL(request.url ?? "");
            const forwarded = httpRequest(
                {
                    hostname: targetUrl.hostname,
                    port: targetUrl.port,
                    path: `${targetUrl.pathname}${targetUrl.search}`,
                    method: request.method,
                    headers: request.headers,
                },
                (upstream) => {
                    response.writeHead(upstream.statusCode ?? 502, upstream.headers);
                    upstream.pipe(response);
                },
            );
            forwarded.on("error", () => {
                response.writeHead(502);
                response.end("proxy error");
            });
            request.pipe(forwarded);
        });
        // undici 的 ProxyAgent 对 HTTP 目标也使用 CONNECT 隧道。
        proxyServer.on("connect", (request, clientSocket, head) => {
            proxyHits += 1;
            const [host, port] = (request.url ?? "").split(":");
            const upstream = netConnect(Number(port), host, () => {
                clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
                if (head.length > 0) {
                    upstream.write(head);
                }
                upstream.pipe(clientSocket);
                clientSocket.pipe(upstream);
            });
            upstream.on("error", () => clientSocket.destroy());
            clientSocket.on("error", () => upstream.destroy());
            upstream.on("close", () => clientSocket.destroy());
            clientSocket.on("close", () => upstream.destroy());
        });
        const proxy = await startServer(proxyServer);

        try {
            const events = await collectEvents(
                createProvider(`http://127.0.0.1:${target.port}/v1`, {
                    proxyUrl: `http://127.0.0.1:${proxy.port}`,
                }).stream(chatRequest()),
            );

            expect(proxyHits).toBe(1);
            expect(events.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
        } finally {
            await proxy.close();
            await target.close();
        }
    });

    it("代理认证失败返回可读网络错误", async () => {
        const proxyServer = createHttpServer((_request, response) => {
            response.writeHead(407, { "proxy-authenticate": 'Basic realm="test"' });
            response.end("proxy authentication required");
        });
        proxyServer.on("connect", (_request, clientSocket) => {
            clientSocket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n");
        });
        const proxy = await startServer(proxyServer);
        try {
            const events = await collectEvents(
                createProvider("http://127.0.0.1:1/v1", {
                    proxyUrl: `http://user:topsecret@127.0.0.1:${proxy.port}`,
                }).stream(chatRequest()),
            );

            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({ type: "error", code: "E_NETWORK" });
            const event = events[0];
            if (event?.type === "error") {
                expect(event.message).not.toContain("topsecret");
            }
        } finally {
            await proxy.close();
        }
    });
});
