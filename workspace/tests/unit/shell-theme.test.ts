// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
    applyDensity,
    applyTheme,
    nextTheme,
    resolveTheme,
    systemPrefersDark,
    themeLabel,
    watchSystemTheme,
} from "../../src/renderer/src/shell/theme";

const originalMatchMedia = window.matchMedia;

afterEach(() => {
    window.matchMedia = originalMatchMedia;
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

describe("主题解析", () => {
    it("跟随系统时使用系统深浅色", () => {
        expect(resolveTheme("system", true)).toBe("dark");
        expect(resolveTheme("system", false)).toBe("light");
    });

    it("显式主题覆盖系统偏好", () => {
        expect(resolveTheme("light", true)).toBe("light");
        expect(resolveTheme("dark", false)).toBe("dark");
    });

    it("循环顺序为跟随系统 → 浅色 → 深色", () => {
        expect(nextTheme("system")).toBe("light");
        expect(nextTheme("light")).toBe("dark");
        expect(nextTheme("dark")).toBe("system");
    });

    it("提供中文标签", () => {
        expect(themeLabel("system")).toBe("跟随系统");
        expect(themeLabel("light")).toBe("浅色");
        expect(themeLabel("dark")).toBe("深色");
    });
});

describe("主题应用到根元素", () => {
    it("theme 与 density 写入 data 属性", () => {
        applyTheme("dark");
        applyDensity("compact");
        expect(document.documentElement.dataset.theme).toBe("dark");
        expect(document.documentElement.dataset.density).toBe("compact");
    });
});

describe("系统主题监听", () => {
    it("matchMedia 缺失时回退浅色且监听为空操作", () => {
        window.matchMedia = undefined as unknown as typeof window.matchMedia;
        expect(systemPrefersDark()).toBe(false);
        expect(() => watchSystemTheme(() => undefined)()).not.toThrow();
    });

    it("系统主题变化时回调新的偏好", () => {
        let listener: ((event: MediaQueryListEvent) => void) | null = null;
        const media = {
            matches: true,
            media: "(prefers-color-scheme: dark)",
            onchange: null,
            addEventListener: (_type: string, callback: (event: MediaQueryListEvent) => void) => {
                listener = callback;
            },
            removeEventListener: () => {
                listener = null;
            },
            addListener: () => undefined,
            removeListener: () => undefined,
            dispatchEvent: () => false,
        } as unknown as MediaQueryList;
        window.matchMedia = vi.fn(() => media);

        expect(systemPrefersDark()).toBe(true);
        const onChange = vi.fn();
        const dispose = watchSystemTheme(onChange);
        expect(listener).not.toBeNull();
        (listener as unknown as (event: MediaQueryListEvent) => void)({ matches: false } as MediaQueryListEvent);
        expect(onChange).toHaveBeenCalledWith(false);

        dispose();
        expect(listener).toBeNull();
    });
});
