import { Search } from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { filterCommands } from "./commands";
import type { ShellCommand } from "./types";

interface CommandPaletteProps {
    commands: ShellCommand[];
    onClose: () => void;
}

interface CommandGroup {
    name: string;
    items: Array<{ command: ShellCommand; index: number }>;
}

export function CommandPalette({ commands, onClose }: CommandPaletteProps) {
    const [query, setQuery] = useState("");
    const [activeIndex, setActiveIndex] = useState(0);
    const inputRef = useRef<HTMLInputElement>(null);
    const listRef = useRef<HTMLDivElement>(null);

    const filtered = useMemo(() => filterCommands(commands, query), [commands, query]);
    const groups = useMemo<CommandGroup[]>(() => {
        const map = new Map<string, CommandGroup>();
        filtered.forEach((command, index) => {
            const group = map.get(command.group) ?? { name: command.group, items: [] };
            group.items.push({ command, index });
            map.set(command.group, group);
        });
        return [...map.values()];
    }, [filtered]);

    useEffect(() => {
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        const option = listRef.current?.querySelector<HTMLElement>(`[data-command-index="${activeIndex}"]`);
        option?.scrollIntoView?.({ block: "nearest" });
    }, [activeIndex]);

    function run(command: ShellCommand): void {
        if (command.disabledReason) {
            return;
        }
        command.run();
        onClose();
    }

    function handleQueryChange(value: string): void {
        setQuery(value);
        setActiveIndex(0);
    }

    function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>): void {
        if (event.key === "Escape") {
            event.preventDefault();
            onClose();
            return;
        }
        if (event.key === "ArrowDown") {
            event.preventDefault();
            setActiveIndex((current) => (filtered.length === 0 ? 0 : (current + 1) % filtered.length));
            return;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            setActiveIndex((current) =>
                filtered.length === 0 ? 0 : (current - 1 + filtered.length) % filtered.length,
            );
            return;
        }
        if (event.key === "Enter") {
            event.preventDefault();
            const command = filtered[activeIndex];
            if (command) {
                run(command);
            }
        }
    }

    return (
        <div className="mc-command">
            <button type="button" className="mc-modal__backdrop" aria-label="关闭命令面板" onClick={onClose} />
            <dialog
                open
                className="mc-command__panel"
                aria-modal="true"
                aria-label="命令面板"
                data-testid="command-palette"
            >
                <div className="mc-command__search">
                    <Search size={18} aria-hidden="true" />
                    <input
                        ref={inputRef}
                        value={query}
                        onChange={(event) => handleQueryChange(event.target.value)}
                        onKeyDown={handleKeyDown}
                        placeholder="输入命令或搜索…"
                        aria-label="搜索命令"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="mc-command-list"
                        aria-autocomplete="list"
                        aria-activedescendant={filtered.length > 0 ? `mc-command-option-${activeIndex}` : undefined}
                    />
                    <kbd>Esc</kbd>
                </div>

                <div
                    className="mc-command__list"
                    id="mc-command-list"
                    // biome-ignore lint/a11y/useSemanticElements: 命令列表需要自定义模糊搜索与键盘选择，原生 select 无法承载分组与禁用原因。
                    role="listbox"
                    aria-label="命令"
                    tabIndex={-1}
                    ref={listRef}
                >
                    {filtered.length === 0 ? (
                        <p className="mc-command__empty">没有匹配的命令。试试「主题」「工作区」或「设置」。</p>
                    ) : (
                        groups.map((group) => (
                            <section key={group.name} className="mc-command__group">
                                <h3>{group.name}</h3>
                                {group.items.map(({ command, index }) => (
                                    <button
                                        key={command.id}
                                        type="button"
                                        // biome-ignore lint/a11y/useSemanticElements: 每个选项是完整按钮，保留键盘与鼠标一致的可点击行为。
                                        role="option"
                                        id={`mc-command-option-${index}`}
                                        data-command-index={index}
                                        aria-selected={index === activeIndex}
                                        aria-disabled={command.disabledReason ? "true" : undefined}
                                        className={`mc-command__item${index === activeIndex ? " is-active" : ""}${
                                            command.disabledReason ? " is-disabled" : ""
                                        }`}
                                        onMouseMove={() => setActiveIndex(index)}
                                        onClick={() => run(command)}
                                    >
                                        <span className="mc-command__title">{command.title}</span>
                                        {command.hint ? <kbd>{command.hint}</kbd> : null}
                                        {command.disabledReason ? (
                                            <span className="mc-command__reason">{command.disabledReason}</span>
                                        ) : null}
                                    </button>
                                ))}
                            </section>
                        ))
                    )}
                </div>

                <footer className="mc-command__footer">
                    <span>
                        <kbd>↑</kbd>
                        <kbd>↓</kbd> 选择
                    </span>
                    <span>
                        <kbd>Enter</kbd> 执行
                    </span>
                    <span>
                        <kbd>Esc</kbd> 关闭
                    </span>
                </footer>
            </dialog>
        </div>
    );
}
