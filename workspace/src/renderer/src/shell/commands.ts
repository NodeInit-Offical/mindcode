import type { ShellCommand } from "./types";

export function filterCommands(commands: ShellCommand[], query: string): ShellCommand[] {
    const keyword = query.trim().toLowerCase();
    if (!keyword) {
        return commands;
    }
    return commands.filter((command) => {
        const haystack = [command.title, command.group, command.hint ?? "", ...(command.keywords ?? [])]
            .join(" ")
            .toLowerCase();
        return keyword.split(/\s+/).every((part) => haystack.includes(part));
    });
}
