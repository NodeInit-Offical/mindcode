import { AlertTriangle, CheckCircle2, Info, ScanSearch, ShieldCheck } from "lucide-react";
import { useMemo, useState } from "react";
import {
    MAP_REVIEW_CATEGORY_HINTS,
    MAP_REVIEW_CATEGORY_LABELS,
    MAP_REVIEW_CATEGORY_ORDER,
    type MapReviewCategory,
    buildMapReview,
} from "../../../design/consistency";
import { buildMapIndex } from "../../../design/indexes";
import type { MapDocument } from "../../../design/types";
import { Modal } from "../shell/Modal";
import { resolveMapLane } from "./map-graph";
import { mapUiActions, useMapUi } from "./map-ui-store";

type ReviewFilter = MapReviewCategory | "all";

const NODE_TYPE_LABELS: Record<string, string> = {
    functionGroup: "功能分组",
    functionModule: "功能模块",
    ui: "界面",
    entry: "入口",
    database: "数据库",
    table: "数据表",
};

function jumpToNode(document: MapDocument | null, nodeId: string): void {
    if (!document) {
        return;
    }
    const node = document.nodes[nodeId];
    if (!node) {
        return;
    }
    const lane = resolveMapLane(buildMapIndex(document), node);
    const view = lane === "function" || lane === "entry" || lane === "table" ? lane : "overview";
    mapUiActions.setView(view);
    mapUiActions.closeReviewCenter();
    mapUiActions.requestLocate(nodeId);
}

export function MapReviewCenter() {
    const ui = useMapUi();
    const [filter, setFilter] = useState<ReviewFilter>("all");
    const report = useMemo(() => (ui.document ? buildMapReview(ui.document) : null), [ui.document]);

    if (!ui.document || !report) {
        return null;
    }

    const document = ui.document;
    const issues = filter === "all" ? report.issues : report.issues.filter((issue) => issue.category === filter);
    const close = (): void => mapUiActions.closeReviewCenter();

    const footer = (
        <div className="mc-map-review__footer">
            <span className="mc-map-review__footer-note">
                <ShieldCheck size={13} aria-hidden="true" />
                只读审查，不会修改总图 · rev {report.revision}
            </span>
            <button type="button" className="mc-button mc-button--ghost" onClick={close}>
                关闭
            </button>
        </div>
    );

    return (
        <Modal
            title="一致性审查"
            subtitle="检查设计闭环：未挂 UI、未引用界面、未使用表与命名重复"
            icon={<ScanSearch size={17} aria-hidden="true" />}
            onClose={close}
            footer={footer}
            width="lg"
            testId="map-review-center"
        >
            <div className="mc-map-review">
                <div className={`mc-map-review__summary${report.ok ? " is-ok" : ""}`} data-testid="map-review-summary">
                    {report.ok ? (
                        <CheckCircle2 size={18} aria-hidden="true" />
                    ) : (
                        <AlertTriangle size={18} aria-hidden="true" />
                    )}
                    <div className="mc-map-review__summary-text">
                        <strong>{report.ok ? "未发现一致性问题" : `发现 ${report.counts.total} 个待确认问题`}</strong>
                        <span>
                            警告 {report.counts.bySeverity.warning} · 提示 {report.counts.bySeverity.info}
                        </span>
                    </div>
                </div>

                <fieldset className="mc-map-review__filters" aria-label="审查类别">
                    <button
                        type="button"
                        className={`mc-map-review__filter${filter === "all" ? " is-active" : ""}`}
                        aria-pressed={filter === "all"}
                        onClick={() => setFilter("all")}
                        data-testid="map-review-filter-all"
                    >
                        全部 <span>{report.counts.total}</span>
                    </button>
                    {MAP_REVIEW_CATEGORY_ORDER.map((category) => (
                        <button
                            key={category}
                            type="button"
                            className={`mc-map-review__filter${filter === category ? " is-active" : ""}`}
                            aria-pressed={filter === category}
                            title={MAP_REVIEW_CATEGORY_HINTS[category]}
                            onClick={() => setFilter(category)}
                            data-testid={`map-review-filter-${category}`}
                        >
                            {MAP_REVIEW_CATEGORY_LABELS[category]} <span>{report.counts.byCategory[category]}</span>
                        </button>
                    ))}
                </fieldset>

                {issues.length === 0 ? (
                    <div className="mc-map-review__empty" data-testid="map-review-empty">
                        <CheckCircle2 size={22} aria-hidden="true" />
                        <strong>当前类别没有问题</strong>
                        <span>切换其他类别，或继续补充总图后重新审查。</span>
                    </div>
                ) : (
                    <ul className="mc-map-review__issues" data-testid="map-review-issues">
                        {issues.map((issue) => (
                            <li
                                key={issue.id}
                                className={`mc-map-review__issue is-${issue.severity}`}
                                data-testid={`map-review-issue-${issue.id}`}
                            >
                                <div className="mc-map-review__issue-head">
                                    {issue.severity === "warning" ? (
                                        <AlertTriangle size={14} aria-hidden="true" />
                                    ) : (
                                        <Info size={14} aria-hidden="true" />
                                    )}
                                    <strong>{issue.title}</strong>
                                    <span className="mc-map-review__category">
                                        {MAP_REVIEW_CATEGORY_LABELS[issue.category]}
                                    </span>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost mc-map-review__locate"
                                        onClick={() => jumpToNode(document, issue.primaryNodeId)}
                                        data-testid={`map-review-locate-${issue.primaryNodeId}`}
                                    >
                                        定位节点
                                    </button>
                                </div>
                                <p className="mc-map-review__message">{issue.message}</p>
                                <div className="mc-map-review__nodes" aria-label="涉及节点">
                                    {issue.nodeIds.map((nodeId) => {
                                        const node = document.nodes[nodeId];
                                        if (!node) {
                                            return null;
                                        }
                                        return (
                                            <button
                                                key={nodeId}
                                                type="button"
                                                className="mc-map-review__node"
                                                onClick={() => jumpToNode(document, nodeId)}
                                                title={`定位 ${node.name}`}
                                                data-testid={`map-review-node-${nodeId}`}
                                            >
                                                <span className="mc-map-review__node-type">
                                                    {NODE_TYPE_LABELS[node.type] ?? node.type}
                                                </span>
                                                {node.name}
                                            </button>
                                        );
                                    })}
                                </div>
                                <p className="mc-map-review__evidence">证据：{issue.evidence}</p>
                                <p className="mc-map-review__suggestion">建议：{issue.suggestion}</p>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </Modal>
    );
}
