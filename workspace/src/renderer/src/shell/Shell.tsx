import { CircleCheck, CircleX, Info, TriangleAlert, X } from "lucide-react";
import { Inspector } from "./Inspector";
import { MainPanel } from "./MainPanel";
import { ShellDialogs } from "./ShellDialogs";
import { Sidebar } from "./Sidebar";
import { StatusBar } from "./StatusBar";
import { TopBar } from "./TopBar";
import type { ShellNotice } from "./types";
import { useShell } from "./use-shell";

export default function Shell() {
    const shell = useShell();
    const className = [
        "mc-shell",
        shell.preferences.sidebarCollapsed ? "is-sidebar-collapsed" : "",
        shell.preferences.inspectorOpen ? "" : "is-inspector-closed",
    ]
        .filter(Boolean)
        .join(" ");

    return (
        <div className={className} data-testid="app-shell">
            <TopBar shell={shell} />
            <div className="mc-shell__body">
                <Sidebar shell={shell} />
                <MainPanel shell={shell} />
                {shell.preferences.inspectorOpen ? <Inspector shell={shell} /> : null}
            </div>
            <StatusBar shell={shell} />
            <ShellDialogs shell={shell} />
            {shell.notice ? <Notice notice={shell.notice} onClose={shell.clearNotice} /> : null}
        </div>
    );
}

function Notice({ notice, onClose }: { notice: ShellNotice; onClose: () => void }) {
    const Icon =
        notice.tone === "success"
            ? CircleCheck
            : notice.tone === "danger"
              ? CircleX
              : notice.tone === "warning"
                ? TriangleAlert
                : Info;

    return (
        <div
            className={`mc-notice mc-notice--${notice.tone}`}
            role={notice.tone === "danger" || notice.tone === "warning" ? "alert" : "status"}
            data-testid="shell-notice"
        >
            <span className="mc-notice__icon" aria-hidden="true">
                <Icon size={17} />
            </span>
            <div className="mc-notice__body">
                <strong>{notice.title}</strong>
                {notice.detail ? <p>{notice.detail}</p> : null}
                {notice.actionLabel && notice.action ? (
                    <button
                        type="button"
                        className="mc-notice__action"
                        onClick={() => {
                            onClose();
                            notice.action?.();
                        }}
                    >
                        {notice.actionLabel}
                    </button>
                ) : null}
            </div>
            <button
                type="button"
                className="mc-icon-button mc-icon-button--small"
                aria-label="关闭提示"
                onClick={onClose}
            >
                <X size={14} aria-hidden="true" />
            </button>
        </div>
    );
}
