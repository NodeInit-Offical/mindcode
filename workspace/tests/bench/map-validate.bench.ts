import { bench, describe } from "vitest";
import { validateMapDocument } from "../../src/design";
import { makeLargeDocument } from "../unit/support/map-fixture";

// 严格性能基线：用 `npm run bench:map` 手动运行，不与功能测试、CI 门禁混跑。
const document = makeLargeDocument();

describe("总图校验性能基线", () => {
    bench("1000+ 节点完整校验", () => {
        validateMapDocument(document);
    });
});
