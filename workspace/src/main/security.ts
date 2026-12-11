import { fileURLToPath } from "node:url";

const EXTERNAL_PROTOCOLS = new Set(["http:", "https:"]);

export function parseUrl(value: string): URL | null {
    try {
        return new URL(value);
    } catch {
        return null;
    }
}

/**
 * 仅允许用系统浏览器打开 http/https，拒绝 file/data/javascript 等协议。
 */
export function isExternalUrlAllowed(value: string): boolean {
    const url = parseUrl(value);
    return Boolean(url && EXTERNAL_PROTOCOLS.has(url.protocol) && url.hostname);
}

function canonicalFilePath(url: URL): string | null {
    try {
        const filePath = fileURLToPath(url);
        return process.platform === "win32" ? filePath.toLowerCase() : filePath;
    } catch {
        return null;
    }
}

/**
 * 导航只允许留在当前应用文档内：
 * - 开发模式：同源（Vite dev server）
 * - 生产模式：同一个 file 文档
 */
export function shouldAllowNavigation(targetUrl: string, appUrl: string): boolean {
    const target = parseUrl(targetUrl);
    const app = parseUrl(appUrl);
    if (!target || !app) {
        return false;
    }

    if (app.protocol === "file:") {
        if (target.protocol !== "file:") {
            return false;
        }
        const targetPath = canonicalFilePath(target);
        return targetPath !== null && targetPath === canonicalFilePath(app);
    }

    if (app.protocol === "http:" || app.protocol === "https:") {
        return target.origin === app.origin;
    }

    return false;
}
