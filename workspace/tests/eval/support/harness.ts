import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderEvent } from "../../../src/core/providers/types";
import type { PermissionDecisionResult, ToolFileChange } from "../../../src/core/tools";
import { createDefaultToolRegistry } from "../../../src/core/tools";
import { resolveWorkspaceLayout } from "../../../src/core/workspaces";
import type { MapDocument } from "../../../src/design";
import { ChatBridge, type ChatStream, type ChatStreamInput, type PermissionGateway } from "../../../src/main/chat";
import type { PermissionAuthorizeInput } from "../../../src/main/permissions";
import { SessionBridge } from "../../../src/main/sessions";
import { WorkspaceBridge } from "../../../src/main/workspace";
import type { ChatEvent, ChatReferenceInput, ChatSendResponse, SessionDetailView } from "../../../src/shared/ipc";

export const EVAL_MODEL = { providerId: "eval", modelId: "scripted-v1" } as const;
export const EVAL_CONTEXT_WINDOW = 128_000;

export type TerminalChatEvent = Extract<ChatEvent, { type: "done" | "stopped" | "error" }>;
export type DoneChatEvent = Extract<ChatEvent, { type: "done" }>;

export interface EvalGateway extends PermissionGateway {
    requests: PermissionAuthorizeInput[];
    setHandler(
        handler?: (input: PermissionAuthorizeInput) => PermissionDecisionResult | Promise<PermissionDecisionResult>,
    ): void;
}

export interface EvalFixtureOptions {
    kind: "plain" | "design";
    contextWindow?: number;
    /** 工作区创建后、会话创建前的文件准备。 */
    setup?: (root: string) => void;
}

export interface EvalSendOptions {
    sessionId: string;
    text: string;
    references?: ChatReferenceInput[];
}

export interface EvalFixture {
    home: string;
    root: string;
    kind: "plain" | "design";
    workspace: WorkspaceBridge;
    sessions: SessionBridge;
    chat: ChatBridge;
    gateway: EvalGateway;
    changes: ToolFileChange[];
    events: ChatEvent[];
    inputs: ChatStreamInput[];
    setScript(script: ChatStream): void;
    createSession(mode?: "build" | "plan"): SessionDetailView;
    send(options: EvalSendOptions): { response: ChatSendResponse; finished: Promise<TerminalChatEvent> };
    waitFor(predicate: (event: ChatEvent) => boolean, timeoutMs?: number): Promise<ChatEvent>;
    cleanup(): void;
}

function createClock(start = "2026-12-04T00:00:00.000Z"): () => Date {
    let timestamp = Date.parse(start);
    return () => {
        const value = new Date(timestamp);
        timestamp += 1_000;
        return value;
    };
}

