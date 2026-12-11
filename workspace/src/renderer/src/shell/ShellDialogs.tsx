import {
    AlertCircle,
    ArrowLeft,
    ArrowRight,
    Check,
    FileDown,
    FileText,
    FolderOpen,
    Info,
    Minimize2,
    Pencil,
    Plus,
    Search,
    ShieldOff,
    Trash2,
    TriangleAlert,
    X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type {
    SessionExportFormat,
    ToolPermissionView,
    WorkspaceCreateRequest,
    WorkspaceKind,
    WorkspaceTemplateId,
} from "../../../shared/ipc";
import { MapPatchReview } from "../map/MapPatchReview";
import { CommandPalette } from "./CommandPalette";
import { Modal } from "./Modal";
import { SettingsDialog } from "./SettingsDialog";
import {
    joinWorkspacePath,
    validateDisplayName,
    validateSessionTitle,
    validateTag,
    validateWorkspaceName,
    workspaceFileName,
} from "./format";
import type { ShellController } from "./use-shell";

interface DialogsProps {
    shell: ShellController;
}

export function ShellDialogs({ shell }: DialogsProps) {
    if (shell.permissionRequest) {
        if (shell.permissionRequest.patchReview) {
            return <MapPatchReview shell={shell} request={shell.permissionRequest} />;
        }
        return <PermissionDialog shell={shell} request={shell.permissionRequest} />;
    }
    switch (shell.overlay) {
        case "command":
            return (
                <CommandPalette
                    commands={shell.commands}
                    // 命令可能打开另一个弹层；只有在仍停留在命令面板时才关闭，避免把新弹层覆盖掉。
                    onClose={() => shell.setOverlay((current) => (current === "command" ? null : current))}
                />
            );
        case "create":
            return <CreateWorkspaceDialog shell={shell} />;
        case "open":
            return <OpenWorkspaceDialog shell={shell} />;
        case "trust":
            return <TrustDialog shell={shell} />;
        case "upgrade":
            return <UpgradeDialog shell={shell} />;
        case "revoke-trust":
            return <RevokeTrustDialog shell={shell} />;
        case "remove":
            return <RemoveDialog shell={shell} />;
        case "rename":
            return <RenameWorkspaceDialog shell={shell} />;
        case "session-rename":
            return <RenameSessionDialog shell={shell} />;
        case "session-remove":
            return <RemoveSessionDialog shell={shell} />;
        case "session-export":
            return <ExportSessionDialog shell={shell} />;
        case "settings":
            return <SettingsDialog shell={shell} />;
        case "help":
            return <HelpDialog shell={shell} />;
        default:
            return null;
    }
}

const RISK_LABELS: Record<ToolPermissionView["risk"], string> = {
    read: "只读",
    write: "写入",
    danger: "危险操作",
};

function DiffView({ patch }: { patch: string }) {
    const lines = patch.split("\n");
    return (
        <pre className="mc-diff" data-testid="permission-diff">
            {lines.map((line, index) => {
                const className = line.startsWith("@@")
                    ? "is-hunk"
                    : line.startsWith("+++") || line.startsWith("---")
                      ? "is-file"
                      : line.startsWith("+")
                        ? "is-add"
                        : line.startsWith("-")
                          ? "is-del"
                          : "";
                return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: diff 行没有稳定 id，按行号渲染足够
                    <span key={index} className={className}>
                        {line}
                        {"\n"}
                    </span>
                );
            })}
        </pre>
    );
}

/**
 * 工具权限确认（FR-AG-11）：展示完整 diff/命令；拒绝、本会话授权与仅本次允许。
 * Esc 与关闭按钮都按拒绝处理，避免请求悬空。
 */
function PermissionDialog({ shell, request }: { shell: ShellController; request: ToolPermissionView }) {
    const [submitting, setSubmitting] = useState(false);
    const title = request.risk === "danger" ? "确认危险操作" : "确认文件修改";

    async function decide(decision: "allow_once" | "allow_session" | "deny", reason?: string): Promise<void> {
        setSubmitting(true);
        try {
            await shell.respondPermission(request.id, decision, reason);
        } finally {
            setSubmitting(false);
        }
    }

    return (
        <Modal
            title={title}
            subtitle="工具正在等待你的决定；5 分钟无响应会自动拒绝。"
            icon={<TriangleAlert size={18} aria-hidden="true" />}
            onClose={() => void decide("deny", "用户关闭了确认窗口")}
            width="lg"
            testId="tool-permission-dialog"
            footer={
                <>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => void decide("deny")}
                        data-autofocus
                    >
                        拒绝
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => void decide("allow_session")}
                        disabled={submitting}
                    >
                        本会话允许同类操作
                    </button>
                    <button
                        type="button"
                        className={`mc-button ${request.risk === "danger" ? "mc-button--danger" : "mc-button--primary"}`}
                        onClick={() => void decide("allow_once")}
                        disabled={submitting}
                    >
                        {submitting ? "正在提交…" : request.risk === "danger" ? "允许执行一次" : "允许写入"}
                    </button>
                </>
            }
        >
            <dl className="mc-permission__meta">
                <div>
                    <dt>工具</dt>
                    <dd>
                        <code>{request.tool}</code>
                    </dd>
                </div>
                <div>
                    <dt>风险</dt>
                    <dd>
                        <span className={`mc-badge mc-badge--${request.risk === "danger" ? "muted" : "warning"}`}>
                            {RISK_LABELS[request.risk]}
                        </span>
                    </dd>
                </div>
                <div>
                    <dt>范围</dt>
                    <dd>
                        <code>{request.scopeKey}</code>
                    </dd>
                </div>
            </dl>

            <p className="mc-permission__summary">{request.summary}</p>

            {request.command ? (
                <div className="mc-permission__section">
                    <span className="mc-tool__label">命令</span>
                    <pre className="mc-tool__pre">{request.command}</pre>
                    {request.cwd ? <p className="mc-muted">工作目录：{request.cwd}</p> : null}
                </div>
            ) : null}

            {request.diff ? (
                <div className="mc-permission__section">
                    <span className="mc-tool__label">完整 diff</span>
                    <DiffView patch={request.diff} />
                </div>
            ) : null}

            {!request.diff && !request.command ? (
                <p className="mc-hint">
                    <Info size={13} aria-hidden="true" />
                    该操作没有可展示的 diff 或命令输出，请确认工具与参数后再允许。
                </p>
            ) : null}

            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                「本会话允许同类操作」只保存在内存中，关闭应用或重启后失效。
            </p>
        </Modal>
    );
}

