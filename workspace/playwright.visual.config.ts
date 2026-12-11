import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./tests/visual",
    timeout: 60_000,
    fullyParallel: false,
    workers: 1,
    reporter: [["list"]],
    snapshotPathTemplate: "{testDir}/__screenshots__/{testFilePath}/{arg}{ext}",
    expect: {
        toHaveScreenshot: {
            maxDiffPixelRatio: 0.001,
            animations: "disabled",
            caret: "hide",
            scale: "css",
        },
    },
    use: {
        trace: "retain-on-failure",
    },
});
