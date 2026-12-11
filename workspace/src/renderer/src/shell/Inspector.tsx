import {
    Database,
    Folder,
    Info,
    LayoutGrid,
    Lock,
    MessageSquare,
    Network,
    PanelRightClose,
    Route,
    Settings,
    ShieldCheck,
} from "lucide-react";
import type { WorkspaceDetail } from "../../../shared/ipc";
import { MapNodeInspector } from "../map/MapNodeInspector";
import { kindLabel } from "./format";
import type { ShellController } from "./use-shell";

interface InspectorProps {
    shell: ShellController;
}

const STATUS_LABEL: Record<WorkspaceDetail["metadataStatus"], string> = {
    missing: "未初始化",
    loaded: "已加载",
    repaired: "已修复",
    corrupt: "元数据损坏",
    future: "版本过新",
};

export function Inspector({ shell }: InspectorProps) {
    const active = shell.active;
    const isMap = active?.kind === "design" && shell.route.tab === "map";

    return (
        <aside className="mc-inspector" data-testid="inspector" aria-label="上下文与检查器">
            <header className="mc-inspector__head">
                <h2>{isMap ? "节点检查器" : "上下文"}</h2>
                <button
                    type="button"
                    className="mc-icon-button mc-icon-button--small"
                    aria-label="隐藏右侧栏"
                    title="隐藏右侧栏（Ctrl+Shift+I）"
                    onClick={shell.toggleInspector}
                >
                    <PanelRightClose size={16} aria-hidden="true" />
                </button>
            </header>

            <div className="mc-inspector__scroll">
                {!active ? <WelcomeInspector shell={shell} /> : null}
                {active && isMap ? <MapInspector active={active} /> : null}
                {active && !isMap ? <WorkspaceInspector shell={shell} active={active} /> : null}
            </div>
        </aside>
    );
}

function WelcomeInspector({ shell }: { shell: ShellController }) {
    return (
        <>
            <section className="mc-inspector__section">
                <h3>开始使用</h3>
                <ol className="mc-checklist">
                    <li className="is-done">
                        <span aria-hidden="true">1</span>
                        打开 MindCode 桌面外壳
                    </li>
                    <li>
                        <span aria-hidden="true">2</span>
                        创建工作区或打开本地目录
                    </li>
                    <li>
                        <span aria-hidden="true">3</span>在设置中确认模型并测试连接
                    </li>
                </ol>
            </section>

            <section className="mc-inspector__section">
                <h3>当前状态</h3>
                <dl className="mc-kv">
                    <dt>主进程</dt>
                    <dd>{shell.info ? `已连接 · IPC v${shell.info.ipcVersion}` : "未连接"}</dd>
                    <dt>版本</dt>
                    <dd>{shell.info?.version ?? "—"}</dd>
                    <dt>数据目录</dt>
                    <dd className="mc-kv__path" title={shell.info?.dataDir}>
                        {shell.info?.dataDir ?? "—"}
                    </dd>
                </dl>
            </section>

            <section className="mc-inspector__section">
                <h3>提示</h3>
                <p className="mc-inspector__note">
                    <Info size={13} aria-hidden="true" />
                    右侧栏会随工作区切换为上下文、用量与产物；总图页显示节点检查器。
                </p>
                <button type="button" className="mc-link-button" onClick={() => shell.setOverlay("settings")}>
                    <Settings size={14} aria-hidden="true" />
                    打开外观与布局设置
                </button>
            </section>
        </>
    );
}

