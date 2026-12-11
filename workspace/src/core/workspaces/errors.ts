export type WorkspaceErrorCode =
    | "E_WS_INVALID"
    | "E_WS_DUPLICATE_PATH"
    | "E_WS_NOT_FOUND"
    | "E_WS_READ_ONLY"
    | "E_WS_LOCKED"
    | "E_WS_PATH_EXISTS"
    | "E_WS_TRASH_MISSING"
    | "E_WS_TRASH_FAILED"
    | "E_WS_DIR_NOT_EMPTY"
    | "E_WS_ALREADY_INITIALIZED"
    | "E_WS_CONFIRM_REQUIRED"
    | "E_WS_TRUST_REQUIRED"
    | "E_WS_MAP_INVALID"
    | "E_WS_DESIGN_CONFLICT"
    | "E_WS_BACKUP_FAILED";

/** 工作区注册表统一错误；IPC 层可直接把 code 映射为错误信封。 */
export class WorkspaceError extends Error {
    readonly code: WorkspaceErrorCode;
    readonly path?: string;

    constructor(code: WorkspaceErrorCode, message: string, path?: string) {
        super(message);
        this.name = "WorkspaceError";
        this.code = code;
        if (path !== undefined) {
            this.path = path;
        }
    }
}
