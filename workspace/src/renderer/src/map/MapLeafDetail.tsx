import { Check, ChevronRight, ListChecks, Pencil, Plus, Trash2, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
    firstChildOfType,
    listFunctionPointTexts,
    listFunctionPoints,
    splitFunctionPointLines,
} from "../../../design/function-point";
import type { MapDocument, MapNode, MapOp } from "../../../design/types";
import { listUiLayouts, listUiMethods, listUiTexts } from "../../../design/ui-structure";
import { mapNodeTypeLabel } from "./map-edit";
import { createMapNodeId } from "./map-node-actions";
import { mapUiActions, useMapUi } from "./map-ui-store";

interface MapLeafDetailProps {
    workspacePath: string;
    editable: boolean;
    onClose: () => void;
}

function functionPointSummary(document: MapDocument, point: MapNode): string {
    const brief = firstChildOfType(document, point.id, "functionBrief");
    const criteria = firstChildOfType(document, point.id, "acceptanceCriteria");
    const criteriaCount = criteria ? listFunctionPointTexts(document, criteria.id).length : 0;
    const briefText = brief?.meta.description.trim() ?? "";
    return `${briefText || "暂未填写简述"} · ${criteriaCount} 条验收标准`;
}

function contentLines(value: string): string[] {
    return splitFunctionPointLines(value);
}

function ContentPreview({ value, empty }: { value: string; empty: string }): ReactNode {
    const lines = contentLines(value);
    if (lines.length === 0) {
        return <p className="mc-map-leaf__empty">{empty}</p>;
    }
    if (lines.length === 1) {
        return <p className="mc-map-leaf__text">{lines[0]}</p>;
    }
    return (
        <ul className="mc-map-leaf__lines">
            {lines.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
            ))}
        </ul>
    );
}

interface ContentEditorProps {
    label: string;
    value: string;
    rows?: number;
    placeholder?: string;
    editable: boolean;
    saving: boolean;
    onSave: (value: string) => Promise<boolean>;
}

function ContentEditor({
    label,
    value,
    rows = 3,
    placeholder,
    editable,
    saving,
    onSave,
}: ContentEditorProps): ReactNode {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(value);

    const begin = (): void => {
        setDraft(value);
        setEditing(true);
    };

    const save = async (): Promise<void> => {
        const saved = await onSave(draft.trim());
        if (saved) {
            setEditing(false);
        }
    };

    return (
        <section className="mc-map-leaf__field" data-testid={`map-leaf-field-${label}`}>
            <div className="mc-map-leaf__field-head">
                <span>{label}</span>
                {editable && !editing ? (
                    <button
                        type="button"
                        className="mc-link-button"
                        onClick={begin}
                        data-testid={`map-leaf-edit-${label}`}
                    >
                        <Pencil size={12} aria-hidden="true" />
                        编辑
                    </button>
                ) : null}
            </div>
            {editing ? (
                <>
                    <textarea
                        className="mc-map-leaf__textarea"
                        rows={rows}
                        value={draft}
                        placeholder={placeholder}
                        onChange={(event) => setDraft(event.target.value)}
                    />
                    <div className="mc-map-leaf__actions">
                        <button
                            type="button"
                            className="mc-button mc-button--primary"
                            disabled={saving}
                            onClick={() => void save()}
                        >
                            保存
                        </button>
                        <button
                            type="button"
                            className="mc-button mc-button--ghost"
                            disabled={saving}
                            onClick={() => setEditing(false)}
                        >
                            取消
                        </button>
                    </div>
                </>
            ) : (
                <ContentPreview value={value} empty="待填写" />
            )}
        </section>
    );
}

interface CriterionRowProps {
    item: MapNode;
    index: number;
    editable: boolean;
    saving: boolean;
    /** 行类型文案，用于按钮的无障碍标签。 */
    kindLabel?: string;
    onSave: (name: string) => Promise<boolean>;
    onDelete: () => void;
}

