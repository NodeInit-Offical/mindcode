import { AlertTriangle, ArrowRight, CheckCheck, MapPin, ShieldCheck, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
    MAP_PATCH_REVIEW_KIND_LABELS,
    type MapPatchReview as MapPatchReviewData,
    type MapPatchReviewGroup,
    type MapPatchReviewItem,
    invertMapPatchSelection,
    mapPatchSelectionToOpIndexes,
    mapPatchSelectionWithDependencies,
    mapPatchSelectionWithoutDependents,
} from "../../../design/patch-review";
import type { ToolPermissionView } from "../../../shared/ipc";
import type { ShellController } from "../shell/use-shell";
import { mapUiActions } from "./map-ui-store";

interface MapPatchReviewProps {
    shell: ShellController;
    request: ToolPermissionView;
}

function GroupCheckbox({
    checked,
    indeterminate,
    label,
    onChange,
}: {
    checked: boolean;
    indeterminate: boolean;
    label: string;
    onChange: () => void;
}) {
    const ref = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (ref.current) {
            ref.current.indeterminate = indeterminate;
        }
    }, [indeterminate]);

    return <input ref={ref} type="checkbox" checked={checked} aria-label={label} onChange={onChange} />;
}

function summarize(review: MapPatchReviewData): string {
    const parts = [`新增 ${review.counts.add}`, `修改 ${review.counts.update}`];
    if (review.counts.remove > 0) {
        parts.push(`删除 ${review.counts.remove}`);
    }
    if (review.counts.move > 0) {
        parts.push(`移动 ${review.counts.move}`);
    }
    if (review.counts.link > 0 || review.counts.unlink > 0) {
        parts.push(`链接 +${review.counts.link} -${review.counts.unlink}`);
    }
    return parts.join(" · ");
}

