import { defineConfig } from "vitest/config";

/** T5-06 专用配置：默认 npm test 不包含评测，避免脚本化评测影响常规门禁。 */
export default defineConfig({
    test: {
        include: ["tests/eval/**/*.eval.test.ts"],
        environment: "node",
        reporters: ["default"],
        testTimeout: 60_000,
        hookTimeout: 60_000,
    },
});
