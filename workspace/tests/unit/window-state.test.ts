import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    type Rectangle,
    type WindowBounds,
    normalizeWindowBounds,
    readUiState,
    resolveMindCodeHome,
    resolveUiStatePath,
    snapshotWindowState,
    writeUiState,
} from "../../src/main/window-state";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-window-state-"));
    temporaryDirectories.push(directory);
    return directory;
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

const primaryDisplay: Rectangle = { x: 0, y: 0, width: 1920, height: 1040 };

describe("窗口状态路径", () => {
    it("MINDCODE_HOME 优先于用户目录", () => {
        const override = join(tmpdir(), "mindcode-home-override");
        expect(resolveMindCodeHome({ MINDCODE_HOME: ` ${override} ` }, join(tmpdir(), "demo"))).toBe(override);
    });

    it("未设置 MINDCODE_HOME 时使用 ~/.mindcode", () => {
        const home = join(tmpdir(), "demo");
        expect(resolveMindCodeHome({}, home)).toBe(join(home, ".mindcode"));
    });

    it("ui.json 位于数据目录根部", () => {
        expect(resolveUiStatePath(join(tmpdir(), "mindcode-home"))).toBe(join(tmpdir(), "mindcode-home", "ui.json"));
    });
});

describe("窗口位置收敛", () => {
    it("首次启动使用 1440×900 并居中", () => {
        expect(normalizeWindowBounds(null, [primaryDisplay])).toEqual({
            x: 240,
            y: 70,
            width: 1440,
            height: 900,
        });
    });

    it("小于最小尺寸时放大到 1100×720", () => {
        expect(normalizeWindowBounds({ x: 0, y: 0, width: 800, height: 600 }, [primaryDisplay])).toEqual({
            x: 0,
            y: 0,
            width: 1100,
            height: 720,
        });
    });

    it("完全离屏时回到主屏居中", () => {
        expect(normalizeWindowBounds({ x: 5000, y: 5000, width: 1440, height: 900 }, [primaryDisplay])).toEqual({
            x: 240,
            y: 70,
            width: 1440,
            height: 900,
        });
    });

    it("标题栏只剩窄条时回到主屏居中", () => {
        expect(normalizeWindowBounds({ x: 1900, y: 100, width: 1440, height: 900 }, [primaryDisplay])).toEqual({
            x: 240,
            y: 70,
            width: 1440,
            height: 900,
        });
    });

    it("标题栏在屏幕上方之外时回到主屏居中", () => {
        expect(normalizeWindowBounds({ x: 100, y: -100, width: 1440, height: 900 }, [primaryDisplay])).toEqual({
            x: 240,
            y: 70,
            width: 1440,
            height: 900,
        });
    });

    it("副屏上的合法位置保持不变", () => {
        const displays: Rectangle[] = [primaryDisplay, { x: 1920, y: 0, width: 1920, height: 1040 }];
        const saved: WindowBounds = { x: 2200, y: 120, width: 1200, height: 800 };
        expect(normalizeWindowBounds(saved, displays)).toEqual(saved);
    });

    it("超出主屏尺寸时收敛到工作区", () => {
        expect(normalizeWindowBounds({ x: 0, y: 0, width: 4000, height: 2000 }, [primaryDisplay])).toEqual({
            x: 0,
            y: 0,
            width: 1920,
            height: 1040,
        });
    });
});

describe("ui.json 读写", () => {
    it("写入后可读回，且不残留临时文件", () => {
        const directory = createTemporaryDirectory();
        const filePath = join(directory, "ui.json");
        const state = {
            bounds: { x: 10, y: 20, width: 1200, height: 760 },
            maximized: true,
        };

        const written = writeUiState(filePath, state, new Date("2026-12-01T08:00:00.000Z"));

        expect(written).toEqual({
            version: 1,
            window: state,
            updatedAt: "2026-12-01T08:00:00.000Z",
        });
        expect(readUiState(filePath)).toEqual(written);
        expect(readFileSync(filePath, "utf8").endsWith("\n")).toBe(true);
        expect(readdirSync(directory)).toEqual(["ui.json"]);
    });

    it("文件缺失或损坏时返回 null", () => {
        const directory = createTemporaryDirectory();
        const filePath = join(directory, "ui.json");

        expect(readUiState(filePath)).toBeNull();

        writeFileSync(filePath, "{not-json", "utf8");
        expect(readUiState(filePath)).toBeNull();

        writeFileSync(filePath, JSON.stringify({ version: 2, window: {}, updatedAt: "x" }), "utf8");
        expect(readUiState(filePath)).toBeNull();
    });
});

describe("窗口快照", () => {
    it("最大化时保存普通尺寸并标记 maximized", () => {
        const state = snapshotWindowState(
            () => ({ x: 0, y: 0, width: 1920, height: 1040 }),
            () => ({ x: 100, y: 100, width: 1200, height: 800 }),
            () => true,
            () => false,
        );

        expect(state).toEqual({
            bounds: { x: 100, y: 100, width: 1200, height: 800 },
            maximized: true,
        });
    });

    it("普通状态下保存当前尺寸", () => {
        const state = snapshotWindowState(
            () => ({ x: 30, y: 40, width: 1200, height: 800 }),
            () => ({ x: 0, y: 0, width: 1440, height: 900 }),
            () => false,
            () => false,
        );

        expect(state).toEqual({
            bounds: { x: 30, y: 40, width: 1200, height: 800 },
            maximized: false,
        });
    });
});
