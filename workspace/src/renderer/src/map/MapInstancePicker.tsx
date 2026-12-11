import { CheckCircle2, Hash, Search } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useMemo, useRef, useState } from "react";
import { mapRefTargetType } from "../../../design/rules";
import type { MapDocument, MapNode, MapNodeType } from "../../../design/types";
import { MAP_NODE_TYPE_LABELS } from "./map-graph";
import { mapNodePathNames } from "./map-tree";

export interface MapInstancePickerProps {
    document: MapDocument;
    /** 引用节点类型；选择器据此过滤可引用实例。 */
    refType: MapNodeType;
    value: string;
    onChange: (instanceId: string) => void;
    autoFocus?: boolean;
    testId?: string;
}

interface InstanceOption {
    node: MapNode;
    /** 模块名、界面路由或编码，用于补充辨认。 */
    context: string;
    path: string;
    haystack: string;
}

function nearestModuleName(document: MapDocument, node: MapNode): string {
    let current = node.parentId ? document.nodes[node.parentId] : undefined;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
        seen.add(current.id);
        if (current.type === "functionModule") {
            return current.name;
        }
        current = current.parentId ? document.nodes[current.parentId] : undefined;
    }
    return "";
}

function optionContext(document: MapDocument, node: MapNode): string {
    if (node.type === "functionPoint") {
        return nearestModuleName(document, node);
    }
    if (node.type === "ui") {
        const route = typeof node.props.route === "string" ? node.props.route.trim() : "";
        return route || "未设置路由";
    }
    return node.meta.code || MAP_NODE_TYPE_LABELS[node.type] || "实例";
}

function fuzzyScore(query: string, text: string): number {
    const needle = query.toLocaleLowerCase();
    if (!needle) {
        return 1;
    }
    const haystack = text.toLocaleLowerCase();
    let best = -1;
    const direct = haystack.indexOf(needle);
    if (direct >= 0) {
        best = 200 - direct * 2 + (direct === 0 ? 60 : 0);
        if (haystack.startsWith(needle)) {
            best += 40;
        }
    }
    // 允许不连续匹配，例如 “ddcx” 命中 “订单查询”。
    let queryIndex = 0;
    let score = 0;
    let last = -2;
    for (let index = 0; index < haystack.length && queryIndex < needle.length; index += 1) {
        const char = haystack[index] ?? "";
        if (char !== needle[queryIndex]) {
            continue;
        }
        score += last === index - 1 ? 8 : 2;
        if (index === 0 || /[\s/_.\-（）()·]/.test(haystack[index - 1] ?? "")) {
            score += 6;
        }
        last = index;
        queryIndex += 1;
    }
    if (queryIndex === needle.length) {
        best = Math.max(best, score);
    }
    return best;
}

function rankOption(option: InstanceOption, query: string): number {
    const tokens = query.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
        return 1;
    }
    let total = 0;
    for (const token of tokens) {
        const score = fuzzyScore(token, option.haystack);
        if (score < 0) {
            return -1;
        }
        total += score;
    }
    return total;
}