export function createEvalFixture(options: EvalFixtureOptions): EvalFixture {
    const home = mkdtempSync(join(tmpdir(), "mindcode-eval-"));
    let sessionCounter = 0;
    let turnCounter = 0;
    const workspace = new WorkspaceBridge({ home, now: createClock() });
    const root = join(home, "projects", `eval-${options.kind}`);
    workspace.create({
        path: root,
        kind: options.kind,
        ...(options.kind === "design" ? { template: "blank" as const } : {}),
    });
    options.setup?.(root);

    const sessions = new SessionBridge({
        workspace,
        now: createClock("2026-12-04T01:00:00.000Z"),
        random: () => {
            sessionCounter += 1;
            return new Uint8Array(10).fill(sessionCounter);
        },
    });

    const events: ChatEvent[] = [];
    const listeners: Array<{
        predicate: (event: ChatEvent) => boolean;
        resolve: (event: ChatEvent) => void;
    }> = [];
    const emit = (event: ChatEvent): void => {
        events.push(event);
        for (const listener of [...listeners]) {
            if (listener.predicate(event)) {
                listeners.splice(listeners.indexOf(listener), 1);
                listener.resolve(event);
            }
        }
    };
    const waitFor = (predicate: (event: ChatEvent) => boolean, timeoutMs = 8_000): Promise<ChatEvent> => {
        const existing = events.find(predicate);
        if (existing) {
            return Promise.resolve(existing);
        }
        return new Promise((resolve, reject) => {
            const listener = { predicate, resolve };
            listeners.push(listener);
            setTimeout(() => {
                const index = listeners.indexOf(listener);
                if (index >= 0) {
                    listeners.splice(index, 1);
                    reject(new Error("等待评测对话事件超时"));
                }
            }, timeoutMs);
        });
    };

    const gatewayRequests: PermissionAuthorizeInput[] = [];
    let gatewayHandler:
        | ((input: PermissionAuthorizeInput) => PermissionDecisionResult | Promise<PermissionDecisionResult>)
        | undefined;
    const gateway: EvalGateway = {
        requests: gatewayRequests,
        setHandler(handler) {
            gatewayHandler = handler;
        },
        authorize(input) {
            gatewayRequests.push(input);
            if (gatewayHandler) {
                return Promise.resolve(gatewayHandler(input));
            }
            return Promise.resolve({ decision: "allow_once" as const, source: "user" as const });
        },
        respondPermission: () => false,
        cancelTurn: () => undefined,
    };

    const inputs: ChatStreamInput[] = [];
    let script: ChatStream | undefined;
    const stream: ChatStream = (input) => {
        inputs.push(input);
        if (!script) {
            throw new Error("评测脚本尚未设置");
        }
        return script(input);
    };

    const changes: ToolFileChange[] = [];
    const chat = new ChatBridge({
        sessions,
        stream,
        emit,
        pricing: () => ({ inputPerMTokens: 1, outputPerMTokens: 2 }),
        contextWindow: () => options.contextWindow ?? EVAL_CONTEXT_WINDOW,
        tools: createDefaultToolRegistry(),
        permissions: gateway,
        history: {
            record: (_workspacePath, change) => {
                changes.push(change);
            },
        },
    });

    const fixture: EvalFixture = {
        home,
        root,
        kind: options.kind,
        workspace,
        sessions,
        chat,
        gateway,
        changes,
        events,
        inputs,
        setScript(next) {
            script = next;
        },
        createSession(mode = "build") {
            return sessions.create({ workspacePath: root, model: EVAL_MODEL, mode });
        },
        send({ sessionId, text, references }) {
            turnCounter += 1;
            const turnId = `00000000-0000-4000-8000-${String(turnCounter).padStart(12, "0")}`;
            const response = chat.send({
                workspacePath: root,
                sessionId,
                text,
                model: EVAL_MODEL,
                turnId,
                ...(references ? { references } : {}),
            });
            const finished = waitFor((event) => isTerminal(event) && event.turnId === turnId).then(
                (event) => event as TerminalChatEvent,
            );
            return { response, finished };
        },
        waitFor,
        cleanup() {
            chat.dispose();
            workspace.dispose();
            rmSync(home, { recursive: true, force: true });
        },
    };
    return fixture;
}

export function isTerminal(event: ChatEvent): event is TerminalChatEvent {
    return event.type === "done" || event.type === "stopped" || event.type === "error";
}

export function doneEvent(event: TerminalChatEvent): DoneChatEvent {
    if (event.type !== "done") {
        throw new Error(`期望 done 事件，实际为 ${event.type}`);
    }
    return event;
}

export function toolCall(id: string, name: string, input: unknown): ProviderEvent {
    return { type: "tool-call", id, name, argumentsJson: JSON.stringify(input) };
}

export function textReply(text: string): ProviderEvent[] {
    return [
        { type: "text-delta", text },
        { type: "done", finishReason: "stop" },
    ];
}

export function textStream(text: string): ChatStream {
    return async function* () {
        for (const event of textReply(text)) {
            yield event;
        }
    };
}

export function systemMessage(input: ChatStreamInput | undefined): string {
    return input?.messages.find((message) => message.role === "system")?.content ?? "";
}

export function toolNames(input: ChatStreamInput | undefined): string[] {
    return input?.tools?.map((tool) => tool.name) ?? [];
}

export function toolMessage(input: ChatStreamInput | undefined, callId: string): string {
    return input?.messages.find((message) => message.role === "tool" && message.toolCallId === callId)?.content ?? "";
}

export function toolResult(input: ChatStreamInput | undefined, callId: string): Record<string, unknown> {
    const content = toolMessage(input, callId);
    if (!content) {
        return {};
    }
    try {
        const parsed: unknown = JSON.parse(content);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

export function readMapDocument(root: string): MapDocument {
    return JSON.parse(readFileSync(resolveWorkspaceLayout(root).mapFile, "utf8")) as MapDocument;
}

export function writeMapDocument(root: string, document: MapDocument): void {
    writeFileSync(resolveWorkspaceLayout(root).mapFile, `${JSON.stringify(document, null, 2)}\n`, "utf8");
}

export function seedFile(root: string, relativePath: string, content: string): void {
    writeFileSync(join(root, relativePath), content, "utf8");
}

export function quote(value: string, max = 120): string {
    const text = value.replace(/\s+/g, " ").trim();
    const characters = Array.from(text);
    return characters.length <= max ? text : `${characters.slice(0, max).join("")}…`;
}
