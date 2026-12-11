import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
    expectedArtifactName,
    resolveUpdateChannel,
    summarizeAsarEntries,
    validateUpdateUrl,
    verifyUpdateInfo,
} from "../../scripts/package-report.mjs";
import { readBuilderConfig, readJson } from "../../scripts/package-report.mjs";
import {
    buildBuilderArgs,
    createPackagePlan,
    parseArgs,
    resolveSigningPlan,
    resolveUpdatePlan,
    validateBuilderConfig,
} from "../../scripts/package-win.mjs";

const root = process.cwd();
const packageJson = readJson(join(root, "package.json")) as { version: string };

function baseOptions(overrides: Record<string, unknown> = {}) {
    return {
        plan: false,
        json: false,
        unsigned: false,
        requireSigning: false,
        skipBuild: false,
        dirOnly: false,
        updateUrl: null,
        updateChannel: null,
        help: false,
        ...overrides,
    };
}

describe("Windows 打包计划", () => {
    it("默认生成未签名计划并带 -unsigned 后缀", () => {
        const plan = createPackagePlan({ rootDir: root, env: {}, options: baseOptions() });
        expect(plan.appId).toBe("com.mindcode.desktop");
        expect(plan.version).toBe(packageJson.version);
        expect(plan.signing.mode).toBe("unsigned");
        expect(plan.artifact.name).toBe(`MindCode-Setup-${packageJson.version}-unsigned.exe`);
        expect(plan.update).toMatchObject({ enabled: false, channel: "latest", expectedFile: "latest.yml" });
        expect(plan.warnings.length).toBeGreaterThan(0);
        const args = buildBuilderArgs({ plan, rootDir: root });
        expect(args).toContain("--win");
        expect(args).toContain("--x64");
        expect(args).toContain("--publish");
        expect(args).toContain("never");
        expect(args).toContain("--config.win.signExecutable=false");
        expect(args).toContain("--config.nsis.include=build/installer-unsigned.nsh");
        expect(args).not.toContain("--config.win.forceCodeSigning=true");
    });

    it("检测到证书时生成已签名计划，且不关闭签名", () => {
        const plan = createPackagePlan({
            rootDir: root,
            env: { WIN_CSC_LINK: "C:\\certs\\mindcode.pfx", WIN_CSC_KEY_PASSWORD: "fake" },
            options: baseOptions(),
        });
        expect(plan.signing.mode).toBe("signed");
        expect(plan.signing.certificateConfigured).toBe(true);
        expect(plan.signing.passwordConfigured).toBe(true);
        expect(plan.artifact.name).toBe(`MindCode-Setup-${packageJson.version}.exe`);
        const args = buildBuilderArgs({ plan, rootDir: root });
        expect(args).toContain("--config.win.forceCodeSigning=true");
        expect(args).not.toContain("--config.win.signExecutable=false");
        expect(args).not.toContain("--config.nsis.include=build/installer-unsigned.nsh");
    });

    it("要求签名但无证书时失败", () => {
        expect(() =>
            createPackagePlan({
                rootDir: root,
                env: { MINDCODE_REQUIRE_SIGNING: "1" },
                options: baseOptions(),
            }),
        ).toThrow(/WIN_CSC_LINK/);
    });

    it("显式未签名可覆盖已配置证书", () => {
        const plan = createPackagePlan({
            rootDir: root,
            env: { CSC_LINK: "C:\\certs\\mindcode.pfx" },
            options: baseOptions({ unsigned: true }),
        });
        expect(plan.signing.mode).toBe("unsigned");
        expect(plan.signing.disabledByFlag).toBe(true);
        expect(plan.warnings.join("\n")).toContain("显式请求未签名包");
    });

    it("HTTPS 更新源会生成 generic publish 参数", () => {
        const plan = createPackagePlan({
            rootDir: root,
            env: {},
            options: baseOptions({ updateUrl: "https://updates.mindcode.example/win/" }),
        });
        expect(plan.update).toMatchObject({
            enabled: true,
            url: "https://updates.mindcode.example/win",
            channel: "latest",
            expectedFile: "latest.yml",
        });
        const args = buildBuilderArgs({ plan, rootDir: root });
        expect(args).toContain("--config.publish.provider=generic");
        expect(args).toContain("--config.publish.url=https://updates.mindcode.example/win");
        expect(args).toContain("--config.publish.channel=latest");
    });

    it("拒绝非 HTTPS、带凭据的更新源与非法通道", () => {
        expect(() => validateUpdateUrl("http://updates.mindcode.example/win")).toThrow(/HTTPS/);
        expect(() => validateUpdateUrl("https://user:pass@updates.mindcode.example/win")).toThrow(/用户名或密码/);
        expect(() => resolveUpdateChannel("0.1.0", "bad channel")).toThrow(/不合法/);
    });

    it("稳定版更新通道为 latest，历史预发布版本仍可推导，也可显式覆盖", () => {
        expect(resolveUpdateChannel("0.1.0")).toBe("latest");
        expect(resolveUpdateChannel("0.1.0-alpha.0")).toBe("alpha");
        expect(resolveUpdateChannel("0.1.0-beta.2")).toBe("beta");
        expect(resolveUpdateChannel("0.1.0", "beta")).toBe("beta");
        const update = resolveUpdatePlan({
            env: { MINDCODE_UPDATE_URL: "https://updates.mindcode.example/win", MINDCODE_UPDATE_CHANNEL: "beta" },
            options: baseOptions(),
            version: "0.1.0",
        });
        expect(update.channel).toBe("beta");
        expect(update.expectedFile).toBe("beta.yml");
    });

    it("参数解析支持 --update-url= 与 --update-channel=", () => {
        const options = parseArgs([
            "--unsigned",
            "--update-url=https://updates.mindcode.example/win",
            "--update-channel=beta",
            "--plan",
            "--json",
        ]);
        expect(options.unsigned).toBe(true);
        expect(options.plan).toBe(true);
        expect(options.json).toBe(true);
        expect(options.updateUrl).toBe("https://updates.mindcode.example/win");
        expect(options.updateChannel).toBe("beta");
    });

    it("签名计划在要求签名且显式未签名时失败", () => {
        expect(() =>
            resolveSigningPlan({ env: {}, options: baseOptions({ unsigned: true, requireSigning: true }) }),
        ).toThrow(/不能同时使用/);
    });

    it("仓库 electron-builder.yml 通过打包门禁校验", () => {
        const packageJson = readJson(join(root, "package.json"));
        const config = readBuilderConfig(root);
        expect(validateBuilderConfig(config, packageJson)).toEqual([]);
        expect(expectedArtifactName({ version: "0.1.0", mode: "signed" })).toBe("MindCode-Setup-0.1.0.exe");
        expect(expectedArtifactName({ version: "0.1.0", mode: "unsigned" })).toBe("MindCode-Setup-0.1.0-unsigned.exe");
    });
});

