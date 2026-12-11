import { safeStorage } from "electron";
import type { SecretCipher } from "../core/config/secrets";

function describeBackend(): string {
    if (process.platform === "win32") {
        return "dpapi";
    }
    if (process.platform === "darwin") {
        return "keychain";
    }
    try {
        return safeStorage.getSelectedStorageBackend();
    } catch {
        return "unknown";
    }
}

/**
 * Electron safeStorage 封装：Windows 走 DPAPI，macOS 走 Keychain，Linux 走 libsecret。
 * 是否可用由主进程在运行时判断；不可用时上层只能退回环境变量或会话内存。
 */
export const electronSecretCipher: SecretCipher = {
    isAvailable: () => {
        try {
            return safeStorage.isEncryptionAvailable();
        } catch {
            return false;
        }
    },
    encrypt: (plainText) => safeStorage.encryptString(plainText).toString("base64"),
    decrypt: (cipherText) => safeStorage.decryptString(Buffer.from(cipherText, "base64")),
    describe: describeBackend,
};
