import type { ThemePreference } from "../../../shared/ipc";

export type ResolvedTheme = "light" | "dark";

export function resolveTheme(preference: ThemePreference, prefersDark: boolean): ResolvedTheme {
    if (preference === "light" || preference === "dark") {
        return preference;
    }
    return prefersDark ? "dark" : "light";
}

/** 循环顺序：跟随系统 → 浅色 → 深色。 */
export function nextTheme(current: ThemePreference): ThemePreference {
    if (current === "system") {
        return "light";
    }
    return current === "light" ? "dark" : "system";
}

export function themeLabel(preference: ThemePreference): string {
    if (preference === "light") {
        return "浅色";
    }
    return preference === "dark" ? "深色" : "跟随系统";
}

function applyDataAttribute(name: string, value: string): void {
    if (typeof document === "undefined") {
        return;
    }
    document.documentElement.dataset[name] = value;
}

export function applyTheme(theme: ResolvedTheme): void {
    applyDataAttribute("theme", theme);
}

export function applyDensity(density: "comfortable" | "compact"): void {
    applyDataAttribute("density", density);
}

/** 跟随系统时监听系统主题变化；返回解绑函数。 */
export function watchSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return () => undefined;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handler = (event: MediaQueryListEvent): void => onChange(event.matches);
    media.addEventListener("change", handler);
    return () => media.removeEventListener("change", handler);
}

export function systemPrefersDark(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return false;
    }
    return window.matchMedia("(prefers-color-scheme: dark)").matches;
}
