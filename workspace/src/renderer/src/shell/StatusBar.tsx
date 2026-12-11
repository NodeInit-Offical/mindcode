import { Loader2, Lock, Redo2, Shield, ShieldCheck, Undo2, Wifi, WifiOff } from "lucide-react";
import { formatPricingLabel, formatTokenCount } from "../../../shared/models";
import type { ShellController } from "./use-shell";

interface StatusBarProps {
    shell: ShellController;
}

export function StatusBar({ shell }: StatusBarProps) {
    const { active, activeModel, history, info, online, pending, sessionView } = shell;
    const revision = active?.kind === "design" ? "rev 0 · 已保存" : "无总图";
    const snapshot = shell.config?.config;
    const modelLabel = activeModel
        ? `${activeModel.providerId} · ${activeModel.modelId}`
        : snapshot
          ? `${snapshot.defaultProvider} · ${snapshot.defaultModel}`
          : "模型未配置";
    const providerId = activeModel?.providerId ?? snapshot?.defaultProvider;
    const provider = providerId ? snapshot?.providers[providerId] : undefined;
    const modelHint = activeModel
        ? `${formatTokenCount(activeModel.contextWindow)} 上下文 · ${formatPricingLabel(activeModel.pricing)}`
        : undefined;
    const keyIssue =
        provider?.apiKeySource === "none"
            ? " · 密钥未配置"
            : provider?.apiKeySource === "unavailable"
              ? " · 密钥不可用"
              : "";
    const mode = sessionView?.meta.mode ?? "build";
    const modeLocked = !sessionView || sessionView.readOnly;
    const permissionMode = snapshot?.permissions.mode ?? "ask";

    return (
        <footer className="mc-statusbar" data-testid="status-bar">
            <div className="mc-statusbar__group">
                <span className={`mc-statusbar__online${online ? " is-online" : " is-offline"}`}>
                    {online ? <Wifi size={11} aria-hidden="true" /> : <WifiOff size={11} aria-hidden="true" />}
                    {online ? "在线" : "离线"}
                </span>
                <span
                    className={`mc-statusbar__item${keyIssue ? " mc-statusbar__item--warning" : ""}`}
                    title={[provider?.baseUrl, modelHint].filter(Boolean).join(" · ")}
                >
                    {modelLabel}
                    {keyIssue}
                </span>
                <button
                    type="button"
                    className={`mc-statusbar__button${mode === "plan" ? " is-plan" : ""}`}
                    disabled={modeLocked}
                    title={
                        modeLocked
                            ? "会话未就绪或只读，不能切换模式"
                            : mode === "plan"
                              ? "当前 Plan 只读；点击切换到 Build"
                              : "当前 Build 可写；点击切换到 Plan"
                    }
                    onClick={() => void shell.setSessionMode(mode === "plan" ? "build" : "plan")}
                    data-testid="mode-toggle"
                >
                    {mode === "plan" ? (
                        <ShieldCheck size={11} aria-hidden="true" />
                    ) : (
                        <Shield size={11} aria-hidden="true" />
                    )}
                    {mode === "plan" ? "Plan · 只读" : "Build · 可写"}
                </button>
                <span className="mc-statusbar__item mc-statusbar__optional">权限 {permissionMode}</span>
                {active?.readOnly ? (
                    <span className="mc-statusbar__item mc-statusbar__item--warning">
                        <Lock size={11} aria-hidden="true" />
                        只读
                    </span>
                ) : null}
            </div>
            <div className="mc-statusbar__group">
                <button
                    type="button"
                    className="mc-statusbar__button"
                    disabled={!history?.canUndo}
                    title={history?.undoLabel ?? "没有可撤销的文件修改"}
                    aria-label="撤销文件修改"
                    onClick={() => void shell.undoChange()}
                    data-testid="undo-change"
                >
                    <Undo2 size={11} aria-hidden="true" />
                    撤销
                </button>
                <button
                    type="button"
                    className="mc-statusbar__button"
                    disabled={!history?.canRedo}
                    title={history?.redoLabel ?? "没有可重做的文件修改"}
                    aria-label="重做文件修改"
                    onClick={() => void shell.redoChange()}
                    data-testid="redo-change"
                >
                    <Redo2 size={11} aria-hidden="true" />
                    重做
                </button>
                {pending ? (
                    <span className="mc-statusbar__item">
                        <Loader2 size={11} className="mc-spin" aria-hidden="true" />
                        {pending}…
                    </span>
                ) : (
                    <span className="mc-statusbar__item">就绪</span>
                )}
                <span className="mc-statusbar__item mc-statusbar__optional">
                    {active?.kind === "design" ? "总图" : "对话"} · {revision}
                </span>
                <span className="mc-statusbar__item mc-statusbar__optional">
                    IPC v{info?.ipcVersion ?? "—"} · {info?.version ?? "未连接"}
                </span>
            </div>
        </footer>
    );
}
