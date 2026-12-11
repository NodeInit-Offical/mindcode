import { FILE_TOOLS } from "./fs";
import { MAP_TOOLS } from "./map";
import { ToolRegistry } from "./registry";
import { SHELL_TOOLS } from "./shell";
import type { ToolDef } from "./types";

export { buildUnifiedDiff, type DiffOptions, type DiffResult } from "./diff";
export { DEFAULT_TOOL_TIMEOUT_MS, executeTool } from "./execute";
export { FILE_TOOLS, fsEditTool, fsGlobTool, fsGrepTool, fsListTool, fsReadTool, fsWriteTool } from "./fs";
export {
    MAP_TOOLS,
    mapExportTool,
    mapGenerateTool,
    mapPatchTool,
    mapReadTool,
    mapReviewTool,
    mapValidateTool,
} from "./map";
export { finalizeToolResult, serializeToolResult, TOOL_CONTENT_MAX, TOOL_SUMMARY_MAX } from "./result";
export { ToolRegistry, ToolRegistryError, type ToolValidationIssue } from "./registry";
export {
    SandboxError,
    type SandboxOptions,
    type SandboxPath,
    assertDirectory,
    assertFile,
    isInsideRoot,
    resolveSandboxPath,
    resolveWorkspaceDirectory,
    toPosix,
} from "./sandbox";
export { SHELL_TOOLS, shellRunTool } from "./shell";
export {
    type PermissionDecision,
    type PermissionDecisionResult,
    type PermissionSource,
    type ToolContext,
    type ToolDef,
    type ToolFileChange,
    type ToolGenerationOutlineRequest,
    type ToolPermissionRequest,
    type ToolResult,
    type ToolRisk,
    type ToolSchema,
    type ToolSpec,
    type ToolWorkspace,
    abortError,
    defineTool,
    throwIfAborted,
} from "./types";
export {
    HISTORY_LIMIT,
    HistoryError,
    type HistoryApply,
    type HistoryEntry,
    type HistoryEntryView,
    type HistoryMatch,
    type HistoryState,
    UndoManager,
} from "./undo";

/** v0.1 文件、Shell 与总图工具。 */
export const DEFAULT_TOOL_DEFS: readonly ToolDef[] = [...FILE_TOOLS, ...SHELL_TOOLS, ...MAP_TOOLS];

export function createDefaultToolRegistry(): ToolRegistry {
    return new ToolRegistry(DEFAULT_TOOL_DEFS);
}
