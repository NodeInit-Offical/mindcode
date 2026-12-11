import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { isExternalUrlAllowed, shouldAllowNavigation } from "../../src/main/security";

const rendererFile = pathToFileURL(resolve("out/renderer/index.html")).href;

describe("外部链接协议", () => {
    it("允许 http 与 https", () => {
        expect(isExternalUrlAllowed("https://example.com/docs")).toBe(true);
        expect(isExternalUrlAllowed("http://localhost:8080/")).toBe(true);
    });

    it("拒绝 file/data/javascript 与非法 URL", () => {
        expect(isExternalUrlAllowed("file:///C:/Windows/System32/calc.exe")).toBe(false);
        expect(isExternalUrlAllowed("javascript:alert(1)")).toBe(false);
        expect(isExternalUrlAllowed("data:text/html,<h1>x</h1>")).toBe(false);
        expect(isExternalUrlAllowed("https://")).toBe(false);
        expect(isExternalUrlAllowed("not a url")).toBe(false);
    });
});

describe("应用内导航", () => {
    it("生产模式只允许同一个应用文档", () => {
        expect(shouldAllowNavigation(rendererFile, rendererFile)).toBe(true);
        expect(shouldAllowNavigation(`${rendererFile}#/welcome`, rendererFile)).toBe(true);
        expect(shouldAllowNavigation(pathToFileURL(resolve("out/renderer/other.html")).href, rendererFile)).toBe(false);
        expect(shouldAllowNavigation("https://example.com", rendererFile)).toBe(false);
    });

    it("开发模式只允许 Vite dev server 同源地址", () => {
        const appUrl = "http://localhost:5173/";
        expect(shouldAllowNavigation("http://localhost:5173/#/welcome", appUrl)).toBe(true);
        expect(shouldAllowNavigation("http://localhost:5173/src/main.tsx", appUrl)).toBe(true);
        expect(shouldAllowNavigation("http://localhost:5174/", appUrl)).toBe(false);
        expect(shouldAllowNavigation("https://localhost:5173/", appUrl)).toBe(false);
        expect(shouldAllowNavigation("https://example.com/", appUrl)).toBe(false);
    });

    it("拒绝 javascript/data/about 协议", () => {
        expect(shouldAllowNavigation("javascript:alert(1)", rendererFile)).toBe(false);
        expect(shouldAllowNavigation("data:text/html,hello", rendererFile)).toBe(false);
        expect(shouldAllowNavigation("about:blank", rendererFile)).toBe(false);
    });
});
