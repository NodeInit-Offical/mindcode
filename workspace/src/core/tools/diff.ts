export interface DiffResult {
    patch: string;
    additions: number;
    deletions: number;
    truncated: boolean;
}

export interface DiffOptions {
    contextLines?: number;
    maxChars?: number;
    maxCells?: number;
}

const DEFAULT_CONTEXT = 3;
const DEFAULT_MAX_CHARS = 200_000;
const DEFAULT_MAX_CELLS = 4_000_000;

type Op = { type: " " | "-" | "+"; line: string };

function splitLines(value: string): string[] {
    const normalized = value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (normalized.length === 0) {
        return [];
    }
    const lines = normalized.split("\n");
    if (lines.at(-1) === "") {
        lines.pop();
    }
    return lines;
}

function lcsOperations(before: string[], after: string[]): Op[] {
    const n = before.length;
    const m = after.length;
    const width = m + 1;
    const table = new Int32Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
            table[i * width + j] =
                before[i] === after[j]
                    ? (table[(i + 1) * width + j + 1] ?? 0) + 1
                    : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
        }
    }

    const ops: Op[] = [];
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
        if (before[i] === after[j]) {
            ops.push({ type: " ", line: before[i] ?? "" });
            i += 1;
            j += 1;
            continue;
        }
        const down = table[(i + 1) * width + j] ?? 0;
        const right = table[i * width + j + 1] ?? 0;
        if (down >= right) {
            ops.push({ type: "-", line: before[i] ?? "" });
            i += 1;
        } else {
            ops.push({ type: "+", line: after[j] ?? "" });
            j += 1;
        }
    }
    while (i < n) {
        ops.push({ type: "-", line: before[i] ?? "" });
        i += 1;
    }
    while (j < m) {
        ops.push({ type: "+", line: after[j] ?? "" });
        j += 1;
    }
    return ops;
}

function coarseOperations(before: string[], after: string[]): Op[] {
    return [...before.map((line): Op => ({ type: "-", line })), ...after.map((line): Op => ({ type: "+", line }))];
}

interface Hunk {
    start: number;
    end: number;
}

function hunkRanges(ops: readonly Op[], context: number): Hunk[] {
    const ranges: Hunk[] = [];
    for (let index = 0; index < ops.length; index += 1) {
        if (ops[index]?.type === " ") {
            continue;
        }
        const start = Math.max(0, index - context);
        const end = Math.min(ops.length, index + context + 1);
        const previous = ranges.at(-1);
        if (previous && start <= previous.end) {
            previous.end = Math.max(previous.end, end);
        } else {
            ranges.push({ start, end });
        }
    }
    return ranges;
}

function formatRange(ops: readonly Op[], start: number, end: number): string[] {
    let oldStart = 0;
    let newStart = 0;
    for (let index = 0; index < start; index += 1) {
        const type = ops[index]?.type;
        if (type === " " || type === "-") {
            oldStart += 1;
        }
        if (type === " " || type === "+") {
            newStart += 1;
        }
    }
    let oldCount = 0;
    let newCount = 0;
    for (let index = start; index < end; index += 1) {
        const type = ops[index]?.type;
        if (type === " " || type === "-") {
            oldCount += 1;
        }
        if (type === " " || type === "+") {
            newCount += 1;
        }
    }
    const oldFirst = oldCount === 0 ? oldStart : oldStart + 1;
    const newFirst = newCount === 0 ? newStart : newStart + 1;
    return [`@@ -${oldFirst},${oldCount} +${newFirst},${newCount} @@`];
}

/**
 * 生成 unified diff，供权限弹窗完整审阅。
 * 大文件（LCS 单元超过上限）退化为“全部删除 + 全部新增”，仍保持可读与合法格式。
 */
export function buildUnifiedDiff(
    displayPath: string,
    before: string,
    after: string,
    options: DiffOptions = {},
): DiffResult {
    if (before === after) {
        return { patch: "", additions: 0, deletions: 0, truncated: false };
    }
    const context = options.contextLines ?? DEFAULT_CONTEXT;
    const maxChars = options.maxChars ?? DEFAULT_MAX_CHARS;
    const maxCells = options.maxCells ?? DEFAULT_MAX_CELLS;
    const beforeLines = splitLines(before);
    const afterLines = splitLines(after);
    const ops =
        beforeLines.length * afterLines.length > maxCells
            ? coarseOperations(beforeLines, afterLines)
            : lcsOperations(beforeLines, afterLines);

    const additions = ops.filter((op) => op.type === "+").length;
    const deletions = ops.filter((op) => op.type === "-").length;
    const lines = [`--- a/${displayPath}`, `+++ b/${displayPath}`];
    for (const hunk of hunkRanges(ops, context)) {
        lines.push(...formatRange(ops, hunk.start, hunk.end));
        for (let index = hunk.start; index < hunk.end; index += 1) {
            const op = ops[index];
            if (op) {
                lines.push(`${op.type}${op.line}`);
            }
        }
    }
    let patch = `${lines.join("\n")}\n`;
    let truncated = false;
    if (patch.length > maxChars) {
        patch = `${patch.slice(0, maxChars)}\n…（diff 过长，已截断）\n`;
        truncated = true;
    }
    return { patch, additions, deletions, truncated };
}
