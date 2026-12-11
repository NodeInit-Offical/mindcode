export interface MapViewportFitState {
    /** 已经自动适应过画布的视图键（`workspacePath::view`）。 */
    fittedViewKeys: ReadonlySet<string>;
    /** 本次布局是否由「重新布局」显式触发。 */
    manualRelayout: boolean;
    /** 是否存在待消费的节点定位请求；定位会接管视口。 */
    locatePending: boolean;
}

/**
 * 新增子节点、保存等文档变更只重新布局节点，不重置缩放与平移；
 * 仅在首次进入某个视图、手动重新布局时适应画布，定位请求优先生效。
 */
export function shouldFitMapViewport(state: MapViewportFitState, viewKey: string): boolean {
    if (state.locatePending) {
        return false;
    }
    return state.manualRelayout || !state.fittedViewKeys.has(viewKey);
}