export function MapPatchReview({ shell, request }: MapPatchReviewProps) {
    const review = request.patchReview as MapPatchReviewData;
    const panelRef = useRef<HTMLDialogElement>(null);
    const allIds = useMemo(() => review.items.map((item) => item.id), [review]);
    const itemById = useMemo(() => new Map(review.items.map((item) => [item.id, item])), [review]);
    const [selected, setSelected] = useState<string[]>(allIds);
    const [reason, setReason] = useState("");
    const selectedSet = useMemo(() => new Set(selected), [selected]);
    const opIndexes = useMemo(() => mapPatchSelectionToOpIndexes(review, selected), [review, selected]);
    const allSelected = opIndexes.length === review.items.length && review.items.length > 0;
    const workspacePath = shell.active?.path ?? null;
    const selection = useMemo(() => {
        const nodeIds = new Set<string>();
        const linkIds = new Set<string>();
        for (const item of review.items) {
            if (!selectedSet.has(item.id)) {
                continue;
            }
            for (const nodeId of item.nodeIds) {
                nodeIds.add(nodeId);
            }
            for (const linkId of item.linkIds) {
                linkIds.add(linkId);
            }
        }
        return { selectedNodeIds: [...nodeIds], selectedLinkIds: [...linkIds] };
    }, [review, selectedSet]);
    const previewState = useMemo(
        () =>
            workspacePath
                ? {
                      workspacePath,
                      diff: review.preview,
                      selectedNodeIds: selection.selectedNodeIds,
                      selectedLinkIds: selection.selectedLinkIds,
                      focusNodeId: null,
                  }
                : null,
        [review, selection, workspacePath],
    );

    useEffect(() => {
        panelRef.current?.focus();
    }, []);

    useEffect(() => {
        if (previewState) {
            mapUiActions.setPatchPreview(previewState);
        }
    }, [previewState]);

    useEffect(() => {
        return () => {
            mapUiActions.clearPatchPreview();
        };
    }, []);

    const reject = (): void => {
        void shell.respondPermission(request.id, "deny", reason.trim() || "用户拒绝了总图补丁");
    };

    const apply = (): void => {
        if (opIndexes.length === 0) {
            return;
        }
        void shell.respondPermission(request.id, "allow_once", undefined, allSelected ? undefined : opIndexes);
    };

    const toggleItem = (id: string, checked: boolean): void => {
        setSelected((current) =>
            checked
                ? mapPatchSelectionWithDependencies(review, [...current, id])
                : mapPatchSelectionWithoutDependents(review, current, id),
        );
    };

    const toggleGroup = (group: MapPatchReviewGroup): void => {
        const groupIds = new Set(group.itemIds);
        const groupItems = group.itemIds
            .map((id) => itemById.get(id))
            .filter((item): item is MapPatchReviewItem => Boolean(item));
        const groupSelected = groupItems.filter((item) => selectedSet.has(item.id)).length;
        setSelected((current) => {
            if (groupSelected === groupItems.length) {
                let next = current;
                for (const item of [...groupItems].reverse()) {
                    next = mapPatchSelectionWithoutDependents(review, next, item.id);
                }
                return next;
            }
            return mapPatchSelectionWithDependencies(review, [...current, ...groupIds]);
        });
    };

    const selectAll = (): void => setSelected(mapPatchSelectionWithDependencies(review, allIds));
    const invert = (): void => setSelected(invertMapPatchSelection(review, selected));

    const locate = (nodeId: string): void => {
        if (!workspacePath) {
            return;
        }
        shell.setRoute({ view: "workspace", tab: "map" });
        mapUiActions.requestMapNavigation(nodeId, workspacePath);
    };

    return (
        <div className="mc-patch-review" data-testid="map-patch-review">
            <button type="button" className="mc-modal__backdrop" aria-label="拒绝并关闭补丁审阅" onClick={reject} />
            <dialog
                open
                className="mc-patch-review__panel"
                aria-modal="true"
                aria-labelledby="mc-patch-review-title"
                ref={panelRef}
                tabIndex={-1}
            >
                <header className="mc-patch-review__header">
                    <span className="mc-patch-review__icon">
                        <ShieldCheck size={18} aria-hidden="true" />
                    </span>
                    <div className="mc-patch-review__titles">
                        <h2 id="mc-patch-review-title">总图补丁 · {review.items.length} 项变更</h2>
                        <p>
                            rev {review.revision} <ArrowRight size={11} aria-hidden="true" /> rev {review.nextRevision}
                            <span className="mc-patch-review__counts">{summarize(review)}</span>
                        </p>
                    </div>
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        aria-label="拒绝并关闭"
                        onClick={reject}
                    >
                        <X size={14} aria-hidden="true" />
                    </button>
                </header>

                <div className="mc-patch-review__toolbar">
                    <button type="button" className="mc-button mc-button--ghost mc-button--small" onClick={selectAll}>
                        <CheckCheck size={13} aria-hidden="true" />
                        全选
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost mc-button--small"
                        onClick={invert}
                        data-testid="patch-review-invert"
                    >
                        反选
                    </button>
                    <span className="mc-patch-review__selection">
                        已选 {opIndexes.length}/{review.items.length} 项
                    </span>
                </div>

                <div className="mc-patch-review__list">
                    {review.groups.map((group) => {
                        const groupItems = group.itemIds
                            .map((id) => itemById.get(id))
                            .filter((item): item is MapPatchReviewItem => Boolean(item));
                        const selectedCount = groupItems.filter((item) => selectedSet.has(item.id)).length;
                        return (
                            <section className="mc-patch-review__group" key={group.id}>
                                <div className="mc-patch-review__group-head">
                                    <GroupCheckbox
                                        checked={groupItems.length > 0 && selectedCount === groupItems.length}
                                        indeterminate={selectedCount > 0 && selectedCount < groupItems.length}
                                        label={`${group.label}：${selectedCount}/${groupItems.length}`}
                                        onChange={() => toggleGroup(group)}
                                    />
                                    <strong>{group.label}</strong>
                                    <span>
                                        {selectedCount}/{groupItems.length}
                                    </span>
                                </div>
                                <ul className="mc-patch-review__items">
                                    {groupItems.map((item) => {
                                        const checked = selectedSet.has(item.id);
                                        const locateId = item.addedNodeId ?? item.primaryNodeId;
                                        return (
                                            <li
                                                key={item.id}
                                                className={`mc-patch-review__item is-${item.kind}${
                                                    checked ? "" : " is-off"
                                                }`}
                                                style={{ paddingLeft: 10 + item.depth * 18 }}
                                                data-testid={`patch-review-item-${item.id}`}
                                            >
                                                <input
                                                    id={`patch-review-check-${item.id}`}
                                                    type="checkbox"
                                                    checked={checked}
                                                    aria-label={item.title}
                                                    onChange={(event) => toggleItem(item.id, event.target.checked)}
                                                />
                                                <label
                                                    className="mc-patch-review__item-main"
                                                    htmlFor={`patch-review-check-${item.id}`}
                                                >
                                                    <span className={`mc-patch-review__kind is-${item.kind}`}>
                                                        {MAP_PATCH_REVIEW_KIND_LABELS[item.kind]}
                                                    </span>
                                                    <span className="mc-patch-review__item-text">
                                                        <strong>
                                                            {item.title}
                                                            {item.warning ? (
                                                                <AlertTriangle
                                                                    size={12}
                                                                    className="mc-patch-review__item-warning"
                                                                    aria-label={item.warningMessages.join("；")}
                                                                />
                                                            ) : null}
                                                        </strong>
                                                        {item.detail ? <em>{item.detail}</em> : null}
                                                    </span>
                                                </label>
                                                {locateId ? (
                                                    <button
                                                        type="button"
                                                        className="mc-icon-button mc-icon-button--small"
                                                        title="在总图中定位并高亮"
                                                        aria-label={`定位 ${item.title}`}
                                                        data-testid={`patch-review-locate-${item.id}`}
                                                        onClick={() => locate(locateId)}
                                                    >
                                                        <MapPin size={13} aria-hidden="true" />
                                                    </button>
                                                ) : null}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </section>
                        );
                    })}

                    {review.warnings.length > 0 ? (
                        <section className="mc-patch-review__warnings" aria-label="补丁警告">
                            <h3>
                                <AlertTriangle size={13} aria-hidden="true" />
                                {review.warnings.length} 条警告（不阻断应用）
                            </h3>
                            <ul>
                                {review.warnings.map((warning) => (
                                    <li key={`${warning.rule}-${warning.path}-${warning.message}`}>
                                        <span>{warning.rule}</span>
                                        <p>{warning.message}</p>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    ) : null}
                </div>

                <div className="mc-patch-review__reason">
                    <label htmlFor="mc-patch-review-reason">拒绝原因（可选）</label>
                    <textarea
                        id="mc-patch-review-reason"
                        data-testid="patch-review-reason"
                        rows={2}
                        maxLength={2000}
                        placeholder="说明拒绝或只应用部分变更的原因，会回传给模型"
                        value={reason}
                        onChange={(event) => setReason(event.target.value)}
                    />
                </div>

                <footer className="mc-patch-review__footer">
                    <p>应用前不写入磁盘；应用后可在撤销栈回退。</p>
                    <div className="mc-patch-review__actions">
                        <button
                            type="button"
                            className="mc-button mc-button--ghost"
                            onClick={reject}
                            data-testid="patch-review-reject"
                        >
                            拒绝
                        </button>
                        <button
                            type="button"
                            className="mc-button mc-button--primary"
                            disabled={opIndexes.length === 0}
                            onClick={apply}
                            data-testid="patch-review-apply"
                        >
                            {allSelected
                                ? `应用全部变更（${review.items.length} 项）`
                                : `应用选中 ${opIndexes.length} 项`}
                        </button>
                    </div>
                </footer>
            </dialog>
        </div>
    );
}
