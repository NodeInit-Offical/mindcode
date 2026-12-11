import { type MapNodeFamily, mapNodeVisual } from "../../../design/node-visual";
import { isBodyTextType } from "../../../design/rules";
import type { MapExportScope } from "../../../design/types";
import type { ResolvedTheme } from "../shell/theme";
import {
    MAP_NODE_TYPE_LABELS,
    type MapGraph,
    type MapGraphNode,
    type MapLaneId,
    type MapNodeSize,
    type MapViewId,
    estimateMapNodeSize,
} from "./map-graph";
import { MAP_JUNCTION_OFFSET, type MapLayout } from "./map-layout";

export interface MapExportSvgOptions {
    theme: ResolvedTheme;
    /** PNG 输出倍率；1 = 屏幕像素，2 = 2x 评审图。 */
    scale?: number;
    title?: string;
}

export interface MapExportSvgResult {
    svg: string;
    /** 逻辑尺寸（CSS 像素）。 */
    width: number;
    height: number;
    /** 实际输出倍率；大图会被限制到平台可接受尺寸。 */
    scale: number;
    pixelWidth: number;
    pixelHeight: number;
}

const MAX_CANVAS_SIDE = 8192;
const MAX_CANVAS_AREA = 32_000_000;

interface FamilyPalette {
    fill: string;
    stroke: string;
    text: string;
    accent: string;
    badge: string;
    badgeText: string;
}

interface Palette {
    background: string;
    surface: string;
    surface2: string;
    border: string;
    text: string;
    muted: string;
    faint: string;
    accent: string;
    accentSoft: string;
    danger: string;
    warning: string;
    hierarchy: string;
    lanes: Record<MapLaneId, string>;
    families: Record<MapNodeFamily, FamilyPalette>;
}

const LIGHT: Palette = {
    background: "#f6f7fa",
    surface: "#ffffff",
    surface2: "#f2f4f8",
    border: "#e3e7ee",
    text: "#111827",
    muted: "#667085",
    faint: "#98a2b3",
    accent: "#4f46e5",
    accentSoft: "#eef2ff",
    danger: "#b91c1c",
    warning: "#b45309",
    hierarchy: "#cbd5e1",
    lanes: {
        function: "#4f46e5",
        entry: "#0284c7",
        table: "#64748b",
        instance: "#7c3aed",
        unassigned: "#98a2b3",
    },
    families: {
        structure: {
            fill: "#eef2ff",
            stroke: "#c7d2fe",
            text: "#1e1b4b",
            accent: "#4f46e5",
            badge: "#e0e7ff",
            badgeText: "#3730a3",
        },
        module: {
            fill: "#fff3bf",
            stroke: "#d97706",
            text: "#4a2f00",
            accent: "#d97706",
            badge: "#fde68a",
            badgeText: "#92400e",
        },
        point: {
            fill: "#ffffff",
            stroke: "#eab308",
            text: "#422006",
            accent: "#ca8a04",
            badge: "#fef9c3",
            badgeText: "#854d0e",
        },
        ui: {
            fill: "#dcfce7",
            stroke: "#16a34a",
            text: "#052e16",
            accent: "#16a34a",
            badge: "#bbf7d0",
            badgeText: "#166534",
        },
        entry: {
            fill: "#f0fdfa",
            stroke: "#99f6e4",
            text: "#042f2e",
            accent: "#0d9488",
            badge: "#ccfbf1",
            badgeText: "#115e59",
        },
        data: {
            fill: "#f8fafc",
            stroke: "#cbd5e1",
            text: "#0f172a",
            accent: "#64748b",
            badge: "#e2e8f0",
            badgeText: "#334155",
        },
    },
};

