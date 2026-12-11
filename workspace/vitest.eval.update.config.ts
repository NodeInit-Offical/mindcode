import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.eval.config";

/** 仅在显式更新基线时使用：先跑全部用例，通过后写入 tests/eval/baseline.json。 */
export default mergeConfig(
    base,
    defineConfig({
        test: {
            env: {
                MINDCODE_EVAL_UPDATE: "1",
            },
        },
    }),
);
