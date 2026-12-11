import { AlertCircle, Check, Download, FolderOpen, Info, Monitor, Moon, ShieldCheck, Sun } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type {
    ConfigUpdateRequest,
    DensityPreference,
    ModelModalityView,
    ProviderConfigPatch,
    ProviderSecretSourceView,
    ProviderTypeView,
    ThemePreference,
} from "../../../shared/ipc";
import { MAP_VIEWS } from "../map/map-graph";
import { Modal } from "./Modal";
import { themeLabel } from "./theme";
import type { ShellController } from "./use-shell";

type SettingsTab = "model" | "permissions" | "appearance" | "data" | "about";

const TABS: Array<{ id: SettingsTab; label: string }> = [
    { id: "model", label: "模型" },
    { id: "permissions", label: "权限" },
    { id: "appearance", label: "外观" },
    { id: "data", label: "数据与日志" },
    { id: "about", label: "关于" },
];

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: typeof Monitor }> = [
    { value: "system", label: "跟随系统", icon: Monitor },
    { value: "light", label: "浅色", icon: Sun },
    { value: "dark", label: "深色", icon: Moon },
];

const DENSITY_OPTIONS: Array<{ value: DensityPreference; label: string }> = [
    { value: "comfortable", label: "舒适" },
    { value: "compact", label: "紧凑" },
];

const PERMISSION_OPTIONS = [
    {
        value: "ask" as const,
        label: "每次确认（默认）",
        description: "读取、写入与执行前都询问；最安全的日常模式。",
    },
    {
        value: "auto" as const,
        label: "自动允许安全操作",
        description: "读取与搜索自动通过；写入、执行和危险操作仍需确认。",
    },
    {
        value: "yolo" as const,
        label: "全部自动",
        description: "跳过所有确认，仅建议在隔离环境或一次性项目中使用。",
    },
];

function modalityLabel(values: ModelModalityView[] | undefined): string {
    if (!values || values.length === 0) {
        return "未标注";
    }
    const labels: Record<ModelModalityView, string> = {
        text: "文本",
        image: "图像",
        audio: "音频",
        video: "视频",
    };
    return values.map((value) => labels[value]).join("/");
}

function secretSourceLabel(source: ProviderSecretSourceView | undefined): string {
    switch (source) {
        case "env":
            return "环境变量";
        case "session":
            return "本次会话";
        case "keychain":
            return "安全存储";
        case "unavailable":
            return "不可用";
        default:
            return "未配置";
    }
}

function parseModels(value: string): string[] {
    const seen = new Set<string>();
    const models: string[] = [];
    for (const part of value.split(/[\n,]/)) {
        const model = part.trim();
        if (!model || seen.has(model)) {
            continue;
        }
        seen.add(model);
        models.push(model);
    }
    return models;
}

function parseLines(value: string): string[] {
    return value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
}

function sameList(left: string[], right: string[]): boolean {
    return left.length === right.length && left.every((value, index) => value === right[index]);
}

function isHttpUrl(value: string): boolean {
    try {
        const url = new URL(value);
        return url.protocol === "https:" || url.protocol === "http:";
    } catch {
        return false;
    }
}

