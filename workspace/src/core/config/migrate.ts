import { isPlainObject } from "./layers";
import { CONFIG_VERSION, type ConfigWarning, configWarning } from "./schema";

export class ConfigMigrationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "ConfigMigrationError";
    }
}

export interface MigrationResult {
    value: Record<string, unknown>;
    fromVersion: number;
    migrated: boolean;
    future: boolean;
    warnings: ConfigWarning[];
}

function readVersion(raw: Record<string, unknown>): number {
    if (raw.version === undefined) {
        return 0;
    }
    if (typeof raw.version !== "number" || !Number.isInteger(raw.version) || raw.version < 0) {
        throw new ConfigMigrationError("version 必须是非负整数");
    }
    return raw.version;
}

function moveLegacyField(
    source: Record<string, unknown>,
    sourceKey: string,
    target: Record<string, unknown>,
    targetKey: string,
): void {
    if (!Object.hasOwn(source, sourceKey)) {
        return;
    }
    if (target[targetKey] === undefined) {
        target[targetKey] = source[sourceKey];
    }
    delete source[sourceKey];
}

function migrateV0ToV1(raw: Record<string, unknown>): Record<string, unknown> {
    const next = structuredClone(raw);

    const permissions = isPlainObject(next.permissions) ? next.permissions : {};
    next.permissions = permissions;
    moveLegacyField(next, "permissionMode", permissions, "mode");

    const ui = isPlainObject(next.ui) ? next.ui : {};
    next.ui = ui;
    moveLegacyField(next, "theme", ui, "theme");
    moveLegacyField(next, "density", ui, "density");
    moveLegacyField(next, "zoom", ui, "zoom");

    next.version = CONFIG_VERSION;
    return next;
}

/**
 * 配置版本迁移。当前只支持 v0（无 version 的早期配置）→ v1。
 * 遇到更新版本不降级、不改写，由调用方以只读方式处理。
 */
export function migrateConfig(raw: unknown): MigrationResult {
    if (!isPlainObject(raw)) {
        throw new ConfigMigrationError("配置根节点必须是 JSON 对象");
    }

    const fromVersion = readVersion(raw);
    const warnings: ConfigWarning[] = [];

    if (fromVersion > CONFIG_VERSION) {
        warnings.push(
            configWarning(
                "CONFIG_FUTURE_VERSION",
                `配置文件版本 ${fromVersion} 高于当前支持的 ${CONFIG_VERSION}，已按只读处理`,
                "version",
            ),
        );
        return {
            value: raw,
            fromVersion,
            migrated: false,
            future: true,
            warnings,
        };
    }

    if (fromVersion === CONFIG_VERSION) {
        return {
            value: raw,
            fromVersion,
            migrated: false,
            future: false,
            warnings,
        };
    }

    if (fromVersion !== 0) {
        throw new ConfigMigrationError(`不支持的配置版本 ${fromVersion}`);
    }

    const value = migrateV0ToV1(raw);
    warnings.push(
        configWarning(
            "CONFIG_MIGRATED",
            `配置已从 v0 迁移到 v${CONFIG_VERSION}，原文件备份为 config.json.bak`,
            "version",
        ),
    );

    return {
        value,
        fromVersion,
        migrated: true,
        future: false,
        warnings,
    };
}
