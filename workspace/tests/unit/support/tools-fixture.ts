import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
    PermissionDecisionResult,
    ToolContext,
    ToolFileChange,
    ToolPermissionRequest,
} from "../../../src/core/tools";

export interface ToolsFixture {
    home: string;
    root: string;
    artifactsDir: string;
    permissionRequests: ToolPermissionRequest[];
    changes: ToolFileChange[];
    context: ToolContext;
    cleanup(): void;
}

export interface ToolsFixtureOptions {
    allowPaths?: readonly string[];
    permission?: (request: ToolPermissionRequest) => PermissionDecisionResult | Promise<PermissionDecisionResult>;
    redact?: (text: string) => string;
}

/** 工具单测的统一夹具：临时工作区、权限记录、撤销记录与固定时间。 */
export function createToolsFixture(options: ToolsFixtureOptions = {}): ToolsFixture {
    const home = mkdtempSync(join(tmpdir(), "mindcode-tools-"));
    const root = join(home, "workspace");
    mkdirSync(root, { recursive: true });
    const artifactsDir = join(root, "artifacts");
    const permissionRequests: ToolPermissionRequest[] = [];
    const changes: ToolFileChange[] = [];
    const context: ToolContext = {
        workspace: { path: root, kind: "plain" },
        ...(options.allowPaths ? { allowPaths: options.allowPaths } : {}),
        artifactsDir,
        signal: new AbortController().signal,
        requestPermission: async (request) => {
            permissionRequests.push(request);
            if (options.permission) {
                return options.permission(request);
            }
            return { decision: "allow_once", source: "user" };
        },
        recordChange: (change) => {
            changes.push(change);
        },
        redact: options.redact ?? ((text) => text),
        now: () => new Date("2026-12-03T00:00:00.000Z"),
    };
    return {
        home,
        root,
        artifactsDir,
        permissionRequests,
        changes,
        context,
        cleanup: () => rmSync(home, { recursive: true, force: true }),
    };
}