type CreateStep = 0 | 1 | 2;
type InitialContentMode = "blank" | "template" | "import";
type DesignTemplateId = Exclude<WorkspaceTemplateId, "blank">;

interface CreateTemplateOption {
    id: DesignTemplateId;
    name: string;
    description: string;
    counts: string;
}

const DEFAULT_TEMPLATE: CreateTemplateOption = {
    id: "web-admin",
    name: "Web 管理后台",
    description: "预置用户与权限、内容管理、审计日志，以及管理后台与开放 API 入口。",
    counts: "3 功能 · 3 入口 · 3 表",
};

const CREATE_TEMPLATES: CreateTemplateOption[] = [
    DEFAULT_TEMPLATE,
    {
        id: "mobile-app",
        name: "移动应用",
        description: "预置首页导航、离线缓存、消息通知，以及 iOS/Android 入口。",
        counts: "3 功能 · 3 入口 · 3 表",
    },
];

const CREATE_STEPS = ["基本信息", "类型与内容", "确认"] as const;

const PERMISSION_MODE_LABELS: Record<string, string> = {
    ask: "每次询问",
    auto: "自动允许安全操作",
    yolo: "允许全部（高风险）",
};

function CreateWorkspaceDialog({ shell }: { shell: ShellController }) {
    const platform = shell.info?.platform ?? (navigator.userAgent.includes("Windows") ? "win32" : "linux");
    const [step, setStep] = useState<CreateStep>(0);
    const [name, setName] = useState("");
    const [parent, setParent] = useState("");
    const [kind, setKind] = useState<WorkspaceKind>("design");
    const [description, setDescription] = useState("");
    const [tags, setTags] = useState<string[]>([]);
    const [tagDraft, setTagDraft] = useState("");
    const [contentMode, setContentMode] = useState<InitialContentMode>("blank");
    const [templateId, setTemplateId] = useState<DesignTemplateId>("web-admin");
    const [importFile, setImportFile] = useState("");
    const [error, setError] = useState<string | null>(null);
    const bodyRef = useRef<HTMLDivElement>(null);
    const busy = shell.pending === "创建工作区";
    const path = parent.trim() && name.trim() ? joinWorkspacePath(parent, name, platform) : "";
    const template = CREATE_TEMPLATES.find((item) => item.id === templateId) ?? DEFAULT_TEMPLATE;
    const permissionsMode = shell.config?.config.permissions.mode ?? "ask";
    const modelLabel = shell.config
        ? `${shell.config.config.defaultProvider} · ${shell.config.config.defaultModel}`
        : "未配置（可在设置中配置）";

    // biome-ignore lint/correctness/useExhaustiveDependencies: 步骤切换后需要重新聚焦当前步骤的第一个控件
    useEffect(() => {
        bodyRef.current?.querySelector<HTMLElement>("[data-step-focus]")?.focus();
    }, [step]);

    async function browse(): Promise<void> {
        const directory = await shell.pickDirectory("选择工作区位置");
        if (directory) {
            setParent(directory);
        }
    }

    async function chooseRequirements(): Promise<void> {
        const file = await shell.pickFile({
            title: "选择需求文档",
            filters: [
                { name: "需求文档", extensions: ["md", "txt", "json", "docx", "pdf"] },
                { name: "全部文件", extensions: ["*"] },
            ],
        });
        if (file) {
            setImportFile(file);
            setError(null);
        }
    }

    function addTag(): void {
        const value = tagDraft.trim();
        const tagError = validateTag(value);
        if (tagError) {
            setError(tagError);
            return;
        }
        if (tags.includes(value)) {
            setError("标签已存在");
            return;
        }
        if (tags.length >= 20) {
            setError("标签最多 20 个");
            return;
        }
        setTags([...tags, value]);
        setTagDraft("");
        setError(null);
    }

    function removeTag(tag: string): void {
        setTags(tags.filter((item) => item !== tag));
    }

    function next(): void {
        if (step === 0) {
            const nameError = validateWorkspaceName(name);
            if (nameError) {
                setError(nameError);
                return;
            }
            if (!parent.trim()) {
                setError("请选择工作区位置");
                return;
            }
            const draft = tagDraft.trim();
            if (draft) {
                const tagError = validateTag(draft);
                if (tagError) {
                    setError(tagError);
                    return;
                }
                if (tags.includes(draft)) {
                    setError("标签已存在");
                    return;
                }
                if (tags.length >= 20) {
                    setError("标签最多 20 个");
                    return;
                }
                setTags([...tags, draft]);
                setTagDraft("");
            }
            setError(null);
            setStep(1);
            return;
        }
        if (kind === "design" && contentMode === "import" && !importFile.trim()) {
            setError("请选择需求文档，或改为空白总图/模板");
            return;
        }
        setError(null);
        setStep(2);
    }

    function back(): void {
        setError(null);
        setStep(step === 2 ? 1 : 0);
    }

    function submit(): void {
        const nameError = validateWorkspaceName(name);
        if (nameError) {
            setError(nameError);
            setStep(0);
            return;
        }
        if (!parent.trim()) {
            setError("请选择工作区位置");
            setStep(0);
            return;
        }
        if (kind === "design" && contentMode === "import" && !importFile.trim()) {
            setError("请选择需求文档，或改为空白总图/模板");
            setStep(1);
            return;
        }
        const request: WorkspaceCreateRequest = {
            path,
            name: name.trim(),
            kind,
            description: description.trim(),
            tags,
            ...(kind === "design" ? { template: contentMode === "template" ? templateId : "blank" } : {}),
        };
        setError(null);
        void shell.createWorkspace(request, {
            requirementsFile: kind === "design" && contentMode === "import" ? importFile.trim() : undefined,
        });
    }

    const contentLabel =
        kind === "plain"
            ? "仅会话与文件"
            : contentMode === "blank"
              ? "空白总图（根节点 + 三固定分支）"
              : contentMode === "template"
                ? `模板：${template.name}（${template.counts}）`
                : `导入需求文档：@${workspaceFileName(importFile)}`;
    const designNodesLabel =
        contentMode === "blank"
            ? "根节点 + 3 固定分支"
            : contentMode === "template"
              ? `${template.counts} + 3 固定分支`
              : "空白总图 + 待生成草案";

    return (
        <Modal
            title="新建工作区"
            subtitle="三步完成：基本信息、类型与内容、确认；创建后直接进入工作区。"
            icon={<FolderOpen size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="xl"
            testId="create-workspace-dialog"
            footer={
                <>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost mc-wizard__cancel"
                        onClick={shell.closeOverlay}
                    >
                        取消
                    </button>
                    {step > 0 ? (
                        <button type="button" className="mc-button mc-button--ghost" onClick={back}>
                            <ArrowLeft size={14} aria-hidden="true" />
                            上一步
                        </button>
                    ) : null}
                    {step < 2 ? (
                        <button type="button" className="mc-button mc-button--primary" onClick={next}>
                            下一步
                            <ArrowRight size={14} aria-hidden="true" />
                        </button>
                    ) : (
                        <button type="button" className="mc-button mc-button--primary" onClick={submit} disabled={busy}>
                            {busy ? "正在创建…" : "创建并进入"}
                        </button>
                    )}
                </>
            }
        >
            <div className="mc-wizard">
                <ol className="mc-wizard__steps" aria-label="新建工作区步骤">
                    {CREATE_STEPS.map((label, index) => (
                        <li
                            key={label}
                            className={`${index === step ? "is-active" : ""}${index < step ? " is-done" : ""}`}
                            aria-current={index === step ? "step" : undefined}
                        >
                            <span className="mc-wizard__step-mark" aria-hidden="true">
                                {index < step ? <Check size={12} /> : index + 1}
                            </span>
                            {label}
                        </li>
                    ))}
                </ol>

                <div className="mc-wizard__layout">
                    <div className="mc-wizard__main" ref={bodyRef}>
                        {step === 0 ? (
                            <>
                                <label className="mc-field">
                                    <span>名称</span>
                                    <input
                                        value={name}
                                        onChange={(event) => setName(event.target.value)}
                                        placeholder="cfuq-design"
                                        data-step-focus
                                        maxLength={120}
                                    />
                                </label>

                                <div className="mc-field">
                                    <label htmlFor="mc-create-parent">位置</label>
                                    <div className="mc-input-row">
                                        <input
                                            id="mc-create-parent"
                                            value={parent}
                                            onChange={(event) => setParent(event.target.value)}
                                            placeholder="选择父目录，例如 D:\design"
                                        />
                                        <button
                                            type="button"
                                            className="mc-button mc-button--ghost"
                                            onClick={() => void browse()}
                                        >
                                            浏览…
                                        </button>
                                    </div>
                                </div>

                                <p className="mc-path-preview">
                                    将创建：<code>{path || "选择位置后显示完整路径"}</code>
                                </p>

                                <label className="mc-field">
                                    <span>说明（可选）</span>
                                    <textarea
                                        rows={2}
                                        value={description}
                                        onChange={(event) => setDescription(event.target.value)}
                                        placeholder="例如：晨风面料仓库系统设计"
                                        maxLength={2000}
                                    />
                                </label>

                                <div className="mc-field">
                                    <span>标签（可选）</span>
                                    <div className="mc-input-row">
                                        <input
                                            value={tagDraft}
                                            onChange={(event) => setTagDraft(event.target.value)}
                                            onKeyDown={(event) => {
                                                if (event.key === "Enter") {
                                                    event.preventDefault();
                                                    addTag();
                                                }
                                            }}
                                            placeholder="例如：cfuq"
                                            aria-label="标签"
                                            maxLength={40}
                                        />
                                        <button type="button" className="mc-button mc-button--ghost" onClick={addTag}>
                                            <Plus size={13} aria-hidden="true" />
                                            添加
                                        </button>
                                    </div>
                                    {tags.length > 0 ? (
                                        <ul className="mc-tag-list" aria-label="已添加标签">
                                            {tags.map((tag) => (
                                                <li key={tag}>
                                                    <span>{tag}</span>
                                                    <button
                                                        type="button"
                                                        aria-label={`移除标签 ${tag}`}
                                                        onClick={() => removeTag(tag)}
                                                    >
                                                        <X size={11} aria-hidden="true" />
                                                    </button>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : null}
                                </div>
                            </>
                        ) : null}

                        {step === 1 ? (
                            <>
                                <fieldset className="mc-choice-group">
                                    <legend>工作区类型</legend>
                                    <label className={`mc-choice${kind === "design" ? " is-selected" : ""}`}>
                                        <input
                                            type="radio"
                                            name="mc-wizard-kind"
                                            value="design"
                                            checked={kind === "design"}
                                            onChange={() => setKind("design")}
                                            data-step-focus
                                        />
                                        <span>
                                            <strong>设计工作区</strong>
                                            <span>初始化功能 / 入口 / 库表三个固定分支，适合项目设计管理。</span>
                                        </span>
                                    </label>
                                    <label className={`mc-choice${kind === "plain" ? " is-selected" : ""}`}>
                                        <input
                                            type="radio"
                                            name="mc-wizard-kind"
                                            value="plain"
                                            checked={kind === "plain"}
                                            onChange={() => setKind("plain")}
                                        />
                                        <span>
                                            <strong>普通工作区</strong>
                                            <span>只有会话与文件能力，之后可一键升级为设计工作区。</span>
                                        </span>
                                    </label>
                                </fieldset>

                                {kind === "design" ? (
                                    <fieldset className="mc-choice-group">
                                        <legend>初始内容</legend>
                                        <label className={`mc-choice${contentMode === "blank" ? " is-selected" : ""}`}>
                                            <input
                                                type="radio"
                                                name="mc-wizard-content"
                                                value="blank"
                                                checked={contentMode === "blank"}
                                                onChange={() => setContentMode("blank")}
                                            />
                                            <span>
                                                <strong>空白总图（推荐）</strong>
                                                <span>只创建根节点与三个固定分支，之后用对话或模板补充。</span>
                                            </span>
                                        </label>
                                        <label
                                            className={`mc-choice${contentMode === "template" ? " is-selected" : ""}`}
                                        >
                                            <input
                                                type="radio"
                                                name="mc-wizard-content"
                                                value="template"
                                                checked={contentMode === "template"}
                                                onChange={() => setContentMode("template")}
                                            />
                                            <span>
                                                <strong>从模板创建</strong>
                                                <span>预置一组功能、入口与库表节点，创建后仍可修改。</span>
                                            </span>
                                        </label>
                                        {contentMode === "template" ? (
                                            <div className="mc-wizard__sub">
                                                <label className="mc-field">
                                                    <span>模板</span>
                                                    <select
                                                        aria-label="总图模板"
                                                        value={templateId}
                                                        onChange={(event) =>
                                                            setTemplateId(event.target.value as DesignTemplateId)
                                                        }
                                                    >
                                                        {CREATE_TEMPLATES.map((item) => (
                                                            <option key={item.id} value={item.id}>
                                                                {item.name} · {item.counts}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <p className="mc-hint">
                                                    <Info size={13} aria-hidden="true" />
                                                    {template.description}
                                                </p>
                                            </div>
                                        ) : null}
                                        <label className={`mc-choice${contentMode === "import" ? " is-selected" : ""}`}>
                                            <input
                                                type="radio"
                                                name="mc-wizard-content"
                                                value="import"
                                                checked={contentMode === "import"}
                                                onChange={() => setContentMode("import")}
                                            />
                                            <span>
                                                <strong>导入需求文档</strong>
                                                <span>创建后进入对话并保留一条 plan 消息，由 AI 生成草案。</span>
                                            </span>
                                        </label>
                                        {contentMode === "import" ? (
                                            <div className="mc-wizard__sub">
                                                <div className="mc-input-row">
                                                    <input
                                                        value={importFile}
                                                        readOnly
                                                        placeholder="尚未选择文件"
                                                        aria-label="需求文档"
                                                    />
                                                    <button
                                                        type="button"
                                                        className="mc-button mc-button--ghost"
                                                        onClick={() => void chooseRequirements()}
                                                    >
                                                        选择文件…
                                                    </button>
                                                </div>
                                                <p className="mc-hint">
                                                    <FileText size={13} aria-hidden="true" />
                                                    仅记录路径，不上传、不读取内容；M2 接入会话后再自动读取文档。
                                                </p>
                                            </div>
                                        ) : null}
                                    </fieldset>
                                ) : (
                                    <p className="mc-hint">
                                        <Info size={13} aria-hidden="true" />
                                        普通工作区不创建总图；创建后可在工作区设置中升级为设计工作区。
                                    </p>
                                )}
                            </>
                        ) : null}

                        {step === 2 ? (
                            <div className="mc-wizard__summary" data-step-focus tabIndex={-1}>
                                <dl>
                                    <div>
                                        <dt>名称</dt>
                                        <dd>{name.trim()}</dd>
                                    </div>
                                    <div>
                                        <dt>路径</dt>
                                        <dd>
                                            <code>{path}</code>
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>类型</dt>
                                        <dd>{kind === "design" ? "设计工作区" : "普通工作区"}</dd>
                                    </div>
                                    <div>
                                        <dt>初始内容</dt>
                                        <dd>{contentLabel}</dd>
                                    </div>
                                    <div>
                                        <dt>默认模型</dt>
                                        <dd>{modelLabel}</dd>
                                    </div>
                                    <div>
                                        <dt>权限模式</dt>
                                        <dd>{PERMISSION_MODE_LABELS[permissionsMode] ?? permissionsMode}</dd>
                                    </div>
                                </dl>
                                <p className="mc-hint">
                                    <Check size={13} aria-hidden="true" />
                                    创建后自动打开工作区；目录已存在且非空时会报错，不会覆盖现有文件。
                                </p>
                            </div>
                        ) : null}

                        {error ? (
                            <p className="mc-form-error" role="alert">
                                <AlertCircle size={14} aria-hidden="true" />
                                {error}
                            </p>
                        ) : null}
                    </div>

                    <aside className="mc-wizard__preview" aria-label="将创建的结构">
                        <span className="mc-eyebrow">创建后</span>
                        <strong className="mc-wizard__preview-name">{name.trim() || "未命名工作区"}</strong>
                        <code className="mc-wizard__preview-path" title={path || undefined}>
                            {path || "选择位置后显示完整路径"}
                        </code>
                        <ul className="mc-wizard__tree">
                            <li>
                                <FolderOpen size={12} aria-hidden="true" />
                                <span>workspace.json</span>
                            </li>
                            {kind === "design" ? (
                                <li>
                                    <FolderOpen size={12} aria-hidden="true" />
                                    <span>design/</span>
                                    <ul>
                                        <li>
                                            <span>map.json</span>
                                            <em>{designNodesLabel}</em>
                                        </li>
                                        <li>
                                            <span>history/</span>
                                        </li>
                                        <li>
                                            <span>exports/</span>
                                        </li>
                                    </ul>
                                </li>
                            ) : null}
                            <li>
                                <FolderOpen size={12} aria-hidden="true" />
                                <span>sessions/</span>
                            </li>
                            <li>
                                <FolderOpen size={12} aria-hidden="true" />
                                <span>artifacts/</span>
                            </li>
                        </ul>
                        <p className="mc-wizard__preview-note">
                            不会写入工作区以外的文件；模型与密钥配置保存在应用数据目录。
                        </p>
                    </aside>
                </div>
            </div>
        </Modal>
    );
}

function OpenWorkspaceDialog({ shell }: { shell: ShellController }) {
    const [path, setPath] = useState("");
    const [error, setError] = useState<string | null>(null);
    const busy = shell.pending === "打开工作区";

    async function browse(): Promise<void> {
        const directory = await shell.pickDirectory("选择工作区目录");
        if (directory) {
            setPath(directory);
        }
    }

    function submit(): void {
        if (!path.trim()) {
            setError("请输入或选择工作区目录");
            return;
        }
        setError(null);
        void shell.openWorkspace(path.trim());
    }

    return (
        <Modal
            title="打开工作区"
            subtitle="已有目录会先检测 AGENTS.md 与脚本，再决定是否显示信任确认。"
            icon={<FolderOpen size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="md"
            testId="open-workspace-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button type="button" className="mc-button mc-button--primary" onClick={submit} disabled={busy}>
                        {busy ? "正在打开…" : "打开"}
                    </button>
                </>
            }
        >
            <div className="mc-field">
                <label htmlFor="mc-open-path">目录</label>
                <div className="mc-input-row">
                    <input
                        id="mc-open-path"
                        value={path}
                        onChange={(event) => setPath(event.target.value)}
                        placeholder="D:\design\cfuq-design"
                        data-autofocus
                    />
                    <button type="button" className="mc-button mc-button--ghost" onClick={() => void browse()}>
                        浏览…
                    </button>
                </div>
            </div>

            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                未初始化的空目录可以在打开后直接初始化；元数据损坏或版本过新时只读打开，不会覆盖文件。
            </p>

            {error ? (
                <p className="mc-form-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {error}
                </p>
            ) : null}

            {shell.workspaces.length > 0 ? (
                <div className="mc-dialog-list">
                    <h3>最近打开</h3>
                    <ul>
                        {shell.workspaces.slice(0, 5).map((workspace) => (
                            <li key={workspace.id}>
                                <button
                                    type="button"
                                    className="mc-dialog-list__item"
                                    onClick={() => void shell.openWorkspace(workspace.path)}
                                >
                                    <span className={`mc-kind-dot mc-kind-dot--${workspace.kind}`} aria-hidden="true" />
                                    <span className="mc-dialog-list__body">
                                        <strong>{workspace.name}</strong>
                                        <span>{workspace.path}</span>
                                    </span>
                                    <span className="mc-dialog-list__action">打开</span>
                                </button>
                            </li>
                        ))}
                    </ul>
                </div>
            ) : null}
        </Modal>
    );
}

function TrustDialog({ shell }: { shell: ShellController }) {
    const [confirmed, setConfirmed] = useState(false);
    const active = shell.active;
    if (!active) {
        return null;
    }
    const scripts = active.signals.scripts.slice(0, 6);
    const busy = shell.pending === "确认工作区信任";

    return (
        <Modal
            title="确认工作区信任"
            subtitle="确认前 MindCode 不会读取文件内容，也不会执行命令。"
            icon={<TriangleAlert size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="md"
            testId="trust-dialog"
            footer={
                <>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={() => void shell.closeWorkspace()}
                        data-autofocus
                    >
                        取消
                    </button>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        只读继续
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={() => void shell.trustWorkspace()}
                        disabled={!confirmed || busy}
                    >
                        {busy ? "正在确认…" : "信任并继续"}
                    </button>
                </>
            }
        >
            <p className="mc-path-preview">
                <code>{active.path}</code>
            </p>
            <p>这个目录包含会影响 AI 行为的内容：</p>
            <ul className="mc-signal-list">
                {active.signals.agentsFile ? (
                    <li>
                        <strong>AGENTS.md</strong>
                        <span>将作为系统提示的一部分</span>
                    </li>
                ) : null}
                {scripts.map((script) => (
                    <li key={script}>
                        <strong>{script}</strong>
                        <span>可能被工具执行</span>
                    </li>
                ))}
            </ul>
            {active.signals.scripts.length > scripts.length ? (
                <p className="mc-muted">另有 {active.signals.scripts.length - scripts.length} 个脚本未展开。</p>
            ) : null}
            <label className="mc-checkbox">
                <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                <span>我了解风险，信任此工作区（可在设置中撤销）</span>
            </label>
            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                信任只解除打开门槛，不改变工具权限：每次文件写入与命令执行仍需确认。
            </p>
        </Modal>
    );
}

function UpgradeDialog({ shell }: { shell: ShellController }) {
    const active = shell.active;
    if (!active) {
        return null;
    }
    const busy = shell.pending === "升级为设计工作区";

    return (
        <Modal
            title="升级为设计工作区"
            subtitle="会先备份 workspace.json，再创建总图与三个固定分支。"
            icon={<TriangleAlert size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="upgrade-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={() => void shell.upgradeWorkspace()}
                        disabled={busy}
                    >
                        {busy ? "正在升级…" : "确认升级"}
                    </button>
                </>
            }
        >
            <p>
                <strong>{active.name}</strong> 当前是普通工作区。
            </p>
            <ul className="mc-plain-list">
                <li>
                    写入 <code>workspace.json.bak</code> 备份。
                </li>
                <li>
                    创建 <code>design/map.json</code> 与功能 / 入口 / 库表三个分支。
                </li>
                <li>元数据版本保持不变；当前没有自动降级。</li>
            </ul>
            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                升级后总图进入 revision 0，可以继续在 M3 使用 AI 生成内容。
            </p>
        </Modal>
    );
}

function RevokeTrustDialog({ shell }: { shell: ShellController }) {
    const active = shell.active;
    if (!active) {
        return null;
    }
    const busy = shell.pending === "撤销工作区信任";

    return (
        <Modal
            title="撤销工作区信任"
            subtitle="下次打开该目录会重新显示信任确认。"
            icon={<ShieldOff size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="revoke-trust-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={() => void shell.revokeTrust()}
                        disabled={busy}
                    >
                        {busy ? "正在撤销…" : "撤销信任"}
                    </button>
                </>
            }
        >
            <p>
                撤销后，<strong>{active.name}</strong> 会立即重新以只读方式打开，并再次显示 AGENTS.md / 脚本检测结果。
            </p>
            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                这只影响本机应用级信任记录，不会修改工作区里的任何文件。
            </p>
        </Modal>
    );
}

function RemoveDialog({ shell }: { shell: ShellController }) {
    const [mode, setMode] = useState<"project" | "files" | null>(null);
    const active = shell.active;
    const target = shell.dialogWorkspace ?? active?.workspace ?? null;
    if (!active && !target) {
        return null;
    }
    const registered = Boolean(target?.id);
    const busy = shell.pending === "删除工作区";
    const name = target?.name ?? active?.name ?? "该目录";
    const path = target?.path ?? active?.path ?? "";

    return (
        <Modal
            title="删除工作区"
            subtitle="两种方式都会从最近工作区中移除。"
            icon={<Trash2 size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="remove-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button"
                        onClick={() => {
                            setMode("project");
                            void shell.removeWorkspace("project");
                        }}
                        disabled={!registered || busy}
                    >
                        {mode === "project" && busy ? "正在删除…" : "删除项目"}
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--danger"
                        onClick={() => {
                            setMode("files");
                            void shell.removeWorkspace("files");
                        }}
                        disabled={!registered || busy}
                    >
                        {mode === "files" && busy ? "正在删除…" : "同时删除磁盘文件"}
                    </button>
                </>
            }
        >
            <p>
                将 <strong>{name}</strong> 从最近工作区列表中移除。
            </p>
            <p className="mc-path-preview">
                <code>{path}</code>
            </p>
            <p>
                <strong>删除项目</strong>：只移除列表记录，项目文件和目录保持不变。
            </p>
            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                <span>
                    <strong>同时删除磁盘文件</strong>：工作区目录会移入 <code>~/.mindcode/trash</code>
                    {"，原位置不再保留；文件仍占用磁盘空间，可从该目录恢复。"}
                </span>
            </p>
            {!registered ? (
                <p className="mc-form-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    该目录尚未初始化，不在工作区注册表中。
                </p>
            ) : null}
        </Modal>
    );
}

function RenameWorkspaceDialog({ shell }: { shell: ShellController }) {
    const target = shell.dialogWorkspace;
    const [name, setName] = useState(target?.name ?? "");
    const [error, setError] = useState<string | null>(null);
    if (!target) {
        return null;
    }
    const targetId = target.id;
    const busy = shell.pending === "重命名工作区";

    function submit(): void {
        const validation = validateDisplayName(name);
        if (validation) {
            setError(validation);
            return;
        }
        setError(null);
        void shell.renameWorkspace(targetId, name.trim());
    }

    return (
        <Modal
            title="重命名显示名"
            subtitle="只影响最近工作区列表，不会重命名目录或修改 workspace.json。"
            icon={<Pencil size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="rename-workspace-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button type="button" className="mc-button mc-button--primary" onClick={submit} disabled={busy}>
                        {busy ? "正在保存…" : "保存名称"}
                    </button>
                </>
            }
        >
            <label className="mc-field">
                <span>显示名</span>
                <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            submit();
                        }
                    }}
                    data-autofocus
                    maxLength={120}
                />
            </label>
            <p className="mc-path-preview">
                <code>{target.path}</code>
            </p>
            {error ? (
                <p className="mc-form-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {error}
                </p>
            ) : null}
        </Modal>
    );
}

function RenameSessionDialog({ shell }: { shell: ShellController }) {
    const target = shell.dialogSession;
    const [title, setTitle] = useState(target?.title ?? "");
    const [error, setError] = useState<string | null>(null);
    if (!target) {
        return null;
    }
    const sessionId = target.id;
    const busy = shell.pending === "重命名会话";

    function submit(): void {
        const validation = validateSessionTitle(title);
        if (validation) {
            setError(validation);
            return;
        }
        setError(null);
        void shell.renameSession(sessionId, title.trim());
    }

    return (
        <Modal
            title="重命名会话"
            subtitle="只修改会话标题，不改变消息、时间线与导出内容。"
            icon={<Pencil size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="rename-session-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button type="button" className="mc-button mc-button--primary" onClick={submit} disabled={busy}>
                        {busy ? "正在保存…" : "保存标题"}
                    </button>
                </>
            }
        >
            <label className="mc-field">
                <span>会话标题</span>
                <input
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter") {
                            event.preventDefault();
                            submit();
                        }
                    }}
                    data-autofocus
                    maxLength={120}
                />
            </label>
            <p className="mc-path-preview">
                <code>{sessionId}</code>
            </p>
            {error ? (
                <p className="mc-form-error" role="alert">
                    <AlertCircle size={14} aria-hidden="true" />
                    {error}
                </p>
            ) : null}
        </Modal>
    );
}

function RemoveSessionDialog({ shell }: { shell: ShellController }) {
    const target = shell.dialogSession;
    if (!target) {
        return null;
    }
    const busy = shell.pending === "删除会话";

    return (
        <Modal
            title="删除会话"
            subtitle="会话会移入工作区的 sessions/.trash/，不会立即永久删除。"
            icon={<Trash2 size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="sm"
            testId="remove-session-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--danger"
                        onClick={() => void shell.removeSession(target.id)}
                        disabled={busy}
                    >
                        {busy ? "正在删除…" : "移入回收目录"}
                    </button>
                </>
            }
        >
            <p>
                将 <strong>{target.title}</strong> 移入会话回收目录？
            </p>
            <p className="mc-path-preview">
                <code>{target.id}</code>
            </p>
            <p className="mc-hint">
                <Info size={14} aria-hidden="true" />
                需要恢复时，可从工作区目录下的 <code>sessions/.trash/</code> 找回对应会话文件。
            </p>
        </Modal>
    );
}

function ExportSessionDialog({ shell }: { shell: ShellController }) {
    const target = shell.dialogSession;
    const [format, setFormat] = useState<SessionExportFormat>(shell.sessionExportFormat);
    if (!target) {
        return null;
    }
    const busy = shell.pending === "导出会话";

    return (
        <Modal
            title="导出会话"
            subtitle="导出内容在主进程生成并整体脱敏，随后通过保存对话框写入文件。"
            icon={<FileDown size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="md"
            testId="export-session-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={shell.closeOverlay}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={() => void shell.exportSession(format)}
                        disabled={busy}
                    >
                        {busy ? "正在导出…" : "选择保存位置…"}
                    </button>
                </>
            }
        >
            <fieldset className="mc-choice-group">
                <legend>导出格式</legend>
                <label className={`mc-choice${format === "markdown" ? " is-selected" : ""}`}>
                    <input
                        type="radio"
                        name="session-export-format"
                        value="markdown"
                        checked={format === "markdown"}
                        onChange={() => setFormat("markdown")}
                    />
                    <span>
                        <strong>Markdown（.md）</strong>
                        <span>适合阅读与分享；包含消息时间戳、引用、工具调用与压缩摘要。</span>
                    </span>
                </label>
                <label className={`mc-choice${format === "json" ? " is-selected" : ""}`}>
                    <input
                        type="radio"
                        name="session-export-format"
                        value="json"
                        checked={format === "json"}
                        onChange={() => setFormat("json")}
                    />
                    <span>
                        <strong>JSON（.json）</strong>
                        <span>适合归档与程序处理；保留会话元数据、用量、消息与工具结构。</span>
                    </span>
                </label>
            </fieldset>
            <p className="mc-path-preview" title={target.title}>
                <code>{target.title}</code>
            </p>
            <p className="mc-hint">
                <Minimize2 size={14} aria-hidden="true" />
                已识别的 API Key 会在导出正文中替换为脱敏占位符。
            </p>
        </Modal>
    );
}

interface Shortcut {
    keys: string;
    action: string;
}

const SHORTCUT_GROUPS: Array<{ name: string; items: Shortcut[] }> = [
    {
        name: "全局",
        items: [
            { keys: "Ctrl/Cmd+K", action: "命令面板" },
            { keys: "Ctrl/Cmd+N", action: "新建会话（工作区内）/ 新建工作区（欢迎页）" },
            { keys: "Ctrl/Cmd+,", action: "设置" },
            { keys: "Ctrl/Cmd+1", action: "对话" },
            { keys: "Ctrl/Cmd+2", action: "总图" },
            { keys: "Ctrl/Cmd+Shift+I", action: "显示/隐藏右侧栏" },
            { keys: "Ctrl/Cmd+B", action: "收起/展开左侧栏" },
            { keys: "F1", action: "帮助与快捷键" },
            { keys: "Esc", action: "关闭弹层/取消当前操作" },
        ],
    },
    {
        name: "对话",
        items: [
            { keys: "Enter", action: "发送" },
            { keys: "Shift+Enter", action: "换行" },
            { keys: "Esc", action: "停止生成" },
            { keys: "Ctrl/Cmd+L", action: "聚焦输入框" },
            { keys: "Ctrl/Cmd+Shift+O", action: "展开最近工具卡片" },
            { keys: "Alt+↑/↓", action: "浏览历史输入" },
        ],
    },
    {
        name: "功能点",
        items: [
            { keys: "双击功能模块", action: "查看功能点列表并新增功能点" },
            { keys: "双击功能点", action: "打开简述、验收标准与处理逻辑详情" },
            { keys: "F2", action: "重命名功能点（固定结构不可改名）" },
            { keys: "Delete", action: "删除功能点及其固定结构" },
            { keys: "Ctrl/Cmd+↑/↓", action: "调整功能点或验收标准项的同级顺序" },
        ],
    },
    {
        name: "总图",
        items: [
            { keys: "↑/↓", action: "树中移动焦点" },
            { keys: "←/→", action: "折叠/展开" },
            { keys: "Enter", action: "选中节点并在检查器查看" },
            { keys: "F2", action: "重命名" },
            { keys: "Delete", action: "删除" },
            { keys: "Tab", action: "选中节点后新增子节点" },
            { keys: "Ctrl/Cmd+F", action: "搜索" },
            { keys: "0", action: "适应画布" },
            { keys: "1/2/3/4", action: "总览/功能/入口/库表" },
            { keys: "+/-", action: "放大/缩小" },
            { keys: "Ctrl/Cmd+↑/↓", action: "同级上移/下移" },
        ],
    },
];

function HelpDialog({ shell }: { shell: ShellController }) {
    const [query, setQuery] = useState("");
    const keyword = query.trim().toLowerCase();
    const groups = SHORTCUT_GROUPS.map((group) => ({
        ...group,
        items: group.items.filter((item) =>
            keyword ? `${group.name} ${item.keys} ${item.action}`.toLowerCase().includes(keyword) : true,
        ),
    })).filter((group) => group.items.length > 0);

    return (
        <Modal
            title="快捷键与帮助"
            subtitle="按 F1 随时打开；命令面板也能搜索所有操作。"
            icon={<Info size={18} aria-hidden="true" />}
            onClose={shell.closeOverlay}
            width="lg"
            testId="help-dialog"
            footer={
                <button type="button" className="mc-button mc-button--primary" onClick={shell.closeOverlay}>
                    关闭
                </button>
            }
        >
            <label className="mc-field mc-field--search" htmlFor="mc-help-search">
                <span className="mc-sr-only">搜索快捷键</span>
                <span className="mc-input-row">
                    <Search size={15} aria-hidden="true" />
                    <input
                        id="mc-help-search"
                        value={query}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder="搜索快捷键或动作…"
                        data-autofocus
                    />
                </span>
            </label>

            {groups.length === 0 ? (
                <p className="mc-empty-panel">没有匹配的快捷键。试试「命令」「总图」或「主题」。</p>
            ) : (
                groups.map((group) => (
                    <section key={group.name} className="mc-shortcut-group">
                        <h3>{group.name}</h3>
                        <dl>
                            {group.items.map((item) => (
                                <div key={`${group.name}-${item.keys}`} className="mc-shortcut-row">
                                    <dt>
                                        <kbd>{item.keys}</kbd>
                                    </dt>
                                    <dd>{item.action}</dd>
                                </div>
                            ))}
                        </dl>
                    </section>
                ))
            )}

            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                macOS 使用 Cmd 替代 Ctrl；输入框聚焦时，单字母快捷键不生效。
            </p>
            <p className="mc-hint">
                总图撤销使用操作后的 toast「撤销」；全图快捷键撤销/重做与 Ctrl/Cmd+Shift+R 重新生成列入 v0.2。
            </p>
            <p className="mc-hint">
                <Info size={13} aria-hidden="true" />
                功能点的简述、验收标准、处理逻辑及子项名称由系统维护，不能改名、移动或删除；只编辑其中的内容。
            </p>
        </Modal>
    );
}