export function SettingsDialog({ shell }: { shell: ShellController }) {
    const snapshot = shell.config;
    const publicConfig = snapshot?.config;
    const readOnly = snapshot?.readOnly ?? false;
    const providerIds = useMemo(() => (publicConfig ? Object.keys(publicConfig.providers) : []), [publicConfig]);
    const [tab, setTab] = useState<SettingsTab>("model");

    const [providerId, setProviderId] = useState(publicConfig?.defaultProvider ?? "");
    const provider = publicConfig?.providers[providerId];
    const isCurrentDefault = publicConfig?.defaultProvider === providerId;

    const [type, setType] = useState<ProviderTypeView>("openai-compatible");
    const [baseUrl, setBaseUrl] = useState("");
    const [modelsText, setModelsText] = useState("");
    const [apiKeyEnv, setApiKeyEnv] = useState("");
    const [enabled, setEnabled] = useState(true);
    const [makeDefault, setMakeDefault] = useState(false);
    const [defaultModel, setDefaultModel] = useState("");
    const [apiKeyDraft, setApiKeyDraft] = useState("");
    const [clearSecret, setClearSecret] = useState(false);
    const [modelError, setModelError] = useState<string | null>(null);
    const [modelResetToken, setModelResetToken] = useState(0);

    const models = useMemo(() => parseModels(modelsText), [modelsText]);
    const modelSettings = publicConfig
        ? provider?.modelSettings[isCurrentDefault ? publicConfig.defaultModel : defaultModel]
        : undefined;
    /** 仅在当前 Provider 的可编辑字段或默认项真正变化时重载表单，避免保存权限等无关更新覆盖草稿。 */
    const providerSignature =
        publicConfig && provider
            ? JSON.stringify([
                  provider.type,
                  provider.baseUrl ?? null,
                  provider.models,
                  provider.apiKeyEnv ?? null,
                  provider.enabled,
                  isCurrentDefault,
                  publicConfig.defaultModel,
              ])
            : "";
    const modelDirty = useMemo(() => {
        if (!provider) {
            return false;
        }
        if (type !== provider.type) {
            return true;
        }
        if ((baseUrl.trim() || undefined) !== provider.baseUrl) {
            return true;
        }
        if (!sameList(models, provider.models)) {
            return true;
        }
        if ((apiKeyEnv.trim() || undefined) !== provider.apiKeyEnv) {
            return true;
        }
        if (enabled !== provider.enabled) {
            return true;
        }
        if (makeDefault !== isCurrentDefault) {
            return true;
        }
        if (isCurrentDefault && makeDefault && defaultModel !== publicConfig?.defaultModel) {
            return true;
        }
        return apiKeyDraft.trim().length > 0 || clearSecret;
    }, [
        apiKeyDraft,
        apiKeyEnv,
        baseUrl,
        clearSecret,
        defaultModel,
        enabled,
        isCurrentDefault,
        makeDefault,
        models,
        provider,
        publicConfig,
        type,
    ]);

    // biome-ignore lint/correctness/useExhaustiveDependencies: 「撤销修改」与 Provider 字段变化通过 token/signature 触发重新载入表单
    useEffect(() => {
        if (!publicConfig) {
            return;
        }
        if (!publicConfig.providers[providerId]) {
            setProviderId(publicConfig.defaultProvider);
            return;
        }
        const next = publicConfig.providers[providerId];
        if (!next) {
            return;
        }
        const nextIsDefault = publicConfig.defaultProvider === providerId;
        setType(next.type);
        setBaseUrl(next.baseUrl ?? "");
        setModelsText(next.models.join(", "));
        setApiKeyEnv(next.apiKeyEnv ?? "");
        setEnabled(next.enabled);
        setMakeDefault(nextIsDefault);
        setDefaultModel(
            nextIsDefault && next.models.includes(publicConfig.defaultModel)
                ? publicConfig.defaultModel
                : (next.models[0] ?? ""),
        );
        setApiKeyDraft("");
        setClearSecret(false);
        setModelError(null);
    }, [modelResetToken, providerId, providerSignature]);

    const testResult = shell.providerTest && shell.providerTest.providerId === providerId ? shell.providerTest : null;

    const [permissionMode, setPermissionMode] = useState<"ask" | "auto" | "yolo">("ask");
    const [allowPathsText, setAllowPathsText] = useState("");
    const [allowText, setAllowText] = useState("");
    const [denyText, setDenyText] = useState("");
    const [yoloConfirmed, setYoloConfirmed] = useState(false);
    const [permissionError, setPermissionError] = useState<string | null>(null);
    const [permissionResetToken, setPermissionResetToken] = useState(0);

    const allowPaths = useMemo(() => parseLines(allowPathsText), [allowPathsText]);
    const allowRules = useMemo(() => parseLines(allowText), [allowText]);
    const denyRules = useMemo(() => parseLines(denyText), [denyText]);
    const permissionsSignature = publicConfig ? JSON.stringify(publicConfig.permissions) : "";
    const permissionDirty = publicConfig
        ? permissionMode !== publicConfig.permissions.mode ||
          !sameList(allowPaths, publicConfig.permissions.allowPaths) ||
          !sameList(allowRules, publicConfig.permissions.allow) ||
          !sameList(denyRules, publicConfig.permissions.deny)
        : false;

    // biome-ignore lint/correctness/useExhaustiveDependencies: 「撤销修改」与权限字段变化通过 token/signature 触发重新载入表单
    useEffect(() => {
        if (!publicConfig) {
            return;
        }
        setPermissionMode(publicConfig.permissions.mode);
        setAllowPathsText(publicConfig.permissions.allowPaths.join("\n"));
        setAllowText(publicConfig.permissions.allow.join("\n"));
        setDenyText(publicConfig.permissions.deny.join("\n"));
        setYoloConfirmed(false);
        setPermissionError(null);
    }, [permissionResetToken, permissionsSignature]);

    const [diagnosticsConfirm, setDiagnosticsConfirm] = useState(false);

    async function submitModel(): Promise<void> {
        setModelError(null);
        if (!provider) {
            return;
        }
        if (models.length === 0) {
            setModelError("至少保留一个模型");
            return;
        }
        if (baseUrl.trim() && !isHttpUrl(baseUrl.trim())) {
            setModelError("Base URL 必须是 http/https 地址");
            return;
        }
        if (apiKeyEnv.trim() && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(apiKeyEnv.trim())) {
            setModelError("环境变量名只能包含字母、数字和下划线，且不能以数字开头");
            return;
        }
        if (makeDefault && !models.includes(defaultModel)) {
            setModelError("默认模型必须包含在模型列表中");
            return;
        }
        const providerPatch: ProviderConfigPatch = {
            type,
            baseUrl: baseUrl.trim() ? baseUrl.trim() : null,
            models,
            apiKeyEnv: apiKeyEnv.trim() ? apiKeyEnv.trim() : null,
            enabled,
        };
        const request: ConfigUpdateRequest = {
            providers: { [providerId]: providerPatch },
        };
        if (makeDefault) {
            request.defaultProvider = providerId;
            request.defaultModel = defaultModel;
        }
        if (clearSecret) {
            request.apiKey = { providerId, action: "clear" };
        } else if (apiKeyDraft.trim()) {
            request.apiKey = { providerId, action: "set", value: apiKeyDraft.trim() };
        }
        const error = await shell.saveConfig(request);
        if (error) {
            setModelError(`${error.code}：${error.detail ?? error.message}`);
            return;
        }
        setApiKeyDraft("");
        setClearSecret(false);
    }

    async function submitPermissions(): Promise<void> {
        setPermissionError(null);
        if (permissionMode === "yolo" && !yoloConfirmed) {
            setPermissionError("启用「全部自动」前请先勾选确认");
            return;
        }
        if (allowPaths.length > 50) {
            setPermissionError("允许目录不能超过 50 个");
            return;
        }
        if (allowRules.length > 100 || denyRules.length > 100) {
            setPermissionError("允许或拒绝规则不能超过 100 条");
            return;
        }
        const error = await shell.saveConfig({
            permissions: {
                mode: permissionMode,
                allowPaths,
                allow: allowRules,
                deny: denyRules,
            },
        });
        if (error) {
            setPermissionError(`${error.code}：${error.detail ?? error.message}`);
            return;
        }
        setYoloConfirmed(false);
    }

    async function submitDiagnostics(): Promise<void> {
        const saved = await shell.exportDiagnostics();
        if (saved) {
            setDiagnosticsConfirm(false);
        }
    }

    return (
        <Modal
            title="设置"
            subtitle="配置保存在本机；密钥只写入系统安全存储或环境变量，界面与诊断包都不会显示明文。"
            onClose={shell.closeOverlay}
            width="xl"
            testId="settings-dialog"
            footer={
                <button type="button" className="mc-button mc-button--primary" onClick={shell.closeOverlay}>
                    完成
                </button>
            }
        >
            <div className="mc-settings">
                <div className="mc-settings__nav" role="tablist" aria-label="设置分组" aria-orientation="vertical">
                    {TABS.map((entry) => (
                        <button
                            key={entry.id}
                            type="button"
                            role="tab"
                            id={`settings-tab-${entry.id}`}
                            aria-selected={tab === entry.id}
                            aria-controls={`settings-panel-${entry.id}`}
                            className={`mc-settings__nav-item${tab === entry.id ? " is-active" : ""}`}
                            onClick={() => setTab(entry.id)}
                        >
                            {entry.label}
                        </button>
                    ))}
                    {readOnly ? <p className="mc-settings__readonly">配置为只读</p> : null}
                </div>

                <div
                    className="mc-settings__panel"
                    role="tabpanel"
                    id={`settings-panel-${tab}`}
                    aria-labelledby={`settings-tab-${tab}`}
                >
                    {tab === "model" ? (
                        <section className="mc-settings__section">
                            <h3>Provider 与模型</h3>
                            {publicConfig && provider ? (
                                <>
                                    <div className="mc-setting-row">
                                        <div>
                                            <strong>
                                                {publicConfig.defaultProvider} · {publicConfig.defaultModel}
                                            </strong>
                                            <p>
                                                上下文{" "}
                                                {modelSettings?.contextWindow
                                                    ? `${new Intl.NumberFormat("zh-CN").format(modelSettings.contextWindow)} tokens`
                                                    : "未标注"}{" "}
                                                · 推理 {modelSettings?.reasoningEffort ?? "默认"} · 输入{" "}
                                                {modalityLabel(modelSettings?.modalities.input)} · 输出{" "}
                                                {modalityLabel(modelSettings?.modalities.output)}
                                            </p>
                                        </div>
                                        <span
                                            className={`mc-status-text${
                                                provider.apiKeySource === "none" ||
                                                provider.apiKeySource === "unavailable"
                                                    ? " mc-status-text--warning"
                                                    : " mc-status-text--ok"
                                            }`}
                                        >
                                            密钥：{secretSourceLabel(provider.apiKeySource)}
                                            {provider.apiKeyMasked ? `（${provider.apiKeyMasked}）` : ""}
                                        </span>
                                    </div>

                                    <label className="mc-field">
                                        <span>Provider</span>
                                        <select
                                            value={providerId}
                                            onChange={(event) => setProviderId(event.target.value)}
                                            disabled={modelDirty || Boolean(shell.pending)}
                                        >
                                            {providerIds.map((id) => (
                                                <option key={id} value={id}>
                                                    {id}
                                                    {id === publicConfig.defaultProvider ? "（默认）" : ""}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                    {modelDirty ? (
                                        <p className="mc-hint">
                                            <Info size={13} aria-hidden="true" />
                                            切换 Provider 前请先保存或撤销当前修改。
                                        </p>
                                    ) : null}

                                    <div className="mc-settings__grid">
                                        <label className="mc-field">
                                            <span>类型</span>
                                            <select
                                                value={type}
                                                onChange={(event) => setType(event.target.value as ProviderTypeView)}
                                                disabled={readOnly || Boolean(shell.pending)}
                                            >
                                                <option value="openai-compatible">OpenAI 兼容</option>
                                                <option value="anthropic">Anthropic</option>
                                            </select>
                                        </label>
                                        <label className="mc-field">
                                            <span>Base URL</span>
                                            <input
                                                value={baseUrl}
                                                onChange={(event) => setBaseUrl(event.target.value)}
                                                placeholder="https://api.example.com/v1"
                                                disabled={readOnly || Boolean(shell.pending)}
                                            />
                                        </label>
                                    </div>

                                    <label className="mc-field">
                                        <span>模型（逗号或换行分隔）</span>
                                        <textarea
                                            rows={2}
                                            value={modelsText}
                                            onChange={(event) => {
                                                const nextText = event.target.value;
                                                setModelsText(nextText);
                                                const nextModels = parseModels(nextText);
                                                if (makeDefault && !nextModels.includes(defaultModel)) {
                                                    setDefaultModel(nextModels[0] ?? "");
                                                }
                                            }}
                                            placeholder="deepseek-v4-flash, deepseek-chat"
                                            disabled={readOnly || Boolean(shell.pending)}
                                        />
                                    </label>

                                    <div className="mc-settings__grid">
                                        <label className="mc-field">
                                            <span>默认模型</span>
                                            <select
                                                value={defaultModel}
                                                onChange={(event) => setDefaultModel(event.target.value)}
                                                disabled={readOnly || !makeDefault || Boolean(shell.pending)}
                                            >
                                                {models.map((model) => (
                                                    <option key={model} value={model}>
                                                        {model}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="mc-field">
                                            <span>API Key 环境变量</span>
                                            <input
                                                value={apiKeyEnv}
                                                onChange={(event) => setApiKeyEnv(event.target.value)}
                                                placeholder="例如 HEDU_API_KEY"
                                                disabled={readOnly || Boolean(shell.pending)}
                                            />
                                        </label>
                                    </div>

                                    <label className="mc-settings__check">
                                        <input
                                            type="checkbox"
                                            checked={makeDefault}
                                            onChange={(event) => {
                                                const checked = event.target.checked;
                                                setMakeDefault(checked);
                                                if (checked && !models.includes(defaultModel)) {
                                                    setDefaultModel(models[0] ?? "");
                                                }
                                            }}
                                            disabled={readOnly || isCurrentDefault || Boolean(shell.pending)}
                                        />
                                        <span>
                                            {isCurrentDefault ? "当前默认 Provider" : "保存后设为默认 Provider"}
                                        </span>
                                    </label>
                                    <label className="mc-settings__check">
                                        <input
                                            type="checkbox"
                                            checked={enabled}
                                            onChange={(event) => setEnabled(event.target.checked)}
                                            disabled={readOnly || Boolean(shell.pending)}
                                        />
                                        <span>启用此 Provider</span>
                                    </label>

                                    <div className="mc-settings__secret">
                                        <div>
                                            <strong>API Key</strong>
                                            <p>
                                                当前来源：{secretSourceLabel(provider.apiKeySource)}
                                                {provider.apiKeyEnv ? `；环境变量 ${provider.apiKeyEnv} 优先` : ""}
                                                。保存的密钥只会加密写入 secrets.json。
                                            </p>
                                        </div>
                                        <label className="mc-field">
                                            <span>API Key</span>
                                            <input
                                                type="password"
                                                value={apiKeyDraft}
                                                onChange={(event) => {
                                                    setApiKeyDraft(event.target.value);
                                                    if (event.target.value) {
                                                        setClearSecret(false);
                                                    }
                                                }}
                                                placeholder="输入新密钥；留空表示不修改"
                                                autoComplete="off"
                                                disabled={readOnly || clearSecret || Boolean(shell.pending)}
                                            />
                                        </label>
                                        <label className="mc-settings__check">
                                            <input
                                                type="checkbox"
                                                checked={clearSecret}
                                                onChange={(event) => {
                                                    setClearSecret(event.target.checked);
                                                    if (event.target.checked) {
                                                        setApiKeyDraft("");
                                                    }
                                                }}
                                                disabled={readOnly || Boolean(shell.pending)}
                                            />
                                            <span>清除安全存储中的密钥（环境变量仍优先）</span>
                                        </label>
                                    </div>

                                    <div className="mc-setting-row">
                                        <div>
                                            <strong>连接测试</strong>
                                            <p>发送一条最小流式请求，只验证鉴权、模型名与流式链路。</p>
                                        </div>
                                        <button
                                            type="button"
                                            className="mc-button mc-button--ghost"
                                            onClick={() => void shell.testProvider(providerId)}
                                            disabled={modelDirty || Boolean(shell.pending) || readOnly}
                                            title={modelDirty ? "请先保存修改再测试" : undefined}
                                        >
                                            {shell.pending === "测试模型连接" ? "测试中…" : "测试连接"}
                                        </button>
                                    </div>
                                    {modelDirty ? (
                                        <p className="mc-hint">
                                            <Info size={13} aria-hidden="true" />
                                            有未保存的修改；保存后才能测试连接。
                                        </p>
                                    ) : null}
                                    {testResult ? (
                                        <p
                                            className={`mc-settings__test${
                                                testResult.ok ? " mc-settings__test--ok" : " mc-settings__test--error"
                                            }`}
                                            role={testResult.ok ? "status" : "alert"}
                                        >
                                            {testResult.ok
                                                ? "连接正常"
                                                : `连接失败（${testResult.code ?? "E_INTERNAL"}）`}{" "}
                                            · {testResult.latencyMs} ms · {testResult.message}
                                        </p>
                                    ) : null}
                                    {modelError ? (
                                        <p className="mc-form-error" role="alert">
                                            <AlertCircle size={14} aria-hidden="true" />
                                            {modelError}
                                        </p>
                                    ) : null}

                                    <div className="mc-settings__actions">
                                        <button
                                            type="button"
                                            className="mc-button mc-button--ghost"
                                            onClick={() => setModelResetToken((value) => value + 1)}
                                            disabled={!modelDirty || Boolean(shell.pending)}
                                        >
                                            撤销修改
                                        </button>
                                        <button
                                            type="button"
                                            className="mc-button mc-button--primary"
                                            onClick={() => void submitModel()}
                                            disabled={readOnly || Boolean(shell.pending)}
                                        >
                                            {shell.pending === "保存设置" ? "保存中…" : "保存模型设置"}
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <p>配置尚未加载；请检查 config.json 或重启应用。</p>
                            )}
                        </section>
                    ) : null}

                    {tab === "permissions" ? (
                        <section className="mc-settings__section">
                            <h3>权限</h3>
                            <p className="mc-hint">
                                <Info size={13} aria-hidden="true" />
                                权限规则将在 M3 工具执行时生效；当前版本先保存配置，不会自动执行文件或命令。
                            </p>
                            <fieldset className="mc-choice-group">
                                <legend>默认权限模式</legend>
                                {PERMISSION_OPTIONS.map((option) => (
                                    <label
                                        key={option.value}
                                        className={`mc-choice${permissionMode === option.value ? " is-selected" : ""}`}
                                    >
                                        <input
                                            type="radio"
                                            name="permission-mode"
                                            value={option.value}
                                            checked={permissionMode === option.value}
                                            onChange={() => {
                                                setPermissionMode(option.value);
                                                setYoloConfirmed(false);
                                            }}
                                            disabled={readOnly || Boolean(shell.pending)}
                                        />
                                        <span>
                                            <strong>{option.label}</strong>
                                            <span>{option.description}</span>
                                        </span>
                                    </label>
                                ))}
                            </fieldset>
                            {permissionMode === "yolo" ? (
                                <label className="mc-settings__confirm">
                                    <input
                                        type="checkbox"
                                        checked={yoloConfirmed}
                                        onChange={(event) => setYoloConfirmed(event.target.checked)}
                                        disabled={readOnly || Boolean(shell.pending)}
                                    />
                                    <span>
                                        我了解「全部自动」会跳过权限确认，并愿意承担在工作区执行写入或命令的风险。
                                    </span>
                                </label>
                            ) : null}
                            <label className="mc-field">
                                <span>额外允许目录（每行一个）</span>
                                <textarea
                                    rows={3}
                                    value={allowPathsText}
                                    onChange={(event) => setAllowPathsText(event.target.value)}
                                    placeholder="例如 D:\design\shared"
                                    disabled={readOnly || Boolean(shell.pending)}
                                />
                            </label>
                            <label className="mc-field">
                                <span>允许的工具或命令规则（每行一个）</span>
                                <textarea
                                    rows={3}
                                    value={allowText}
                                    onChange={(event) => setAllowText(event.target.value)}
                                    placeholder="例如 fs.read"
                                    disabled={readOnly || Boolean(shell.pending)}
                                />
                            </label>
                            <label className="mc-field">
                                <span>拒绝的工具或命令规则（每行一个）</span>
                                <textarea
                                    rows={3}
                                    value={denyText}
                                    onChange={(event) => setDenyText(event.target.value)}
                                    placeholder="例如 shell.exec"
                                    disabled={readOnly || Boolean(shell.pending)}
                                />
                            </label>
                            {permissionError ? (
                                <p className="mc-form-error" role="alert">
                                    <AlertCircle size={14} aria-hidden="true" />
                                    {permissionError}
                                </p>
                            ) : null}
                            <div className="mc-settings__actions">
                                <button
                                    type="button"
                                    className="mc-button mc-button--ghost"
                                    onClick={() => setPermissionResetToken((value) => value + 1)}
                                    disabled={!permissionDirty || Boolean(shell.pending)}
                                >
                                    撤销修改
                                </button>
                                <button
                                    type="button"
                                    className="mc-button mc-button--primary"
                                    onClick={() => void submitPermissions()}
                                    disabled={readOnly || Boolean(shell.pending)}
                                >
                                    {shell.pending === "保存设置" ? "保存中…" : "保存权限"}
                                </button>
                            </div>
                        </section>
                    ) : null}

                    {tab === "appearance" ? (
                        <>
                            <section className="mc-settings__section">
                                <h3>外观</h3>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>主题</strong>
                                        <p>立即生效；跟随系统时监听系统深浅色变化。</p>
                                    </div>
                                    <fieldset className="mc-segmented" aria-label="主题">
                                        {THEME_OPTIONS.map((option) => {
                                            const Icon = option.icon;
                                            return (
                                                <button
                                                    key={option.value}
                                                    type="button"
                                                    className={`mc-segmented__item${
                                                        shell.preferences.theme === option.value ? " is-active" : ""
                                                    }`}
                                                    aria-pressed={shell.preferences.theme === option.value}
                                                    title={themeLabel(option.value)}
                                                    onClick={() =>
                                                        void shell.updatePreferences({ theme: option.value })
                                                    }
                                                >
                                                    <Icon size={14} aria-hidden="true" />
                                                    {option.label}
                                                </button>
                                            );
                                        })}
                                    </fieldset>
                                </div>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>密度</strong>
                                        <p>紧凑模式会缩小列表与控件间距。</p>
                                    </div>
                                    <fieldset className="mc-segmented" aria-label="密度">
                                        {DENSITY_OPTIONS.map((option) => (
                                            <button
                                                key={option.value}
                                                type="button"
                                                className={`mc-segmented__item${
                                                    shell.preferences.density === option.value ? " is-active" : ""
                                                }`}
                                                aria-pressed={shell.preferences.density === option.value}
                                                onClick={() => void shell.updatePreferences({ density: option.value })}
                                            >
                                                {option.label}
                                            </button>
                                        ))}
                                    </fieldset>
                                </div>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>默认总图视图</strong>
                                        <p>重新打开工作区并完成加载后恢复；新安装或偏好缺失时为总览。</p>
                                    </div>
                                    <fieldset className="mc-segmented" aria-label="默认总图视图">
                                        {MAP_VIEWS.map((option) => (
                                            <button
                                                key={option.id}
                                                type="button"
                                                className={`mc-segmented__item${
                                                    shell.preferences.mapView === option.id ? " is-active" : ""
                                                }`}
                                                aria-pressed={shell.preferences.mapView === option.id}
                                                title={option.hint}
                                                onClick={() => void shell.updatePreferences({ mapView: option.id })}
                                                data-testid={`settings-map-view-${option.id}`}
                                            >
                                                {option.label}
                                            </button>
                                        ))}
                                    </fieldset>
                                </div>
                            </section>

                            <section className="mc-settings__section">
                                <h3>布局</h3>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>左侧栏</strong>
                                        <p>收起后保留 56px 图标栏，快捷键 Ctrl+B。</p>
                                    </div>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        aria-pressed={!shell.preferences.sidebarCollapsed}
                                        onClick={() =>
                                            void shell.updatePreferences({
                                                sidebarCollapsed: !shell.preferences.sidebarCollapsed,
                                            })
                                        }
                                    >
                                        {shell.preferences.sidebarCollapsed ? "展开左侧栏" : "收起左侧栏"}
                                    </button>
                                </div>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>右侧栏</strong>
                                        <p>显示上下文、用量、产物与总图摘要。</p>
                                    </div>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        aria-pressed={shell.preferences.inspectorOpen}
                                        onClick={() =>
                                            void shell.updatePreferences({
                                                inspectorOpen: !shell.preferences.inspectorOpen,
                                            })
                                        }
                                    >
                                        {shell.preferences.inspectorOpen ? "隐藏右侧栏" : "显示右侧栏"}
                                    </button>
                                </div>
                            </section>
                        </>
                    ) : null}

                    {tab === "data" ? (
                        <>
                            <section className="mc-settings__section">
                                <h3>数据目录</h3>
                                <dl className="mc-kv">
                                    <dt>应用数据</dt>
                                    <dd className="mc-kv__path" title={shell.info?.dataDir}>
                                        {shell.info?.dataDir ?? "—"}
                                    </dd>
                                    <dt>配置文件</dt>
                                    <dd>
                                        <code>config.json</code>；密钥加密保存在 <code>secrets.json</code>
                                    </dd>
                                    <dt>偏好文件</dt>
                                    <dd>
                                        <code>preferences.json</code>（v2）
                                    </dd>
                                </dl>
                                <div className="mc-settings__actions">
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={() => void shell.showDataDir()}
                                    >
                                        <FolderOpen size={14} aria-hidden="true" />
                                        在文件管理器中显示
                                    </button>
                                </div>
                            </section>

                            <section className="mc-settings__section">
                                <h3>诊断包</h3>
                                <div className="mc-setting-row">
                                    <div>
                                        <strong>导出脱敏诊断包</strong>
                                        <p>
                                            包含版本、平台、配置（不含密钥）、偏好、配置告警与工作区数量；不包含会话正文、工具输出或工作区文件。
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        className="mc-button mc-button--ghost"
                                        onClick={() => setDiagnosticsConfirm(true)}
                                        disabled={diagnosticsConfirm || Boolean(shell.pending)}
                                    >
                                        <Download size={14} aria-hidden="true" />
                                        导出诊断包…
                                    </button>
                                </div>
                                {diagnosticsConfirm ? (
                                    <div className="mc-settings__confirm mc-settings__confirm--stack">
                                        <p>
                                            诊断包会保存为 ZIP（<code>diagnostics.json</code>
                                            ）。导出前请确认不包含你不想分享的路径信息。
                                        </p>
                                        <div className="mc-settings__actions">
                                            <button
                                                type="button"
                                                className="mc-button mc-button--ghost"
                                                onClick={() => setDiagnosticsConfirm(false)}
                                                disabled={Boolean(shell.pending)}
                                            >
                                                取消
                                            </button>
                                            <button
                                                type="button"
                                                className="mc-button mc-button--primary"
                                                onClick={() => void submitDiagnostics()}
                                                disabled={Boolean(shell.pending)}
                                            >
                                                {shell.pending === "导出诊断包" ? "正在生成…" : "确认导出"}
                                            </button>
                                        </div>
                                    </div>
                                ) : null}
                            </section>
                        </>
                    ) : null}

                    {tab === "about" ? (
                        <>
                            <section className="mc-settings__section">
                                <h3>应用信息</h3>
                                <dl className="mc-kv">
                                    <dt>版本</dt>
                                    <dd>{shell.info?.version ?? "未连接"}</dd>
                                    <dt>平台</dt>
                                    <dd>{shell.info?.platform ?? "—"}</dd>
                                    <dt>Electron</dt>
                                    <dd>{shell.info?.electronVersion ?? "—"}</dd>
                                    <dt>Chromium</dt>
                                    <dd>{shell.info?.chromiumVersion ?? "—"}</dd>
                                    <dt>Node</dt>
                                    <dd>{shell.info?.nodeVersion ?? "—"}</dd>
                                    <dt>IPC</dt>
                                    <dd>v{shell.info?.ipcVersion ?? "—"}</dd>
                                </dl>
                            </section>

                            <section className="mc-settings__section">
                                <h3>配置状态</h3>
                                <dl className="mc-kv">
                                    <dt>状态</dt>
                                    <dd>{snapshot?.status ?? "未加载"}</dd>
                                    <dt>只读</dt>
                                    <dd>{readOnly ? "是（配置来自更高版本）" : "否"}</dd>
                                </dl>
                                {snapshot?.warnings.length ? (
                                    <ul className="mc-settings__warnings" aria-label="配置告警">
                                        {snapshot.warnings.map((warning, index) => (
                                            <li key={`${warning.code}-${warning.path ?? index}`}>
                                                <span>{warning.code}</span>
                                                {warning.message}
                                                {warning.path ? <code>{warning.path}</code> : null}
                                            </li>
                                        ))}
                                    </ul>
                                ) : (
                                    <p className="mc-hint">
                                        <Check size={13} aria-hidden="true" />
                                        没有配置告警。
                                    </p>
                                )}
                            </section>

                            <section className="mc-settings__section">
                                <h3>隐私与更新</h3>
                                <p className="mc-hint">
                                    <ShieldCheck size={13} aria-hidden="true" />
                                    本地优先，无遥测上报；密钥只保存在系统安全存储或环境变量中。检查更新将在后续版本提供。
                                </p>
                            </section>
                        </>
                    ) : null}
                </div>
            </div>
        </Modal>
    );
}
