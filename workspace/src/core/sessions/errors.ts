export type SessionErrorCode =
    | "E_SESSION_INVALID"
    | "E_SESSION_NOT_FOUND"
    | "E_SESSION_EXISTS"
    | "E_SESSION_READ_ONLY"
    | "E_SESSION_CORRUPT"
    | "E_SESSION_WRITE_FAILED";

export class SessionError extends Error {
    readonly code: SessionErrorCode;
    readonly path?: string;

    constructor(code: SessionErrorCode, message: string, path?: string) {
        super(message);
        this.name = "SessionError";
        this.code = code;
        if (path !== undefined) {
            this.path = path;
        }
    }
}
