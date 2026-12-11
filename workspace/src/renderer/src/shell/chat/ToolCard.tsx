import {
    Ban,
    CheckCircle2,
    ChevronRight,
    CircleDashed,
    FileText,
    LoaderCircle,
    MapPin,
    ShieldOff,
    Wrench,
    XCircle,
} from "lucide-react";
import { useState } from "react";
import type { SessionToolView } from "../../../../shared/ipc";
import { mapToolFocusNodeId } from "../../map/map-tool-focus";

type ToolStatus = "waiting" | "success" | "failure" | "denied" | "cancelled";

function toolStatus(tool: SessionToolView): ToolStatus {
    if (tool.cancelled === true) {
        return "cancelled";
    }
    if (tool.denied === true) {
        return "denied";
    }
    if (tool.ok === true) {
        return "success";
    }
    if (tool.ok === false) {
        return "failure";
    }
    return "waiting";
}

function statusLabel(status: ToolStatus): string {
    switch (status) {
        case "success":
            return "成功";
        case "failure":
            return "失败";
        case "denied":
            return "已拒绝";
        case "cancelled":
            return "已取消";
        default:
            return "等待执行";
    }
}

function formatDuration(tool: SessionToolView): string | null {
    if (!tool.callAt || !tool.resultAt) {
        return null;
    }
    const start = Date.parse(tool.callAt);
    const end = Date.parse(tool.resultAt);
    if (Number.isNaN(start) || Number.isNaN(end)) {
        return null;
    }
    const milliseconds = Math.max(0, end - start);
    if (milliseconds < 1000) {
        return `${milliseconds} ms`;
    }
    return `${(milliseconds / 1000).toFixed(1)} s`;
}

function formatInput(input: unknown): string {
    if (input === undefined) {
        return "（无参数）";
    }
    if (typeof input === "string") {
        return input;
    }
    try {
        return JSON.stringify(input, null, 2);
    } catch {
        return String(input);
    }
}

function StatusIcon({ status }: { status: ToolStatus }) {
    switch (status) {
        case "success":
            return <CheckCircle2 size={14} aria-hidden="true" />;
        case "failure":
            return <XCircle size={14} aria-hidden="true" />;
        case "denied":
            return <ShieldOff size={14} aria-hidden="true" />;
        case "cancelled":
            return <Ban size={14} aria-hidden="true" />;
        default:
            return <CircleDashed size={14} aria-hidden="true" />;
    }
}

/** 工具调用卡片：默认折叠为一行，展开可查看参数、结果内容、错误码与 artifact。 */
export function ToolCard({
    tool,
    onFocusNode,
}: {
    tool: SessionToolView;
    onFocusNode?: (nodeId: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const status = toolStatus(tool);
    const duration = formatDuration(tool);
    const focusNodeId = mapToolFocusNodeId(tool);
    const summary =
        tool.summary && tool.summary.trim().length > 0
            ? tool.summary
            : status === "waiting"
              ? "等待执行结果…"
              : "没有结果摘要";

    return (
        <div
            className={`mc-tool mc-tool--${status}${open ? " is-open" : ""}`}
            data-testid="tool-card"
            data-status={status}
        >
            <button
                type="button"
                className="mc-tool__head"
                aria-expanded={open}
                onClick={() => setOpen((value) => !value)}
                title={tool.name}
            >
                <span className="mc-tool__icon" aria-hidden="true">
                    {status === "waiting" ? <Wrench size={13} /> : <StatusIcon status={status} />}
                </span>
                <span className="mc-tool__name">{tool.name}</span>
                <span className={`mc-tool__state mc-tool__state--${status}`}>
                    {status === "waiting" ? <LoaderCircle size={11} aria-hidden="true" /> : null}
                    {statusLabel(status)}
                </span>
                {tool.code ? <span className="mc-tool__code">{tool.code}</span> : null}
                {duration ? <span className="mc-tool__duration">{duration}</span> : null}
                <span className="mc-tool__summary">{summary}</span>
                <ChevronRight size={14} className="mc-tool__chevron" aria-hidden="true" />
            </button>

            {open ? (
                <div className="mc-tool__body">
                    {status === "failure" ? (
                        <p className="mc-tool__next" data-testid="tool-next-step">
                            可查看下方结果详情，或直接再次发送让模型重试。
                        </p>
                    ) : null}
                    {status === "denied" ? (
                        <p className="mc-tool__next" data-testid="tool-next-step">
                            已拒绝，未写入任何内容；如需继续，请重新发起操作。
                        </p>
                    ) : null}
                    {status === "cancelled" ? (
                        <p className="mc-tool__next" data-testid="tool-next-step">
                            已取消，未写入任何内容；如需继续，请重新发送。
                        </p>
                    ) : null}
                    {focusNodeId && onFocusNode ? (
                        <div className="mc-tool__actions">
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                data-testid="tool-map-focus"
                                onClick={() => onFocusNode(focusNodeId)}
                            >
                                <MapPin size={12} aria-hidden="true" />
                                在总图中定位
                            </button>
                        </div>
                    ) : null}
                    <div className="mc-tool__section">
                        <span className="mc-tool__label">参数</span>
                        <pre className="mc-tool__pre">{formatInput(tool.input)}</pre>
                    </div>
                    <div className="mc-tool__section">
                        <span className="mc-tool__label">结果</span>
                        <p className="mc-tool__result">{summary}</p>
                        {tool.content ? <pre className="mc-tool__pre mc-tool__pre--output">{tool.content}</pre> : null}
                    </div>
                    {tool.artifact ? (
                        <div className="mc-tool__section">
                            <span className="mc-tool__label">Artifact</span>
                            <p className="mc-tool__artifact">
                                <FileText size={12} aria-hidden="true" />
                                <code>{tool.artifact}</code>
                            </p>
                        </div>
                    ) : null}
                    {tool.truncated ? (
                        <p className="mc-tool__truncated">结果已截断，完整内容请查看 artifact。</p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}
