import {
    Braces,
    FileDown,
    FolderOpen,
    Lock,
    MessageSquare,
    Minimize2,
    MoreHorizontal,
    PanelLeftClose,
    PanelLeftOpen,
    Pencil,
    Plus,
    Search,
    Settings,
    Trash2,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { SessionSummaryView, WorkspaceSummary } from "../../../shared/ipc";
import { formatRelativeTime, kindLabel } from "./format";
import type { ShellController } from "./use-shell";

interface SidebarProps {
    shell: ShellController;
}

interface SessionMenuState {
    session: SessionSummaryView;
    x: number;
    y: number;
}

type SessionMenuAction = "rename" | "compact" | "export-markdown" | "export-json" | "remove";

function initials(name: string): string {
    const characters = Array.from(name.trim());
    return (characters[0] ?? "?").toUpperCase();
}

interface WorkspaceCardProps {
    workspaceId?: string;
    name: string;
    path: string;
    kind: WorkspaceSummary["kind"];
    readOnly?: boolean;
    lockLost?: boolean;
}

function WorkspaceCard({ workspaceId, name, path, kind, readOnly, lockLost }: WorkspaceCardProps) {
    return (
        <div
            className="mc-workspace-card"
            data-testid="sidebar-workspace"
            data-workspace-id={workspaceId}
            aria-current="true"
        >
            <div className="mc-workspace-card__top">
                <span className={`mc-kind-dot mc-kind-dot--${kind}`} aria-hidden="true" />
                <strong>{name}</strong>
                <span className={`mc-badge mc-badge--${kind}`}>{kindLabel(kind)}</span>
            </div>
            <p className="mc-workspace-card__path" title={path}>
                {path}
            </p>
            {readOnly ? (
                <p className="mc-workspace-card__state">
                    <Lock size={12} aria-hidden="true" />
                    {lockLost ? "锁已被接管，只读" : "只读打开"}
                </p>
            ) : null}
        </div>
    );
}

export function Sidebar({ shell }: SidebarProps) {
    const { active, preferences, workspaces, sessions, sessionView, sessionLoading } = shell;
    const collapsed = preferences.sidebarCollapsed;
    const activeInList = Boolean(active && workspaces.some((workspace) => workspace.path === active.path));
    const canCreateSession = Boolean(active) && !active?.readOnly && !active?.needsTrust && !sessionLoading;
    const [menu, setMenu] = useState<SessionMenuState | null>(null);

    const closeMenu = useCallback(() => setMenu(null), []);

    useEffect(() => {
        if (menu && !sessions.some((session) => session.id === menu.session.id)) {
            setMenu(null);
        }
    }, [menu, sessions]);

    function showMenu(session: SessionSummaryView, x: number, y: number): void {
        const width = 232;
        const height = 300;
        setMenu({
            session,
            x: Math.max(8, Math.min(x, window.innerWidth - width - 8)),
            y: Math.max(8, Math.min(y, window.innerHeight - height - 8)),
        });
    }

    function showMenuFromButton(event: ReactMouseEvent<HTMLButtonElement>, session: SessionSummaryView): void {
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        showMenu(session, rect.right - 232, rect.bottom + 4);
    }

    function runMenuAction(action: SessionMenuAction): void {
        const session = menu?.session;
        if (!session) {
            return;
        }
        setMenu(null);
        switch (action) {
            case "rename":
                shell.openSessionRenameDialog(session);
                break;
            case "compact":
                void shell.compactSession(session.id);
                break;
            case "export-markdown":
                shell.openSessionExportDialog(session, "markdown");
                break;
            case "export-json":
                shell.openSessionExportDialog(session, "json");
                break;
            case "remove":
                shell.openSessionRemoveDialog(session);
                break;
        }
    }

    if (collapsed) {
        return (
            <aside className="mc-sidebar mc-sidebar--rail" data-testid="sidebar" aria-label="工作区侧栏（已收起）">
                <button
                    type="button"
                    className="mc-rail-button"
                    aria-label="展开左侧栏"
                    title="展开左侧栏（Ctrl+B）"
                    onClick={shell.toggleSidebar}
                >
                    <PanelLeftOpen size={17} aria-hidden="true" />
                </button>
                <button
                    type="button"
                    className="mc-rail-button"
                    aria-label="打开命令面板"
                    title="命令面板（Ctrl+K）"
                    onClick={() => shell.setOverlay("command")}
                >
                    <Search size={17} aria-hidden="true" />
                </button>
                <button
                    type="button"
                    className="mc-rail-button"
                    aria-label="新建工作区"
                    title="新建工作区（Ctrl+N）"
                    onClick={() => shell.setOverlay("create")}
                >
                    <Plus size={17} aria-hidden="true" />
                </button>
                <hr className="mc-rail-divider" />
                <div className="mc-rail-workspaces">
                    {workspaces.slice(0, 6).map((workspace) => (
                        <button
                            key={workspace.id}
                            type="button"
                            className={`mc-rail-avatar mc-rail-avatar--${workspace.kind}${
                                active?.path === workspace.path ? " is-active" : ""
                            }`}
                            aria-label={`打开工作区 ${workspace.name}`}
                            title={workspace.name}
                            onClick={() => void shell.openWorkspace(workspace.path)}
                        >
                            {initials(workspace.name)}
                        </button>
                    ))}
                </div>
                <div className="mc-rail-spacer" />
                <button
                    type="button"
                    className="mc-rail-button"
                    aria-label="打开设置"
                    title="设置"
                    onClick={() => shell.setOverlay("settings")}
                >
                    <Settings size={17} aria-hidden="true" />
                </button>
            </aside>
        );
    }

    return (
        <aside className="mc-sidebar" data-testid="sidebar" aria-label="工作区侧栏">
            <div className="mc-sidebar__head">
                <span className="mc-sidebar__title">工作区</span>
                <div className="mc-sidebar__head-actions">
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        aria-label="新建工作区"
                        title="新建工作区（Ctrl+N）"
                        onClick={() => shell.setOverlay("create")}
                    >
                        <Plus size={16} aria-hidden="true" />
                    </button>
                    <button
                        type="button"
                        className="mc-icon-button mc-icon-button--small"
                        aria-label="收起左侧栏"
                        title="收起左侧栏（Ctrl+B）"
                        onClick={shell.toggleSidebar}
                    >
                        <PanelLeftClose size={16} aria-hidden="true" />
                    </button>
                </div>
            </div>

            <div className="mc-sidebar__scroll">
                <section className="mc-sidebar__section" aria-labelledby="mc-sidebar-workspaces">
                    <h2 id="mc-sidebar-workspaces" className="mc-sidebar__section-title">
                        最近
                    </h2>
                    {active && !activeInList ? (
                        <WorkspaceCard
                            workspaceId={active.workspace?.id}
                            name={active.name}
                            path={active.path}
                            kind={active.kind}
                            readOnly={active.readOnly}
                            lockLost={active.lockLost}
                        />
                    ) : null}

                    {workspaces.map((workspace) =>
                        active && workspace.path === active.path ? (
                            <WorkspaceCard
                                key={workspace.id}
                                workspaceId={workspace.id}
                                name={active.name}
                                path={active.path}
                                kind={active.kind}
                                readOnly={active.readOnly}
                                lockLost={active.lockLost}
                            />
                        ) : (
                            <button
                                key={workspace.id}
                                type="button"
                                className="mc-workspace-row"
                                data-testid="sidebar-workspace"
                                data-workspace-id={workspace.id}
                                onClick={() => void shell.openWorkspace(workspace.path)}
                                title={workspace.path}
                            >
                                <span className={`mc-kind-dot mc-kind-dot--${workspace.kind}`} aria-hidden="true" />
                                <span className="mc-workspace-row__body">
                                    <span className="mc-workspace-row__name">{workspace.name}</span>
                                    <span className="mc-workspace-row__meta">
                                        {kindLabel(workspace.kind)} · {formatRelativeTime(workspace.lastOpenedAt)}
                                    </span>
                                </span>
                            </button>
                        ),
                    )}

                    {workspaces.length === 0 ? (
                        <p className="mc-sidebar__empty">还没有工作区。创建或打开一个目录即可开始。</p>
                    ) : null}
                </section>

                <section className="mc-sidebar__section" aria-labelledby="mc-sidebar-sessions">
                    <div className="mc-sidebar__section-row">
                        <h2 id="mc-sidebar-sessions" className="mc-sidebar__section-title">
                            会话
                        </h2>
                        {sessions.length > 0 ? (
                            <span className="mc-sidebar__count" title={`${sessions.length} 个会话`}>
                                {sessions.length}
                            </span>
                        ) : null}
                    </div>
                    <button
                        type="button"
                        className="mc-sidebar__ghost-button"
                        disabled={!canCreateSession}
                        title={
                            !active
                                ? "先打开一个工作区"
                                : active.readOnly || active.needsTrust
                                  ? "当前工作区不可写"
                                  : "新建会话（Ctrl+N）"
                        }
                        onClick={() => void shell.newSession()}
                    >
                        <Plus size={14} aria-hidden="true" />
                        新建会话
                    </button>

                    {sessions.length > 0 ? (
                        <ul className="mc-session-list" aria-label="会话列表">
                            {sessions.map((session) => {
                                const current = sessionView?.meta.id === session.id;
                                return (
                                    <li key={session.id} className="mc-session-item">
                                        <div
                                            className={`mc-session-row${current ? " is-active" : ""}`}
                                            onContextMenu={(event) => {
                                                event.preventDefault();
                                                showMenu(session, event.clientX, event.clientY);
                                            }}
                                        >
                                            <button
                                                type="button"
                                                className="mc-session-row__main"
                                                aria-current={current ? "true" : undefined}
                                                title={session.title}
                                                onClick={() => void shell.selectSession(session.id)}
                                            >
                                                <span className="mc-session-row__title">{session.title}</span>
                                                <span className="mc-session-row__meta">
                                                    {session.messageCount > 0
                                                        ? `${session.messageCount} 条消息`
                                                        : "尚无消息"}
                                                    {" · "}
                                                    {formatRelativeTime(session.updatedAt)}
                                                </span>
                                                {current && shell.liveTurn ? (
                                                    <span className="mc-session-row__live">生成中</span>
                                                ) : null}
                                            </button>
                                            <button
                                                type="button"
                                                className="mc-session-row__more"
                                                aria-label={`${session.title} 的更多操作`}
                                                title="更多操作"
                                                onClick={(event) => showMenuFromButton(event, session)}
                                            >
                                                <MoreHorizontal size={14} aria-hidden="true" />
                                            </button>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    ) : (
                        <p className="mc-sidebar__empty">
                            <MessageSquare size={13} aria-hidden="true" />
                            {active
                                ? active.readOnly || active.needsTrust
                                    ? "只读工作区不能创建会话。"
                                    : sessionLoading
                                      ? "正在准备会话…"
                                      : "还没有会话，点击上方新建。"
                                : "打开工作区后会自动恢复最近会话。"}
                        </p>
                    )}
                </section>
            </div>

            <div className="mc-sidebar__footer">
                <button
                    type="button"
                    className="mc-sidebar__footer-button"
                    onClick={() => shell.setOverlay("settings")}
                >
                    <Settings size={15} aria-hidden="true" />
                    <span>{active ? "工作区设置" : "应用设置"}</span>
                    {active?.readOnly ? <Lock size={12} aria-hidden="true" /> : null}
                </button>
                {!active ? (
                    <button
                        type="button"
                        className="mc-sidebar__footer-button"
                        onClick={() => shell.setOverlay("open")}
                    >
                        <FolderOpen size={15} aria-hidden="true" />
                        <span>打开工作区</span>
                    </button>
                ) : null}
            </div>

            {menu ? <SessionContextMenu menu={menu} onClose={closeMenu} onAction={runMenuAction} /> : null}
        </aside>
    );
}

interface SessionContextMenuProps {
    menu: SessionMenuState;
    onClose: () => void;
    onAction: (action: SessionMenuAction) => void;
}

function SessionContextMenu({ menu, onClose, onAction }: SessionContextMenuProps) {
    const menuRef = useRef<HTMLDivElement>(null);
    const closeRef = useRef(onClose);
    closeRef.current = onClose;
    const session = menu.session;
    const compactDisabled = session.messageCount < 5;

    // biome-ignore lint/correctness/useExhaustiveDependencies: 右键另一个会话时重新聚焦菜单第一项
    useEffect(() => {
        const first = menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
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
    }, [session.id]);

    return (
        <div
            ref={menuRef}
            className="mc-context-menu"
            role="menu"
            aria-label={`${session.title} 的更多操作`}
            style={{ left: menu.x, top: menu.y }}
            data-testid="session-context-menu"
        >
            <div className="mc-context-menu__title">
                <strong>{session.title}</strong>
                <span>
                    {session.messageCount > 0 ? `${session.messageCount} 条消息 · ` : ""}
                    {formatRelativeTime(session.updatedAt)}
                </span>
            </div>
            <button type="button" role="menuitem" className="mc-context-menu__item" onClick={() => onAction("rename")}>
                <Pencil size={15} aria-hidden="true" />
                重命名会话…
            </button>
            <button
                type="button"
                role="menuitem"
                className="mc-context-menu__item"
                disabled={compactDisabled}
                title={compactDisabled ? "至少需要 3 轮对话才能压缩" : "用摘要替代较早消息，保留最近两轮"}
                onClick={() => onAction("compact")}
            >
                <Minimize2 size={15} aria-hidden="true" />
                压缩上下文
            </button>
            <hr className="mc-context-menu__separator" />
            <button
                type="button"
                role="menuitem"
                className="mc-context-menu__item"
                onClick={() => onAction("export-markdown")}
            >
                <FileDown size={15} aria-hidden="true" />
                导出为 Markdown…
            </button>
            <button
                type="button"
                role="menuitem"
                className="mc-context-menu__item"
                onClick={() => onAction("export-json")}
            >
                <Braces size={15} aria-hidden="true" />
                导出为 JSON…
            </button>
            <hr className="mc-context-menu__separator" />
            <button
                type="button"
                role="menuitem"
                className="mc-context-menu__item mc-context-menu__item--danger"
                onClick={() => onAction("remove")}
            >
                <Trash2 size={15} aria-hidden="true" />
                删除会话…
            </button>
        </div>
    );
}
