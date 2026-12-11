import { randomUUID } from "node:crypto";
import type { PermissionDecisionResult, ToolPermissionRequest } from "../../core/tools";
import type {
    ChatEvent,
    PermissionDecisionView,
    PermissionModeView,
    PermissionSourceView,
    ToolPermissionView,
} from "../../shared/ipc";

export const PERMISSION_TIMEOUT_MS = 5 * 60 * 1000;

export interface PermissionPolicy {
    mode: PermissionModeView;
    allowPaths: string[];
    allow: string[];
    deny: string[];
}

export interface PermissionAuthorizeInput {
    request: ToolPermissionRequest;
    turnId: string;
    sessionId: string;
    toolCallId: string;
    sessionMode: "build" | "plan";
    signal?: AbortSignal;
}

export interface PermissionBrokerOptions {
    policy: () => PermissionPolicy;
    emit: (event: ChatEvent) => void;
    now?: () => number;
    timeoutMs?: number;
    createId?: () => string;
}

interface PendingPermission {
    id: string;
    dedupeKey: string;
    sessionId: string;
    turnId: string;
    scopeKey: string;
    request: ToolPermissionRequest;
    resolve: (result: PermissionDecisionResult) => void;
    timer?: ReturnType<typeof setTimeout>;
    signal?: AbortSignal;
    onAbort?: () => void;
}

function matchesRule(rule: string, request: ToolPermissionRequest, scopeKey: string): boolean {
    const normalized = rule.trim().toLowerCase();
    if (!normalized) {
        return false;
    }
    if (normalized === request.tool.toLowerCase()) {
        return true;
    }
    if (request.command && normalized === request.command.trim().toLowerCase()) {
        return true;
    }
    return scopeKey.toLowerCase().includes(normalized);
}

/**
 * 权限代理（03 §15.3 / FR-AG-11）：
 * - ask：只读自动，写入/危险工具每次确认；
 * - auto：工作区内写入自动，危险工具仍确认；
 * - yolo：配置页已输入确认短语，全部自动；
 * - plan 模式在权限引擎之前拦截写入/危险工具；
 * - 同一 scopeKey 的并发请求合并，5 分钟无响应自动拒绝。
 */
export class PermissionBroker {
    private readonly policy: () => PermissionPolicy;
    private readonly emit: (event: ChatEvent) => void;
    private readonly now: () => number;
    private readonly timeoutMs: number;
    private readonly createId: () => string;
    private readonly pending = new Map<string, PendingPermission>();
    private readonly dedupe = new Map<string, PendingPermission>();
    private readonly sessionGrants = new Set<string>();

    constructor(options: PermissionBrokerOptions) {
        this.policy = options.policy;
        this.emit = options.emit;
        this.now = options.now ?? (() => Date.now());
        this.timeoutMs = options.timeoutMs ?? PERMISSION_TIMEOUT_MS;
        this.createId = options.createId ?? (() => `perm_${randomUUID()}`);
    }

    authorize(input: PermissionAuthorizeInput): Promise<PermissionDecisionResult> {
        if (input.sessionMode === "plan" && input.request.risk !== "read") {
            return Promise.resolve({
                decision: "deny",
                source: "plan",
                reason: "plan 模式只读，切换到 build 后才能修改文件或执行命令",
            });
        }

        const policy = this.policy();
        const scopeKey = input.request.scopeKey;
        const deniedByRule = policy.deny.find((rule) => matchesRule(rule, input.request, scopeKey));
        if (deniedByRule) {
            return Promise.resolve({
                decision: "deny",
                source: "rule",
                reason: `命中拒绝规则：${deniedByRule}`,
            });
        }

        const grantKey = this.grantKey(input.sessionId, scopeKey);
        if (this.sessionGrants.has(grantKey)) {
            return Promise.resolve({ decision: "allow_once", source: "session" });
        }

        if (input.request.risk === "read") {
            return Promise.resolve({ decision: "allow_once", source: "auto" });
        }

        if (input.request.risk === "write" && policy.mode === "auto" && input.request.danger !== true) {
            return Promise.resolve({ decision: "allow_once", source: "auto" });
        }

        if (policy.mode === "yolo") {
            return Promise.resolve({ decision: "allow_once", source: "auto" });
        }

        const allowedByRule = policy.allow.find((rule) => matchesRule(rule, input.request, scopeKey));
        if (allowedByRule && input.request.risk !== "danger") {
            return Promise.resolve({ decision: "allow_once", source: "rule" });
        }

        return this.prompt(input);
    }