function WorkspaceInspector({ shell, active }: { shell: ShellController; active: WorkspaceDetail }) {
    const snapshot = shell.config?.config;
    return (
        <>
            <section className="mc-inspector__section">
                <div className="mc-inspector__section-head">
                    <h3>工作区</h3>
                    <span className={`mc-badge mc-badge--${active.kind}`}>{kindLabel(active.kind)}</span>
                </div>
                <div className="mc-inspector__name">{active.name}</div>
                <dl className="mc-kv">
                    <dt>状态</dt>
                    <dd>
                        {active.readOnly ? (
                            <span className="mc-status-text mc-status-text--warning">
                                <Lock size={12} aria-hidden="true" />
                                {active.lockLost ? "锁已接管" : "只读"}
                            </span>
                        ) : (
                            <span className="mc-status-text mc-status-text--ok">可写</span>
                        )}
                    </dd>
                    <dt>元数据</dt>
                    <dd>{STATUS_LABEL[active.metadataStatus]}</dd>
                    <dt>信任</dt>
                    <dd>
                        {active.trusted ? (
                            <span className="mc-status-text mc-status-text--ok">
                                <ShieldCheck size={12} aria-hidden="true" />
                                已信任
                            </span>
                        ) : (
                            <span className="mc-status-text mc-status-text--muted">待确认</span>
                        )}
                    </dd>
                    <dt>路径</dt>
                    <dd className="mc-kv__path" title={active.path}>
                        {active.path}
                    </dd>
                </dl>
            </section>

            <section className="mc-inspector__section">
                <h3>会话</h3>
                <dl className="mc-kv">
                    <dt>当前</dt>
                    <dd>尚未创建会话</dd>
                    <dt>模型</dt>
                    <dd>{snapshot ? `${snapshot.defaultProvider} · ${snapshot.defaultModel}` : "未配置"}</dd>
                    <dt>模式</dt>
                    <dd>plan</dd>
                    <dt>用量</dt>
                    <dd>—</dd>
                </dl>
                <p className="mc-inspector__note">
                    <MessageSquare size={13} aria-hidden="true" />
                    会话列表、token 与成本将在 M2 / M3 填充。
                </p>
            </section>

            <section className="mc-inspector__section">
                <h3>产物</h3>
                <p className="mc-inspector__empty">
                    <Folder size={15} aria-hidden="true" />
                    对话附件、导出文件与工具产物会显示在这里。
                </p>
            </section>

            <MapSummary shell={shell} active={active} />
        </>
    );
}

function MapInspector({ active }: { active: WorkspaceDetail }) {
    return <MapNodeInspector workspacePath={active.path} readOnlyHint={active.readOnly} />;
}

function MapSummary({ shell, active }: { shell: ShellController; active: WorkspaceDetail }) {
    if (active.kind === "plain") {
        return (
            <section className="mc-inspector__section">
                <h3>总图</h3>
                <p className="mc-inspector__empty">
                    <Route size={15} aria-hidden="true" />
                    普通工作区没有总图。升级后会备份 metadata，并创建三个固定分支。
                </p>
                <button
                    type="button"
                    className="mc-button mc-button--ghost mc-button--block"
                    onClick={() => shell.setOverlay("upgrade")}
                >
                    升级为设计工作区
                </button>
            </section>
        );
    }

    return (
        <section className="mc-inspector__section">
            <h3>总图摘要</h3>
            <dl className="mc-kv">
                <dt>Revision</dt>
                <dd>0 · 已保存</dd>
                <dt>根节点</dt>
                <dd>1</dd>
            </dl>
            <ul className="mc-branch-summary">
                <li>
                    <span className="mc-kind-dot mc-kind-dot--function" aria-hidden="true" />
                    <LayoutGrid size={13} aria-hidden="true" />
                    功能模型
                    <strong>0</strong>
                </li>
                <li>
                    <span className="mc-kind-dot mc-kind-dot--entry" aria-hidden="true" />
                    <Route size={13} aria-hidden="true" />
                    入口模型
                    <strong>0</strong>
                </li>
                <li>
                    <span className="mc-kind-dot mc-kind-dot--table" aria-hidden="true" />
                    <Database size={13} aria-hidden="true" />
                    库表模型
                    <strong>0</strong>
                </li>
            </ul>
            <button
                type="button"
                className="mc-link-button"
                onClick={() => shell.setRoute({ view: "workspace", tab: "map" })}
            >
                <Network size={14} aria-hidden="true" />
                打开总图预览
            </button>
        </section>
    );
}
