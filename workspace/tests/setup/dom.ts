import { configure } from "@testing-library/dom";

/**
 * jsdom 不实现 ResizeObserver 与 DOMMatrixReadOnly，而 React Flow 在挂载和测量节点时依赖它们。
 * 该 setup 仅作用于 jsdom 测试环境，不影响 node 环境的单元测试。
 */
if (typeof window !== "undefined") {
    configure({ asyncUtilTimeout: 3_000 });

    if (typeof globalThis.ResizeObserver === "undefined") {
        class ResizeObserverMock {
            observe(): void {}
            unobserve(): void {}
            disconnect(): void {}
        }
        globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    }

    if (typeof globalThis.DOMMatrixReadOnly === "undefined") {
        class DOMMatrixReadOnlyMock {
            m22 = 1;
        }
        globalThis.DOMMatrixReadOnly = DOMMatrixReadOnlyMock as unknown as typeof DOMMatrixReadOnly;
    }
}
