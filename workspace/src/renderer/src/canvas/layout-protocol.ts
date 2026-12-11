export interface LayoutNodeInput {
    id: string;
    width: number;
    height: number;
}

export interface LayoutEdgeInput {
    id: string;
    source: string;
    target: string;
}

export interface LayoutLaneInput {
    /** 泳道标识由调用方定义；总图使用 function/entry/table，spike 沿用同名。 */
    id: string;
    label: string;
    nodes: LayoutNodeInput[];
    edges: LayoutEdgeInput[];
}

export interface LayoutRequest {
    lanes: LayoutLaneInput[];
    laneGap: number;
    offsetX: number;
    direction: "RIGHT" | "DOWN";
}

export interface LayoutNodePosition {
    id: string;
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface LayoutLaneResult {
    id: string;
    label: string;
    offsetY: number;
    width: number;
    height: number;
}

export interface LayoutResponse {
    positions: LayoutNodePosition[];
    lanes: LayoutLaneResult[];
    durationMs: number;
}