/** 引用实例选择器：模糊搜索 + ↑↓/Enter 键盘选择，复用对话 `#` 节点选择器的交互。 */
export function MapInstancePicker({
    document,
    refType,
    value,
    onChange,
    autoFocus = false,
    testId = "map-instance-picker",
}: MapInstancePickerProps): ReactElement {
    const targetType = mapRefTargetType(refType);
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(0);
    const listRef = useRef<HTMLDivElement | null>(null);

    const options = useMemo<InstanceOption[]>(() => {
        if (!targetType) {
            return [];
        }
        return Object.values(document.nodes)
            .filter((node) => node.type === targetType)
            .map((node) => {
                const pathNames = mapNodePathNames(document, node.id);
                // 去掉根节点与隐藏实例分支，只保留业务上下文。
                const path = pathNames.slice(2).join(" / ");
                const context = optionContext(document, node);
                return {
                    node,
                    context,
                    path,
                    haystack: [node.name, node.meta.code, context, path].filter(Boolean).join(" "),
                };
            })
            .sort(
                (left, right) =>
                    left.node.name.localeCompare(right.node.name, "zh-Hans-CN") ||
                    left.node.meta.code.localeCompare(right.node.meta.code),
            );
    }, [document, targetType]);

    const filtered = useMemo(() => {
        const ranked = options
            .map((option) => ({ option, score: rankOption(option, query) }))
            .filter((item) => item.score >= 0)
            .sort((left, right) => right.score - left.score);
        return ranked.map((item) => item.option);
    }, [options, query]);

    const activeIndex = filtered.length === 0 ? 0 : Math.min(active, filtered.length - 1);

    const move = (delta: number): void => {
        if (filtered.length === 0) {
            return;
        }
        const next = (activeIndex + delta + filtered.length) % filtered.length;
        setActive(next);
        window.setTimeout(() => {
            listRef.current
                ?.querySelector<HTMLElement>(`[data-index="${next}"]`)
                ?.scrollIntoView?.({ block: "nearest" });
        }, 0);
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key === "ArrowDown") {
            event.preventDefault();
            move(1);
            return;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            move(-1);
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            const option = filtered[activeIndex];
            if (option) {
                onChange(option.node.id);
            }
        }
    };

    const targetLabel =
        refType === "functionModuleRef"
            ? "功能模块"
            : refType === "uiRef"
              ? "用户界面"
              : refType === "functionPointRef"
                ? "功能点"
                : "实例";

    return (
        <div className="mc-ref-picker mc-map-instance-picker" data-testid={testId}>
            <div className="mc-ref-picker__head">
                <span className="mc-ref-picker__kind">
                    <Hash size={12} aria-hidden="true" />
                    引用{targetLabel}
                </span>
                <input
                    type="text"
                    className="mc-ref-picker__input"
                    value={query}
                    placeholder={`输入${targetLabel}名称、编码或路径搜索`}
                    aria-label={`搜索${targetLabel}实例`}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={120}
                    // biome-ignore lint/a11y/noAutofocus: 引用选择器打开后应直接可搜索，和对话节点选择器一致。
                    autoFocus={autoFocus}
                    data-testid="map-ref-search"
                    onChange={(event) => {
                        setQuery(event.target.value);
                        setActive(0);
                    }}
                    onKeyDown={handleKeyDown}
                />
                <span className="mc-ref-picker__loading">{filtered.length} 个</span>
            </div>
            <div
                ref={listRef}
                className="mc-ref-picker__list mc-map-instance-picker__list"
                // biome-ignore lint/a11y/useSemanticElements: 自定义模糊搜索与 ↑↓/Enter 交互无法用原生 select 承载。
                role="listbox"
                tabIndex={0}
                aria-label={`引用${targetLabel}`}
            >
                {filtered.map((option, index) => {
                    const selected = option.node.id === value;
                    return (
                        <button
                            key={option.node.id}
                            type="button"
                            // biome-ignore lint/a11y/useSemanticElements: 每个选项是完整按钮，鼠标与键盘行为一致。
                            role="option"
                            aria-selected={selected}
                            data-index={index}
                            className={`mc-ref-picker__option${index === activeIndex ? " is-active" : ""}${
                                selected ? " is-selected" : ""
                            }`}
                            data-testid={`map-ref-target-${option.node.id}`}
                            onMouseEnter={() => setActive(index)}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={() => onChange(option.node.id)}
                        >
                            <span className="mc-ref-picker__icon" aria-hidden="true">
                                {selected ? <CheckCircle2 size={13} /> : <Hash size={13} />}
                            </span>
                            <span className="mc-ref-picker__main">
                                <span className="mc-ref-picker__name">
                                    {option.node.name}
                                    {option.node.meta.code ? (
                                        <span className="mc-badge mc-badge--muted">{option.node.meta.code}</span>
                                    ) : null}
                                </span>
                                <span className="mc-ref-picker__path">
                                    {option.path || option.context || "设计实例"}
                                </span>
                            </span>
                            <span className="mc-ref-picker__meta">{option.context}</span>
                        </button>
                    );
                })}
                {filtered.length === 0 ? (
                    <div className="mc-ref-picker__empty">
                        {options.length === 0
                            ? `还没有可引用的${targetLabel}实例。`
                            : "没有匹配项，继续输入可缩小范围。"}
                    </div>
                ) : null}
            </div>
            <div className="mc-ref-picker__foot">↑↓ 选择 · Enter 选中 · Esc 关闭</div>
            {value ? (
                <div className="mc-map-instance-picker__selected">
                    <span>已选择</span>
                    <strong>{document.nodes[value]?.name ?? value}</strong>
                </div>
            ) : (
                <div className="mc-map-instance-picker__hint">
                    <Search size={12} aria-hidden="true" />
                    选择后创建引用节点；改名会同步到所有引用。
                </div>
            )}
        </div>
    );
}