function CriterionRow({
    item,
    index,
    editable,
    saving,
    kindLabel = "验收标准",
    onSave,
    onDelete,
}: CriterionRowProps): ReactNode {
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState(item.name);
    const [confirmDelete, setConfirmDelete] = useState(false);

    const save = async (): Promise<void> => {
        const text = draft.trim();
        if (!text) {
            return;
        }
        if (text === item.name) {
            setEditing(false);
            return;
        }
        const saved = await onSave(text);
        if (saved) {
            setEditing(false);
        }
    };

    return (
        <li className="mc-map-leaf__criterion" data-testid="map-leaf-criterion">
            <span className="mc-map-leaf__criterion-index">{index + 1}</span>
            {editing ? (
                <textarea
                    className="mc-map-leaf__criterion-input"
                    rows={Math.min(10, Math.max(2, draft.split(/\r?\n/).length))}
                    value={draft}
                    aria-label={`${kindLabel}内容`}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                        if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                            event.preventDefault();
                            void save();
                        }
                        if (event.key === "Escape") {
                            event.preventDefault();
                            setEditing(false);
                            setDraft(item.name);
                        }
                    }}
                />
            ) : (
                <span className="mc-map-leaf__criterion-text">{item.name}</span>
            )}
            {editable ? (
                <span className="mc-map-leaf__criterion-actions">
                    {editing ? (
                        <>
                            <button
                                type="button"
                                className="mc-icon-button mc-icon-button--small"
                                aria-label={`保存${kindLabel}`}
                                disabled={saving}
                                onClick={() => void save()}
                            >
                                <Check size={13} aria-hidden="true" />
                            </button>
                            <button
                                type="button"
                                className="mc-icon-button mc-icon-button--small"
                                aria-label="取消编辑"
                                onClick={() => {
                                    setEditing(false);
                                    setDraft(item.name);
                                }}
                            >
                                <X size={13} aria-hidden="true" />
                            </button>
                        </>
                    ) : (
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label={`编辑${kindLabel}`}
                            onClick={() => {
                                setDraft(item.name);
                                setEditing(true);
                            }}
                        >
                            <Pencil size={13} aria-hidden="true" />
                        </button>
                    )}
                    {confirmDelete ? (
                        <button type="button" className="mc-link-button is-danger" disabled={saving} onClick={onDelete}>
                            确认删除
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="mc-icon-button mc-icon-button--small"
                            aria-label={`删除${kindLabel}`}
                            onClick={() => setConfirmDelete(true)}
                        >
                            <Trash2 size={13} aria-hidden="true" />
                        </button>
                    )}
                </span>
            ) : null}
        </li>
    );
}

function TextSection({
    label,
    parent,
    items,
    editable,
    saving,
    placeholder,
    inputTestId,
    addTestId,
    sectionTestId,
    legacyValue,
    allowAdd = true,
    onAdd,
    onSaveItem,
    onDeleteItem,
}: {
    label: string;
    parent: MapNode | null;
    items: MapNode[];
    editable: boolean;
    saving: boolean;
    placeholder: string;
    inputTestId: string;
    addTestId: string;
    sectionTestId?: string;
    /** 旧版把正文存在固定结构节点描述里；只读展示，迁移到文本节点后不再回写。 */
    legacyValue?: string;
    /** 返回参数只默认带一个文本节点，已存在内容时不再提供新增。 */
    allowAdd?: boolean;
    onAdd: (value: string) => Promise<boolean>;
    onSaveItem: (item: MapNode, value: string) => Promise<boolean>;
    onDeleteItem: (item: MapNode) => void;
}): ReactNode {
    const [draft, setDraft] = useState("");
    const writable = editable && !saving;
    const canAdd = editable && Boolean(parent) && allowAdd;
    const submit = async (): Promise<void> => {
        const value = draft.trim();
        if (!value || !parent) {
            return;
        }
        if (await onAdd(value)) {
            setDraft("");
        }
    };

    return (
        <section className="mc-map-leaf__field" data-testid={sectionTestId ?? `map-leaf-section-${label}`}>
            <div className="mc-map-leaf__field-head">
                <span>{label}</span>
                <span className="mc-map-leaf__count">{items.length} 条</span>
            </div>
            {items.length > 0 ? (
                <ol className="mc-map-leaf__criteria">
                    {items.map((item, index) => (
                        <CriterionRow
                            key={item.id}
                            item={item}
                            index={index}
                            kindLabel={label}
                            editable={writable}
                            saving={saving}
                            onSave={(name) => onSaveItem(item, name)}
                            onDelete={() => onDeleteItem(item)}
                        />
                    ))}
                </ol>
            ) : legacyValue ? (
                <>
                    <ContentPreview value={legacyValue} empty="待填写" />
                    <p className="mc-map-leaf__hint">旧版内容仅展示；新增一条文本节点后即可继续编辑。</p>
                </>
            ) : (
                <p className="mc-map-leaf__empty">还没有内容，先新增一条。</p>
            )}
            {canAdd ? (
                <div className="mc-map-leaf__add-row">
                    <textarea
                        rows={Math.min(10, Math.max(2, draft.split(/\r?\n/).length))}
                        value={draft}
                        placeholder={`${placeholder}；Ctrl/⌘+Enter 添加`}
                        aria-label={`新增${label}`}
                        data-testid={inputTestId}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                                event.preventDefault();
                                void submit();
                            }
                        }}
                    />
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        disabled={!writable || !draft.trim()}
                        onClick={() => void submit()}
                        data-testid={addTestId}
                    >
                        <Plus size={13} aria-hidden="true" />
                        添加
                    </button>
                </div>
            ) : null}
        </section>
    );
}

