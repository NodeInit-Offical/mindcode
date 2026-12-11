// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MapCanvas } from "../../src/renderer/src/map/MapCanvas";
import { getMapUiState, mapUiActions, resetMapUi } from "../../src/renderer/src/map/map-ui-store";
import {
    type FakeMindCodeApi,
    installFakeMindCodeApi,
    makeFakeMapDocument,
    makeMapValidationReport,
    removeFakeMindCodeApi,
} from "./support/fake-api";

const WORKSPACE_PATH = "C:\\design\\test";

afterEach(() => {
    cleanup();
    resetMapUi();
    removeFakeMindCodeApi();
});

function setup(options: { revision?: number; readOnly?: boolean } = {}): FakeMindCodeApi {
    const fake = installFakeMindCodeApi({
        workspaces: [],
        map: {
            document: makeFakeMapDocument({ revision: options.revision ?? 1 }),
            validation: makeMapValidationReport(),
            readOnly: options.readOnly ?? false,
        },
    });
    render(<MapCanvas workspacePath={WORKSPACE_PATH} />);
    return fake;
}

async function waitReady(): Promise<void> {
    await waitFor(() => {
        expect(window.__mindcodeMapCanvas?.snapshot().phase).toBe("ready");
    });
}

async function showFunctionView(): Promise<void> {
    fireEvent.click(screen.getByTestId("map-view-function"));
    await waitReady();
}

describe("总图撤销/重做与历史抽屉", () => {
    it("Ctrl+Z 撤销最近写入，Ctrl+Shift+Z 重做并生成新 revision", async () => {
        const fake = setup();
        await showFunctionView();

        await act(async () => {
            await mapUiActions.applyOps(
                WORKSPACE_PATH,
                [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
                "新增库存分组",
                { notice: "已新增「库存」", undo: true },
            );
        });
        expect(fake.mapApplyPatchCalls).toHaveLength(1);
        expect(getMapUiState().undoStack).toHaveLength(1);

        fireEvent.keyDown(window, { key: "z", ctrlKey: true });
        await waitFor(() => expect(fake.mapRestoreCalls).toHaveLength(1));
        expect(fake.mapRestoreCalls[0]).toEqual({ workspacePath: WORKSPACE_PATH, revision: 1 });
        expect(await screen.findByText(/已撤销「已新增「库存」」/)).toBeInTheDocument();

        fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
        await waitFor(() => expect(fake.mapRestoreCalls).toHaveLength(2));
        expect(fake.mapRestoreCalls[1]).toEqual({ workspacePath: WORKSPACE_PATH, revision: 2 });
        expect(await screen.findByText(/已重做「已新增「库存」」/)).toBeInTheDocument();
    });

    it("输入框内 Ctrl+Z 不触发总图撤销", async () => {
        const fake = setup();
        await showFunctionView();

        await act(async () => {
            await mapUiActions.applyOps(
                WORKSPACE_PATH,
                [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
                "新增库存分组",
            );
        });

        const search = screen.getByTestId("map-tree-search");
        search.focus();
        fireEvent.keyDown(search, { key: "z", ctrlKey: true });
        expect(fake.mapRestoreCalls).toHaveLength(0);
    });

    it("外部修改后撤销先提示确认，确认后才恢复", async () => {
        const fake = setup();
        await showFunctionView();

        await act(async () => {
            await mapUiActions.applyOps(
                WORKSPACE_PATH,
                [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
                "新增库存分组",
                { notice: "已新增「库存」" },
            );
        });
        act(() => {
            fake.emitMapEvent({
                type: "changed",
                workspacePath: WORKSPACE_PATH,
                revision: 99,
                label: "外部修改",
                at: "2026-01-01T00:00:00.000Z",
            });
        });
        await waitFor(() => expect(getMapUiState().undoStale).toBe(true));

        fireEvent.keyDown(window, { key: "z", ctrlKey: true });
        expect(fake.mapRestoreCalls).toHaveLength(0);
        expect(await screen.findByText(/总图已被外部修改，撤销可能覆盖外部修改/)).toBeInTheDocument();

        fireEvent.click(screen.getByTestId("map-notice-confirm"));
        await waitFor(() => expect(fake.mapRestoreCalls).toHaveLength(1));
        expect(fake.mapRestoreCalls[0]?.revision).toBe(1);
    });

    it("历史抽屉列出 revision，恢复需二次确认并关闭抽屉", async () => {
        const fake = setup({ revision: 2 });
        await showFunctionView();

        fireEvent.click(screen.getByTestId("map-history-open"));
        const drawer = await screen.findByTestId("map-history-drawer");
        expect(fake.mapHistoryCalls[0]).toMatchObject({ workspacePath: WORKSPACE_PATH, limit: 50 });

        const current = await within(drawer).findByTestId("map-history-item-2");
        expect(within(current).getByText("当前")).toBeInTheDocument();
        expect(within(current).getByRole("button", { name: "恢复" })).toBeDisabled();

        const previous = within(drawer).getByTestId("map-history-item-1");
        fireEvent.click(within(previous).getByRole("button", { name: "恢复" }));
        expect(within(drawer).getByRole("alertdialog", { name: "确认恢复历史版本" })).toBeInTheDocument();
        expect(drawer).toHaveTextContent("恢复 rev 1 会生成新的 revision");

        fireEvent.click(screen.getByTestId("map-history-confirm"));
        await waitFor(() => expect(fake.mapRestoreCalls).toHaveLength(1));
        expect(fake.mapRestoreCalls[0]).toEqual({ workspacePath: WORKSPACE_PATH, revision: 1 });
        await waitFor(() => expect(screen.queryByTestId("map-history-drawer")).not.toBeInTheDocument());
        expect(await screen.findByText(/已恢复到 rev 1/)).toBeInTheDocument();
    });

    it("只读工作区可查看历史但不能恢复", async () => {
        setup({ revision: 2, readOnly: true });
        await showFunctionView();

        fireEvent.click(screen.getByTestId("map-history-open"));
        const drawer = await screen.findByTestId("map-history-drawer");
        const previous = await within(drawer).findByTestId("map-history-item-1");
        expect(within(previous).getByRole("button", { name: "恢复" })).toBeDisabled();
    });
});
