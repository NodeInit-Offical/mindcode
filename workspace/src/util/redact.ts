const API_KEY_ASSIGNMENT = /([A-Z][A-Z0-9_]*_API_KEY)\s*[=:]\s*["']?[^\s"']+["']?/g;
const BEARER_TOKEN = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JSON_SECRET = /("(?:apiKey|api_key|token|secret|password)"\s*:\s*")[^"]*(")/gi;
const SK_KEY = /\bsk-[A-Za-z0-9_-]{6,}\b/g;

function escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 设置页/日志展示用的掩码：sk-****abcd；短值不暴露任何字符。
 */
export function maskSecret(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    if (!trimmed) {
        return null;
    }
    if (trimmed.startsWith("sk-")) {
        return `sk-****${trimmed.slice(-4)}`;
    }
    if (trimmed.length <= 8) {
        return "****";
    }
    return `${trimmed.slice(0, 2)}****${trimmed.slice(-4)}`;
}

/**
 * 代理 URL 可内嵌认证；公开配置只保留协议、用户名与主机，密码不回传渲染进程。
 */
export function maskProxyUrl(value: string): string {
    try {
        const url = new URL(value);
        const auth = url.username ? `${url.username}:[REDACTED]@` : "";
        return `${url.protocol}//${auth}${url.host}`;
    } catch {
        return "[REDACTED]";
    }
}

/**
 * 统一脱敏：已知密钥、sk- 形式、Bearer、JSON 密钥字段、*_API_KEY 赋值。
 */
export function redact(value: string, knownSecrets: readonly string[] = []): string {
    let result = value;
    for (const secret of knownSecrets) {
        const trimmed = secret.trim();
        if (trimmed.length < 4) {
            continue;
        }
        result = result.replace(new RegExp(escapeRegExp(trimmed), "g"), "[REDACTED]");
    }
    return result
        .replace(API_KEY_ASSIGNMENT, "$1=[REDACTED]")
        .replace(BEARER_TOKEN, "Bearer [REDACTED]")
        .replace(JSON_SECRET, "$1[REDACTED]$2")
        .replace(SK_KEY, "[REDACTED]");
}
