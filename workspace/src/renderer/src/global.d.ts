import type { MindCodeApi } from "../../shared/ipc";
import type { CanvasSpikeTestApi } from "./canvas/spike-test-api";
import type { MapCanvasTestApi } from "./map/map-test-api";

declare global {
    interface Window {
        mindcode: MindCodeApi;
        /** 仅在 MINDCODE_SPIKE_VIEW=canvas-spike 时挂载，供 Playwright 性能采样使用。 */
        __mindcodeCanvasSpike?: CanvasSpikeTestApi;
        /** 总图画布挂载时提供，供 Playwright 性能采样使用。 */
        __mindcodeMapCanvas?: MapCanvasTestApi;
    }
}
