import { AlertTriangle, History, LoaderCircle, RotateCcw, X } from "lucide-react";
import { useEffect, useState } from "react";
import { mapUiActions, useMapUi } from "./map-ui-store";

const ACTOR_LABELS: Record<string, string> = {
    user: "用户",
    agent: "Agent",
    system: "系统",
};

function formatTime(value: string): string {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        return value;
    }
    return date.toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
    });
}

/** revision 抽屉：只读历史列表，恢复前二次确认。 */
export function MapHistoryDrawer() {
    const ui = useMapUi();
    const [pendingRevision, setPendingRevision] = useState<number | null>(null);

    useEffect(() => {
        if (!ui.historyOpen) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key !== "Escape") {
                return;
            }
            event.preventDefault();
            if (pendingRevision !== null) {
                setPendingRevision(null);
            } else {
                mapUiActions.closeHistory();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [pendingRevision, ui.historyOpen]);

    if (!ui.historyOpen) {
        return null;
    }
    const currentRevision = ui.document?.revision ?? null;
    const pendingItem = ui.historyItems.find((item) => item.revision === pendingRevision);

    return (
        // biome-ignore lint/a11y/useSemanticElements: 历史抽屉覆盖在画布上，需要保留 React Flow 的事件与尺寸计算，不用原生 dialog。
        <aside className="mc-history" data-testid="map-history-drawer" role="dialog" aria-label="历史版本">
            <header className="mc-history__head">
                <div>
                    <h2>
                        <History size={15} aria-hidden="true" />
                        历史版本
                    </h2>
                    <p>当前 rev {currentRevision ?? "—"} · 恢复会生成新的 revision</p>
                </div>
                <button
                    type="button"
                    className="mc-icon-button mc-icon-button--small"
                    aria-label="关闭历史版本"
                    onClick={() => mapUiActions.closeHistory()}
                >
                    <X size={14} aria-hidden="true" />
                </button>
            </header>

            {ui.historyLoading ? (
                // biome-ignore lint/a11y/useSemanticElements: 加载状态包含旋转图标与动态文案，原生 output 无法覆盖布局样式。
                <p className="mc-history__state" role="status">
                    <LoaderCircle size={15} aria-hidden="true" />
                    正在读取历史…
                </p>
            ) : ui.historyError ? (
                <div className="mc-history__error" role="alert">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>
                        {ui.historyError.code}: {ui.historyError.message}
                    </span>
                    <button type="button" className="mc-link-button" onClick={() => void mapUiActions.openHistory()}>
                        重试
                    </button>
                </div>
            ) : ui.historyItems.length === 0 ? (
                <p className="mc-history__state">还没有历史版本。</p>
            ) : (
                <ol className="mc-history__list">
                    {ui.historyItems.map((item) => {
                        const isCurrent = item.revision === currentRevision;
                        return (
                            <li
                                key={item.revision}
                                className={`mc-history__item${isCurrent ? " is-current" : ""}`}
                                data-testid={`map-history-item-${item.revision}`}
                            >
                                <div className="mc-history__item-head">
                                    <strong>rev {item.revision}</strong>
                                    {isCurrent ? <span className="mc-badge mc-badge--accent">当前</span> : null}
                                    <span className="mc-history__time">{formatTime(item.createdAt)}</span>
                                    <span>{ACTOR_LABELS[item.actor] ?? item.actor}</span>
                                </div>
                                <p className="mc-history__label">{item.label || "未命名修改"}</p>
                                <div className="mc-history__item-foot">
                                    <span>
                                        +{item.changedNodes} 节点 · ~{item.changedLinks} 链接
                                    </span>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost mc-button--small"
                                        disabled={ui.readOnly || ui.applying || isCurrent}
                                        onClick={() => setPendingRevision(item.revision)}
                                        data-testid={`map-history-restore-${item.revision}`}
                                    >
                                        <RotateCcw size={12} aria-hidden="true" />
                                        恢复
                                    </button>
                                </div>
                            </li>
                        );
                    })}
                </ol>
            )}

            {pendingRevision !== null ? (
                <div className="mc-history__confirm" role="alertdialog" aria-label="确认恢复历史版本">
                    <p>
                        恢复 rev {pendingRevision} 会生成新的 revision，当前内容仍可从历史恢复。
                        {pendingItem ? (
                            <span className="mc-history__confirm-label">「{pendingItem.label}」</span>
                        ) : null}
                    </p>
                    <div className="mc-history__confirm-actions">
                        <button
                            type="button"
                            className="mc-button mc-button--ghost mc-button--small"
                            onClick={() => setPendingRevision(null)}
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            className="mc-button mc-button--primary mc-button--small"
                            disabled={ui.applying}
                            data-testid="map-history-confirm"
                            onClick={() => {
                                const revision = pendingRevision;
                                setPendingRevision(null);
                                void mapUiActions.restoreRevision(revision).catch(() => undefined);
                            }}
                        >
                            确认恢复
                        </button>
                    </div>
                </div>
            ) : null}
        </aside>
    );
}
