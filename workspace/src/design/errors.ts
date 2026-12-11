import type { MapValidationIssue } from "./types";

export type MapErrorCode =
    | "E_MAP_NOT_FOUND"
    | "E_MAP_INVALID"
    | "E_MAP_VERSION"
    | "E_MAP_LOCKED"
    | "E_MAP_CONFLICT"
    | "E_MAP_OP"
    | "E_MAP_VALIDATION"
    | "E_MAP_SNAPSHOT"
    | "E_MAP_RESTORE"
    | "E_MAP_EXPORT"
    | "E_MAP_READ_ONLY"
    | "E_MAP_STORAGE";

/** 总图统一错误；IPC 层可直接映射为错误信封。 */
export class MapError extends Error {
    readonly code: MapErrorCode;
    readonly path?: string;
    readonly issues: MapValidationIssue[];

    constructor(code: MapErrorCode, message: string, options: { path?: string; issues?: MapValidationIssue[] } = {}) {
        super(message);
        this.name = "MapError";
        this.code = code;
        if (options.path !== undefined) {
            this.path = options.path;
        }
        this.issues = options.issues ?? [];
    }
}
