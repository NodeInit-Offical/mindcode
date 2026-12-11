// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import App from "../../src/renderer/src/App";
import { installFakeMindCodeApi, removeFakeMindCodeApi } from "./support/fake-api";

afterEach(() => {
    cleanup();
    removeFakeMindCodeApi();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.density;
});

describe("App 外壳", () => {
    it("启动后展示欢迎页与三栏骨架", async () => {
        installFakeMindCodeApi();
        render(<App />);

        expect(await screen.findByRole("heading", { name: "开始一个设计工作区" })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /新建设计工作区/ })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: /打开本地目录/ })).toBeInTheDocument();
        expect(screen.getByTestId("sidebar")).toBeInTheDocument();
        expect(screen.getByTestId("inspector")).toBeInTheDocument();
        expect(screen.getByTestId("status-bar")).toBeInTheDocument();
        expect(screen.queryByText("主进程连接不可用")).not.toBeInTheDocument();
    });
});