function usePointOps(
    workspacePath: string,
    pointId: string,
): {
    saving: boolean;
    apply: (ops: MapOp[], message: string) => Promise<boolean>;
} {
    const [saving, setSaving] = useState(false);
    const apply = async (ops: MapOp[], message: string): Promise<boolean> => {
        setSaving(true);
        try {
            await mapUiActions.applyOps(workspacePath, ops, message, { selectId: pointId, undo: true });
            mapUiActions.openLeafView(pointId);
            return true;
        } catch {
            return false;
        } finally {
            setSaving(false);
        }
    };
    return { saving, apply };
}

function FunctionPointDetail({
    workspacePath,
    document,
    point,
    editable,
    kind = "functionPoint",
}: {
    workspacePath: string;
    document: MapDocument;
    point: MapNode;
    editable: boolean;
    kind?: "functionPoint" | "uiMethod";
}): ReactNode {
    const { saving, apply } = usePointOps(workspacePath, point.id);
    const brief = firstChildOfType(document, point.id, "functionBrief");
    const criteria = firstChildOfType(document, point.id, "acceptanceCriteria");
    const logic = firstChildOfType(document, point.id, "processingLogic");
    const criteriaItems = criteria ? listFunctionPointTexts(document, criteria.id) : [];
    const logicInput = logic ? firstChildOfType(document, logic.id, "processingInput") : null;
    const logicOutput = logic ? firstChildOfType(document, logic.id, "processingOutput") : null;
    const logicStep = logic ? firstChildOfType(document, logic.id, "processingStep") : null;
    const inputItems = logicInput ? listFunctionPointTexts(document, logicInput.id) : [];
    const outputItems = logicOutput ? listFunctionPointTexts(document, logicOutput.id) : [];
    const stepItems = logicStep ? listFunctionPointTexts(document, logicStep.id) : [];

    const addText = (parent: MapNode | null, value: string, message: string): Promise<boolean> =>
        parent
            ? apply(
                  [
                      {
                          op: "add",
                          parentId: parent.id,
                          node: {
                              id: createMapNodeId(),
                              type: "functionPointText",
                              name: value,
                          },
                      },
                  ],
                  message,
              )
            : Promise.resolve(false);

    const saveText = (item: MapNode, name: string, message: string): Promise<boolean> =>
        apply([{ op: "update", id: item.id, set: { name } }], message);

    const deleteText = (item: MapNode, message: string): void => {
        void apply([{ op: "remove", id: item.id }], message);
    };

    return (
        <div
            className="mc-map-leaf__body"
            data-testid={kind === "uiMethod" ? "map-leaf-ui-method" : "map-leaf-function-point"}
        >
            <ContentEditor
                label="简述"
                value={brief?.meta.description ?? ""}
                editable={Boolean(editable && brief)}
                saving={saving}
                placeholder={
                    kind === "uiMethod" ? "用一句话说明这个界面方法做什么。" : "用一句话说明这个功能点做什么。"
                }
                onSave={(value) =>
                    brief
                        ? apply(
                              [{ op: "update", id: brief.id, set: { meta: { description: value } } }],
                              `更新「${point.name}」的简述`,
                          )
                        : Promise.resolve(false)
                }
            />

            <TextSection
                label="验收标准"
                sectionTestId="map-leaf-acceptance"
                parent={criteria}
                items={criteriaItems}
                editable={editable}
                saving={saving}
                placeholder="输入一条验收标准，回车添加"
                inputTestId="map-leaf-criterion-input"
                addTestId="map-leaf-add-criterion"
                onAdd={(value) => addText(criteria, value, `新增验收标准「${value}」`)}
                onSaveItem={(item, name) => saveText(item, name, `更新验收标准「${item.name}」`)}
                onDeleteItem={(item) => deleteText(item, `删除验收标准「${item.name}」`)}
            />

            <details className="mc-map-leaf__logic" open data-testid="map-leaf-logic">
                <summary>
                    <ChevronRight size={14} aria-hidden="true" />
                    处理逻辑
                    <span className="mc-map-leaf__count">输入 / 返回 / 步骤</span>
                </summary>
                <div className="mc-map-leaf__logic-body">
                    <TextSection
                        label="输入参数"
                        parent={logicInput}
                        items={inputItems}
                        editable={editable}
                        saving={saving}
                        placeholder="每行一个输入参数，例如：orderId: string · 订单编号"
                        inputTestId="map-leaf-input-text-input"
                        addTestId="map-leaf-add-input-text"
                        legacyValue={logicInput?.meta.description ?? ""}
                        onAdd={(value) => addText(logicInput, value, `新增输入参数「${value}」`)}
                        onSaveItem={(item, name) => saveText(item, name, `更新输入参数「${item.name}」`)}
                        onDeleteItem={(item) => deleteText(item, `删除输入参数「${item.name}」`)}
                    />
                    <TextSection
                        label="返回参数"
                        parent={logicOutput}
                        items={outputItems}
                        editable={editable}
                        saving={saving}
                        placeholder="例如：success: boolean · 是否成功"
                        inputTestId="map-leaf-output-text-input"
                        addTestId="map-leaf-add-output-text"
                        legacyValue={logicOutput?.meta.description ?? ""}
                        allowAdd={outputItems.length === 0}
                        onAdd={(value) => addText(logicOutput, value, `新增返回参数「${value}」`)}
                        onSaveItem={(item, name) => saveText(item, name, `更新返回参数「${item.name}」`)}
                        onDeleteItem={(item) => deleteText(item, `删除返回参数「${item.name}」`)}
                    />
                    <TextSection
                        label="处理步骤"
                        parent={logicStep}
                        items={stepItems}
                        editable={editable}
                        saving={saving}
                        placeholder="用自然语言逐步描述处理逻辑，每行一步。"
                        inputTestId="map-leaf-step-text-input"
                        addTestId="map-leaf-add-step-text"
                        legacyValue={logicStep?.meta.description ?? ""}
                        onAdd={(value) => addText(logicStep, value, `新增处理步骤「${value}」`)}
                        onSaveItem={(item, name) => saveText(item, name, `更新处理步骤「${item.name}」`)}
                        onDeleteItem={(item) => deleteText(item, `删除处理步骤「${item.name}」`)}
                    />
                </div>
            </details>
        </div>
    );
}

