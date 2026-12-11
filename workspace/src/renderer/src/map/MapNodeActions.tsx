import {
    AlertTriangle,
    AppWindow,
    Boxes,
    ClipboardPaste,
    Copy,
    Eye,
    Link2,
    LocateFixed,
    Pencil,
    Plus,
    Scissors,
    Trash2,
} from "lucide-react";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { isFixedStructureNodeType, isMapRefType } from "../../../design/rules";
import type { MapDocument, MapLink, MapLinkType, MapNode, MapNodeType } from "../../../design/types";
import { Modal } from "../shell/Modal";
import { toShellError } from "../shell/errors";
import { MapInstancePicker } from "./MapInstancePicker";
import type { MapDraftIssue } from "./map-edit";
import { MAP_LANES, MAP_LINK_TYPE_LABELS, MAP_NODE_TYPE_LABELS, type MapLaneId } from "./map-graph";
import {
    type MapNewNodeFields,
    buildMapCopyPlan,
    buildMapCreateLinkOp,
    buildMapCutPastePlan,
    buildMapNewNodeOps,
    buildMapRefOp,
    buildMapReferencePastePlan,
    canMapAddChild,
    createMapNodeId,
    findMapDuplicateLink,
    initialMapNewNodeFields,
    listMapChildTypeOptions,
    listMapLinkTargets,
    listMapLinkTypeOptions,
    mapDeleteImpact,
    mapPasteBlockedReason,
    mapReferencePasteType,
    validateMapLinkDraft,
    validateMapNewNodeFields,
} from "./map-node-actions";
import { mapUiActions, useMapUi } from "./map-ui-store";

export interface MapNodeActionsProps {
    workspacePath: string;
    editable: boolean;
}

const DBMS_OPTIONS = ["mysql", "postgresql", "sqlite", "sqlserver", "oracle", "mongodb"] as const;

function stringValue(value: unknown): string {
    return typeof value === "string" ? value : "";
}

function typeLabel(type: MapNodeType): string {
    return MAP_NODE_TYPE_LABELS[type] ?? type;
}

function fieldError(errors: readonly MapDraftIssue[], field: string): string | null {
    return errors.find((issue) => issue.field === field)?.message ?? null;
}

interface AddNodeDialogProps {
    document: MapDocument;
    workspacePath: string;
    parentId: string;
    presetType?: MapNodeType;
    onClose: () => void;
}

