import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type AppPreferences, type AppPreferencesPatch, DEFAULT_APP_PREFERENCES } from "../shared/ipc";
import { atomicWriteFile } from "../util/atomic-write";

export const PREFERENCES_VERSION = 2;

const mapViewPreferenceSchema = z.enum(["overview", "function", "entry", "table"]);

const preferencesV1Schema = z.object({
    theme: z.enum(["system", "light", "dark"]),
    density: z.enum(["comfortable", "compact"]),
    sidebarCollapsed: z.boolean(),
    inspectorOpen: z.boolean(),
});

const preferencesV2Schema = preferencesV1Schema.extend({
    mapView: mapViewPreferenceSchema,
});

const preferencesFileSchema = z.object({
    version: z.number().int().positive(),
    preferences: z.unknown(),
    updatedAt: z.string().min(1),
});

export function resolvePreferencesPath(homeDirectory: string): string {
    return join(homeDirectory, "preferences.json");
}

/**
 * 写入前收敛字段。缺少 mapView 的旧对象按 v1 补默认视图；
 * 显式提供非法字段时整体回落到默认值。
 */
function normalizePreferences(input: unknown): AppPreferences {
    const parsed = preferencesV2Schema.safeParse(input);
    if (parsed.success) {
        return { ...parsed.data };
    }
    if (input !== null && typeof input === "object" && "mapView" in input) {
        return { ...DEFAULT_APP_PREFERENCES };
    }
    const legacy = preferencesV1Schema.safeParse(input);
    return legacy.success ? { ...legacy.data, mapView: "overview" } : { ...DEFAULT_APP_PREFERENCES };
}

/**
 * 读取外壳偏好。文件缺失、损坏或版本过新时回落到默认值，不阻断启动。
 * v1 文件缺少 mapView，读取时补 overview，下次写回升级为 v2。
 * 偏好与窗口几何分开存放，避免窗口频繁保存时互相覆盖。
 */
export function readPreferences(filePath: string): AppPreferences {
    try {
        const raw = JSON.parse(readFileSync(filePath, "utf8"));
        const file = preferencesFileSchema.safeParse(raw);
        if (!file.success) {
            return { ...DEFAULT_APP_PREFERENCES };
        }
        if (file.data.version === 1) {
            const legacy = preferencesV1Schema.safeParse(file.data.preferences);
            return legacy.success ? { ...legacy.data, mapView: "overview" } : { ...DEFAULT_APP_PREFERENCES };
        }
        if (file.data.version === PREFERENCES_VERSION) {
            const current = preferencesV2Schema.safeParse(file.data.preferences);
            return current.success ? { ...current.data } : { ...DEFAULT_APP_PREFERENCES };
        }
        return { ...DEFAULT_APP_PREFERENCES };
    } catch {
        return { ...DEFAULT_APP_PREFERENCES };
    }
}

export function writePreferences(
    filePath: string,
    preferences: AppPreferences,
    now: Date = new Date(),
): AppPreferences {
    const normalized = normalizePreferences(preferences);
    const payload = {
        version: PREFERENCES_VERSION,
        preferences: normalized,
        updatedAt: now.toISOString(),
    };
    atomicWriteFile(filePath, `${JSON.stringify(payload, null, 2)}\n`);
    return { ...normalized };
}

/** 合并部分偏好；未提供字段保持当前值。 */
export function updatePreferences(
    filePath: string,
    patch: AppPreferencesPatch,
    now: Date = new Date(),
): AppPreferences {
    const current = readPreferences(filePath);
    return writePreferences(filePath, { ...current, ...patch }, now);
}
