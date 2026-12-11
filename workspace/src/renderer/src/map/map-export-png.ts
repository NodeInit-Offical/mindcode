import type { MapDocument, MapExportScope } from "../../../design/types";
import type { ResolvedTheme } from "../shell/theme";
import { buildMapExportSvg, mapExportViewId } from "./map-export-svg";
import { buildMapGraph } from "./map-graph";
import { buildMapLayout } from "./map-layout";

export interface MapPngPreview {
    /** `data:image/png;base64,...` */
    dataUrl: string;
    width: number;
    height: number;
    bytes: number;
    scale: number;
}

export interface RenderMapPngOptions {
    scope: MapExportScope;
    theme: ResolvedTheme;
}

function svgDataUrl(svg: string): string {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function loadImage(source: string): Promise<HTMLImageElement> {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        const timer = window.setTimeout(() => {
            image.onload = null;
            image.onerror = null;
            reject(new Error("PNG 预览渲染超时"));
        }, 20_000);
        image.onload = () => {
            window.clearTimeout(timer);
            resolve(image);
        };
        image.onerror = () => {
            window.clearTimeout(timer);
            reject(new Error("SVG 预览渲染失败"));
        };
        image.src = source;
    });
}

async function rasterize(svg: string, pixelWidth: number, pixelHeight: number): Promise<string> {
    const url = svgDataUrl(svg);
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    const context = canvas.getContext("2d");
    if (!context) {
        throw new Error("当前环境不支持 Canvas 2D，无法生成 PNG");
    }
    context.drawImage(image, 0, 0, pixelWidth, pixelHeight);
    return canvas.toDataURL("image/png");
}

export function pngBase64FromDataUrl(dataUrl: string): string {
    const marker = "base64,";
    const index = dataUrl.indexOf(marker);
    return index >= 0 ? dataUrl.slice(index + marker.length) : dataUrl;
}

export function pngBytesFromDataUrl(dataUrl: string): number {
    const base64 = pngBase64FromDataUrl(dataUrl).replace(/\s+/g, "");
    const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

/**
 * 渲染评审 PNG：渲染进程内完成树形布局、SVG 绘制与 Canvas 栅格化，
 * 主进程只接收 Base64 并做签名/尺寸校验后写盘。
 */
export async function renderMapPng(mapDocument: MapDocument, options: RenderMapPngOptions): Promise<MapPngPreview> {
    const view = mapExportViewId(options.scope);
    const graph = buildMapGraph(mapDocument, view);
    const layout = buildMapLayout(graph);
    const root = mapDocument.nodes[mapDocument.rootId];
    const built = buildMapExportSvg(graph, layout, {
        theme: options.theme,
        scale: 2,
        title: `${root?.name ?? "软件地图"} · rev ${mapDocument.revision}`,
    });
    const dataUrl = await rasterize(built.svg, built.pixelWidth, built.pixelHeight);
    return {
        dataUrl,
        width: built.pixelWidth,
        height: built.pixelHeight,
        bytes: pngBytesFromDataUrl(dataUrl),
        scale: built.scale,
    };
}