const DARK: Palette = {
    background: "#0f1115",
    surface: "#1e232c",
    surface2: "#252c38",
    border: "#2a303b",
    text: "#e8ebf0",
    muted: "#9aa4b2",
    faint: "#6b7686",
    accent: "#818cf8",
    accentSoft: "#1e2440",
    danger: "#f87171",
    warning: "#fbbf24",
    hierarchy: "#334155",
    lanes: {
        function: "#818cf8",
        entry: "#2dd4bf",
        table: "#94a3b8",
        instance: "#c084fc",
        unassigned: "#6b7686",
    },
    families: {
        structure: {
            fill: "#1b2035",
            stroke: "#4338ca",
            text: "#e0e7ff",
            accent: "#818cf8",
            badge: "#312e81",
            badgeText: "#c7d2fe",
        },
        module: {
            fill: "#3a2f10",
            stroke: "#b45309",
            text: "#fde68a",
            accent: "#fbbf24",
            badge: "#4a3b14",
            badgeText: "#fde68a",
        },
        point: {
            fill: "#ffffff",
            stroke: "#facc15",
            text: "#422006",
            accent: "#facc15",
            badge: "#fef3c7",
            badgeText: "#92400e",
        },
        ui: {
            fill: "#12301f",
            stroke: "#16a34a",
            text: "#dcfce7",
            accent: "#4ade80",
            badge: "#1a3d28",
            badgeText: "#dcfce7",
        },
        entry: {
            fill: "#0f2e2b",
            stroke: "#0f766e",
            text: "#ccfbf1",
            accent: "#2dd4bf",
            badge: "#134e4a",
            badgeText: "#99f6e4",
        },
        data: {
            fill: "#1e293b",
            stroke: "#475569",
            text: "#e2e8f0",
            accent: "#94a3b8",
            badge: "#334155",
            badgeText: "#cbd5e1",
        },
    },
};

export function mapExportViewId(scope: MapExportScope): MapViewId {
    if (scope === "all") {
        return "overview";
    }
    return scope;
}

function escapeXml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

/** 按显示宽度截断：中文/全角按 2 个单位计算，避免节点文字溢出卡片。 */
function truncateText(value: string, maxUnits: number): string {
    let units = 0;
    let result = "";
    for (const char of Array.from(value)) {
        const wide = /[\u1100-\u115f\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60]/.test(char);
        const width = wide ? 2 : 1;
        if (units + width > maxUnits) {
            return `${result}…`;
        }
        result += char;
        units += width;
    }
    return result;
}

function round(value: number): number {
    return Math.round(value * 10) / 10;
}

function nodeAccent(node: MapGraphNode, palette: Palette): string {
    if (node.isRoot) {
        return palette.accent;
    }
    return palette.families[mapNodeVisual(node.type).family].accent;
}

function nodeTitle(node: MapGraphNode): string {
    return `${node.displayName} · ${MAP_NODE_TYPE_LABELS[node.type] ?? node.type}`;
}

function nodeSize(node: MapGraphNode, layout: MapLayout): MapNodeSize {
    return layout.sizes.get(node.id) ?? estimateMapNodeSize(node);
}

/** 树形边：从父节点右缘中心到子节点左缘中心，使用直角折线，竖干在父右缘外 17px，末段 17px。 */
function edgePath(source: MapGraphNode, target: MapGraphNode, layout: MapLayout): string {
    const from = layout.positions.get(source.id);
    const to = layout.positions.get(target.id);
    if (!from || !to) {
        return "";
    }
    const sourceSize = nodeSize(source, layout);
    const startX = from.x + sourceSize.width;
    const startY = from.y + sourceSize.height / 2;
    const targetSize = nodeSize(target, layout);
    const endX = to.x;
    const endY = to.y + targetSize.height / 2;
    const turnX = startX + MAP_JUNCTION_OFFSET;
    return `M ${round(startX)} ${round(startY)} H ${round(turnX)} V ${round(endY)} H ${round(endX)}`;
}

/**
 * 把总图图数据与布局结果绘制为静态 SVG。
 * 树形布局、无泳道、无跨模型关联线，节点只画同级序号与显示名。
 */