function AddNodeDialog({
    document,
    workspacePath,
    parentId,
    presetType,
    onClose,
}: AddNodeDialogProps): ReactElement | null {
    const parent = document.nodes[parentId];
    const options = useMemo(() => listMapChildTypeOptions(document, parentId), [document, parentId]);
    const enabledOptions = useMemo(() => options.filter((option) => !option.disabled), [options]);
    // 右键「引用模块/界面/功能点」直接带上类型；否则只有一个可选项时跳过选型。
    const presetOption = presetType ? enabledOptions.find((option) => option.type === presetType) : undefined;
    const soloOption = enabledOptions.length === 1 ? enabledOptions[0] : undefined;
    const initialOption = presetOption ?? soloOption;
    const [chosenType, setChosenType] = useState<MapNodeType | null>(initialOption?.type ?? null);
    const [fields, setFields] = useState<MapNewNodeFields | null>(() =>
        initialOption ? initialMapNewNodeFields(document, parentId, initialOption.type) : null,
    );
    const [errors, setErrors] = useState<MapDraftIssue[]>([]);
    const [serverError, setServerError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const tableColumns = useMemo(
        () =>
            Object.values(document.nodes)
                .filter((node) => node.parentId === parentId && node.type === "column")
                .map((node) => stringValue(node.props.name))
                .filter(Boolean),
        [document, parentId],
    );

    if (!parent || enabledOptions.length === 0) {
        return (
            <Modal title="新增子节点" onClose={onClose} width="sm" testId="map-add-dialog">
                <p className="mc-map-form__empty">当前节点没有可新增的子节点类型。</p>
            </Modal>
        );
    }

    const chosenOption = enabledOptions.find((option) => option.type === chosenType) ?? null;

    const update = (patch: Partial<MapNewNodeFields>): void => {
        setFields((current) => (current ? { ...current, ...patch } : current));
        setErrors([]);
        setServerError(null);
    };

    const chooseType = (type: MapNodeType): void => {
        setChosenType(type);
        setFields(initialMapNewNodeFields(document, parentId, type));
        setErrors([]);
        setServerError(null);
    };

    const backToChoose = (): void => {
        setChosenType(null);
        setFields(null);
        setErrors([]);
        setServerError(null);
    };

    const validateAndBuild = (): void => {
        if (!fields) {
            return;
        }
        const issues = validateMapNewNodeFields(document, parentId, fields);
        if (issues.length > 0) {
            setErrors(issues);
            setServerError(null);
            return;
        }
        setSubmitting(true);
        const plan = buildMapNewNodeOps(document, parentId, fields);
        void (async () => {
            try {
                await mapUiActions.applyOps(
                    workspacePath,
                    plan.ops,
                    `新增${typeLabel(fields.type)}「${fields.name.trim()}」`,
                    {
                        notice: `已创建「${fields.name.trim()}」`,
                        undo: true,
                        selectId: plan.id,
                    },
                );
                onClose();
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
                setSubmitting(false);
            }
        })();
    };

    const nameError = fieldError(errors, "name");
    const typeError = fieldError(errors, "type") ?? fieldError(errors, "parentId");
    const isReferenceType = fields?.type ? isMapRefType(fields.type) : false;

    const createReference = (): void => {
        if (!fields || !isMapRefType(fields.type)) {
            return;
        }
        const target = fields.instanceId ? document.nodes[fields.instanceId] : undefined;
        if (!target) {
            setErrors([{ field: "props.instanceId", message: "请选择一个已存在的目标实例" }]);
            return;
        }
        setSubmitting(true);
        setErrors([]);
        setServerError(null);
        const nodeId = createMapNodeId();
        const op = buildMapRefOp(document, parentId, fields.type, target.id, nodeId);
        void (async () => {
            try {
                await mapUiActions.applyOps(workspacePath, [op], `引用${typeLabel(fields.type)}「${target.name}」`, {
                    notice: `已引用「${target.name}」`,
                    undo: true,
                    selectId: nodeId,
                });
                onClose();
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
                setSubmitting(false);
            }
        })();
    };

    if (!chosenOption) {
        return (
            <Modal
                title="新增子节点"
                subtitle={`父级：${parent.name} · ${typeLabel(parent.type)}`}
                onClose={onClose}
                width="sm"
                testId="map-add-dialog"
                footer={
                    <button type="button" className="mc-button mc-button--ghost" onClick={onClose}>
                        取消
                    </button>
                }
            >
                <div className="mc-map-form">
                    <p className="mc-map-form__lead">要新建什么？</p>
                    <div className="mc-map-form__choices">
                        {enabledOptions.map((option) => (
                            <button
                                key={option.type}
                                type="button"
                                className="mc-map-choice"
                                data-testid={`map-add-choose-${option.type}`}
                                onClick={() => chooseType(option.type)}
                            >
                                <span className="mc-map-choice__text">
                                    <strong>{option.label}</strong>
                                    {option.description ? <em>{option.description}</em> : null}
                                </span>
                                <Plus size={13} aria-hidden="true" />
                            </button>
                        ))}
                    </div>
                </div>
            </Modal>
        );
    }

    if (!fields) {
        return null;
    }

    if (isReferenceType) {
        const target = fields.instanceId ? document.nodes[fields.instanceId] : undefined;
        const refLabel =
            fields.type === "functionModuleRef"
                ? "模块"
                : fields.type === "uiRef"
                  ? "界面"
                  : fields.type === "functionPointRef"
                    ? "功能点"
                    : "实例";
        return (
            <Modal
                title={`引用${refLabel}`}
                subtitle={`父级：${parent.name} · ${typeLabel(parent.type)}`}
                onClose={submitting ? () => undefined : onClose}
                width="sm"
                testId="map-ref-dialog"
                footer={
                    <>
                        <button
                            type="button"
                            className="mc-button mc-button--ghost"
                            onClick={onClose}
                            disabled={submitting}
                        >
                            取消
                        </button>
                        <button
                            type="button"
                            className="mc-button mc-button--primary"
                            onClick={createReference}
                            disabled={submitting || !target}
                            data-testid="map-ref-submit"
                        >
                            {submitting ? "创建中…" : "引用"}
                        </button>
                    </>
                }
            >
                <div className="mc-map-form">
                    <MapInstancePicker
                        document={document}
                        refType={fields.type}
                        value={fields.instanceId}
                        autoFocus
                        onChange={(instanceId) => update({ instanceId })}
                    />
                    {fieldError(errors, "props.instanceId") ? (
                        <div className="mc-form-error" role="alert">
                            <AlertTriangle size={13} aria-hidden="true" />
                            {fieldError(errors, "props.instanceId")}
                        </div>
                    ) : null}
                    {serverError ? (
                        <div className="mc-form-error" role="alert">
                            <AlertTriangle size={13} aria-hidden="true" />
                            {serverError}
                        </div>
                    ) : null}
                </div>
            </Modal>
        );
    }

    return (
        <Modal
            title={`新建${chosenOption.noun}`}
            subtitle={`父级：${parent.name} · ${typeLabel(parent.type)}`}
            onClose={submitting ? () => undefined : onClose}
            width="sm"
            testId="map-add-dialog"
            footer={
                <>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={onClose}
                        disabled={submitting}
                    >
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={validateAndBuild}
                        disabled={submitting}
                        data-testid="map-add-submit"
                    >
                        {submitting ? "创建中…" : "创建"}
                    </button>
                </>
            }
        >
            <div className="mc-map-form">
                <div className="mc-map-form__chosen">
                    <span>
                        <strong>{chosenOption.noun}</strong>
                        {chosenOption.description ? <em>{chosenOption.description}</em> : null}
                    </span>
                    {enabledOptions.length > 1 ? (
                        <button
                            type="button"
                            className="mc-link-button"
                            onClick={backToChoose}
                            disabled={submitting}
                            data-testid="map-add-back"
                        >
                            重选
                        </button>
                    ) : null}
                </div>
                {typeError ? <div className="mc-form-error">{typeError}</div> : null}

                <label className="mc-field" htmlFor="map-add-name">
                    <span>名称</span>
                    {fields.type === "functionPointText" || fields.type === "uiText" ? (
                        <textarea
                            id="map-add-name"
                            data-autofocus
                            rows={Math.min(10, Math.max(2, fields.name.split(/\r?\n/).length))}
                            value={fields.name}
                            aria-invalid={nameError !== null}
                            data-testid="map-add-name"
                            placeholder="输入正文，支持换行"
                            onChange={(event) => update({ name: event.target.value })}
                        />
                    ) : (
                        <input
                            id="map-add-name"
                            data-autofocus
                            value={fields.name}
                            aria-invalid={nameError !== null}
                            data-testid="map-add-name"
                            placeholder="例如：订单查询"
                            onChange={(event) => update({ name: event.target.value })}
                        />
                    )}
                    {nameError ? <em className="mc-map-field__error">{nameError}</em> : null}
                </label>

                {fields.type !== "functionPointText" && fields.type !== "uiText" ? (
                    <label className="mc-field">
                        <span>编码（可选）</span>
                        <input
                            value={fields.code}
                            data-testid="map-add-code"
                            placeholder={
                                fields.type === "functionModule"
                                    ? "例如：MaterialRequisitionController"
                                    : "例如：FG-ORDER-QUERY"
                            }
                            onChange={(event) => update({ code: event.target.value })}
                        />
                    </label>
                ) : null}

                {fields.type === "ui" ? (
                    <label className="mc-field">
                        <span>路由</span>
                        <input
                            value={fields.route}
                            aria-invalid={fieldError(errors, "props.route") !== null}
                            data-testid="map-add-route"
                            placeholder="/orders"
                            onChange={(event) => update({ route: event.target.value })}
                        />
                        {fieldError(errors, "props.route") ? (
                            <em className="mc-map-field__error">{fieldError(errors, "props.route")}</em>
                        ) : (
                            <em className="mc-map-field__hint">路由需全图唯一。</em>
                        )}
                    </label>
                ) : null}

                {fields.type === "database" ? (
                    <>
                        <label className="mc-field">
                            <span>DBMS</span>
                            <select
                                value={fields.dbms}
                                data-testid="map-add-dbms"
                                onChange={(event) => update({ dbms: event.target.value })}
                            >
                                {DBMS_OPTIONS.map((dbms) => (
                                    <option key={dbms} value={dbms}>
                                        {dbms}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="mc-field">
                            <span>数据库编码</span>
                            <input
                                value={fields.databaseCode}
                                aria-invalid={fieldError(errors, "props.code") !== null}
                                data-testid="map-add-db-code"
                                onChange={(event) => update({ databaseCode: event.target.value })}
                            />
                            {fieldError(errors, "props.code") ? (
                                <em className="mc-map-field__error">{fieldError(errors, "props.code")}</em>
                            ) : null}
                        </label>
                    </>
                ) : null}

                {fields.type === "table" ? (
                    <label className="mc-field">
                        <span>物理表名</span>
                        <input
                            value={fields.physicalName}
                            aria-invalid={fieldError(errors, "props.physicalName") !== null}
                            data-testid="map-add-physical"
                            placeholder="t_order"
                            onChange={(event) => update({ physicalName: event.target.value })}
                        />
                        {fieldError(errors, "props.physicalName") ? (
                            <em className="mc-map-field__error">{fieldError(errors, "props.physicalName")}</em>
                        ) : null}
                    </label>
                ) : null}

                {fields.type === "column" ? (
                    <>
                        <label className="mc-field">
                            <span>字段名</span>
                            <input
                                value={fields.columnName}
                                aria-invalid={fieldError(errors, "props.name") !== null}
                                data-testid="map-add-column-name"
                                onChange={(event) => update({ columnName: event.target.value })}
                            />
                            {fieldError(errors, "props.name") ? (
                                <em className="mc-map-field__error">{fieldError(errors, "props.name")}</em>
                            ) : null}
                        </label>
                        <label className="mc-field">
                            <span>字段类型</span>
                            <input
                                value={fields.dataType}
                                aria-invalid={fieldError(errors, "props.dataType") !== null}
                                data-testid="map-add-data-type"
                                onChange={(event) => update({ dataType: event.target.value })}
                            />
                            {fieldError(errors, "props.dataType") ? (
                                <em className="mc-map-field__error">{fieldError(errors, "props.dataType")}</em>
                            ) : null}
                        </label>
                    </>
                ) : null}

                {fields.type === "index" ? (
                    <>
                        <label className="mc-field">
                            <span>索引名</span>
                            <input
                                value={fields.indexName}
                                aria-invalid={fieldError(errors, "props.name") !== null}
                                data-testid="map-add-index-name"
                                onChange={(event) => update({ indexName: event.target.value })}
                            />
                            {fieldError(errors, "props.name") ? (
                                <em className="mc-map-field__error">{fieldError(errors, "props.name")}</em>
                            ) : null}
                        </label>
                        <fieldset className="mc-map-form__columns" data-testid="map-add-index-columns">
                            <legend>索引字段</legend>
                            {tableColumns.length === 0 ? (
                                <p className="mc-map-field__hint">请先在表下新增字段。</p>
                            ) : (
                                <div className="mc-map-form__checks">
                                    {tableColumns.map((column) => (
                                        <label key={column} className="mc-checkbox">
                                            <input
                                                type="checkbox"
                                                checked={fields.indexColumns.includes(column)}
                                                onChange={(event) =>
                                                    update({
                                                        indexColumns: event.target.checked
                                                            ? [...fields.indexColumns, column]
                                                            : fields.indexColumns.filter((item) => item !== column),
                                                    })
                                                }
                                            />
                                            <span>{column}</span>
                                        </label>
                                    ))}
                                </div>
                            )}
                            {fieldError(errors, "props.columns") ? (
                                <em className="mc-map-field__error">{fieldError(errors, "props.columns")}</em>
                            ) : null}
                        </fieldset>
                    </>
                ) : null}

                {serverError ? (
                    <div className="mc-form-error" role="alert">
                        <AlertTriangle size={13} aria-hidden="true" />
                        {serverError}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}

interface DeleteNodeDialogProps {
    document: MapDocument;
    workspacePath: string;
    nodeId: string;
    onClose: () => void;
}

function DeleteNodeDialog({ document, workspacePath, nodeId, onClose }: DeleteNodeDialogProps): ReactElement | null {
    const impact = useMemo(() => mapDeleteImpact(document, nodeId), [document, nodeId]);
    const [confirmText, setConfirmText] = useState("");
    const [deleting, setDeleting] = useState(false);
    const [serverError, setServerError] = useState<string | null>(null);

    if (!impact) {
        return null;
    }

    const canDelete = !impact.requiresTypedConfirmation || confirmText.trim() === "DELETE";
    const sample = impact.descendants
        .slice(0, 3)
        .map((node) => `「${node.name}」`)
        .join("、");
    const sampleSuffix = impact.descendants.length > 3 ? " 等" : "";

    const remove = (): void => {
        if (!canDelete) {
            return;
        }
        setDeleting(true);
        void (async () => {
            try {
                await mapUiActions.applyOps(
                    workspacePath,
                    [{ op: "remove", id: impact.node.id, cascade: true }],
                    `删除「${impact.node.name}」`,
                    {
                        notice: `已删除「${impact.node.name}」`,
                        undo: true,
                        selectId: impact.node.parentId ?? null,
                    },
                );
                onClose();
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
                setDeleting(false);
            }
        })();
    };

    return (
        <Modal
            title={`删除「${impact.node.name}」？`}
            subtitle="删除会写入历史快照，可在历史中恢复。"
            onClose={deleting ? () => undefined : onClose}
            width="sm"
            testId="map-delete-dialog"
            footer={
                <>
                    <button type="button" className="mc-button mc-button--ghost" onClick={onClose} disabled={deleting}>
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--danger"
                        onClick={remove}
                        disabled={!canDelete || deleting}
                        data-testid="map-delete-confirm"
                    >
                        {deleting ? "删除中…" : "删除"}
                    </button>
                </>
            }
        >
            <div className="mc-map-delete">
                <p>
                    {impact.descendants.length > 0 ? (
                        <>
                            将同时删除 <strong>{impact.descendants.length} 个后代节点</strong>
                            {sample ? `（${sample}${sampleSuffix}）` : ""}、<strong>{impact.linkCount} 条链接</strong>。
                        </>
                    ) : impact.linkCount > 0 ? (
                        <>
                            将同时删除 <strong>{impact.linkCount} 条关联链接</strong>。
                        </>
                    ) : (
                        <>此节点没有子节点与关联链接。</>
                    )}
                </p>
                {impact.requiresTypedConfirmation ? (
                    <label className="mc-field">
                        <span>输入 DELETE 确认</span>
                        <input
                            data-autofocus
                            value={confirmText}
                            data-testid="map-delete-confirm-input"
                            placeholder="DELETE"
                            onChange={(event) => {
                                setConfirmText(event.target.value);
                                setServerError(null);
                            }}
                        />
                    </label>
                ) : null}
                {serverError ? (
                    <div className="mc-form-error" role="alert">
                        <AlertTriangle size={13} aria-hidden="true" />
                        {serverError}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}

const MAX_VISIBLE_LINK_TARGETS = 80;

function laneLabel(lane: MapLaneId): string {
    return MAP_LANES.find((item) => item.id === lane)?.shortLabel ?? "未归类";
}

interface LinkNodeDialogProps {
    document: MapDocument;
    workspacePath: string;
    nodeId: string;
    presetType?: MapLinkType;
    onClose: () => void;
}

function LinkNodeDialog({
    document,
    workspacePath,
    nodeId,
    presetType,
    onClose,
}: LinkNodeDialogProps): ReactElement | null {
    const node = document.nodes[nodeId];
    const typeOptions = useMemo(() => listMapLinkTypeOptions(document, nodeId), [document, nodeId]);
    const firstEnabled =
        (presetType && typeOptions.some((option) => option.type === presetType && !option.disabled)
            ? presetType
            : null) ??
        typeOptions.find((option) => !option.disabled)?.type ??
        null;
    const [type, setType] = useState<MapLinkType | null>(firstEnabled);
    const [targetId, setTargetId] = useState("");
    const [filter, setFilter] = useState("");
    const [trigger, setTrigger] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [unlinkingId, setUnlinkingId] = useState<string | null>(null);
    const [confirmUnlinkId, setConfirmUnlinkId] = useState<string | null>(null);
    const [serverError, setServerError] = useState<string | null>(null);

    const targets = useMemo(() => (type ? listMapLinkTargets(document, nodeId, type) : []), [document, nodeId, type]);
    const normalizedFilter = filter.trim().toLowerCase();
    const filteredTargets = useMemo(() => {
        if (!normalizedFilter) {
            return targets;
        }
        return targets.filter((option) =>
            [
                option.node.name,
                option.path,
                option.node.meta.code,
                stringValue(option.node.props.physicalName),
                typeLabel(option.node.type),
            ].some((value) => value.toLowerCase().includes(normalizedFilter)),
        );
    }, [normalizedFilter, targets]);
    const visibleTargets = filteredTargets.slice(0, MAX_VISIBLE_LINK_TARGETS);
    const selected = targets.find((option) => option.node.id === targetId) ?? null;
    const duplicate = type && selected ? findMapDuplicateLink(document, type, nodeId, selected.node.id) : null;
    const selectedType = typeOptions.find((option) => option.type === type) ?? null;
    const existingLinks = useMemo(
        () =>
            Object.values(document.links)
                .filter(
                    (link) => (link.from === nodeId || link.to === nodeId) && (!presetType || link.type === presetType),
                )
                .sort((left, right) => {
                    const leftOther = document.nodes[left.from === nodeId ? left.to : left.from]?.name ?? "";
                    const rightOther = document.nodes[right.from === nodeId ? right.to : right.from]?.name ?? "";
                    return leftOther.localeCompare(rightOther, "zh-Hans-CN") || left.id.localeCompare(right.id);
                }),
        [document, nodeId, presetType],
    );

    if (!node) {
        return null;
    }

    const changeType = (nextType: MapLinkType): void => {
        setType(nextType);
        setTargetId("");
        setFilter("");
        setTrigger("");
        setServerError(null);
        setConfirmUnlinkId(null);
    };

    const create = (): void => {
        if (!type || !selected || duplicate || submitting) {
            return;
        }
        const issue = validateMapLinkDraft(document, { type, from: nodeId, to: selected.node.id });
        if (issue) {
            setServerError(issue);
            return;
        }
        const props = type === "navigates" && trigger.trim() ? { trigger: trigger.trim() } : {};
        const op = buildMapCreateLinkOp(document, { type, from: nodeId, to: selected.node.id, props });
        const label = MAP_LINK_TYPE_LABELS[type];
        setSubmitting(true);
        setServerError(null);
        void (async () => {
            try {
                await mapUiActions.applyOps(
                    workspacePath,
                    [op],
                    `创建${label}链接：${node.name} → ${selected.node.name}`,
                    {
                        notice: `已创建${label}链接`,
                        undo: true,
                        selectId: selected.node.id,
                    },
                );
                onClose();
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
                setSubmitting(false);
            }
        })();
    };

    const unlink = (link: MapLink): void => {
        setUnlinkingId(link.id);
        setServerError(null);
        const otherId = link.from === nodeId ? link.to : link.from;
        const otherName = document.nodes[otherId]?.name ?? otherId;
        const label = MAP_LINK_TYPE_LABELS[link.type];
        void (async () => {
            try {
                await mapUiActions.applyOps(
                    workspacePath,
                    [{ op: "unlink", id: link.id }],
                    `删除${label}链接：${node.name} ↔ ${otherName}`,
                    {
                        notice: `已删除${label}链接`,
                        undo: true,
                        selectId: nodeId,
                    },
                );
                setConfirmUnlinkId(null);
            } catch (caught) {
                const error = toShellError(caught);
                setServerError(`${error.code}: ${error.message}`);
            } finally {
                setUnlinkingId(null);
            }
        })();
    };

    return (
        <Modal
            title="创建链接"
            subtitle={`从「${node.name}」 · ${typeLabel(node.type)}`}
            onClose={submitting ? () => undefined : onClose}
            width="md"
            testId="map-link-dialog"
            footer={
                <>
                    <button
                        type="button"
                        className="mc-button mc-button--ghost"
                        onClick={onClose}
                        disabled={submitting}
                    >
                        取消
                    </button>
                    <button
                        type="button"
                        className="mc-button mc-button--primary"
                        onClick={create}
                        disabled={!selected || Boolean(duplicate) || submitting}
                        data-testid="map-link-submit"
                    >
                        {submitting ? "创建中…" : "创建链接"}
                    </button>
                </>
            }
        >
            <div className="mc-map-link">
                {typeOptions.length === 0 || !typeOptions.some((option) => !option.disabled) ? (
                    <p className="mc-map-form__empty">
                        当前节点类型不支持创建链接。承载链接由功能结构发起，跳转/读写由用户界面发起，外键由数据表发起。
                    </p>
                ) : (
                    <>
                        {!presetType ? (
                            <fieldset className="mc-map-form__types">
                                <legend>链接类型</legend>
                                <div className="mc-map-form__type-list" role="radiogroup" aria-label="链接类型">
                                    {typeOptions.map((option) => (
                                        <label
                                            key={option.type}
                                            className={`mc-map-type-option${
                                                option.type === type ? " is-active" : ""
                                            }${option.disabled ? " is-disabled" : ""}`}
                                            title={option.reason ?? option.hint}
                                        >
                                            <input
                                                type="radio"
                                                name="map-link-type"
                                                value={option.type}
                                                checked={option.type === type}
                                                disabled={option.disabled || submitting}
                                                onChange={() => changeType(option.type)}
                                            />
                                            <span>
                                                <strong>
                                                    {option.label} <code>{option.type}</code>
                                                </strong>
                                                <em>
                                                    {option.disabled
                                                        ? option.reason
                                                        : `${option.hint} · ${option.targetCount} 个可选目标`}
                                                </em>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            </fieldset>
                        ) : null}

                        <label className="mc-field">
                            <span>搜索目标</span>
                            <input
                                data-autofocus
                                value={filter}
                                data-testid="map-link-search"
                                placeholder="按名称、路径、编码、物理名搜索…"
                                onChange={(event) => {
                                    setFilter(event.target.value);
                                    setServerError(null);
                                }}
                            />
                        </label>

                        <div className="mc-map-link__targets" role="radiogroup" aria-label="链接目标">
                            {filteredTargets.length === 0 ? (
                                <p className="mc-map-form__empty">没有匹配的目标节点。</p>
                            ) : (
                                visibleTargets.map((option) => (
                                    <label
                                        key={option.node.id}
                                        className={`mc-map-link__target${
                                            option.node.id === targetId ? " is-active" : ""
                                        }`}
                                        data-testid={`map-link-target-${option.node.id}`}
                                    >
                                        <input
                                            type="radio"
                                            name="map-link-target"
                                            value={option.node.id}
                                            checked={option.node.id === targetId}
                                            disabled={submitting}
                                            onChange={() => {
                                                setTargetId(option.node.id);
                                                setServerError(null);
                                            }}
                                        />
                                        <span className="mc-map-link__target-main">
                                            <strong>{option.node.name}</strong>
                                            <em>{option.path}</em>
                                        </span>
                                        <span className="mc-map-link__badges">
                                            <span className={`mc-map-link__lane is-${option.lane}`}>
                                                {laneLabel(option.lane)}
                                            </span>
                                            <span>{typeLabel(option.node.type)}</span>
                                            {option.crossModel ? (
                                                <span className="mc-map-link__cross">跨模型</span>
                                            ) : null}
                                            {option.duplicate ? (
                                                <span className="mc-map-link__exists">已存在</span>
                                            ) : null}
                                        </span>
                                    </label>
                                ))
                            )}
                        </div>
                        {filteredTargets.length > visibleTargets.length ? (
                            <p className="mc-map-field__hint">
                                还有 {filteredTargets.length - visibleTargets.length} 个目标，输入关键词缩小范围。
                            </p>
                        ) : null}

                        {duplicate ? (
                            <output className="mc-map-link__duplicate" data-testid="map-link-duplicate">
                                <AlertTriangle size={13} aria-hidden="true" />
                                <span>该「{MAP_LINK_TYPE_LABELS[duplicate.type]}」链接已存在。</span>
                                <button
                                    type="button"
                                    className="mc-link-button"
                                    onClick={() => {
                                        mapUiActions.requestLocate(duplicate.to);
                                        onClose();
                                    }}
                                >
                                    定位目标节点
                                </button>
                            </output>
                        ) : null}

                        {type === "navigates" ? (
                            <label className="mc-field">
                                <span>触发条件（可选）</span>
                                <input
                                    value={trigger}
                                    data-testid="map-link-trigger"
                                    placeholder="click"
                                    onChange={(event) => setTrigger(event.target.value)}
                                />
                                <em className="mc-map-field__hint">仅记录为链接属性，不影响画布跳转。</em>
                            </label>
                        ) : null}

                        {selectedType?.disabled ? <p className="mc-map-field__hint">{selectedType.reason}</p> : null}
                    </>
                )}

                <section className="mc-map-link__existing" aria-label="已有链接">
                    <div className="mc-map-link__section-head">
                        <span>已有链接</span>
                        <em>{existingLinks.length}</em>
                    </div>
                    {existingLinks.length === 0 ? (
                        <p className="mc-map-form__empty">当前节点还没有关联链接。</p>
                    ) : (
                        <ul className="mc-map-link__list">
                            {existingLinks.map((link) => {
                                const outgoing = link.from === nodeId;
                                const otherId = outgoing ? link.to : link.from;
                                const other = document.nodes[otherId];
                                const label = MAP_LINK_TYPE_LABELS[link.type];
                                return (
                                    <li
                                        key={link.id}
                                        className="mc-map-link__row"
                                        data-testid={`map-link-existing-${link.id}`}
                                    >
                                        <span className="mc-map-link__direction" aria-hidden="true">
                                            {outgoing ? "→" : "←"}
                                        </span>
                                        <span className="mc-map-link__type">{label}</span>
                                        <span className="mc-map-link__name">{other?.name ?? otherId}</span>
                                        {confirmUnlinkId === link.id ? (
                                            <>
                                                <button
                                                    type="button"
                                                    className="mc-link-button"
                                                    onClick={() => setConfirmUnlinkId(null)}
                                                    disabled={unlinkingId === link.id}
                                                >
                                                    取消
                                                </button>
                                                <button
                                                    type="button"
                                                    className="mc-link-button is-danger"
                                                    data-testid={`map-link-unlink-confirm-${link.id}`}
                                                    onClick={() => unlink(link)}
                                                    disabled={unlinkingId === link.id}
                                                >
                                                    {unlinkingId === link.id ? "删除中…" : "确认删除"}
                                                </button>
                                            </>
                                        ) : (
                                            <button
                                                type="button"
                                                className="mc-link-button is-danger"
                                                aria-label={`删除${label}链接`}
                                                data-testid={`map-link-unlink-${link.id}`}
                                                onClick={() => setConfirmUnlinkId(link.id)}
                                                disabled={unlinkingId !== null}
                                            >
                                                <Trash2 size={12} aria-hidden="true" />
                                                删除
                                            </button>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </section>

                {serverError ? (
                    <div className="mc-form-error" role="alert">
                        <AlertTriangle size={13} aria-hidden="true" />
                        {serverError}
                    </div>
                ) : null}
            </div>
        </Modal>
    );
}

export function MapNodeActions({ workspacePath, editable }: MapNodeActionsProps): ReactElement | null {
    const ui = useMapUi();
    const document = ui.document;
    const menu = ui.nodeMenu;
    const menuNode = menu && document ? document.nodes[menu.nodeId] : undefined;
    const menuRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        if (!menu) {
            return;
        }
        const close = (): void => mapUiActions.closeNodeMenu();
        const onPointerDown = (event: MouseEvent): void => {
            if (!menuRef.current?.contains(event.target as Node)) {
                close();
            }
        };
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                close();
            }
        };
        window.addEventListener("mousedown", onPointerDown, true);
        window.addEventListener("keydown", onKeyDown);
        window.addEventListener("resize", close);
        return () => {
            window.removeEventListener("mousedown", onPointerDown, true);
            window.removeEventListener("keydown", onKeyDown);
            window.removeEventListener("resize", close);
        };
    }, [menu]);

    useEffect(() => {
        if (!ui.nodeDialog) {
            return;
        }
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.key === "Escape") {
                mapUiActions.closeNodeDialog();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [ui.nodeDialog]);

    if (!document) {
        return null;
    }

    const canWrite = editable && !ui.readOnly && !ui.applying;

    const openAdd = (parentId: string): void => {
        if (!canWrite) {
            return;
        }
        if (!canMapAddChild(document, parentId)) {
            mapUiActions.closeNodeMenu();
            mapUiActions.setNotice({ tone: "warning", message: "该节点没有可新增的子节点类型。" });
            return;
        }
        mapUiActions.openNodeDialog({ kind: "add", parentId });
    };

    const openDelete = (nodeId: string): void => {
        if (!canWrite) {
            return;
        }
        mapUiActions.openNodeDialog({ kind: "delete", nodeId });
    };

    const copyToClipboard = (nodeId: string, mode: "copy" | "cut"): void => {
        if (!canWrite) {
            return;
        }
        const source = document.nodes[nodeId];
        if (!source || source.fixed || isFixedStructureNodeType(source.type)) {
            mapUiActions.setNotice({ tone: "warning", message: "该节点不能复制或剪切。" });
            return;
        }
        mapUiActions.setClipboard(nodeId, mode);
        const instanceHint =
            source.type === "functionModule" || source.type === "ui"
                ? "；粘贴到功能或入口分组时会创建引用，实例本身保持原位"
                : "";
        mapUiActions.setNotice({
            tone: "info",
            message: `已${mode === "copy" ? "复制" : "剪切"}「${source.name}」${instanceHint}，请选择父节点后粘贴。`,
        });
    };

    const pasteInto = (targetId: string): void => {
        const clipboard = ui.clipboard;
        if (!canWrite || !clipboard) {
            return;
        }
        const reason = mapPasteBlockedReason(document, clipboard.nodeId, targetId, clipboard.mode);
        const parent = document.nodes[targetId];
        if (reason) {
            const referencePlan = buildMapReferencePastePlan(document, clipboard.nodeId, targetId);
            if (!referencePlan) {
                mapUiActions.closeNodeMenu();
                mapUiActions.setNotice({ tone: "warning", message: reason });
                return;
            }
            void (async () => {
                try {
                    await mapUiActions.applyOps(
                        workspacePath,
                        referencePlan.ops,
                        `引用「${referencePlan.rootName}」到「${parent?.name ?? targetId}」`,
                        {
                            notice:
                                clipboard.mode === "cut"
                                    ? `已创建引用「${referencePlan.rootName}」（实例保持原位）`
                                    : `已创建引用「${referencePlan.rootName}」`,
                            undo: true,
                            selectId: referencePlan.rootId,
                        },
                    );
                    if (clipboard.mode === "cut") {
                        mapUiActions.clearClipboard();
                    }
                } catch {
                    // store 已展示失败通知。
                }
            })();
            return;
        }
        if (clipboard.mode === "copy") {
            const plan = buildMapCopyPlan(document, clipboard.nodeId, undefined, undefined, {
                targetParentId: targetId,
            });
            if (!plan) {
                mapUiActions.closeNodeMenu();
                mapUiActions.setNotice({ tone: "warning", message: "该节点不能粘贴到这里。" });
                return;
            }
            void (async () => {
                try {
                    await mapUiActions.applyOps(
                        workspacePath,
                        plan.ops,
                        `粘贴「${plan.rootName}」到「${parent?.name ?? targetId}」`,
                        {
                            notice: `已粘贴「${plan.rootName}」`,
                            undo: true,
                            selectId: plan.rootId,
                        },
                    );
                } catch {
                    // store 已展示失败通知。
                }
            })();
            return;
        }
        const plan = buildMapCutPastePlan(document, clipboard.nodeId, targetId);
        if (!plan) {
            mapUiActions.closeNodeMenu();
            mapUiActions.setNotice({ tone: "warning", message: "该节点不能粘贴到这里。" });
            return;
        }
        void (async () => {
            try {
                await mapUiActions.applyOps(
                    workspacePath,
                    plan.ops,
                    `移动「${plan.rootName}」到「${parent?.name ?? targetId}」`,
                    {
                        notice: `已移动「${plan.rootName}」`,
                        undo: true,
                        selectId: plan.rootId,
                    },
                );
                mapUiActions.clearClipboard();
            } catch {
                // store 已展示失败通知。
            }
        })();
    };

    const selectOnly = (nodeId: string): void => {
        mapUiActions.select(nodeId);
        mapUiActions.closeNodeMenu();
    };

    const viewNode = (nodeId: string): void => {
        const node = document.nodes[nodeId];
        if (!node) {
            return;
        }
        if (node.type === "table") {
            mapUiActions.openDetailTab(node.id);
            return;
        }
        if (
            node.type === "functionModule" ||
            node.type === "functionPoint" ||
            node.type === "ui" ||
            node.type === "uiEvents" ||
            node.type === "uiMethod"
        ) {
            mapUiActions.openLeafView(node.id);
            return;
        }
        selectOnly(nodeId);
    };

    const locate = (nodeId: string): void => {
        mapUiActions.requestLocate(nodeId);
        mapUiActions.closeNodeMenu();
    };

    const clipboard = ui.clipboard;
    const clipboardNode = clipboard ? document.nodes[clipboard.nodeId] : undefined;
    const directPasteReason = !canWrite
        ? "当前工作区只读"
        : !clipboard
          ? "剪贴板为空"
          : !clipboardNode
            ? "剪贴板中的节点已不存在"
            : menuNode
              ? mapPasteBlockedReason(document, clipboard.nodeId, menuNode.id, clipboard.mode)
              : "请选择父节点";
    const referencePasteType =
        canWrite && clipboard && clipboardNode && menuNode
            ? mapReferencePasteType(document, clipboard.nodeId, menuNode.id)
            : null;
    const pasteReason = referencePasteType ? null : directPasteReason;
    const clipboardLabel = clipboardNode?.name ?? clipboard?.name ?? "";
    const pasteLabel = referencePasteType
        ? `粘贴为引用${clipboardLabel ? `「${clipboardLabel}」` : ""}`
        : `粘贴${clipboardLabel ? `「${clipboardLabel}」` : ""}`;
    const pasteTitle = referencePasteType
        ? clipboard?.mode === "cut"
            ? "将创建引用节点，实例本身不会被移动"
            : "将创建引用节点，实例本身不会被修改"
        : (pasteReason ?? undefined);

    const openReferenceAdd = (parentId: string, type: MapNodeType): void => {
        if (!canWrite) {
            return;
        }
        mapUiActions.closeNodeMenu();
        mapUiActions.openNodeDialog({ kind: "add", parentId, presetType: type });
    };

    const referenceOptions = menuNode
        ? listMapChildTypeOptions(document, menuNode.id).filter(
              (option) => !option.disabled && isMapRefType(option.type),
          )
        : [];

    const menuElement =
        menu && menuNode
            ? createPortal(
                  <div
                      ref={menuRef}
                      className="mc-context-menu mc-map-menu"
                      role="menu"
                      aria-label={`${menuNode.name} 的操作`}
                      style={{
                          left: Math.max(8, Math.min(menu.x, window.innerWidth - 248)),
                          top: Math.max(8, Math.min(menu.y, window.innerHeight - 360)),
                      }}
                      data-testid="map-node-menu"
                  >
                      <div className="mc-context-menu__title">
                          <strong>{menuNode.name}</strong>
                          <span>
                              {typeLabel(menuNode.type)}
                              {menuNode.fixed ? " · 固定节点" : ""}
                              {!menuNode.fixed && isFixedStructureNodeType(menuNode.type) ? " · 系统结构" : ""}
                              {isMapRefType(menuNode.type) ? " · 引用节点" : ""}
                          </span>
                      </div>
                      {menuNode.fixed ? (
                          <>
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  disabled={!canWrite || !canMapAddChild(document, menuNode.id)}
                                  title={
                                      canWrite
                                          ? canMapAddChild(document, menuNode.id)
                                              ? undefined
                                              : "该节点没有可新增的子节点类型"
                                          : "当前工作区只读"
                                  }
                                  onClick={() => openAdd(menuNode.id)}
                              >
                                  <Plus size={14} aria-hidden="true" />
                                  新增子节点
                              </button>
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  disabled={!canWrite || pasteReason !== null}
                                  title={pasteTitle}
                                  onClick={() => pasteInto(menuNode.id)}
                                  data-testid="map-menu-paste"
                              >
                                  <ClipboardPaste size={14} aria-hidden="true" />
                                  {pasteLabel}
                              </button>
                              <hr className="mc-context-menu__separator" />
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  onClick={() => selectOnly(menuNode.id)}
                              >
                                  <Eye size={14} aria-hidden="true" />
                                  查看
                              </button>
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  onClick={() => locate(menuNode.id)}
                              >
                                  <LocateFixed size={14} aria-hidden="true" />
                                  在画布中定位
                              </button>
                          </>
                      ) : (
                          <>
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  disabled={!canWrite || !canMapAddChild(document, menuNode.id)}
                                  title={
                                      canWrite
                                          ? canMapAddChild(document, menuNode.id)
                                              ? undefined
                                              : "该节点没有可新增的子节点类型"
                                          : "当前工作区只读"
                                  }
                                  onClick={() => openAdd(menuNode.id)}
                              >
                                  <Plus size={14} aria-hidden="true" />
                                  新增子节点
                              </button>
                              {referenceOptions.map((option) => (
                                  <button
                                      key={option.type}
                                      type="button"
                                      role="menuitem"
                                      className="mc-context-menu__item"
                                      disabled={!canWrite}
                                      onClick={() => openReferenceAdd(menuNode.id, option.type)}
                                      data-testid={`map-menu-ref-${option.type}`}
                                  >
                                      {option.type === "functionModuleRef" ? (
                                          <Boxes size={14} aria-hidden="true" />
                                      ) : option.type === "uiRef" ? (
                                          <AppWindow size={14} aria-hidden="true" />
                                      ) : (
                                          <Link2 size={14} aria-hidden="true" />
                                      )}
                                      {option.type === "functionModuleRef"
                                          ? "引用模块"
                                          : option.type === "uiRef"
                                            ? "引用界面"
                                            : "引用功能点"}
                                  </button>
                              ))}
                              {!isFixedStructureNodeType(menuNode.type) && !isMapRefType(menuNode.type) ? (
                                  <button
                                      type="button"
                                      role="menuitem"
                                      className="mc-context-menu__item"
                                      disabled={!canWrite}
                                      onClick={() => mapUiActions.requestRename(menuNode.id)}
                                  >
                                      <Pencil size={14} aria-hidden="true" />
                                      修改（F2）
                                  </button>
                              ) : null}
                              {!isFixedStructureNodeType(menuNode.type) ? (
                                  <>
                                      <button
                                          type="button"
                                          role="menuitem"
                                          className="mc-context-menu__item"
                                          disabled={!canWrite}
                                          onClick={() => copyToClipboard(menuNode.id, "copy")}
                                      >
                                          <Copy size={14} aria-hidden="true" />
                                          复制
                                      </button>
                                      <button
                                          type="button"
                                          role="menuitem"
                                          className="mc-context-menu__item"
                                          disabled={!canWrite}
                                          onClick={() => copyToClipboard(menuNode.id, "cut")}
                                      >
                                          <Scissors size={14} aria-hidden="true" />
                                          剪切
                                      </button>
                                  </>
                              ) : null}
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  disabled={!canWrite || pasteReason !== null}
                                  title={pasteTitle}
                                  onClick={() => pasteInto(menuNode.id)}
                                  data-testid="map-menu-paste"
                              >
                                  <ClipboardPaste size={14} aria-hidden="true" />
                                  {pasteLabel}
                              </button>
                              {!isFixedStructureNodeType(menuNode.type) ? (
                                  <button
                                      type="button"
                                      role="menuitem"
                                      className="mc-context-menu__item mc-context-menu__item--danger"
                                      disabled={!canWrite}
                                      onClick={() => openDelete(menuNode.id)}
                                  >
                                      <Trash2 size={14} aria-hidden="true" />
                                      删除（Delete）
                                  </button>
                              ) : null}
                              <hr className="mc-context-menu__separator" />
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  onClick={() => viewNode(menuNode.id)}
                              >
                                  <Eye size={14} aria-hidden="true" />
                                  查看
                              </button>
                              <button
                                  type="button"
                                  role="menuitem"
                                  className="mc-context-menu__item"
                                  onClick={() => locate(menuNode.id)}
                              >
                                  <LocateFixed size={14} aria-hidden="true" />
                                  在画布中定位
                              </button>
                          </>
                      )}
                  </div>,
                  window.document.body,
              )
            : null;

    let dialogElement: ReactElement | null = null;
    if (ui.nodeDialog?.kind === "add") {
        dialogElement = (
            <AddNodeDialog
                key={`add-${ui.nodeDialog.parentId}-${ui.nodeDialog.presetType ?? "any"}`}
                document={document}
                workspacePath={workspacePath}
                parentId={ui.nodeDialog.parentId}
                {...(ui.nodeDialog.presetType ? { presetType: ui.nodeDialog.presetType } : {})}
                onClose={() => mapUiActions.closeNodeDialog()}
            />
        );
    } else if (ui.nodeDialog?.kind === "delete") {
        dialogElement = (
            <DeleteNodeDialog
                key={`delete-${ui.nodeDialog.nodeId}`}
                document={document}
                workspacePath={workspacePath}
                nodeId={ui.nodeDialog.nodeId}
                onClose={() => mapUiActions.closeNodeDialog()}
            />
        );
    } else if (ui.nodeDialog?.kind === "link") {
        dialogElement = (
            <LinkNodeDialog
                key={`link-${ui.nodeDialog.nodeId}`}
                document={document}
                workspacePath={workspacePath}
                nodeId={ui.nodeDialog.nodeId}
                {...(ui.nodeDialog.presetType ? { presetType: ui.nodeDialog.presetType } : {})}
                onClose={() => mapUiActions.closeNodeDialog()}
            />
        );
    }

    return (
        <>
            {menuElement}
            {dialogElement}
        </>
    );
}

/** 供树/画布复用；保持与右键菜单相同的父级规则。 */
export function mapNodeCanAddChild(document: MapDocument, node: MapNode): boolean {
    return canMapAddChild(document, node.id);
}
