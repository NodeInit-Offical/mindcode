import { join } from "node:path";
import { SessionError } from "./errors";
import { sessionIdSchema } from "./schema";

export interface SessionPaths {
    sessionsDir: string;
    indexFile: string;
    indexBackupFile: string;
    trashDir: string;
}

export function resolveSessionPaths(sessionsDir: string): SessionPaths {
    return {
        sessionsDir,
        indexFile: join(sessionsDir, "index.json"),
        indexBackupFile: join(sessionsDir, "index.json.bak"),
        trashDir: join(sessionsDir, ".trash"),
    };
}

/** 先校验 id 再拼路径，避免 `../` 之类的会话 id 越出 sessions/。 */
export function assertSessionId(id: string): string {
    const parsed = sessionIdSchema.safeParse(id);
    if (!parsed.success) {
        throw new SessionError("E_SESSION_INVALID", `非法会话 id：${id}`);
    }
    return parsed.data;
}

export function sessionMetaFile(paths: SessionPaths, id: string): string {
    return join(paths.sessionsDir, `${assertSessionId(id)}.meta.json`);
}

export function sessionLogFile(paths: SessionPaths, id: string): string {
    return join(paths.sessionsDir, `${assertSessionId(id)}.jsonl`);
}

export function sessionTrashDir(paths: SessionPaths, id: string, timestamp: string): string {
    return join(paths.trashDir, `${timestamp}-${assertSessionId(id)}`);
}
