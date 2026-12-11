/** 逐字符判断，避免在正则中直接写控制字符（Biome 规则）。 */
export function hasControlCharacters(value: string): boolean {
    for (const character of value) {
        const code = character.codePointAt(0) ?? 0;
        if (code < 0x20 || code === 0x7f) {
            return true;
        }
    }
    return false;
}

export function stripControlCharacters(value: string): string {
    let result = "";
    for (const character of value) {
        const code = character.codePointAt(0) ?? 0;
        if (code >= 0x20 && code !== 0x7f) {
            result += character;
        }
    }
    return result;
}
