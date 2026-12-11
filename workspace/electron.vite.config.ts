import react from "@vitejs/plugin-react";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import type { Plugin } from "vite";

/**
 * 开发模式下 React Refresh 会注入内联脚本，Vite HMR 还会建立 WebSocket；
 * 仅开发期放宽 script-src 与 connect-src，生产构建保留 index.html 的严格 CSP。
 */
function devCspPlugin(): Plugin {
    return {
        name: "mindcode-dev-csp",
        transformIndexHtml(html, context) {
            if (!context.server) {
                return html;
            }
            const localUrl = context.server.resolvedUrls?.local?.[0] ?? "http://localhost:5173/";
            const origin = new URL(localUrl).origin;
            const wsOrigin = origin.replace(/^http/, "ws");
            return html
                .replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
                .replace("connect-src 'self'", `connect-src 'self' ${origin} ${wsOrigin}`);
        },
    };
}

export default defineConfig({
    main: {
        plugins: [externalizeDepsPlugin()],
    },
    preload: {
        plugins: [externalizeDepsPlugin()],
    },
    renderer: {
        plugins: [react(), devCspPlugin()],
    },
});
