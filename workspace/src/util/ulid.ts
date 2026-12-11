import { randomBytes } from "node:crypto";

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function encodeBase32(bytes: Uint8Array): string {
    let result = "";
    let buffer = 0;
    let bits = 0;
    for (const byte of bytes) {
        buffer = (buffer << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            bits -= 5;
            result += CROCKFORD_ALPHABET[(buffer >>> bits) & 31];
        }
        buffer &= (1 << bits) - 1;
    }
    if (bits > 0) {
        result += CROCKFORD_ALPHABET[(buffer << (5 - bits)) & 31];
    }
    return result;
}

/**
 * 生成 `<prefix>_` + 26 位 Crockford Base32（48 位时间 + 80 位随机数）。
 * 时间在前保证按创建顺序大致有序；不引入额外依赖。
 */
export function createUlid(prefix: string, nowMs: number = Date.now(), random: Uint8Array = randomBytes(10)): string {
    const bytes = Buffer.alloc(16);
    let time = Math.floor(nowMs);
    for (let index = 5; index >= 0; index -= 1) {
        bytes[index] = time % 256;
        time = Math.floor(time / 256);
    }
    bytes.set(random.subarray(0, 10), 6);
    return `${prefix}_${encodeBase32(bytes)}`;
}