describe("安装包报告检查", () => {
    const packageJson = {
        devDependencies: {
            "@xyflow/react": "1.0.0",
            typescript: "5.9.3",
        },
    };

    it("识别必需项、源码/测试/.env/sourcemap 与开发依赖", () => {
        const clean = summarizeAsarEntries(
            ["\\out\\main\\index.js", "\\out\\preload\\index.js", "\\out\\renderer\\index.html", "\\package.json"],
            packageJson,
        );
        expect(clean.ok).toBe(true);
        expect(clean.entries).toBe(4);

        const dirty = summarizeAsarEntries(
            [
                "\\out\\main\\index.js",
                "\\out\\main\\index.js.map",
                "\\src\\main\\index.ts",
                "\\tests\\unit\\demo.ts",
                "\\.env.local",
                "\\node_modules\\@xyflow\\react\\index.js",
                "\\package.json",
            ],
            packageJson,
        );
        expect(dirty.ok).toBe(false);
        expect(dirty.missingRequired).toContain("/out/preload/index.js");
        expect(dirty.forbidden).toEqual(
            expect.arrayContaining([
                "/out/main/index.js.map",
                "/src/main/index.ts",
                "/tests/unit/demo.ts",
                "/.env.local",
            ]),
        );
        expect(dirty.devPackages).toContain("/node_modules/@xyflow/react/index.js");
    });

    it("校验更新 feed 的版本、路径、大小、sha512 与 releaseDate", () => {
        const text = [
            "version: 0.1.0",
            "files:",
            "  - url: MindCode-Setup-0.1.0.exe",
            "    sha512: abc",
            "    size: 10",
            "path: MindCode-Setup-0.1.0.exe",
            "sha512: abc",
            "releaseDate: '2026-12-04T00:00:00.000Z'",
            "",
        ].join("\n");
        const verified = verifyUpdateInfo({
            text,
            artifactName: "MindCode-Setup-0.1.0.exe",
            artifactSize: 10,
            artifactSha512: "abc",
            version: "0.1.0",
        });
        expect(verified.ok).toBe(true);
        const mismatch = verifyUpdateInfo({
            text,
            artifactName: "other.exe",
            artifactSize: 11,
            artifactSha512: "def",
            version: "0.1.1",
        });
        expect(mismatch.ok).toBe(false);
        expect(mismatch.checks).toMatchObject({ version: false, path: false, size: false, sha512: false });
    });
});
