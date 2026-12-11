import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
    PREFERENCES_VERSION,
    readPreferences,
    resolvePreferencesPath,
    updatePreferences,
    writePreferences,
} from "../../src/main/preferences";
import { DEFAULT_APP_PREFERENCES } from "../../src/shared/ipc";

const temporaryDirectories: string[] = [];

function createTemporaryDirectory(): string {
    const directory = mkdtempSync(join(tmpdir(), "mindcode-preferences-"));
    temporaryDirectories.push(directory);
    return directory;
}

afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

describe("shell 偏好存储", () => {
    it("preferences.json 位于数据目录根部", () => {
        const home = join(tmpdir(), "mindcode-home");
        expect(resolvePreferencesPath(home)).toBe(join(home, "preferences.json"));
    });

    it("文件缺失时返回默认值", () => {
        const directory = createTemporaryDirectory();
        expect(readPreferences(join(directory, "preferences.json"))).toEqual(DEFAULT_APP_PREFERENCES);
    });

    it("写入后可完整读回，并保持 v2 结构", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");
        const saved = writePreferences(
            file,
            {
                theme: "dark",
                density: "compact",
                sidebarCollapsed: true,
                inspectorOpen: false,
                mapView: "table",
            },
            new Date("2026-02-03T04:05:06.000Z"),
        );

        expect(saved).toEqual({
            theme: "dark",
            density: "compact",
            sidebarCollapsed: true,
            inspectorOpen: false,
            mapView: "table",
        });
        expect(readPreferences(file)).toEqual(saved);

        const raw = JSON.parse(readFileSync(file, "utf8")) as {
            version: number;
            updatedAt: string;
            preferences: unknown;
        };
        expect(raw.version).toBe(PREFERENCES_VERSION);
        expect(raw.updatedAt).toBe("2026-02-03T04:05:06.000Z");
        expect(raw.preferences).toEqual(saved);
    });

    it("部分更新只覆盖传入字段", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");
        writePreferences(file, {
            theme: "light",
            density: "comfortable",
            sidebarCollapsed: false,
            inspectorOpen: true,
            mapView: "overview",
        });

        const updated = updatePreferences(file, { theme: "dark", inspectorOpen: false });
        expect(updated).toEqual({
            theme: "dark",
            density: "comfortable",
            sidebarCollapsed: false,
            inspectorOpen: false,
            mapView: "overview",
        });

        const withView = updatePreferences(file, { mapView: "entry" });
        expect(withView.mapView).toBe("entry");
        expect(readPreferences(file).mapView).toBe("entry");
    });

    it("读取 v1 文件时补 overview，写回升级为 v2", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");
        writeFileSync(
            file,
            JSON.stringify({
                version: 1,
                preferences: {
                    theme: "dark",
                    density: "compact",
                    sidebarCollapsed: true,
                    inspectorOpen: false,
                },
                updatedAt: "2026-01-01T00:00:00.000Z",
            }),
            "utf8",
        );

        expect(readPreferences(file)).toEqual({
            theme: "dark",
            density: "compact",
            sidebarCollapsed: true,
            inspectorOpen: false,
            mapView: "overview",
        });

        const updated = updatePreferences(file, { mapView: "function" });
        expect(updated.mapView).toBe("function");
        const raw = JSON.parse(readFileSync(file, "utf8")) as {
            version: number;
            preferences: { mapView: string };
        };
        expect(raw.version).toBe(2);
        expect(raw.preferences.mapView).toBe("function");
    });

    it("损坏、版本过新或字段非法时回落到默认值", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");

        writeFileSync(file, "{ not-json", "utf8");
        expect(readPreferences(file)).toEqual(DEFAULT_APP_PREFERENCES);

        writeFileSync(
            file,
            JSON.stringify({
                version: PREFERENCES_VERSION + 1,
                preferences: {
                    theme: "dark",
                    density: "compact",
                    sidebarCollapsed: true,
                    inspectorOpen: false,
                    mapView: "table",
                },
                updatedAt: "2026-01-01T00:00:00.000Z",
            }),
            "utf8",
        );
        expect(readPreferences(file)).toEqual(DEFAULT_APP_PREFERENCES);

        writeFileSync(
            file,
            JSON.stringify({
                version: PREFERENCES_VERSION,
                preferences: { ...DEFAULT_APP_PREFERENCES, theme: "neon" },
                updatedAt: "2026-01-01T00:00:00.000Z",
            }),
            "utf8",
        );
        expect(readPreferences(file)).toEqual(DEFAULT_APP_PREFERENCES);

        writeFileSync(
            file,
            JSON.stringify({
                version: PREFERENCES_VERSION,
                preferences: { ...DEFAULT_APP_PREFERENCES, mapView: "diagram" },
                updatedAt: "2026-01-01T00:00:00.000Z",
            }),
            "utf8",
        );
        expect(readPreferences(file)).toEqual(DEFAULT_APP_PREFERENCES);
    });

    it("写入时也会把非法字段收敛为默认值", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");
        const saved = writePreferences(file, {
            ...DEFAULT_APP_PREFERENCES,
            theme: "neon" as never,
        });
        expect(saved).toEqual(DEFAULT_APP_PREFERENCES);
    });

    it("写入缺少 mapView 的旧对象时补 overview", () => {
        const directory = createTemporaryDirectory();
        const file = join(directory, "preferences.json");
        const saved = writePreferences(file, {
            theme: "light",
            density: "compact",
            sidebarCollapsed: true,
            inspectorOpen: true,
        } as never);
        expect(saved.mapView).toBe("overview");
        expect(readPreferences(file).mapView).toBe("overview");
    });
});
