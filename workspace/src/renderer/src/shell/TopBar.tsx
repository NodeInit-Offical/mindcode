import {
    Check,
    ChevronDown,
    Command,
    FolderOpen,
    Monitor,
    Moon,
    PanelRight,
    Plus,
    Settings,
    Sun,
    Trash2,
    X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ModelSwitcher } from "./ModelSwitcher";
import { kindLabel } from "./format";
import { themeLabel } from "./theme";
import type { ShellController } from "./use-shell";

interface TopBarProps {
    shell: ShellController;
}

export function TopBar({ shell }: TopBarProps) {
    const { active, info, preferences, workspaces } = shell;
    const [menuOpen, setMenuOpen] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const modifier = info?.platform === "darwin" ? "⌘" : "Ctrl";

    useEffect(() => {
        if (!menuOpen) {
            return;
        }
        const onPointerDown = (event: PointerEvent): void => {
            if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
                setMenuOpen(false);
            }
        };
        document.addEventListener("pointerdown", onPointerDown);
        return () => document.removeEventListener("pointerdown", onPointerDown);
    }, [menuOpen]);

    const themeIcon =
        preferences.theme === "light" ? (
            <Sun size={16} aria-hidden="true" />
        ) : preferences.theme === "dark" ? (
            <Moon size={16} aria-hidden="true" />
        ) : (
            <Monitor size={16} aria-hidden="true" />
        );

    function pickWorkspace(path: string): void {
        setMenuOpen(false);
        void shell.openWorkspace(path);
    }

    return (
        <header className="mc-topbar">
            <div className="mc-brand" aria-label="MindCode">
                <span className="mc-brand__mark" aria-hidden="true">
                    MC
                </span>
                <span className="mc-brand__word">MindCode</span>
            </div>

            <div className="mc-workspace-switcher" ref={menuRef}>
                <button
                    type="button"
                    className="mc-workspace-switcher__button"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    onClick={() => setMenuOpen((open) => !open)}
                    data-testid="workspace-switcher"
                >
                    <span className="mc-workspace-switcher__name">{active ? active.name : "选择工作区"}</span>
                    {active ? (
                        <span className={`mc-badge mc-badge--${active.kind}`}>{kindLabel(active.kind)}</span>
                    ) : (
                        <span className="mc-workspace-switcher__hint">未打开</span>
                    )}
                    <ChevronDown size={14} aria-hidden="true" />
                </button>

                {menuOpen ? (
                    <div className="mc-menu" role="menu" aria-label="工作区切换">
                        <div className="mc-menu__label">最近工作区</div>
                        {workspaces.length === 0 ? (
                            <p className="mc-menu__empty">还没有工作区，先创建一个。</p>
                        ) : (
                            workspaces.slice(0, 8).map((workspace) => (
                                <div key={workspace.id} className="mc-menu__row" role="presentation">
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="mc-menu__item"
                                        aria-current={active && active.path === workspace.path ? "true" : undefined}
                                        onClick={() => pickWorkspace(workspace.path)}
                                    >
                                        <span
                                            className={`mc-kind-dot mc-kind-dot--${workspace.kind}`}
                                            aria-hidden="true"
                                        />
                                        <span className="mc-menu__item-name">{workspace.name}</span>
                                        <span className="mc-menu__item-meta">{kindLabel(workspace.kind)}</span>
                                        {active && active.path === workspace.path ? (
                                            <Check size={14} aria-hidden="true" />
                                        ) : null}
                                    </button>
                                    <button
                                        type="button"
                                        role="menuitem"
                                        className="mc-menu__delete"
                                        aria-label={`删除工作区 ${workspace.name}`}
                                        title={`删除工作区 ${workspace.name}…`}
                                        onClick={() => {
                                            setMenuOpen(false);
                                            shell.openRemoveDialog(workspace);
                                        }}
                                    >
                                        <Trash2 size={13} aria-hidden="true" />
                                    </button>
                                </div>
                            ))
                        )}
                        <hr className="mc-menu__separator" />
                        <button
                            type="button"
                            role="menuitem"
                            className="mc-menu__item"
                            onClick={() => {
                                setMenuOpen(false);
                                shell.setOverlay("open");
                            }}
                        >
                            <FolderOpen size={15} aria-hidden="true" />
                            打开其他工作区…
                        </button>
                        <button
                            type="button"
                            role="menuitem"
                            className="mc-menu__item"
                            onClick={() => {
                                setMenuOpen(false);
                                shell.setOverlay("create");
                            }}
                        >
                            <Plus size={15} aria-hidden="true" />
                            新建工作区…
                        </button>
                        {active ? (
                            <>
                                <hr className="mc-menu__separator" />
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="mc-menu__item"
                                    onClick={() => {
                                        setMenuOpen(false);
                                        void shell.closeWorkspace();
                                    }}
                                >
                                    <X size={15} aria-hidden="true" />
                                    关闭当前工作区
                                </button>
                            </>
                        ) : null}
                    </div>
                ) : null}
            </div>

            <div className="mc-topbar__actions">
                <ModelSwitcher shell={shell} />
                <button
                    type="button"
                    className="mc-command-button"
                    onClick={() => shell.setOverlay("command")}
                    aria-label="打开命令面板"
                    data-testid="topbar-command"
                >
                    <Command size={15} aria-hidden="true" />
                    <span className="mc-command-button__label">命令</span>
                    <kbd>{modifier} K</kbd>
                </button>
                <button
                    type="button"
                    className={`mc-icon-button${preferences.inspectorOpen ? " is-active" : ""}`}
                    aria-label={preferences.inspectorOpen ? "隐藏右侧栏" : "显示右侧栏"}
                    aria-pressed={preferences.inspectorOpen}
                    title={`${preferences.inspectorOpen ? "隐藏" : "显示"}右侧栏（${modifier}+Shift+I）`}
                    onClick={shell.toggleInspector}
                >
                    <PanelRight size={16} aria-hidden="true" />
                </button>
                <button
                    type="button"
                    className="mc-icon-button"
                    aria-label={`切换主题（当前：${themeLabel(preferences.theme)}）`}
                    title={`切换主题（当前：${themeLabel(preferences.theme)}）`}
                    onClick={shell.cycleTheme}
                    data-testid="theme-toggle"
                >
                    {themeIcon}
                </button>
                <button
                    type="button"
                    className="mc-icon-button"
                    aria-label="打开设置"
                    title={`设置（${modifier}+,）`}
                    onClick={() => shell.setOverlay("settings")}
                >
                    <Settings size={16} aria-hidden="true" />
                </button>
            </div>
        </header>
    );
}