    respondPermission(
        requestId: string,
        decision: PermissionDecisionView,
        reason?: string,
        selectedOpIndexes?: number[],
    ): boolean {
        const pending = this.pending.get(requestId);
        if (!pending) {
            return false;
        }
        if (decision === "allow_session") {
            this.sessionGrants.add(this.grantKey(pending.sessionId, pending.scopeKey));
        }
        this.settle(pending, {
            decision,
            source: "user",
            ...(reason ? { reason } : {}),
            ...(selectedOpIndexes ? { selectedOpIndexes: [...selectedOpIndexes] } : {}),
        });
        return true;
    }

    /** 用户停止/工作区关闭时，把该轮未决请求统一标记为取消。 */
    cancelTurn(turnId: string): void {
        for (const pending of [...this.pending.values()]) {
            if (pending.turnId === turnId) {
                this.settle(pending, {
                    decision: "deny",
                    source: "abort",
                    reason: "本轮已停止，权限请求自动拒绝",
                });
            }
        }
    }

    cancelSession(sessionId: string): void {
        for (const pending of [...this.pending.values()]) {
            if (pending.sessionId === sessionId) {
                this.settle(pending, {
                    decision: "deny",
                    source: "abort",
                    reason: "会话已结束，权限请求自动拒绝",
                });
            }
        }
    }

    dispose(): void {
        for (const pending of [...this.pending.values()]) {
            this.settle(pending, {
                decision: "deny",
                source: "abort",
                reason: "应用正在退出，权限请求自动拒绝",
            });
        }
        this.sessionGrants.clear();
    }

    pendingCount(): number {
        return this.pending.size;
    }

    private prompt(input: PermissionAuthorizeInput): Promise<PermissionDecisionResult> {
        const dedupeKey = `${input.sessionId}|${input.request.scopeKey}`;
        const existing = this.dedupe.get(dedupeKey);
        if (existing) {
            return new Promise((resolve) => {
                const original = existing.resolve;
                existing.resolve = (result) => {
                    original(result);
                    resolve(result);
                };
            });
        }

        return new Promise((resolve) => {
            const id = this.createId();
            const request: ToolPermissionRequest = input.request;
            const view: ToolPermissionView = {
                id,
                turnId: input.turnId,
                sessionId: input.sessionId,
                toolCallId: input.toolCallId,
                tool: request.tool,
                risk: request.risk,
                summary: request.summary,
                scopeKey: request.scopeKey,
                ...(request.diff !== undefined ? { diff: request.diff } : {}),
                ...(request.command !== undefined ? { command: request.command } : {}),
                ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
                ...(request.danger ? { danger: true } : {}),
                ...(request.patchReview ? { patchReview: request.patchReview } : {}),
                expiresAt: new Date(this.now() + this.timeoutMs).toISOString(),
            };
            const pending: PendingPermission = {
                id,
                dedupeKey,
                sessionId: input.sessionId,
                turnId: input.turnId,
                scopeKey: request.scopeKey,
                request,
                resolve,
                ...(input.signal ? { signal: input.signal } : {}),
            };

            this.pending.set(id, pending);
            this.dedupe.set(dedupeKey, pending);

            if (input.signal) {
                const onAbort = (): void => {
                    this.settle(pending, {
                        decision: "deny",
                        source: "abort",
                        reason: "操作已取消，权限请求自动拒绝",
                    });
                };
                pending.onAbort = onAbort;
                if (input.signal.aborted) {
                    onAbort();
                    return;
                }
                input.signal.addEventListener("abort", onAbort, { once: true });
            }

            pending.timer = setTimeout(() => {
                this.settle(pending, {
                    decision: "deny",
                    source: "timeout",
                    reason: "权限请求 5 分钟无响应，已自动拒绝",
                });
            }, this.timeoutMs);

            this.emit({
                type: "permission-request",
                turnId: input.turnId,
                sessionId: input.sessionId,
                request: view,
            });
        });
    }

    private settle(pending: PendingPermission, result: PermissionDecisionResult): void {
        if (!this.pending.delete(pending.id)) {
            return;
        }
        if (pending.timer) {
            clearTimeout(pending.timer);
        }
        this.dedupe.delete(pending.dedupeKey);
        if (pending.signal && pending.onAbort) {
            pending.signal.removeEventListener("abort", pending.onAbort);
        }
        this.emitResolved(pending, result.decision, result.source, result.reason);
        pending.resolve(result);
    }

    private emitResolved(
        pending: PendingPermission,
        decision: PermissionDecisionView,
        source: PermissionSourceView,
        reason?: string,
    ): void {
        this.emit({
            type: "permission-resolved",
            turnId: pending.turnId,
            sessionId: pending.sessionId,
            requestId: pending.id,
            decision,
            source,
            ...(reason ? { reason } : {}),
        });
    }

    private grantKey(sessionId: string, scopeKey: string): string {
        return `${sessionId}|${scopeKey}`;
    }
}
