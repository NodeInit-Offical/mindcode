import { join } from "node:path";

export interface ConfigPaths {
    home: string;
    configFile: string;
    configBackupFile: string;
    secretsFile: string;
}

export function resolveConfigPaths(home: string): ConfigPaths {
    return {
        home,
        configFile: join(home, "config.json"),
        configBackupFile: join(home, "config.json.bak"),
        secretsFile: join(home, "secrets.json"),
    };
}
