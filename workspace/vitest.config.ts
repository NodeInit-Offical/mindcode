import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
    plugins: [react()],
    test: {
        include: [
            "tests/unit/**/*.test.ts",
            "tests/integration/**/*.test.ts",
            "tests/component/**/*.test.tsx",
            "tests/contract/**/*.test.ts",
        ],
        environment: "node",
        setupFiles: ["tests/setup/dom.ts"],
        testTimeout: 15_000,
        hookTimeout: 15_000,
        reporters: ["default"],
        coverage: {
            provider: "v8",
            include: ["src/core/**/*.ts", "src/design/**/*.ts"],
            reporter: ["text-summary", "json-summary"],
            reportsDirectory: "coverage",
            // 门禁以行/语句为主；分支覆盖率单独记录为 70% 防回退基线（见 07 §1.2）。
            thresholds: {
                statements: 80,
                lines: 80,
                functions: 80,
                branches: 70,
                "src/core/**": { statements: 80, lines: 80, functions: 80, branches: 70 },
                "src/design/**": { statements: 90, lines: 90, functions: 90, branches: 70 },
            },
        },
    },
});
