import { describe, expect, it } from "vitest";
import { buildMapExportSvg, mapExportViewId } from "../../src/renderer/src/map/map-export-svg";
import { buildMapGraph } from "../../src/renderer/src/map/map-graph";
import { MAP_CHILD_GAP, MAP_JUNCTION_OFFSET, fallbackMapLayout } from "../../src/renderer/src/map/map-layout";
import { makeNode, makeValidDocument } from "./support/map-fixture";

function buildSvg(theme: "light" | "dark", view: "overview" | "function" | "entry" | "table" = "overview") {
    const document = makeValidDocument();
    const graph = buildMapGraph(document, view);
    const layout = fallbackMapLayout(graph);
    return buildMapExportSvg(graph, layout, {
        theme,
        scale: 2,
        title: `${document.nodes[document.rootId]?.name ?? ""} · rev ${document.revision}`,
    });
}

describe("总图导出 · 静态 SVG", () => {
    it("按树形绘制节点、层级边与同级序号，不画泳道和跨模型链接", () => {
        const result = buildSvg("dark");
        expect(result.svg.startsWith("<svg")).toBe(true);
        expect(result.svg.endsWith("</svg>")).toBe(true);
        expect(result.width).toBeGreaterThan(0);
        expect(result.height).toBeGreaterThan(0);
        expect(result.pixelWidth).toBeGreaterThanOrEqual(result.width);
        expect(result.scale).toBeGreaterThan(0);

        for (const text of ["测试项目", "功能模型", "入口模型", "库表模型", "订单列表", "订单表"]) {
            expect(result.svg).toContain(text);
        }
        // 引用节点显示被引用 UI 的名称，而不是引用自身或旧入口名称。
        expect(result.svg).toContain("订单列表 · 界面引用");
        expect(result.svg).not.toContain("订单入口");
        expect(result.svg).not.toContain("读取");
        expect(result.svg).not.toContain("增删改查");
        expect(result.svg).not.toContain('id="mc-export-arrow"');
        // 字段与固定结构用虚线表达形式差异，与画布 role 样式一致。
        expect(result.svg).toContain("stroke-dasharray");
        expect(result.svg).toContain('id="mc-export-grid"');
        expect(result.svg).toContain('stroke="#334155"');
    });

    it("层级边从左到右以直角折线连接，竖干和末段各固定 17px", () => {
        const document = makeValidDocument();
        const graph = buildMapGraph(document);
        const layout = fallbackMapLayout(graph);
        const result = buildMapExportSvg(graph, layout, { theme: "dark", scale: 2 });
        const hierarchyEdges = graph.edges.filter((edge) => edge.kind === "hierarchy");
        const paths = [
            ...result.svg.matchAll(
                /<path d="M ([\d.]+) ([\d.]+) H ([\d.]+) V ([\d.]+) H ([\d.]+)" fill="none" stroke="#334155"/g,
            ),
        ];
        expect(paths).toHaveLength(hierarchyEdges.length);
        expect(result.svg).not.toMatch(/<path d="M [^"]*C /);
        for (const [, startX, , turnX, , endX] of paths) {
            // 统一标准：父右缘 → 竖干 17px，竖干 → 子左缘 17px，合计 34px。
            expect(Number(turnX) - Number(startX)).toBeCloseTo(MAP_JUNCTION_OFFSET, 5);
            expect(Number(endX) - Number(turnX)).toBeCloseTo(MAP_JUNCTION_OFFSET, 5);
            expect(Number(endX) - Number(startX)).toBeCloseTo(MAP_CHILD_GAP, 5);
        }
    });

    it("浅色/深色使用各自背景与文本色", () => {
        const light = buildSvg("light");
        const dark = buildSvg("dark");
        expect(light.svg).toContain('fill="#f6f7fa"');
        expect(light.svg).toContain('fill="#111827"');
        expect(dark.svg).toContain('fill="#0f1115"');
        expect(dark.svg).toContain('fill="#e8ebf0"');
    });

    it("功能模块、功能点与用户界面使用独立底色，浅深主题一致", () => {
        const document = makeValidDocument();
        const module = Object.values(document.nodes).find((node) => node.type === "functionModule");
        if (!module) {
            throw new Error("夹具缺少功能模块节点");
        }
        const point = makeNode({
            id: "n_point_export",
            type: "functionPoint",
            name: "查询订单",
            parentId: module.id,
            order: 0,
        });
        document.nodes[point.id] = point;
        const graph = buildMapGraph(document, "function", undefined, { scopeNodeId: module.id });
        const layout = fallbackMapLayout(graph);
        const light = buildMapExportSvg(graph, layout, { theme: "light" }).svg;
        const dark = buildMapExportSvg(graph, layout, { theme: "dark" }).svg;

        expect(light).toContain('fill="#fff3bf"');
        expect(light).toContain('stroke="#d97706"');
        expect(light).toContain('fill="#ffffff"');
        expect(light).toContain('stroke="#eab308"');
        expect(light).toContain('fill="#4a2f00"');
        expect(light).toContain('fill="#422006"');

        expect(dark).toContain('fill="#3a2f10"');
        expect(dark).toContain('stroke="#b45309"');
        expect(dark).toContain('fill="#ffffff"');
        expect(dark).toContain('stroke="#facc15"');
        expect(dark).toContain('fill="#fde68a"');
        expect(dark).toContain('fill="#422006"');

        // 概览图同时覆盖结构、界面、入口与数据家族。
        const overviewLight = buildSvg("light");
        expect(overviewLight.svg).toContain('fill="#eef2ff"');
        expect(overviewLight.svg).toContain('fill="#dcfce7"');
        expect(overviewLight.svg).toContain('fill="#052e16"');
        expect(overviewLight.svg).toContain('fill="#f0fdfa"');
        expect(overviewLight.svg).toContain('fill="#f8fafc"');
        const overviewDark = buildSvg("dark");
        expect(overviewDark.svg).toContain('fill="#1b2035"');
        expect(overviewDark.svg).toContain('fill="#12301f"');
        expect(overviewDark.svg).toContain('fill="#dcfce7"');
        expect(overviewDark.svg).toContain('fill="#0f2e2b"');
        expect(overviewDark.svg).toContain('fill="#1e293b"');
    });

    it("文本条目按多行导出为 tspan", () => {
        const document = makeValidDocument();
        const module = Object.values(document.nodes).find((node) => node.type === "functionModule");
        if (!module) {
            throw new Error("夹具缺少功能模块节点");
        }
        document.nodes.n_text_export = makeNode({
            id: "n_text_export",
            type: "functionPointText",
            name: "第一行\n第二行",
            parentId: module.id,
            order: 1,
        });
        const graph = buildMapGraph(document, "function", undefined, { scopeNodeId: module.id });
        const svg = buildMapExportSvg(graph, fallbackMapLayout(graph), { theme: "light" }).svg;
        expect(svg).toContain("<tspan");
        expect(svg).toContain("第一行");
        expect(svg).toContain("第二行");
    });

    it("按范围选择视图并转义节点文本", () => {
        expect(mapExportViewId("all")).toBe("overview");
        expect(mapExportViewId("function")).toBe("function");
        expect(mapExportViewId("entry")).toBe("entry");
        expect(mapExportViewId("table")).toBe("table");

        const document = makeValidDocument();
        const ui = Object.values(document.nodes).find((node) => node.type === "ui");
        if (!ui) {
            throw new Error("夹具缺少 UI 节点");
        }
        ui.name = '<script>alert("x")</script>';
        const graph = buildMapGraph(document, "function");
        const svg = buildMapExportSvg(graph, fallbackMapLayout(graph), { theme: "light" }).svg;
        expect(svg).toContain("&lt;script&gt;");
        expect(svg).not.toContain("<script>");
    });
});