function FunctionModuleDetail({
    document,
    moduleNode,
    editable,
}: {
    document: MapDocument;
    moduleNode: MapNode;
    editable: boolean;
}): ReactNode {
    const points = listFunctionPoints(document, moduleNode.id);
    return (
        <div className="mc-map-leaf__body" data-testid="map-leaf-function-module">
            <div className="mc-map-leaf__module-head">
                <div>
                    <span className="mc-map-leaf__count">{points.length} 个功能点</span>
                    <p className="mc-map-leaf__text">{moduleNode.meta.description || "功能模块可以包含多个功能点。"}</p>
                </div>
                {editable ? (
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={() => {
                            mapUiActions.closeLeafView();
                            mapUiActions.openNodeDialog({ kind: "add", parentId: moduleNode.id });
                        }}
                        data-testid="map-leaf-add-function-point"
                    >
                        <Plus size={13} aria-hidden="true" />
                        新增功能点
                    </button>
                ) : null}
            </div>
            {points.length > 0 ? (
                <ul className="mc-map-leaf__points" data-testid="map-leaf-function-points">
                    {points.map((point) => (
                        <li key={point.id}>
                            <button
                                type="button"
                                className="mc-map-leaf__point"
                                onClick={() => mapUiActions.openLeafView(point.id)}
                                data-testid="map-leaf-function-point-item"
                            >
                                <ListChecks size={14} aria-hidden="true" />
                                <span className="mc-map-leaf__point-name">{point.name}</span>
                                <span className="mc-map-leaf__point-summary">
                                    {functionPointSummary(document, point)}
                                </span>
                                <ChevronRight size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="mc-map-leaf__empty">还没有功能点，先新增一个。</p>
            )}
        </div>
    );
}

function UiLayoutBranch({
    document,
    layout,
}: {
    document: MapDocument;
    layout: MapNode;
}): ReactNode {
    const children = Object.values(document.nodes)
        .filter((node) => node.parentId === layout.id)
        .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
    const layoutCount = children.filter((node) => node.type === "uiLayout").length;
    const textCount = children.filter((node) => node.type === "uiText").length;
    return (
        <li className="mc-map-leaf__ui-layout" data-testid="map-leaf-ui-layout">
            <button type="button" className="mc-link-button" onClick={() => mapUiActions.select(layout.id)}>
                {layout.name}
                <span className="mc-map-leaf__count">
                    {layoutCount > 0 ? `${layoutCount} 个子结构` : ""}
                    {layoutCount > 0 && textCount > 0 ? " · " : ""}
                    {textCount > 0 ? `${textCount} 条文本` : ""}
                </span>
            </button>
            {children.length > 0 ? (
                <ul className="mc-map-leaf__ui-children">
                    {children.map((child) =>
                        child.type === "uiLayout" ? (
                            <UiLayoutBranch key={child.id} document={document} layout={child} />
                        ) : child.type === "uiText" ? (
                            <li key={child.id} className="mc-map-leaf__ui-text" data-testid="map-leaf-ui-text">
                                {child.name}
                            </li>
                        ) : null,
                    )}
                </ul>
            ) : null}
        </li>
    );
}

function UiMethodList({
    document,
    events,
    editable,
}: {
    document: MapDocument;
    events: MapNode;
    editable: boolean;
}): ReactNode {
    const methods = listUiMethods(document, events.id);
    return (
        <>
            {methods.length > 0 ? (
                <ul className="mc-map-leaf__points" data-testid="map-leaf-ui-methods">
                    {methods.map((method) => (
                        <li key={method.id}>
                            <button
                                type="button"
                                className="mc-map-leaf__point"
                                onClick={() => mapUiActions.openLeafView(method.id)}
                                data-testid="map-leaf-ui-method-item"
                            >
                                <ListChecks size={14} aria-hidden="true" />
                                <span className="mc-map-leaf__point-name">{method.name}</span>
                                <span className="mc-map-leaf__point-summary">
                                    {functionPointSummary(document, method)}
                                </span>
                                <ChevronRight size={14} aria-hidden="true" />
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className="mc-map-leaf__empty">还没有界面方法，先新增一个。</p>
            )}
            {editable ? (
                <button
                    type="button"
                    className="mc-button mc-button--ghost"
                    onClick={() => {
                        mapUiActions.closeLeafView();
                        mapUiActions.openNodeDialog({ kind: "add", parentId: events.id });
                    }}
                    data-testid="map-leaf-add-ui-method"
                >
                    <Plus size={13} aria-hidden="true" />
                    新增界面方法
                </button>
            ) : null}
        </>
    );
}

function UiEventsDetail({
    document,
    events,
    editable,
}: {
    document: MapDocument;
    events: MapNode;
    editable: boolean;
}): ReactNode {
    const methodCount = listUiMethods(document, events.id).length;
    return (
        <div className="mc-map-leaf__body" data-testid="map-leaf-ui-events">
            <div className="mc-map-leaf__module-head">
                <div>
                    <span className="mc-map-leaf__count">{methodCount} 个界面方法</span>
                    <p className="mc-map-leaf__text">
                        界面事件承载前端界面的方法；每个方法自动生成简述、验收标准与处理逻辑（输入参数/返回参数/处理步骤）。
                    </p>
                </div>
            </div>
            <UiMethodList document={document} events={events} editable={editable} />
        </div>
    );
}

function UiDetail({
    workspacePath,
    document,
    uiNode,
    editable,
}: {
    workspacePath: string;
    document: MapDocument;
    uiNode: MapNode;
    editable: boolean;
}): ReactNode {
    const { saving, apply } = usePointOps(workspacePath, uiNode.id);
    const params = firstChildOfType(document, uiNode.id, "uiParams");
    const events = firstChildOfType(document, uiNode.id, "uiEvents");
    const rules = firstChildOfType(document, uiNode.id, "uiRules");
    const input = params ? firstChildOfType(document, params.id, "uiInputParam") : null;
    const output = params ? firstChildOfType(document, params.id, "uiOutputParam") : null;
    const variable = params ? firstChildOfType(document, params.id, "uiVariable") : null;
    const inputItems = input ? listUiTexts(document, input.id) : [];
    const outputItems = output ? listUiTexts(document, output.id) : [];
    const variableItems = variable ? listUiTexts(document, variable.id) : [];
    const layouts = rules ? listUiLayouts(document, rules.id) : [];

    const addText = (parent: MapNode | null, value: string, message: string): Promise<boolean> =>
        parent
            ? apply(
                  [
                      {
                          op: "add",
                          parentId: parent.id,
                          node: {
                              id: createMapNodeId(),
                              type: "uiText",
                              name: value,
                          },
                      },
                  ],
                  message,
              )
            : Promise.resolve(false);

    const saveText = (item: MapNode, name: string, message: string): Promise<boolean> =>
        apply([{ op: "update", id: item.id, set: { name } }], message);

    const deleteText = (item: MapNode, message: string): void => {
        void apply([{ op: "remove", id: item.id }], message);
    };

    return (
        <div className="mc-map-leaf__body" data-testid="map-leaf-ui">
            <div className="mc-map-leaf__module-head">
                <div>
                    <span className="mc-map-leaf__count">参数变量</span>
                    <p className="mc-map-leaf__text">
                        输入 {inputItems.length} 条 · 返回 {outputItems.length} 条 · 界面变量 {variableItems.length} 条
                    </p>
                </div>
            </div>

            <TextSection
                label="输入参数"
                sectionTestId="map-leaf-ui-input"
                parent={input}
                items={inputItems}
                editable={editable}
                saving={saving}
                placeholder="每行一个输入参数，例如：orderId: string · 订单编号"
                inputTestId="map-leaf-ui-input-text-input"
                addTestId="map-leaf-add-ui-input-text"
                legacyValue={input?.meta.description ?? ""}
                onAdd={(value) => addText(input, value, `新增输入参数「${value}」`)}
                onSaveItem={(item, name) => saveText(item, name, `更新输入参数「${item.name}」`)}
                onDeleteItem={(item) => deleteText(item, `删除输入参数「${item.name}」`)}
            />

            <TextSection
                label="返回参数"
                sectionTestId="map-leaf-ui-output"
                parent={output}
                items={outputItems}
                editable={editable}
                saving={saving}
                placeholder="例如：success: boolean · 是否成功"
                inputTestId="map-leaf-ui-output-text-input"
                addTestId="map-leaf-add-ui-output-text"
                legacyValue={output?.meta.description ?? ""}
                allowAdd={outputItems.length === 0}
                onAdd={(value) => addText(output, value, `新增返回参数「${value}」`)}
                onSaveItem={(item, name) => saveText(item, name, `更新返回参数「${item.name}」`)}
                onDeleteItem={(item) => deleteText(item, `删除返回参数「${item.name}」`)}
            />

            <TextSection
                label="界面变量"
                sectionTestId="map-leaf-ui-variable"
                parent={variable}
                items={variableItems}
                editable={editable}
                saving={saving}
                placeholder="每行一个界面变量，例如：keyword: string · 查询关键字"
                inputTestId="map-leaf-ui-variable-text-input"
                addTestId="map-leaf-add-ui-variable-text"
                legacyValue={variable?.meta.description ?? ""}
                onAdd={(value) => addText(variable, value, `新增界面变量「${value}」`)}
                onSaveItem={(item, name) => saveText(item, name, `更新界面变量「${item.name}」`)}
                onDeleteItem={(item) => deleteText(item, `删除界面变量「${item.name}」`)}
            />

            <details className="mc-map-leaf__logic" open data-testid="map-leaf-ui-rules">
                <summary>
                    <ChevronRight size={14} aria-hidden="true" />
                    界面规则
                    <span className="mc-map-leaf__count">{layouts.length} 项页面结构</span>
                </summary>
                <div className="mc-map-leaf__logic-body">
                    {layouts.length > 0 ? (
                        <ul className="mc-map-leaf__ui-tree" data-testid="map-leaf-ui-layouts">
                            {layouts.map((layout) => (
                                <UiLayoutBranch key={layout.id} document={document} layout={layout} />
                            ))}
                        </ul>
                    ) : (
                        <p className="mc-map-leaf__empty">还没有页面结构，按查询栏、按钮栏、列表栏等自行新增。</p>
                    )}
                    {editable && rules ? (
                        <button
                            type="button"
                            className="mc-button mc-button--ghost"
                            onClick={() => {
                                mapUiActions.closeLeafView();
                                mapUiActions.openNodeDialog({ kind: "add", parentId: rules.id });
                            }}
                            data-testid="map-leaf-add-ui-layout"
                        >
                            <Plus size={13} aria-hidden="true" />
                            新增页面结构
                        </button>
                    ) : null}
                </div>
            </details>

            {events ? (
                <details className="mc-map-leaf__logic" open data-testid="map-leaf-ui-events">
                    <summary>
                        <ChevronRight size={14} aria-hidden="true" />
                        界面事件
                        <span className="mc-map-leaf__count">
                            {listUiMethods(document, events.id).length} 个界面方法
                        </span>
                    </summary>
                    <div className="mc-map-leaf__logic-body">
                        <UiMethodList document={document} events={events} editable={editable} />
                    </div>
                </details>
            ) : null}
        </div>
    );
}

export function MapLeafDetail({ workspacePath, editable, onClose }: MapLeafDetailProps): ReactNode {
    const ui = useMapUi();
    const node = ui.leafView && ui.document ? (ui.document.nodes[ui.leafView.nodeId] ?? null) : null;
    const document = ui.document;
    if (!node || !document) {
        return null;
    }
    const isPoint = node.type === "functionPoint";
    const isModule = node.type === "functionModule";
    const isUi = node.type === "ui";
    const isEvents = node.type === "uiEvents";
    const isMethod = node.type === "uiMethod";
    return (
        <div
            className="mc-map-leaf"
            // biome-ignore lint/a11y/useSemanticElements: 覆盖画布的详情面板保留 React 事件，使用 div 模拟模态对话框。
            role="dialog"
            aria-modal="true"
            aria-label={`${mapNodeTypeLabel(node.type)}详情`}
            data-testid="map-leaf-preview"
        >
            <div className="mc-map-leaf__head">
                <span className="mc-map-leaf__kind">{mapNodeTypeLabel(node.type)}</span>
                <strong>{node.name}</strong>
                <button
                    type="button"
                    className="mc-icon-button mc-icon-button--small"
                    aria-label="关闭详情"
                    onClick={onClose}
                >
                    <X size={13} aria-hidden="true" />
                </button>
            </div>
            {isPoint || isMethod ? (
                <FunctionPointDetail
                    key={node.id}
                    workspacePath={workspacePath}
                    document={document}
                    point={node}
                    editable={editable}
                    kind={isMethod ? "uiMethod" : "functionPoint"}
                />
            ) : isEvents ? (
                <UiEventsDetail key={node.id} document={document} events={node} editable={editable} />
            ) : isModule ? (
                <FunctionModuleDetail document={document} moduleNode={node} editable={editable} />
            ) : isUi ? (
                <UiDetail
                    key={node.id}
                    workspacePath={workspacePath}
                    document={document}
                    uiNode={node}
                    editable={editable}
                />
            ) : (
                <div className="mc-map-leaf__body">
                    <ContentPreview value={node.meta.description} empty="暂未填写说明。" />
                </div>
            )}
        </div>
    );
}
