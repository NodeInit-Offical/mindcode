import { describe, expect, it } from "vitest";
import { shouldFitMapViewport } from "../../src/renderer/src/map/map-viewport";

function state(overrides: Partial<Parameters<typeof shouldFitMapViewport>[0]> = {}) {
    return {
        fittedViewKeys: new Set<string>(),
        manualRelayout: false,
        locatePending: false,
        ...overrides,
    };
}

describe("总图视口保持决策", () => {
    it("首次进入某个视图时自动适应画布", () => {
        expect(shouldFitMapViewport(state(), "C:\\design\\a::all")).toBe(true);
    });

    it("已适配的视图在新增加子节点、保存等文档变更后不再适应画布", () => {
        expect(
            shouldFitMapViewport(state({ fittedViewKeys: new Set(["C:\\design\\a::all"]) }), "C:\\design\\a::all"),
        ).toBe(false);
    });

    it("手动「重新布局」即使视图已适配也重新适应画布", () => {
        expect(
            shouldFitMapViewport(
                state({
                    fittedViewKeys: new Set(["C:\\design\\a::all"]),
                    manualRelayout: true,
                }),
                "C:\\design\\a::all",
            ),
        ).toBe(true);
    });

    it("存在定位请求时优先由定位接管视口，不自动适应", () => {
        expect(
            shouldFitMapViewport(
                state({
                    manualRelayout: true,
                    locatePending: true,
                }),
                "C:\\design\\a::all",
            ),
        ).toBe(false);
    });

    it("不同视图各自记录适配状态，切换视图后仅首次适应", () => {
        const fitted = new Set(["C:\\design\\a::all"]);
        expect(shouldFitMapViewport(state({ fittedViewKeys: fitted }), "C:\\design\\a::function")).toBe(true);
        expect(shouldFitMapViewport(state({ fittedViewKeys: fitted }), "C:\\design\\a::all")).toBe(false);
    });

    it("不同工作区的同名视图互不影响", () => {
        const fitted = new Set(["C:\\design\\a::all"]);
        expect(shouldFitMapViewport(state({ fittedViewKeys: fitted }), "C:\\design\\b::all")).toBe(true);
    });
});
