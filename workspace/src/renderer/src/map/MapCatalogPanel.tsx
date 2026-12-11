import { AppWindow, ArrowUpRight, Boxes, RotateCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { MapDocument, MapNode } from "../../../design/types";
import { unwrapIpcResult } from "../../../shared/ipc";
import { toShellError } from "../shell/errors";
import { mapNodePathNames } from "./map-tree";

export type MapCatalogKind = "functionModule" | "ui";

interface MapCatalogPanelProps {
    workspacePath: string;
    kind: MapCatalogKind;
    onOpen: (nodeId: string) => void;
}

interface CatalogState {
    phase: "loading" | "ready" | "error";
    document: MapDocument | null;
    error: string | null;
}

const CATALOG_SPEC: Record<
    MapCatalogKind,
    { title: string; noun: string; description: string; empty: string; emptySearch: string; refType: string }
> = {
    functionModule: {
        title: "功能模块",
        noun: "功能模块",
        description: "列出工作区里的全部功能模块，包括尚未被任何功能分组引用的模块。双击打开以该模块为根节点的图。",
        empty: "还没有功能模块。在总图中新建模块后会显示在这里，即使还没有被引用。",
        emptySearch: "没有匹配的功能模块，试试调整搜索关键词。",
        refType: "functionModuleRef",
    },
    ui: {
        title: "用户界面",
        noun: "用户界面",
        description:
            "列出工作区里的全部用户界面，包括尚未被功能分组或入口分组引用的界面。双击打开以该界面为根节点的图。",
        empty: "还没有用户界面。在总图中新建界面后会显示在这里，即使还没有被引用。",
        emptySearch: "没有匹配的用户界面，试试调整搜索关键词。",
        refType: "uiRef",
    },
};

export function MapCatalogPanel({ workspacePath, kind, onOpen }: MapCatalogPanelProps) {
    const spec = CATALOG_SPEC[kind];
    const [state, setState] = useState<CatalogState>({ phase: "loading", document: null, error: null });
    const [query, setQuery] = useState("");
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [reloadToken, setReloadToken] = useState(0);

    // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken 仅作为手动刷新触发器。
    useEffect(() => {
        let alive = true;
        setState((current) => ({ phase: "loading", document: current.document, error: null }));
        const api = window.mindcode?.map;
        if (!api) {
            setState({ phase: "error", document: null, error: "preload 未提供总图接口" });
            return;
        }
        api.load({ workspacePath })
            .then((result) => {
                if (!alive) {
                    return;
                }
                try {
                    const view = unwrapIpcResult(result);
                    setState({ phase: "ready", document: view.document, error: null });
                } catch (caught) {
                    const error = toShellError(caught);
                    setState({ phase: "error", document: null, error: `${error.code}: ${error.message}` });
                }
            })
            .catch((caught) => {
                if (!alive) {
                    return;
                }
                const error = toShellError(caught);
                setState({ phase: "error", document: null, error: `${error.code}: ${error.message}` });
            });
        return () => {
            alive = false;
        };
    }, [workspacePath, reloadToken]);

    const document = state.document;
    const nodes = useMemo(() => {
        if (!document) {
            return [];
        }
        return Object.values(document.nodes)
            .filter((node) => node.type === kind)
            .sort(
                (left, right) =>
                    left.name.localeCompare(right.name, "zh-Hans-CN") || left.id.localeCompare(right.id, "zh-Hans-CN"),
            );
    }, [document, kind]);

    const referenceCounts = useMemo(() => {
        const counts = new Map<string, number>();
        if (!document) {
            return counts;
        }
        for (const node of Object.values(document.nodes)) {
            if (node.type !== spec.refType) {
                continue;
            }
            const instanceId = node.props.instanceId;
            if (typeof instanceId === "string") {
                counts.set(instanceId, (counts.get(instanceId) ?? 0) + 1);
            }
        }
        return counts;
    }, [document, spec.refType]);

    const pointCounts = useMemo(() => {
        const counts = new Map<string, number>();
        if (!document) {
            return counts;
        }
        for (const node of Object.values(document.nodes)) {
            if (node.type !== "functionPoint" || !node.parentId) {
                continue;
            }
            counts.set(node.parentId, (counts.get(node.parentId) ?? 0) + 1);
        }
        return counts;
    }, [document]);

    const methodCounts = useMemo(() => {
        const counts = new Map<string, number>();
        if (!document) {
            return counts;
        }
        for (const node of Object.values(document.nodes)) {
            if (node.type !== "uiMethod") {
                continue;
            }
            const seen = new Set<string>();
            let current = node.parentId ? document.nodes[node.parentId] : undefined;
            while (current && !seen.has(current.id)) {
                seen.add(current.id);
                if (current.type === "ui") {
                    counts.set(current.id, (counts.get(current.id) ?? 0) + 1);
                    break;
                }
                current = current.parentId ? document.nodes[current.parentId] : undefined;
            }
        }
        return counts;
    }, [document]);

    const pathLabels = useMemo(() => {
        const labels = new Map<string, string>();
        if (!document) {
            return labels;
        }
        for (const node of nodes) {
            labels.set(node.id, mapNodePathNames(document, node.id).slice(0, -1).join(" / "));
        }
        return labels;
    }, [document, nodes]);

    const normalizedQuery = query.trim().toLowerCase();
    const filtered = useMemo(() => {
        if (!normalizedQuery) {
            return nodes;
        }
        return nodes.filter((node) => {
            const path = pathLabels.get(node.id) ?? "";
            return `${node.name} ${node.meta.code} ${node.meta.description} ${path}`
                .toLowerCase()
                .includes(normalizedQuery);
        });
    }, [nodes, normalizedQuery, pathLabels]);

    function statsLabel(node: MapNode): string {
        if (kind === "functionModule") {
            return `${pointCounts.get(node.id) ?? 0} 个功能点`;
        }
        return `${methodCounts.get(node.id) ?? 0} 个界面方法`;
    }

    function openNode(node: MapNode): void {
        setSelectedId(node.id);
        onOpen(node.id);
    }

    return (
        <section className="mc-catalog" data-testid="map-catalog" data-kind={kind} aria-label={`${spec.title}列表`}>
            <header className="mc-catalog__header">
                <div className="mc-catalog__heading">
                    <h2>{spec.title}</h2>
                    <p>{spec.description}</p>
                </div>
                <div className="mc-catalog__toolbar">
                    <label className="mc-field mc-field--search mc-catalog__search" htmlFor={`catalog-search-${kind}`}>
                        <span className="mc-sr-only">搜索{spec.noun}</span>
                        <span className="mc-input-row">
                            <Search size={15} aria-hidden="true" />
                            <input
                                id={`catalog-search-${kind}`}
                                value={query}
                                onChange={(event) => setQuery(event.target.value)}
                                placeholder="搜索名称、编码或说明…"
                                aria-label={`搜索${spec.noun}`}
                            />
                            {query ? (
                                <button
                                    type="button"
                                    className="mc-catalog__search-clear"
                                    aria-label="清空搜索"
                                    onClick={() => setQuery("")}
                                >
                                    <X size={13} aria-hidden="true" />
                                </button>
                            ) : null}
                        </span>
                    </label>
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        aria-label="刷新列表"
                        title="刷新列表"
                        onClick={() => setReloadToken((current) => current + 1)}
                    >
                        <RotateCw size={15} aria-hidden="true" />
                    </button>
                </div>
            </header>

            <div className="mc-catalog__summary">
                <span>
                    共 {nodes.length} 个{spec.noun}
                    {normalizedQuery ? ` · 匹配 ${filtered.length} 个` : ""}
                </span>
                {state.phase === "ready" && document ? (
                    <span className="mc-catalog__revision">rev {document.revision}</span>
                ) : null}
            </div>

            {state.phase === "loading" ? (
                <div className="mc-catalog__state">
                    <RotateCw className="mc-spin" size={18} aria-hidden="true" />
                    <p>正在读取总图…</p>
                </div>
            ) : state.phase === "error" ? (
                <div className="mc-catalog__state is-error" role="alert">
                    <p>{state.error}</p>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => setReloadToken((current) => current + 1)}
                    >
                        重试
                    </button>
                </div>
            ) : nodes.length === 0 ? (
                <div className="mc-catalog__state">
                    {kind === "functionModule" ? (
                        <Boxes size={20} aria-hidden="true" />
                    ) : (
                        <AppWindow size={20} aria-hidden="true" />
                    )}
                    <p>{spec.empty}</p>
                </div>
            ) : filtered.length === 0 ? (
                <div className="mc-catalog__state">
                    <p>{spec.emptySearch}</p>
                    <button type="button" className="mc-button mc-button--ghost" onClick={() => setQuery("")}>
                        清空搜索
                    </button>
                </div>
            ) : (
                <ul className="mc-catalog__list">
                    {filtered.map((node) => {
                        const refCount = referenceCounts.get(node.id) ?? 0;
                        const route = typeof node.props.route === "string" ? node.props.route : "";
                        const path = pathLabels.get(node.id) ?? "";
                        return (
                            <li key={node.id}>
                                <button
                                    type="button"
                                    className={`mc-catalog__row${selectedId === node.id ? " is-selected" : ""}`}
                                    data-testid={`catalog-row-${node.id}`}
                                    title="双击或按 Enter 打开以该节点为根节点的图"
                                    onClick={() => setSelectedId(node.id)}
                                    onDoubleClick={() => openNode(node)}
                                    onKeyDown={(event) => {
                                        if (event.key === "Enter") {
                                            event.preventDefault();
                                            openNode(node);
                                        }
                                    }}
                                >
                                    <span
                                        className={`mc-catalog__icon is-${kind === "functionModule" ? "module" : "ui"}`}
                                        aria-hidden="true"
                                    >
                                        {kind === "functionModule" ? <Boxes size={18} /> : <AppWindow size={18} />}
                                    </span>
                                    <span className="mc-catalog__body">
                                        <span className="mc-catalog__title">
                                            <strong>{node.name}</strong>
                                            {node.meta.code ? (
                                                <code className="mc-catalog__code">{node.meta.code}</code>
                                            ) : null}
                                        </span>
                                        {node.meta.description ? (
                                            <span className="mc-catalog__description">{node.meta.description}</span>
                                        ) : null}
                                        <span className="mc-catalog__stats">
                                            {path ? <span>{path}</span> : null}
                                            <span>{statsLabel(node)}</span>
                                            {route ? <span>路由 {route}</span> : null}
                                            <span
                                                className={`mc-catalog__ref${refCount === 0 ? " is-unreferenced" : ""}`}
                                            >
                                                {refCount === 0 ? "未被引用" : `已被引用 ${refCount} 处`}
                                            </span>
                                        </span>
                                    </span>
                                    <span className="mc-catalog__hint">
                                        打开
                                        <ArrowUpRight size={13} aria-hidden="true" />
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ul>
            )}
        </section>
    );
}
