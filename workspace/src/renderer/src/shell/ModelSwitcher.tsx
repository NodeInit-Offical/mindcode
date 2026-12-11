import { Check, ChevronDown } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ModelCatalogEntryView } from "../../../shared/models";
import { formatPricingLabel, formatTokenCount } from "../../../shared/models";
import type { ShellController } from "./use-shell";

interface ModelSwitcherProps {
    shell: ShellController;
}

/** 顶部模型选择器：列表来自主进程合并后的模型目录，切换只改当前会话。 */
export function ModelSwitcher({ shell }: ModelSwitcherProps) {
    const { activeModel, config } = shell;
    const [open, setOpen] = useState(false);
    const rootRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!open) {
            return;
        }
        const onPointerDown = (event: PointerEvent): void => {
            if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                setOpen(false);
            }
        };
        document.addEventListener("pointerdown", onPointerDown);
        document.addEventListener("keydown", onKeyDown);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown);
            document.removeEventListener("keydown", onKeyDown);
        };
    }, [open]);

    const groups = useMemo(() => {
        const map = new Map<string, ModelCatalogEntryView[]>();
        for (const entry of config?.models.entries ?? []) {
            const list = map.get(entry.providerId) ?? [];
            list.push(entry);
            map.set(entry.providerId, list);
        }
        return [...map.entries()];
    }, [config]);

    const aliasesByModel = useMemo(() => {
        const map = new Map<string, string[]>();
        for (const [alias, reference] of Object.entries(config?.models.aliases ?? {})) {
            const key = `${reference.providerId}\u0000${reference.modelId}`;
            map.set(key, [...(map.get(key) ?? []), alias]);
        }
        return map;
    }, [config]);

    const pricingUpdatedAt = config?.models.pricingUpdatedAt;

    return (
        <div className="mc-model-switcher" ref={rootRef}>
            <button
                type="button"
                className="mc-model-switcher__button"
                aria-haspopup="menu"
                aria-expanded={open}
                aria-label="切换模型"
                title={activeModel ? `${activeModel.providerId} · ${activeModel.modelId}` : "尚未配置模型"}
                onClick={() => setOpen((value) => !value)}
                data-testid="model-switcher"
            >
                <span className="mc-model-switcher__dot" aria-hidden="true" />
                <span className="mc-model-switcher__name">{activeModel?.displayName ?? "模型未配置"}</span>
                {activeModel ? <span className="mc-model-switcher__provider">{activeModel.providerId}</span> : null}
                <ChevronDown size={14} aria-hidden="true" />
            </button>

            {open ? (
                <div className="mc-menu mc-model-menu" role="menu" aria-label="模型选择">
                    <div className="mc-menu__label">切换模型（仅影响后续请求）</div>
                    {groups.length === 0 ? (
                        <p className="mc-menu__empty">没有启用的模型，请先在设置中配置。</p>
                    ) : (
                        groups.map(([providerId, entries]) => (
                            <div className="mc-model-group" key={providerId}>
                                <div className="mc-model-group__label">{providerId}</div>
                                {entries.map((entry) => {
                                    const selected =
                                        activeModel?.providerId === entry.providerId &&
                                        activeModel.modelId === entry.modelId;
                                    const aliases =
                                        aliasesByModel.get(`${entry.providerId}\u0000${entry.modelId}`) ?? [];
                                    return (
                                        <button
                                            key={`${entry.providerId}/${entry.modelId}`}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={selected}
                                            className="mc-menu__item mc-model-item"
                                            onClick={() => {
                                                shell.selectModel(entry.providerId, entry.modelId);
                                                setOpen(false);
                                            }}
                                        >
                                            <span className="mc-model-item__body">
                                                <span className="mc-model-item__title">
                                                    <span className="mc-menu__item-name">{entry.displayName}</span>
                                                    {aliases.map((alias) => (
                                                        <span className="mc-badge mc-badge--muted" key={alias}>
                                                            {alias}
                                                        </span>
                                                    ))}
                                                </span>
                                                <span className="mc-model-item__meta">
                                                    {formatTokenCount(entry.contextWindow)} 上下文
                                                    {entry.contextSource === "conservative" ? "（保守）" : ""} ·{" "}
                                                    {formatPricingLabel(entry.pricing)}
                                                </span>
                                            </span>
                                            {selected ? <Check size={14} aria-hidden="true" /> : null}
                                        </button>
                                    );
                                })}
                            </div>
                        ))
                    )}
                    <div className="mc-model-menu__footer">
                        价格仅用于成本估算
                        {pricingUpdatedAt ? ` · 内置参考价 ${pricingUpdatedAt}` : ""}
                    </div>
                </div>
            ) : null}
        </div>
    );
}
