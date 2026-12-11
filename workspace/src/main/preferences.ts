import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { type AppPreferences, type AppPreferencesPatch, DEFAULT_APP_PREFERENCES } from "../shared/ipc";
import { atomicWriteFile } from "../util/atomic-write";

export const PREFERENCES_VERSION = 1;

const preferencesSchema = z.object({
    theme: z.enum(["system", "light", "dark"]),
    density: z.enum(["comfortable", "compact"]),
    sidebarCollapsed: z.boolean(),
    inspectorOpen: z.boolean(),
});

const preferencesFileSchema = z.object({
    version: z.literal(PREFERENCES_VERSION),
    preferences: preferencesSchema,
    updatedAt: z.string().min(1),
});

export function resolvePreferencesPath(homeDirectory: string): string {
    return join(homeDirectory, "preferences.json");
}

function normalizePreferences(input: unknown): AppPreferences {
    const parsed = preferencesSchema.safeParse(input);
    return parsed.success ? { ...parsed.data } : { ...DEFAULT_APP_PREFERENCES };
}

/**
 * 读取外壳偏好。文件缺失、损坏或版本过新时回落到默认值，不阻断启动。
 * 偏好与窗口几何分开存放，避免窗口频繁保存时互相覆盖。
 */
export function readPreferences(filePath: string): AppPreferences {
    try {
        const raw = readFileSync(filePath, "utf8");
        const parsed = preferencesFileSchema.safeParse(JSON.parse(raw));
        return parsed.success ? { ...parsed.data.preferences } : { ...DEFAULT_APP_PREFERENCES };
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
