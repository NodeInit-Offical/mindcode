import hljs from "highlight.js/lib/common";
import { Check, Copy } from "lucide-react";
import { type ReactNode, isValidElement, useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

function escapeHtml(text: string): string {
    return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function highlightCode(code: string, language: string | undefined): string {
    if (!language) {
        return escapeHtml(code);
    }
    const normalized = language.toLowerCase();
    if (!hljs.getLanguage(normalized)) {
        return escapeHtml(code);
    }
    try {
        return hljs.highlight(code, { language: normalized, ignoreIllegals: true }).value;
    } catch {
        return escapeHtml(code);
    }
}

async function copyText(text: string): Promise<boolean> {
    try {
        if (navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(text);
            return true;
        }
    } catch {
        // file:// 或权限受限时退回 execCommand。
    }
    try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "true");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        const copied = document.execCommand("copy");
        area.remove();
        return copied;
    } catch {
        return false;
    }
}

function CodeBlock({
    code,
    language,
    streaming,
}: {
    code: string;
    language?: string;
    streaming: boolean;
}) {
    const [copied, setCopied] = useState(false);
    // 流式期间只渲染纯文本；完成后再高亮，避免每帧重新跑语法分析。
    const html = useMemo(() => (streaming ? null : highlightCode(code, language)), [code, language, streaming]);

    useEffect(() => {
        if (!copied) {
            return;
        }
        const timer = window.setTimeout(() => setCopied(false), 1600);
        return () => window.clearTimeout(timer);
    }, [copied]);

    function handleCopy(): void {
        void copyText(code).then((ok) => {
            if (ok) {
                setCopied(true);
            }
        });
    }

    return (
        <div className="mc-code">
            <div className="mc-code__bar">
                <span className="mc-code__lang">{language ?? "text"}</span>
                <button
                    type="button"
                    className="mc-code__copy"
                    aria-label={copied ? "已复制代码" : "复制代码"}
                    onClick={handleCopy}
                >
                    {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    {copied ? "已复制" : "复制"}
                </button>
            </div>
            <pre className="mc-code__pre">
                {html === null ? (
                    <code>{code}</code>
                ) : (
                    // biome-ignore lint/security/noDangerouslySetInnerHtml: highlight.js 输出已转义，只允许标签与类名
                    <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
                )}
            </pre>
        </div>
    );
}

function codeChild(children: ReactNode): { code: string; language?: string } | null {
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
        if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) {
            continue;
        }
        const className = child.props.className ?? "";
        const language = /language-([\w-]+)/.exec(className)?.[1];
        const raw = String(child.props.children ?? "").replace(/\n$/, "");
        return { code: raw, ...(language ? { language } : {}) };
    }
    return null;
}

/** 对话 Markdown：GFM 表格/任务列表、代码高亮与复制；流式中代码块保持纯文本。 */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
    const components = useMemo<Components>(
        () => ({
            pre: ({ children }) => {
                const block = codeChild(children);
                if (block) {
                    return <CodeBlock code={block.code} language={block.language} streaming={streaming} />;
                }
                return <pre>{children}</pre>;
            },
            code: ({ className, children }) => <code className={className}>{children}</code>,
            a: ({ href, children }) => (
                <a href={href} title={href} target="_blank" rel="noreferrer noopener">
                    {children}
                </a>
            ),
        }),
        [streaming],
    );

    return (
        <div className="mc-markdown">
            <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
                {text}
            </ReactMarkdown>
        </div>
    );
}
