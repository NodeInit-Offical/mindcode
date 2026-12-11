import type { DiagnosticsReportInput } from "./report";
import { buildDiagnosticsReport, serializeDiagnosticsReport } from "./report";
import { createZipArchive } from "./zip";

export * from "./report";
export * from "./zip";

/** 诊断包：单个 `diagnostics.json`，序列化后再做一次通用脱敏。 */
export function createDiagnosticsArchive(input: DiagnosticsReportInput): Buffer {
    const report = buildDiagnosticsReport(input);
    const json = serializeDiagnosticsReport(report);
    return createZipArchive([{ name: "diagnostics.json", data: json }], input.generatedAt);
}