export function buildMapExportSvg(
    graph: MapGraph,
    layout: MapLayout,
    options: MapExportSvgOptions,
): MapExportSvgResult {
    const palette = options.theme === "light" ? LIGHT : DARK;
    const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));

    let minX = 0;
    let minY = 0;
    let maxX = 320;
    let maxY = 240;

    for (const node of graph.nodes) {
        const position = layout.positions.get(node.id);
        if (!position) {
            continue;
        }
        const size = nodeSize(node, layout);
        minX = Math.min(minX, position.x);
        minY = Math.min(minY, position.y);
        maxX = Math.max(maxX, position.x + size.width);
        maxY = Math.max(maxY, position.y + size.height);
    }

    const left = Math.min(0, minX) - 24;
    const top = Math.min(0, minY) - (options.title ? 58 : 24);
    const width = Math.max(320, maxX - left + 24);
    const height = Math.max(240, maxY - top + 24);
    const requestedScale = options.scale ?? 2;
    const limitedScale = Math.min(
        MAX_CANVAS_SIDE / width,
        MAX_CANVAS_SIDE / height,
        Math.sqrt(MAX_CANVAS_AREA / (width * height)),
    );
    const scale = Math.max(0.2, Math.min(requestedScale, limitedScale));
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));
    const fontFamily = "'Segoe UI', 'Microsoft YaHei UI', 'PingFang SC', sans-serif";

    const parts: string[] = [];
    parts.push(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelWidth}" height="${pixelHeight}" viewBox="${round(
            left,
        )} ${round(top)} ${round(width)} ${round(height)}">`,
    );
    parts.push("<defs>");
    parts.push(
        `<pattern id="mc-export-grid" width="22" height="22" patternUnits="userSpaceOnUse"><path d="M 22 0 L 0 0 0 22" fill="none" stroke="${
            options.theme === "light" ? "rgba(17,24,39,0.055)" : "rgba(255,255,255,0.045)"
        }" stroke-width="1"/></pattern>`,
    );
    parts.push("</defs>");
    parts.push(
        `<rect x="${round(left)}" y="${round(top)}" width="${round(width)}" height="${round(height)}" fill="${palette.background}"/>`,
    );
    parts.push(
        `<rect x="${round(left)}" y="${round(top)}" width="${round(width)}" height="${round(height)}" fill="url(#mc-export-grid)"/>`,
    );

    if (options.title) {
        parts.push(
            `<text x="${round(left + 24)}" y="${round(top + 28)}" font-family="${fontFamily}" font-size="14" font-weight="600" fill="${palette.text}">${escapeXml(
                truncateText(options.title, 60),
            )}</text>`,
        );
    }

    for (const edge of graph.edges) {
        if (edge.kind !== "hierarchy") {
            continue;
        }
        const source = nodesById.get(edge.source);
        const target = nodesById.get(edge.target);
        if (!source || !target) {
            continue;
        }
        const path = edgePath(source, target, layout);
        if (path) {
            parts.push(`<path d="${path}" fill="none" stroke="${palette.hierarchy}" stroke-width="1.4"/>`);
        }
    }

    for (const node of graph.nodes) {
        const position = layout.positions.get(node.id);
        if (!position) {
            continue;
        }
        const size = nodeSize(node, layout);
        const isText = isBodyTextType(node.type);
        const isBrief = node.type === "functionBrief";
        const visual = mapNodeVisual(node.type);
        const familyPalette = palette.families[visual.family];
        const accent = nodeAccent(node, palette);
        let radius = 6;
        let strokeWidth = 1;
        let fill = familyPalette.fill;
        let dashed = false;
        let showAccent = true;
        switch (visual.role) {
            case "root":
                radius = 10;
                strokeWidth = 2;
                break;
            case "branch":
                radius = 8;
                strokeWidth = 1.5;
                break;
            case "group":
                radius = 9;
                fill = "none";
                showAccent = false;
                break;
            case "field":
                radius = 4;
                fill = palette.surface;
                dashed = true;
                showAccent = false;
                break;
            case "fixed":
                radius = 6;
                fill = "none";
                dashed = true;
                showAccent = false;
                break;
            default:
                break;
        }
        const stroke = node.hasError
            ? palette.danger
            : node.hasWarning
              ? palette.warning
              : visual.role === "root"
                ? palette.accent
                : familyPalette.stroke;
        const nameColor = isText
            ? palette.text
            : visual.role === "field" || visual.role === "fixed"
              ? palette.muted
              : familyPalette.text;
        const fontWeight = isText
            ? 400
            : visual.role === "root" || visual.role === "branch"
              ? 650
              : visual.role === "group"
                ? 550
                : visual.role === "field" || visual.role === "fixed"
                  ? 500
                  : 600;
        const x = position.x;
        const y = position.y;
        const centerY = y + size.height / 2;
        const badgeWidth = !node.isRoot && !isText && !isBrief && node.siblingIndex > 0 ? 16 : 0;
        const textX = isText ? x + 2 : x + 8 + badgeWidth + (badgeWidth > 0 ? 5 : 0);
        const textUnits = Math.max(4, Math.floor((size.width - (textX - x) - 12) / 6.5));

        parts.push("<g>");
        parts.push(`<title>${escapeXml(nodeTitle(node))}</title>`);
        if (!isText) {
            parts.push(
                `<rect x="${round(x)}" y="${round(y)}" width="${round(size.width)}" height="${round(
                    size.height,
                )}" rx="${radius}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${
                    dashed ? ' stroke-dasharray="3 3"' : ""
                }/>`,
            );
        }
        if (!isText && !isBrief && showAccent) {
            parts.push(
                `<rect x="${round(x + 1)}" y="${round(y + 1)}" width="3" height="${round(
                    size.height - 2,
                )}" rx="1.5" fill="${accent}"/>`,
            );
        }
        if (badgeWidth > 0) {
            parts.push(
                `<rect x="${round(x + 8)}" y="${round(centerY - 8)}" width="16" height="16" rx="4" fill="${familyPalette.badge}"/>`,
            );
            parts.push(
                `<text x="${round(x + 16)}" y="${round(centerY + 3.2)}" text-anchor="middle" font-family="${fontFamily}" font-size="9" fill="${familyPalette.badgeText}">${node.siblingIndex}</text>`,
            );
        }
        const nameLines = isText || isBrief ? node.displayName.split(/\r?\n/) : [node.displayName];
        const baseline = node.isRoot ? 4.6 : 4.1;
        const attributes = `font-family="${fontFamily}" font-size="${node.isRoot ? 13 : 11.5}" font-weight="${fontWeight}" fill="${nameColor}"`;
        if (nameLines.length === 1) {
            parts.push(
                `<text x="${round(textX)}" y="${round(centerY + baseline)}" ${attributes}>${escapeXml(
                    truncateText(nameLines[0] ?? "", textUnits),
                )}</text>`,
            );
        } else {
            const lineHeight = node.isRoot ? 15 : 13;
            const startY = centerY + baseline - ((nameLines.length - 1) * lineHeight) / 2;
            const spans = nameLines
                .map(
                    (line, index) =>
                        `<tspan x="${round(textX)}" y="${round(startY + index * lineHeight)}">${escapeXml(
                            truncateText(line, textUnits),
                        )}</tspan>`,
                )
                .join("");
            parts.push(`<text ${attributes}>${spans}</text>`);
        }
        if (node.hasError || node.hasWarning) {
            parts.push(
                `<circle cx="${round(x + size.width - 8)}" cy="${round(y + 8)}" r="3" fill="${
                    node.hasError ? palette.danger : palette.warning
                }"/>`,
            );
        }
        parts.push("</g>");
    }

    parts.push("</svg>");
    return {
        svg: parts.join(""),
        width,
        height,
        scale,
        pixelWidth,
        pixelHeight,
    };
}
