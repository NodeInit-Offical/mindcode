/**
 * 结构化输出解析（FR-LLM-08）。
 *
 * 模型即使被要求只输出 JSON，也常带 Markdown 代码块或一句前后说明；
 * 这里先剥代码块，再按首个 `{`/`[` 做括号配对，尽量拿到可解析的主干。
 * 解析失败不抛异常，由调用方决定重试一次或降级为原文。
 */

export type JsonParseResult = { ok: true; value: unknown } | { ok: false; error: string };

export function parseJsonResponse(raw: string): JsonParseResult {
    const text = raw.trim();
    if (!text) {
        return { ok: false, error: "响应为空，不包含 JSON" };
    }

    for (const candidate of candidates(text)) {
        try {
            return { ok: true, value: JSON.parse(candidate) as unknown };
        } catch {
            // 继续尝试下一个候选。
        }
    }
    return { ok: false, error: "响应不是合法 JSON" };
}

function* candidates(text: string): Generator<string> {
    const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
    if (fenced?.[1]?.trim()) {
        yield fenced[1].trim();
    }

    yield text;

    const start = firstJsonStart(text);
    if (start >= 0) {
        const end = matchJsonEnd(text, start);
        if (end > start) {
            yield text.slice(start, end + 1);
        }
    }
}

function firstJsonStart(text: string): number {
    const objectStart = text.indexOf("{");
    const arrayStart = text.indexOf("[");
    if (objectStart < 0) {
        return arrayStart;
    }
    if (arrayStart < 0) {
        return objectStart;
    }
    return Math.min(objectStart, arrayStart);
}

/** 从 start 的 `{`/`[` 开始做括号配对，跳过字符串与转义字符。 */
function matchJsonEnd(text: string, start: number): number {
    const opener = text[start];
    const closer = opener === "{" ? "}" : "]";
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) {
                escaped = false;
            } else if (char === "\\") {
                escaped = true;
            } else if (char === '"') {
                inString = false;
            }
            continue;
        }
        if (char === '"') {
            inString = true;
            continue;
        }
        if (char === opener) {
            depth += 1;
        } else if (char === closer) {
            depth -= 1;
            if (depth === 0) {
                return index;
            }
        }
    }
    return -1;
}
