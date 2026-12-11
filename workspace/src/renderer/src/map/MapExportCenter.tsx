import {
    AlertTriangle,
    CheckCircle2,
    Database,
    Download,
    FileJson,
    FileText,
    FolderOpen,
    Image as ImageIcon,
    Info,
    LoaderCircle,
    Network,
    Upload,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { MAP_EXPORT_LABELS, MAP_EXPORT_SCOPES, exportMapDocument, mapExportFileName } from "../../../design/export";
import type { MapDocument, MapExportFormat, MapExportScope, MapNode, MapValidationIssue } from "../../../design/types";
import { type MapExportRequest, type MapExportView, unwrapIpcResult } from "../../../shared/ipc";
import { Modal } from "../shell/Modal";
import { toShellError } from "../shell/errors";
import type { ResolvedTheme } from "../shell/theme";
import { pngBase64FromDataUrl, renderMapPng } from "./map-export-png";
import { mapUiActions, useMapUi } from "./map-ui-store";

export interface MapExportCenterProps {
    workspacePath: string;
}

interface ExportTableOption {
    id: string;
    label: string;
}

interface PngPreviewState {
    dataUrl: string;
    width: number;
    height: number;
    bytes: number;
    scale: number;
}

const PREVIEW_LIMIT = 60_000;

const FORMAT_HINTS: Record<MapExportFormat, string> = {
    json: "全量备份，可无损回导",
    markdown: "评审大纲与校验警告",
    mermaid: "关系图，可粘贴到文档",
    ddl: "MySQL 建表语句",
    png: "2x 分辨率评审图",
};

const SCOPE_LABELS: Record<MapExportScope, string> = {
    all: "全量",
    function: "功能",
    entry: "入口",
    table: "库表",
};

function formatBytes(bytes: number): string {
    if (bytes < 1024) {
        return `${bytes} B`;
    }
    if (bytes < 1024 * 1024) {
        return `${(bytes / 1024).toFixed(1)} KB`;
    }
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function textBytes(text: string): number {
    return new TextEncoder().encode(text).length;
}

function tableContext(document: MapDocument, node: MapNode): { database?: MapNode } {
    const database = node.parentId ? document.nodes[node.parentId] : undefined;
    return { database };
}

function listTables(document: MapDocument): ExportTableOption[] {
    const tables: ExportTableOption[] = [];
    for (const node of Object.values(document.nodes)) {
        if (node.type !== "table") {
            continue;
        }
        const { database } = tableContext(document, node);
        const physicalName = typeof node.props.physicalName === "string" ? node.props.physicalName.trim() : "";
        const prefix = database?.name ?? "";
        const label = `${prefix ? `${prefix} / ` : ""}${node.name}${physicalName ? `（${physicalName}）` : ""}`;
        tables.push({ id: node.id, label });
    }
    return tables.sort((left, right) => left.label.localeCompare(right.label, "zh-Hans-CN"));
}

function currentTheme(): ResolvedTheme {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

function joinPath(directory: string, fileName: string): string {
    const separator = directory.includes("\\") ? "\\" : "/";
    return `${directory.replace(/[\\/]+$/, "")}${separator}${fileName}`;
}

function issueList(issues: readonly MapValidationIssue[]): MapValidationIssue[] {
    return issues.slice(0, 3);
}

function tableNodeLabel(document: MapDocument, node: MapNode): string {
    const { database } = tableContext(document, node);
    const prefix = database?.name ?? "";
    return prefix ? `${prefix} / ${node.name}` : node.name;
}

export function MapExportCenter({ workspacePath }: MapExportCenterProps) {
    const ui = useMapUi();
    const mapDocument = ui.document;
    const errors = ui.validation?.errors ?? [];
    const warnings = ui.validation?.warnings ?? [];
    const [format, setFormat] = useState<MapExportFormat>("markdown");
    const [scope, setScope] = useState<MapExportScope>(() => (ui.view === "overview" ? "all" : ui.view));
    const [tableId, setTableId] = useState("");
    const [outPath, setOutPath] = useState("");
    const [now, setNow] = useState(() => new Date().toISOString());
    const [pngPreview, setPngPreview] = useState<PngPreviewState | null>(null);
    const [pngBusy, setPngBusy] = useState(false);
    const [pngError, setPngError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const [exportError, setExportError] = useState<string | null>(null);
    const [exportRetry, setExportRetry] = useState<"choose" | "submit" | "reveal" | null>(null);
    const [result, setResult] = useState<MapExportView | null>(null);
    const [importPath, setImportPath] = useState<string | null>(null);
    const [importing, setImporting] = useState(false);
    const [importError, setImportError] = useState<string | null>(null);
    const [importRetry, setImportRetry] = useState<"choose" | "confirm" | null>(null);
    const [copied, setCopied] = useState(false);

    const tables = useMemo(() => (mapDocument ? listTables(mapDocument) : []), [mapDocument]);
    const effectiveTableId = format === "ddl" && scope === "table" ? tableId || undefined : undefined;
    const selectedTable = mapDocument && effectiveTableId ? mapDocument.nodes[effectiveTableId] : undefined;
    const availableScopes = useMemo(() => {
        if (format === "json") {
            return [] as MapExportScope[];
        }
        if (format === "ddl") {
            return ["all", "table"] as MapExportScope[];
        }
        return [...MAP_EXPORT_SCOPES];
    }, [format]);

    const textExport = useMemo(() => {
        if (!mapDocument || format === "png") {
            return null;
        }
        return exportMapDocument(mapDocument, format, {
            generatedAt: now,
            scope: format === "json" ? "all" : scope,
            ...(effectiveTableId ? { tableIds: [effectiveTableId] } : {}),
        });
    }, [mapDocument, format, scope, effectiveTableId, now]);

    const fileName = useMemo(() => {
        if (!mapDocument) {
            return "map.json";
        }
        return mapExportFileName(mapDocument, format, {
            ...(format === "json" ? { scope: "all" as const } : { scope }),
            ...(effectiveTableId ? { tableId: effectiveTableId } : {}),
        });
    }, [mapDocument, format, scope, effectiveTableId]);

    const previewText = textExport?.content ?? "";
    const previewBytes = useMemo(() => textBytes(previewText), [previewText]);
    const previewTruncated = previewText.length > PREVIEW_LIMIT;
    const shownPreview = previewTruncated
        ? `${previewText.slice(0, PREVIEW_LIMIT)}\n\n…（预览已截断，实际导出完整内容）`
        : previewText;
    const reviewBlocked = format !== "json" && errors.length > 0;
    const pngReady = format !== "png" || Boolean(pngPreview);

    // 每次切到 PNG / 改范围时重新栅格化；错误校验时不生成，避免无意义的重布局。
    useEffect(() => {
        if (format !== "png" || !mapDocument || errors.length > 0) {
            setPngPreview(null);
            setPngBusy(false);
            setPngError(null);
            return;
        }
        let cancelled = false;
        setPngPreview(null);
        setPngBusy(true);
        setPngError(null);
        const timer = window.setTimeout(() => {
            void renderMapPng(mapDocument, {
                scope,
                theme: currentTheme(),
            })
                .then((preview) => {
                    if (!cancelled) {
                        setPngPreview(preview);
                    }
                })
                .catch((caught: unknown) => {
                    if (!cancelled) {
                        setPngError(toShellError(caught).message);
                    }
                })
                .finally(() => {
                    if (!cancelled) {
                        setPngBusy(false);
                    }
                });
        }, 120);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [format, mapDocument, scope, errors.length]);

    const resetResult = useCallback(() => {
        setResult(null);
        setExportError(null);
        setExportRetry(null);
        setNow(new Date().toISOString());
    }, []);

    const changeFormat = (next: MapExportFormat): void => {
        setFormat(next);
        setResult(null);
        setExportError(null);
        setExportRetry(null);
        setTableId("");
        if (next === "json") {
            setScope("all");
        } else if (next === "ddl" && scope !== "all" && scope !== "table") {
            setScope("table");
        }
    };

    const copyPreview = (): void => {
        if (!previewText) {
            return;
        }
        void navigator.clipboard
            ?.writeText(previewText)
            .then(() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1200);
            })
            .catch(() => undefined);
    };

    const chooseDirectory = async (): Promise<void> => {
        try {
            const directory = unwrapIpcResult(await window.mindcode.chooseDirectory({ title: "选择导出目录" }));
            if (directory) {
                setOutPath(joinPath(directory, fileName));
            }
        } catch (caught) {
            setExportError(toShellError(caught).message);
            setExportRetry("choose");
        }
    };

    const submit = async (): Promise<void> => {
        if (!mapDocument || busy || reviewBlocked || (format === "png" && !pngPreview)) {
            return;
        }
        setBusy(true);
        setExportError(null);
        setExportRetry(null);
        try {
            const api = window.mindcode?.map;
            if (!api) {
                throw new Error("preload 未提供总图接口");
            }
            const request: MapExportRequest = {
                workspacePath,
                format,
                ...(outPath.trim() ? { outPath: outPath.trim() } : {}),
                ...(format === "json" ? {} : { scope }),
                ...(effectiveTableId ? { tableId: effectiveTableId } : {}),
                ...(format === "png" && pngPreview ? { pngBase64: pngBase64FromDataUrl(pngPreview.dataUrl) } : {}),
            };
            const view = unwrapIpcResult(await api.export(request));
            setResult(view);
            mapUiActions.clearNotice();
            // 验收要求导出成功后打开目录；失败不覆盖成功结果，用户仍可点按钮重试。
            void Promise.resolve(window.mindcode.app.showItem({ path: view.path })).catch(() => undefined);
        } catch (caught) {
            const error = toShellError(caught);
            setExportError(`${error.code}: ${error.message}`);
            setExportRetry("submit");
        } finally {
            setBusy(false);
        }
    };

    const reveal = async (): Promise<void> => {
        if (!result) {
            return;
        }
        try {
            unwrapIpcResult(await window.mindcode.app.showItem({ path: result.path }));
        } catch (caught) {
            setExportError(toShellError(caught).message);
            setExportRetry("reveal");
        }
    };

    const chooseImport = async (): Promise<void> => {
        setImportError(null);
        setImportRetry(null);
        try {
            const filePath = unwrapIpcResult(
                await window.mindcode.chooseFile({
                    title: "导入总图 JSON",
                    filters: [{ name: "总图 JSON", extensions: ["json"] }],
                }),
            );
            if (filePath) {
                setImportPath(filePath);
            }
        } catch (caught) {
            setImportError(toShellError(caught).message);
            setImportRetry("choose");
        }
    };

    const confirmImport = async (): Promise<void> => {
        if (!importPath || importing) {
            return;
        }
        setImporting(true);
        setImportError(null);
        setImportRetry(null);
        try {
            await mapUiActions.importJson(workspacePath, importPath);
            setImportPath(null);
        } catch (caught) {
            const error = toShellError(caught);
            setImportError(`${error.code}: ${error.message}`);
            setImportRetry("confirm");
        } finally {
            setImporting(false);
        }
    };

    const close = (): void => {
        mapUiActions.closeExportCenter();
    };

    const footer = result ? (
        <>
            <span className="mc-map-export__footer-note">
                {result.relativePath} · {formatBytes(result.bytes)}
            </span>
            <div className="mc-map-export__footer-actions">
                <button type="button" className="mc-button mc-button--ghost" onClick={resetResult}>
                    再次导出
                </button>
                <button
                    type="button"
                    className="mc-button mc-button--primary"
                    onClick={() => void reveal()}
                    data-testid="map-export-reveal"
                >
                    <FolderOpen size={14} aria-hidden="true" />
                    打开所在文件夹
                </button>
                <button type="button" className="mc-button mc-button--ghost" onClick={close}>
                    完成
                </button>
            </div>
        </>
    ) : (
        <>
            <span className="mc-map-export__footer-note">
                {outPath.trim() ? outPath.trim() : `design/exports/${fileName}`}
            </span>
            <div className="mc-map-export__footer-actions">
                <button type="button" className="mc-button mc-button--ghost" onClick={close} disabled={busy}>
                    取消
                </button>
                <button
                    type="button"
                    className="mc-button mc-button--primary"
                    onClick={() => void submit()}
                    disabled={busy || !pngReady || reviewBlocked || ui.readOnly}
                    data-testid="map-export-submit"
                >
                    {busy ? (
                        <>
                            <LoaderCircle size={14} className="mc-map-export__spin" aria-hidden="true" />
                            正在导出…
                        </>
                    ) : format === "png" && pngBusy ? (
                        "正在生成 PNG…"
                    ) : (
                        <>
                            <Download size={14} aria-hidden="true" />
                            导出
                        </>
                    )}
                </button>
            </div>
        </>
    );

    return (
        <Modal
            title="导出中心"
            subtitle="选择格式、范围与路径，预览确认后写入当前工作区"
            icon={<Download size={17} aria-hidden="true" />}
            onClose={close}
            footer={footer}
            width="xl"
            testId="map-export-center"
        >
            <div className="mc-map-export">
                <div className="mc-map-export__grid">
                    <div className="mc-map-export__settings">
                        <section className="mc-map-export__section" aria-label="导出格式">
                            <h3>格式</h3>
                            <div className="mc-map-export__formats">
                                {(Object.keys(MAP_EXPORT_LABELS) as MapExportFormat[]).map((item) => (
                                    <button
                                        key={item}
                                        type="button"
                                        className={`mc-map-export__format${format === item ? " is-active" : ""}`}
                                        aria-pressed={format === item}
                                        onClick={() => changeFormat(item)}
                                        data-testid={`map-export-format-${item}`}
                                    >
                                        {item === "json" ? (
                                            <FileJson size={14} aria-hidden="true" />
                                        ) : item === "mermaid" ? (
                                            <Network size={14} aria-hidden="true" />
                                        ) : item === "png" ? (
                                            <ImageIcon size={14} aria-hidden="true" />
                                        ) : item === "ddl" ? (
                                            <Database size={14} aria-hidden="true" />
                                        ) : (
                                            <FileText size={14} aria-hidden="true" />
                                        )}
                                        <span>{MAP_EXPORT_LABELS[item]}</span>
                                        <small>{FORMAT_HINTS[item]}</small>
                                    </button>
                                ))}
                            </div>
                        </section>

                        {availableScopes.length > 0 ? (
                            <section className="mc-map-export__section" aria-label="导出范围">
                                <h3>范围</h3>
                                <fieldset className="mc-map-export__scopes" aria-label="导出范围">
                                    {availableScopes.map((item) => (
                                        <button
                                            key={item}
                                            type="button"
                                            className={`mc-map-export__scope${scope === item ? " is-active" : ""}`}
                                            aria-pressed={scope === item}
                                            onClick={() => {
                                                setScope(item);
                                                setResult(null);
                                            }}
                                            data-testid={`map-export-scope-${item}`}
                                        >
                                            {SCOPE_LABELS[item]}
                                        </button>
                                    ))}
                                </fieldset>
                                <p className="mc-map-export__hint">
                                    {format === "png"
                                        ? "PNG 按所选范围生成静态评审图，浅色/深色跟随当前主题。"
                                        : format === "ddl"
                                          ? "库表范围导出库表模型下的全部表；可再选择单表。"
                                          : "范围只影响评审稿内容，JSON 始终全量导出以便回导。"}
                                </p>
                            </section>
                        ) : (
                            <section className="mc-map-export__section" aria-label="导出范围">
                                <h3>范围</h3>
                                <p className="mc-map-export__hint">JSON 固定全量导出，保证 schema v3 往返无损。</p>
                            </section>
                        )}

                        {format === "ddl" && scope === "table" && tables.length > 0 ? (
                            <section className="mc-map-export__section" aria-label="单表选择">
                                <label className="mc-map-export__field">
                                    <span>表</span>
                                    <select
                                        value={tableId}
                                        onChange={(event) => {
                                            setTableId(event.target.value);
                                            setResult(null);
                                        }}
                                        aria-label="导出表"
                                        data-testid="map-export-table"
                                    >
                                        <option value="">全部表（{tables.length}）</option>
                                        {tables.map((table) => (
                                            <option key={table.id} value={table.id}>
                                                {table.label}
                                            </option>
                                        ))}
                                    </select>
                                </label>
                                <p className="mc-map-export__hint">
                                    {selectedTable && mapDocument
                                        ? `仅导出「${tableNodeLabel(mapDocument, selectedTable)}」，保留其发起的外键。`
                                        : "未选择单表时导出库表范围内的全部表。"}
                                </p>
                            </section>
                        ) : null}

                        <section className="mc-map-export__section" aria-label="输出路径">
                            <label className="mc-map-export__field">
                                <span>输出路径</span>
                                <div className="mc-map-export__path">
                                    <input
                                        type="text"
                                        value={outPath}
                                        onChange={(event) => setOutPath(event.target.value)}
                                        placeholder={`design/exports/${fileName}`}
                                        spellCheck={false}
                                        aria-label="导出路径"
                                        data-testid="map-export-path"
                                    />
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={() => void chooseDirectory()}
                                        disabled={busy}
                                    >
                                        选择目录
                                    </button>
                                </div>
                            </label>
                            <p className="mc-map-export__hint">
                                留空使用默认文件名；相对路径以 <code>design/exports/</code>{" "}
                                为基准，也可填工作区内绝对路径。
                            </p>
                        </section>

                        {ui.readOnly ? (
                            <div className="mc-map-export__banner is-warning" data-testid="map-export-readonly">
                                <Info size={14} aria-hidden="true" />
                                <span>当前工作区只读：可以预览，不能写入导出文件或导入 JSON。</span>
                            </div>
                        ) : null}

                        {reviewBlocked ? (
                            <div
                                className="mc-map-export__banner is-error"
                                role="alert"
                                data-testid="map-export-blocked"
                            >
                                <AlertTriangle size={14} aria-hidden="true" />
                                <div>
                                    <strong>存在 {errors.length} 个校验错误，评审稿导出已阻断。</strong>
                                    <span>请先修复错误；JSON 备份仍可导出。</span>
                                    <ul>
                                        {issueList(errors).map((issue, index) => (
                                            <li key={`${issue.rule}-${index}`}>
                                                {issue.rule} · {issue.message}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            </div>
                        ) : warnings.length > 0 ? (
                            <div className="mc-map-export__banner is-warning">
                                <Info size={14} aria-hidden="true" />
                                <span>
                                    {warnings.length} 条校验警告不会阻断导出
                                    {format === "markdown" ? "，将附在 Markdown 文末。" : "。"}
                                </span>
                            </div>
                        ) : null}

                        {exportError ? (
                            <div className="mc-map-export__banner is-error" role="alert">
                                <AlertTriangle size={14} aria-hidden="true" />
                                <span>{exportError}</span>
                                {exportRetry ? (
                                    <button
                                        type="button"
                                        className="mc-map-export__banner-action"
                                        data-testid="map-export-error-retry"
                                        onClick={() => {
                                            if (exportRetry === "choose") {
                                                void chooseDirectory();
                                            } else if (exportRetry === "reveal") {
                                                void reveal();
                                            } else {
                                                void submit();
                                            }
                                        }}
                                    >
                                        {exportRetry === "choose"
                                            ? "重新选择目录"
                                            : exportRetry === "reveal"
                                              ? "重新打开目录"
                                              : "重试导出"}
                                    </button>
                                ) : null}
                            </div>
                        ) : null}
                    </div>

                    <div className="mc-map-export__preview">
                        {result ? (
                            <div className="mc-map-export__result" data-testid="map-export-result">
                                <CheckCircle2 size={18} aria-hidden="true" />
                                <div>
                                    <strong>导出成功</strong>
                                    <span>
                                        {result.relativePath} · {formatBytes(result.bytes)}
                                        {result.warnings > 0 ? ` · ${result.warnings} 条警告` : ""}
                                    </span>
                                </div>
                            </div>
                        ) : (
                            <div className="mc-map-export__preview-head">
                                <div>
                                    <strong>预览</strong>
                                    <span>
                                        rev {mapDocument?.revision ?? "—"} · {MAP_EXPORT_LABELS[format]} ·{" "}
                                        {format === "png" ? "按范围生成" : SCOPE_LABELS[scope]}
                                    </span>
                                </div>
                                {format === "png" ? (
                                    pngPreview ? (
                                        <span className="mc-map-export__hint">
                                            {pngPreview.width}×{pngPreview.height} · {formatBytes(pngPreview.bytes)}
                                        </span>
                                    ) : null
                                ) : (
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={copyPreview}
                                        disabled={!previewText}
                                    >
                                        {copied ? "已复制" : "复制"}
                                    </button>
                                )}
                            </div>
                        )}

                        <div className="mc-map-export__preview-body">
                            {format === "png" ? (
                                pngBusy ? (
                                    <div className="mc-map-export__preview-state" data-testid="map-export-png-busy">
                                        <LoaderCircle size={18} className="mc-map-export__spin" aria-hidden="true" />
                                        正在布局并生成 PNG 预览…
                                    </div>
                                ) : pngError ? (
                                    <div className="mc-map-export__preview-state is-error" role="alert">
                                        <AlertTriangle size={18} aria-hidden="true" />
                                        {pngError}
                                    </div>
                                ) : pngPreview ? (
                                    <div className="mc-map-export__png" data-testid="map-export-png-preview">
                                        <img src={pngPreview.dataUrl} alt="PNG 评审图预览" />
                                        <span>
                                            已按 2x 目标栅格化，输出 {pngPreview.width}×{pngPreview.height} 像素
                                        </span>
                                    </div>
                                ) : (
                                    <div className="mc-map-export__preview-state">
                                        {reviewBlocked ? "存在校验错误，无法生成评审 PNG。" : "正在准备预览…"}
                                    </div>
                                )
                            ) : (
                                <pre className="mc-map-export__code" data-testid="map-export-preview">
                                    {shownPreview}
                                </pre>
                            )}
                        </div>

                        <div className="mc-map-export__preview-foot">
                            <span>建议文件名：{fileName}</span>
                            {format !== "png" ? <span>约 {formatBytes(previewBytes)}</span> : null}
                        </div>
                    </div>
                </div>

                <section className="mc-map-export__import" aria-label="JSON 回导">
                    <div className="mc-map-export__import-head">
                        <div>
                            <strong>JSON 回导</strong>
                            <span>导出 JSON 后可在此覆盖恢复当前总图；导入会生成新的 revision。</span>
                        </div>
                        <button
                            type="button"
                            className="mc-button mc-button--ghost"
                            onClick={() => void chooseImport()}
                            disabled={busy || importing || ui.readOnly}
                            data-testid="map-export-import-open"
                        >
                            <Upload size={14} aria-hidden="true" />
                            导入 JSON…
                        </button>
                    </div>
                    {importPath ? (
                        <div className="mc-map-export__import-confirm" data-testid="map-export-import-panel">
                            <AlertTriangle size={14} aria-hidden="true" />
                            <div>
                                <strong>将覆盖当前总图</strong>
                                <code title={importPath}>{importPath}</code>
                                <span>当前 rev {mapDocument?.revision ?? "—"} 会保留在历史中，可撤销。</span>
                            </div>
                            <button
                                type="button"
                                className="mc-button mc-button--ghost"
                                onClick={() => setImportPath(null)}
                                disabled={importing}
                            >
                                取消
                            </button>
                            <button
                                type="button"
                                className="mc-button mc-button--primary"
                                onClick={() => void confirmImport()}
                                disabled={importing}
                                data-testid="map-export-import-confirm"
                            >
                                {importing ? "正在导入…" : "确认导入"}
                            </button>
                        </div>
                    ) : null}
                    {importError ? (
                        <div className="mc-map-export__banner is-error" role="alert">
                            <AlertTriangle size={14} aria-hidden="true" />
                            <span>{importError}</span>
                            {importRetry ? (
                                <button
                                    type="button"
                                    className="mc-map-export__banner-action"
                                    data-testid="map-import-error-retry"
                                    onClick={() => {
                                        if (importRetry === "choose") {
                                            void chooseImport();
                                        } else {
                                            void confirmImport();
                                        }
                                    }}
                                >
                                    {importRetry === "choose" ? "重新选择文件" : "重试导入"}
                                </button>
                            ) : null}
                        </div>
                    ) : null}
                </section>
            </div>
        </Modal>
    );
}
