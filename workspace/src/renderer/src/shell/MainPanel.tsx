import {
    AppWindow,
    ArrowRight,
    BookOpen,
    Boxes,
    Database,
    FolderOpen,
    Info,
    LayoutGrid,
    Lock,
    Map as MapIcon,
    MessageSquare,
    MoreHorizontal,
    Network,
    Pencil,
    Plus,
    Route,
    Search,
    Sparkles,
    Trash2,
    TriangleAlert,
    X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import type { WorkspaceDetail, WorkspaceSort, WorkspaceSummary } from "../../../shared/ipc";
import { MapCanvas } from "../map/MapCanvas";
import { MapCatalogPanel } from "../map/MapCatalogPanel";
import { mapUiActions } from "../map/map-ui-store";
import { ChatPanel } from "./chat/ChatPanel";
import { type WorkspaceKindFilter, filterWorkspaces, formatRelativeTime, greeting, kindLabel } from "./format";
import type { ShellController } from "./use-shell";

interface MainPanelProps {
    shell: ShellController;
}

export function MainPanel({ shell }: MainPanelProps) {
    if (!shell.ready) {
        return (
            <main className="mc-main mc-main--splash" data-testid="main-panel">
                <output className="mc-splash">
                    <span className="mc-splash__mark" aria-hidden="true">
                        MC
                    </span>
                    <span>正在检查应用状态…</span>
                </output>
            </main>
        );
    }

    return (
        <main className="mc-main" data-testid="main-panel">
            {shell.active ? <WorkspaceShell shell={shell} active={shell.active} /> : <Welcome shell={shell} />}
        </main>
    );
}

const RECENT_PAGE_SIZE = 6;

const SORT_OPTIONS: Array<{ value: WorkspaceSort; label: string }> = [
    { value: "recent", label: "最近打开" },
    { value: "name", label: "名称" },
    { value: "created", label: "创建时间" },
];

const KIND_FILTERS: Array<{ value: WorkspaceKindFilter; label: string }> = [
    { value: "all", label: "全部" },
    { value: "design", label: "设计" },
    { value: "plain", label: "普通" },
];

interface WorkspaceMenuState {
    workspace: WorkspaceSummary;
    x: number;
    y: number;
}

type WorkspaceMenuAction = "open" | "reveal" | "rename" | "remove";

function usageLabel(workspace: WorkspaceSummary): string {
    if (!workspace.pathExists) {
        return "目录缺失";
    }
    if (workspace.kind === "design") {
        return workspace.nodeCount === null ? "节点待统计" : `${workspace.nodeCount} 节点`;
    }
    return `${workspace.sessionCount} 会话`;
}

function Welcome({ shell }: { shell: ShellController }) {
    const [query, setQuery] = useState("");
    const [kindFilter, setKindFilter] = useState<WorkspaceKindFilter>("all");
    const [sort, setSort] = useState<WorkspaceSort>("recent");
    const [showAll, setShowAll] = useState(false);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    const [menu, setMenu] = useState<WorkspaceMenuState | null>(null);
    const [showExample, setShowExample] = useState(false);
    const listRef = useRef<HTMLUListElement>(null);

    const filtered = useMemo(
        () => filterWorkspaces(shell.workspaces, { query, kind: kindFilter, sort }),
        [kindFilter, query, shell.workspaces, sort],
    );
    const searching = query.trim().length > 0;
    const filteredByToolbar = searching || kindFilter !== "all";
    const canExpand = !searching && filtered.length > RECENT_PAGE_SIZE;
    const limited = canExpand && !showAll;
    const visible = limited ? filtered.slice(0, RECENT_PAGE_SIZE) : filtered;

    const closeMenu = useCallback(() => setMenu(null), []);

    useEffect(() => {
        if (selectedId && !shell.workspaces.some((workspace) => workspace.id === selectedId)) {
            setSelectedId(null);
        }
    }, [selectedId, shell.workspaces]);

    function openWorkspace(workspace: WorkspaceSummary): void {
        setMenu(null);
        void shell.openWorkspace(workspace.path);
    }

    function showMenu(workspace: WorkspaceSummary, x: number, y: number): void {
        setSelectedId(workspace.id);
        const width = 232;
        const height = 238;
        setMenu({
            workspace,
            x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
            y: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
        });
    }

    function showMenuFromButton(event: ReactMouseEvent<HTMLButtonElement>, workspace: WorkspaceSummary): void {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        showMenu(workspace, rect.right - 232, rect.bottom + 4);
    }

    function runMenuAction(action: WorkspaceMenuAction): void {
        const workspace = menu?.workspace;
        if (!workspace) {
            return;
        }
        setMenu(null);
        switch (action) {
            case "open":
                openWorkspace(workspace);
                break;
            case "reveal":
                void shell.showWorkspaceInFolder(workspace);
                break;
            case "rename":
                shell.openRenameDialog(workspace);
                break;
            case "remove":
                shell.openRemoveDialog(workspace);
                break;
        }
    }

    function handleRowKeyDown(event: ReactKeyboardEvent<HTMLLIElement>, workspace: WorkspaceSummary): void {
        if (event.key === "Enter") {
            event.preventDefault();
            openWorkspace(workspace);
            return;
        }
        if (event.key === " ") {
            event.preventDefault();
            setSelectedId(workspace.id);
            return;
        }
        if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            showMenu(workspace, rect.left + 24, rect.top + 28);
            return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
            return;
        }
        const rows = Array.from(
            listRef.current?.querySelectorAll<HTMLElement>('[data-testid="welcome-workspace"]') ?? [],
        );
        const index = rows.indexOf(event.currentTarget);
        const next = event.key === "ArrowDown" ? index + 1 : index - 1;
        if (next >= 0 && next < rows.length) {
            event.preventDefault();
            rows[next]?.focus();
        }
    }

    return (
        <div className="mc-welcome" data-testid="welcome-page">
            <div className="mc-welcome__inner">
                {shell.bootError ? <ConnectionBanner shell={shell} /> : null}

                <header className="mc-welcome__header">
                    <p className="mc-eyebrow">{greeting()} · 本地优先</p>
                    <h1>开始一个设计工作区</h1>
                    <p className="mc-welcome__lead">
                        用对话梳理需求，把功能、入口与库表沉淀成一张可演进的总图。所有文件留在本地，可以直接纳入 Git。
                    </p>
                </header>

                <div className="mc-welcome__actions">
                    <button
                        type="button"
                        className="mc-action-card mc-action-card--primary"
                        onClick={() => shell.setOverlay("create")}
                    >
                        <span className="mc-action-card__icon" aria-hidden="true">
                            <Plus size={22} />
                        </span>
                        <span className="mc-action-card__body">
                            <strong>新建设计工作区</strong>
                            <span>初始化功能 / 入口 / 库表三个固定分支</span>
                        </span>
                        <ArrowRight size={18} aria-hidden="true" />
                    </button>
                    <button type="button" className="mc-action-card" onClick={() => shell.setOverlay("open")}>
                        <span className="mc-action-card__icon" aria-hidden="true">
                            <FolderOpen size={22} />
                        </span>
                        <span className="mc-action-card__body">
                            <strong>打开本地目录</strong>
                            <span>已有工作区、空目录或带 AGENTS.md 的项目</span>
                        </span>
                        <ArrowRight size={18} aria-hidden="true" />
                    </button>
                </div>

                <section className="mc-welcome__recent" aria-labelledby="mc-recent-heading">
                    <div className="mc-section-heading">
                        <div className="mc-section-heading__title">
                            <h2 id="mc-recent-heading">最近工作区</h2>
                            <span className="mc-muted">
                                {shell.workspaces.length > 0
                                    ? filteredByToolbar
                                        ? `${filtered.length} / ${shell.workspaces.length} 个`
                                        : `${shell.workspaces.length} 个`
                                    : "0 个"}
                            </span>
                        </div>
                        {canExpand ? (
                            <button
                                type="button"
                                className="mc-link-button"
                                onClick={() => setShowAll((current) => !current)}
                                aria-expanded={showAll}
                            >
                                {showAll ? "收起" : `查看全部 ${filtered.length} 个`}
                            </button>
                        ) : null}
                    </div>

                    {shell.workspaces.length === 0 ? (
                        <div className="mc-empty-panel">
                            <LayoutGrid size={22} aria-hidden="true" />
                            <p>还没有工作区。上面的两个按钮都可以开始，创建后会自动登记到最近列表。</p>
                        </div>
                    ) : (
                        <>
                            <div className="mc-recent-toolbar">
                                <label
                                    className="mc-field mc-field--search mc-recent-search"
                                    htmlFor="mc-workspace-search"
                                >
                                    <span className="mc-sr-only">搜索工作区</span>
                                    <span className="mc-input-row">
                                        <Search size={15} aria-hidden="true" />
                                        <input
                                            id="mc-workspace-search"
                                            value={query}
                                            onChange={(event) => setQuery(event.target.value)}
                                            placeholder="搜索名称、路径或标签…"
                                            aria-label="搜索工作区"
                                        />
                                        {query ? (
                                            <button
                                                type="button"
                                                className="mc-recent-search__clear"
                                                aria-label="清空搜索"
                                                onClick={() => setQuery("")}
                                            >
                                                <X size={13} aria-hidden="true" />
                                            </button>
                                        ) : null}
                                    </span>
                                </label>
                                <fieldset className="mc-segmented mc-segmented--compact" aria-label="工作区类型">
                                    {KIND_FILTERS.map((option) => (
                                        <button
                                            key={option.value}
                                            type="button"
                                            className={`mc-segmented__item${kindFilter === option.value ? " is-active" : ""}`}
                                            aria-pressed={kindFilter === option.value}
                                            onClick={() => setKindFilter(option.value)}
                                        >
                                            {option.label}
                                        </button>
                                    ))}
                                </fieldset>
                                <label className="mc-sort">
                                    <span>排序</span>
                                    <select
                                        value={sort}
                                        onChange={(event) => setSort(event.target.value as WorkspaceSort)}
                                        aria-label="排序方式"
                                    >
                                        {SORT_OPTIONS.map((option) => (
                                            <option key={option.value} value={option.value}>
                                                {option.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                            </div>

                            {filtered.length === 0 ? (
                                <div className="mc-empty-panel" data-testid="welcome-empty-search">
                                    <Search size={22} aria-hidden="true" />
                                    <p>没有匹配的工作区。换个关键词，或查看全部类型。</p>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={() => {
                                            setQuery("");
                                            setKindFilter("all");
                                        }}
                                    >
                                        清空筛选
                                    </button>
                                </div>
                            ) : (
                                <ul
                                    className="mc-recent-list"
                                    role="listbox"
                                    aria-label="最近工作区"
                                    tabIndex={-1}
                                    ref={listRef}
                                >
                                    {visible.map((workspace) => (
                                        <li
                                            key={workspace.id}
                                            className={`mc-recent-item${selectedId === workspace.id ? " is-selected" : ""}${
                                                workspace.pathExists ? "" : " is-missing"
                                            }`}
                                            role="option"
                                            aria-selected={selectedId === workspace.id}
                                            tabIndex={0}
                                            data-testid="welcome-workspace"
                                            data-workspace-id={workspace.id}
                                            title={`${workspace.name} · ${workspace.path}`}
                                            onClick={() => setSelectedId(workspace.id)}
                                            onDoubleClick={() => openWorkspace(workspace)}
                                            onContextMenu={(event) => {
                                                event.preventDefault();
                                                showMenu(workspace, event.clientX, event.clientY);
                                            }}
                                            onKeyDown={(event) => handleRowKeyDown(event, workspace)}
                                        >
                                            <span
                                                className={`mc-recent-item__icon mc-recent-item__icon--${workspace.kind}`}
                                                aria-hidden="true"
                                            >
                                                {workspace.kind === "design" ? (
                                                    <Network size={18} />
                                                ) : (
                                                    <MessageSquare size={18} />
                                                )}
                                            </span>
                                            <span className="mc-recent-item__body">
                                                <span className="mc-recent-item__title">
                                                    <strong>{workspace.name}</strong>
                                                    <span className={`mc-badge mc-badge--${workspace.kind}`}>
                                                        {kindLabel(workspace.kind)}
                                                    </span>
                                                    {workspace.nameConflict ? (
                                                        <span className="mc-recent-item__hint" title={workspace.path}>
                                                            {workspace.pathHint}
                                                        </span>
                                                    ) : null}
                                                    {!workspace.pathExists ? (
                                                        <span className="mc-badge mc-badge--warning">目录缺失</span>
                                                    ) : null}
                                                </span>
                                                <span className="mc-recent-item__meta">
                                                    {workspace.nameConflict
                                                        ? workspace.description
                                                            ? `${workspace.pathHint} · ${workspace.description}`
                                                            : workspace.pathHint
                                                        : workspace.description || workspace.path}
                                                </span>
                                            </span>
                                            <span className="mc-recent-item__stats">{usageLabel(workspace)}</span>
                                            <span className="mc-recent-item__time">
                                                {formatRelativeTime(workspace.lastOpenedAt)}
                                            </span>
                                            <button
                                                type="button"
                                                className="mc-recent-item__open"
                                                onClick={(event) => {
                                                    event.stopPropagation();
                                                    openWorkspace(workspace);
                                                }}
                                            >
                                                打开
                                            </button>
                                            <button
                                                type="button"
                                                className="mc-recent-item__more"
                                                aria-label={`更多操作：${workspace.name}`}
                                                title="更多操作（右键）"
                                                onClick={(event) => showMenuFromButton(event, workspace)}
                                            >
                                                <MoreHorizontal size={16} aria-hidden="true" />
                                            </button>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </>
                    )}
                </section>

                <section className="mc-welcome__examples" aria-labelledby="mc-examples-heading">
                    <div className="mc-section-heading">
                        <h2 id="mc-examples-heading">示例</h2>
                        <span className="mc-muted">先看看可以怎么开始</span>
                    </div>
                    <div className="mc-example-row">
                        <button
                            type="button"
                            className="mc-example"
                            aria-expanded={showExample}
                            onClick={() => setShowExample((current) => !current)}
                        >
                            <Sparkles size={16} aria-hidden="true" />
                            <span>
                                <strong>查看示例结构</strong>
                                <span>CFUQ 设计工作区的三分支</span>
                            </span>
                        </button>
                        <button type="button" className="mc-example" onClick={() => shell.setOverlay("help")}>
                            <BookOpen size={16} aria-hidden="true" />
                            <span>
                                <strong>3 分钟上手</strong>
                                <span>快捷键、命令面板与基本操作</span>
                            </span>
                        </button>
                        <button type="button" className="mc-example" onClick={() => shell.setOverlay("create")}>
                            <Plus size={16} aria-hidden="true" />
                            <span>
                                <strong>从需求文档开始</strong>
                                <span>新建工作区后梳理功能、入口与库表</span>
                            </span>
                        </button>
                    </div>
                    {showExample ? (
                        <div className="mc-example-preview" data-testid="welcome-example">
                            <div>
                                <p className="mc-eyebrow">CFUQ 示例 · 设计工作区</p>
                                <strong>根节点下固定三个分支</strong>
                                <p>
                                    功能模型、入口模型与库表模型各自承载节点；后续由对话生成补丁，逐项确认后写入总图。
                                </p>
                            </div>
                            <div className="mc-example-preview__branches" aria-hidden="true">
                                <span>
                                    <LayoutGrid size={14} />
                                    功能模型
                                </span>
                                <span>
                                    <Route size={14} />
                                    入口模型
                                </span>
                                <span>
                                    <Database size={14} />
                                    库表模型
                                </span>
                            </div>
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                onClick={() => shell.setOverlay("create")}
                            >
                                按这个结构新建
                            </button>
                        </div>
                    ) : null}
                </section>

                <footer className="mc-welcome__footer">
                    <p>
                        <Info size={14} aria-hidden="true" />
                        工作区会写入 <code>workspace.json</code> 与 <code>design/</code>，不会修改目录外的文件。
                    </p>
                    <button type="button" className="mc-link-button" onClick={() => shell.setOverlay("help")}>
                        <BookOpen size={14} aria-hidden="true" />
                        快捷键与帮助
                    </button>
                </footer>
            </div>

            {menu ? <WorkspaceContextMenu menu={menu} onClose={closeMenu} onAction={runMenuAction} /> : null}
        </div>
    );
}

interface WorkspaceContextMenuProps {
    menu: WorkspaceMenuState;
    onClose: () => void;
    onAction: (action: WorkspaceMenuAction) => void;
}

function WorkspaceContextMenu({ menu, onClose, onAction }: WorkspaceContextMenuProps) {
    const menuRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;

    // biome-ignore lint/correctness/useExhaustiveDependencies: 右键另一个工作区时重新聚焦菜单第一项
    useEffect(() => {
        const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]');
        first?.focus();

        const onPointerDown = (event: PointerEvent): void => {
            if (!menuRef.current?.contains(event.target as Node)) {
                closeRef.current();
            }
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                event.preventDefault();
                closeRef.current();
                return;
            }
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
                return;
            }
            const items = Array.from(
                menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [],
            );
            if (items.length === 0) {
                return;
            }
            const current = items.indexOf(document.activeElement as HTMLButtonElement);
            const next =
                event.key === "ArrowDown"
                    ? (current + 1 + items.length) % items.length
                    : (current - 1 + items.length) % items.length;
            items[next]?.focus();
            event.preventDefault();
        };
        const close = (): void => closeRef.current();

        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown);
        window.addEventListener("blur", close);
        window.addEventListener("resize", close);
        return () => {
            document.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("blur", close);
            window.removeEventListener("resize", close);
        };
    }, [menu.workspace.id]);

    return (
        <div
            ref={menuRef}
            className="mc-context-menu"
            role="menu"
            aria-label={`${menu.workspace.name} 的更多操作`}
            style={{ left: menu.x, top: menu.y }}
            data-testid="workspace-context-menu"
        >
            <div className="mc-context-menu__title">
                <strong>{menu.workspace.name}</strong>
                <span>{menu.workspace.pathHint}</span>
            </div>
            <button type="button" role="menuitem" className="mc-context-menu__item" onClick={() => onAction("open")}>
                <FolderOpen size={15} aria-hidden="true" />
                打开
            </button>
            <button type="button" role="menuitem" className="mc-context-menu__item" onClick={() => onAction("reveal")}>
                <Search size={15} aria-hidden="true" />
                在文件管理器中显示
            </button>
            <button type="button" role="menuitem" className="mc-context-menu__item" onClick={() => onAction("rename")}>
                <Pencil size={15} aria-hidden="true" />
                重命名显示名…
            </button>
            <hr className="mc-context-menu__separator" />
            <button
                type="button"
                role="menuitem"
                className="mc-context-menu__item mc-context-menu__item--danger"
                onClick={() => onAction("remove")}
            >
                <Trash2 size={15} aria-hidden="true" />
                删除工作区…
            </button>
        </div>
    );
}

function ConnectionBanner({ shell }: { shell: ShellController }) {
    return (
        <div className="mc-banner mc-banner--danger" role="alert">
            <TriangleAlert size={18} aria-hidden="true" />
            <div className="mc-banner__body">
                <strong>主进程连接不可用</strong>
                <p>
                    {shell.bootError?.code}: {shell.bootError?.message}
                    。工作区与设置操作暂时不可用，请重新加载界面；若仍失败，请检查 preload 是否加载。
                </p>
            </div>
            <button type="button" className="mc-button mc-button--ghost" onClick={() => window.location.reload()}>
                重新加载
            </button>
        </div>
    );
}

function WorkspaceShell({ shell, active }: { shell: ShellController; active: WorkspaceDetail }) {
    const tab = active.kind === "plain" ? "chat" : shell.route.tab;
    const needsUpgrade = active.kind === "plain";
    const openCatalogNode = useCallback(
        (nodeId: string): void => {
            // 目录页与总图分处不同路由；先记下详情根节点，画布挂载加载后再打开。
            mapUiActions.requestDetailTab(nodeId, active.path);
            shell.setRoute({ view: "workspace", tab: "map" });
        },
        [active.path, shell],
    );

    return (
        <div className="mc-workspace">
            <div className="mc-main__header">
                <div className="mc-tabs" role="tablist" aria-label="工作区视图">
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "chat"}
                        className={`mc-tab${tab === "chat" ? " is-active" : ""}`}
                        onClick={() => shell.setRoute({ view: "workspace", tab: "chat" })}
                        data-testid="tab-chat"
                    >
                        <MessageSquare size={15} aria-hidden="true" />
                        对话
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "map"}
                        aria-disabled={needsUpgrade ? "true" : undefined}
                        className={`mc-tab${tab === "map" ? " is-active" : ""}${needsUpgrade ? " is-disabled" : ""}`}
                        title={needsUpgrade ? "普通工作区没有总图，可先升级" : undefined}
                        onClick={() => {
                            if (needsUpgrade) {
                                shell.setOverlay("upgrade");
                                return;
                            }
                            shell.setRoute({ view: "workspace", tab: "map" });
                        }}
                        data-testid="tab-map"
                    >
                        <MapIcon size={15} aria-hidden="true" />
                        总图
                        {needsUpgrade ? <span className="mc-tab__hint">升级后可用</span> : null}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "modules"}
                        aria-disabled={needsUpgrade ? "true" : undefined}
                        className={`mc-tab${tab === "modules" ? " is-active" : ""}${needsUpgrade ? " is-disabled" : ""}`}
                        title={needsUpgrade ? "普通工作区没有功能模块，可先升级" : "查看全部功能模块"}
                        onClick={() => {
                            if (needsUpgrade) {
                                shell.setOverlay("upgrade");
                                return;
                            }
                            shell.setRoute({ view: "workspace", tab: "modules" });
                        }}
                        data-testid="tab-modules"
                    >
                        <Boxes size={15} aria-hidden="true" />
                        功能模块
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={tab === "uis"}
                        aria-disabled={needsUpgrade ? "true" : undefined}
                        className={`mc-tab${tab === "uis" ? " is-active" : ""}${needsUpgrade ? " is-disabled" : ""}`}
                        title={needsUpgrade ? "普通工作区没有用户界面，可先升级" : "查看全部用户界面"}
                        onClick={() => {
                            if (needsUpgrade) {
                                shell.setOverlay("upgrade");
                                return;
                            }
                            shell.setRoute({ view: "workspace", tab: "uis" });
                        }}
                        data-testid="tab-uis"
                    >
                        <AppWindow size={15} aria-hidden="true" />
                        用户界面
                    </button>
                </div>
                <span className="mc-main__path" title={active.path}>
                    {active.path}
                </span>
            </div>

            {active.needsInitialize ? <UninitializedState shell={shell} active={active} /> : null}

            {!active.needsInitialize ? (
                <>
                    <ReadOnlyBanner shell={shell} active={active} />
                    <WarningDetails warnings={active.warnings} />
                    {tab === "map" && active.kind === "design" ? (
                        <MapCanvas
                            workspacePath={active.path}
                            readOnlyHint={active.readOnly || active.lockLost || active.needsTrust}
                        />
                    ) : tab === "modules" && active.kind === "design" ? (
                        <MapCatalogPanel
                            key={`modules:${active.path}`}
                            workspacePath={active.path}
                            kind="functionModule"
                            onOpen={openCatalogNode}
                        />
                    ) : tab === "uis" && active.kind === "design" ? (
                        <MapCatalogPanel
                            key={`uis:${active.path}`}
                            workspacePath={active.path}
                            kind="ui"
                            onOpen={openCatalogNode}
                        />
                    ) : (
                        <ChatPanel shell={shell} active={active} />
                    )}
                </>
            ) : null}
        </div>
    );
}

function ReadOnlyBanner({ shell, active }: { shell: ShellController; active: WorkspaceDetail }) {
    if (!active.readOnly && !active.lockLost) {
        return null;
    }
    const lockLost = active.lockLost;
    const title = lockLost
        ? "工作区锁已被其他实例接管"
        : active.needsTrust
          ? "只读模式 · 工具已禁用"
          : "以只读模式打开";
    const detail = lockLost
        ? "当前会话已降级为只读，请关闭后重新打开，避免覆盖其他人的修改。"
        : active.needsTrust
          ? "这个目录包含 AGENTS.md 或脚本。确认信任前不会读取文件内容，也不会执行命令。"
          : "元数据损坏或版本过新，MindCode 不会覆盖未知内容；请先备份或升级工作区。";

    return (
        <output className={`mc-banner mc-banner--${lockLost ? "danger" : "warning"}`}>
            <Lock size={18} aria-hidden="true" />
            <span className="mc-banner__body">
                <strong>{title}</strong>
                <span className="mc-banner__text">{detail}</span>
            </span>
            {active.needsTrust && !lockLost ? (
                <button type="button" className="mc-button mc-button--ghost" onClick={() => shell.setOverlay("trust")}>
                    信任此工作区
                </button>
            ) : (
                <button
                    type="button"
                    className="mc-button mc-button--ghost"
                    onClick={() => void shell.closeWorkspace()}
                >
                    关闭工作区
                </button>
            )}
        </output>
    );
}

function WarningDetails({ warnings }: { warnings: WorkspaceDetail["warnings"] }) {
    if (warnings.length === 0) {
        return null;
    }
    return (
        <details className="mc-warnings">
            <summary>
                <TriangleAlert size={14} aria-hidden="true" />
                {warnings.length} 条检查提示
            </summary>
            <ul>
                {warnings.map((warning) => (
                    <li key={`${warning.code}-${warning.message}`}>
                        <code>{warning.code}</code>
                        <span>{warning.message}</span>
                    </li>
                ))}
            </ul>
        </details>
    );
}

function UninitializedState({ shell, active }: { shell: ShellController; active: WorkspaceDetail }) {
    return (
        <div className="mc-state">
            <span className="mc-state__icon" aria-hidden="true">
                <FolderOpen size={28} />
            </span>
            <p className="mc-eyebrow">目录尚未初始化</p>
            <h2>这个目录还不是 MindCode 工作区</h2>
            <p className="mc-state__detail">
                {active.path}
                <br />
                空目录可以直接初始化；已有内容的目录会在后续版本提供接管流程，不会覆盖现有文件。
            </p>
            <div className="mc-state__actions">
                <button
                    type="button"
                    className="mc-button mc-button--primary"
                    onClick={() => void shell.createWorkspace({ path: active.path, kind: "design" })}
                >
                    <Plus size={15} aria-hidden="true" />
                    初始化为设计工作区
                </button>
                <button
                    type="button"
                    className="mc-button mc-button--ghost"
                    onClick={() => {
                        void shell.closeWorkspace().then(() => shell.setOverlay("open"));
                    }}
                >
                    选择其他目录
                </button>
                <button
                    type="button"
                    className="mc-button mc-button--ghost"
                    onClick={() => void shell.closeWorkspace()}
                >
                    关闭
                </button>
            </div>
            <p className="mc-state__hint">
                <Info size={13} aria-hidden="true" />
                初始化会写入 <code>workspace.json</code>、<code>design/map.json</code> 与本地会话目录。
            </p>
        </div>
    );
}
