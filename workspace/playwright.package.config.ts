import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./tests/package",
    timeout: 180_000,
    fullyParallel: false,
    workers: 1,
    reporter: [["list"]],
    use: {
        trace: "retain-on-failure",
    },
});
