import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

export interface Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface WindowBounds extends Rectangle {}

export interface WindowState {
    bounds: WindowBounds;
    maximized: boolean;
}

export interface UiState {
    version: 1;
    window: WindowState;
    updatedAt: string;
}

export interface WindowDefaults {
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
}

export const WINDOW_DEFAULTS: WindowDefaults = {
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 720,
};

const TITLE_BAR_HEIGHT = 48;
const MIN_VISIBLE_WIDTH = 120;
const MIN_VISIBLE_TITLE_BAR = 24;

const windowBoundsSchema = z.object({
    x: z.number().int(),
    y: z.number().int(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
});

const windowStateSchema = z.object({
    bounds: windowBoundsSchema,
    maximized: z.boolean(),
});

const uiStateSchema = z.object({
    version: z.literal(1),
    window: windowStateSchema,
    updatedAt: z.string().min(1),
});

function clamp(value: number, min: number, max: number): number {
    return Math.min(Math.max(value, min), max);
}

function intersection(a: Rectangle, b: Rectangle): { width: number; height: number } {
    const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
    const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
    return { width: Math.max(0, width), height: Math.max(0, height) };
}

function centerIn(area: Rectangle, width: number, height: number): WindowBounds {
    return {
        x: Math.round(area.x + (area.width - width) / 2),
        y: Math.round(area.y + (area.height - height) / 2),
        width,
        height,
    };
}

function hasVisibleTitleBar(bounds: WindowBounds, displays: Rectangle[]): boolean {
    const titleBar: Rectangle = {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: TITLE_BAR_HEIGHT,
    };
    const requiredWidth = Math.min(MIN_VISIBLE_WIDTH, bounds.width);
    return displays.some((display) => {
        const visible = intersection(titleBar, display);
        return visible.width >= requiredWidth && visible.height >= MIN_VISIBLE_TITLE_BAR;
    });
}

/**
 * 把持久化的窗口位置收敛到当前屏幕。离屏、尺寸越界或数据缺失时回落到默认尺寸并居中。
 */
export function normalizeWindowBounds(
    saved: Partial<WindowBounds> | null | undefined,
    displays: Rectangle[],
    defaults: WindowDefaults = WINDOW_DEFAULTS,
): WindowBounds {
    if (displays.length === 0) {
        return {
            x: 0,
            y: 0,
            width: defaults.width,
            height: defaults.height,
        };
    }

    const primary = displays[0];
    const width = clamp(
        Math.round(saved?.width ?? defaults.width),
        defaults.minWidth,
        Math.max(primary.width, defaults.minWidth),
    );
    const height = clamp(
        Math.round(saved?.height ?? defaults.height),
        defaults.minHeight,
        Math.max(primary.height, defaults.minHeight),
    );

    const savedX = saved?.x;
    const savedY = saved?.y;

    if (
        savedX === undefined ||
        savedY === undefined ||
        !Number.isFinite(savedX) ||
        !Number.isFinite(savedY) ||
        !hasVisibleTitleBar({ x: savedX, y: savedY, width, height }, displays)
    ) {
        return centerIn(primary, width, height);
    }

    return {
        x: Math.round(savedX),
        y: Math.round(savedY),
        width,
        height,
    };
}

/**
 * 解析数据目录：显式 MINDCODE_HOME 优先，否则使用 ~/.mindcode。
 */
export function resolveMindCodeHome(env: NodeJS.ProcessEnv = process.env, homeDirectory: string = homedir()): string {
    const override = env.MINDCODE_HOME?.trim();
    return override ? resolve(override) : join(homeDirectory, ".mindcode");
}

export function resolveUiStatePath(homeDirectory: string): string {
    return join(homeDirectory, "ui.json");
}

export function readUiState(filePath: string): UiState | null {
    try {
        const raw = readFileSync(filePath, "utf8");
        const parsed = uiStateSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function writeUiState(filePath: string, windowState: WindowState, now: Date = new Date()): UiState {
    const state: UiState = {
        version: 1,
        window: windowState,
        updatedAt: now.toISOString(),
    };
    mkdirSync(dirname(filePath), { recursive: true });
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    writeFileSync(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    try {
        renameSync(temporaryPath, filePath);
    } catch (error) {
        rmSync(temporaryPath, { force: true });
        throw error;
    }
    return state;
}

export function snapshotWindowState(
    getBounds: () => WindowBounds,
    getNormalBounds: () => WindowBounds,
    isMaximized: () => boolean,
    isFullScreen: () => boolean,
): WindowState {
    const maximized = isMaximized();
    const bounds = maximized || isFullScreen() ? getNormalBounds() : getBounds();
    return {
        bounds: {
            x: Math.round(bounds.x),
            y: Math.round(bounds.y),
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
        },
        maximized,
    };
}
