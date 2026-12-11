#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
    APP_ID,
    EXPECTED_FUSES,
    PACKAGE_SIZE_LIMIT,
    PRODUCT_NAME,
    WINDOWS_ARCH,
    expectedArtifactName,
    formatReportSummary,
    quarantineStaleUpdateFeeds,
    readBuilderConfig,
    readJson,
    resolveUpdateChannel,
    validateUpdateUrl,
    writePackageReport,
} from "./package-report.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUILDER_ARTIFACT_PATTERN = "${productName}-Setup-${version}.${ext}";

function envFlag(value) {
    return ["1", "true", "yes", "on"].includes(
        String(value ?? "")
            .trim()
            .toLowerCase(),
    );
}

function firstNonEmpty(...values) {
    return values.find((value) => typeof value === "string" && value.trim() !== "") ?? null;
}

export function parseArgs(argv) {
    const options = {
        plan: false,
        json: false,
        unsigned: false,
        requireSigning: false,
        skipBuild: false,
        dirOnly: false,
        updateUrl: null,
        updateChannel: null,
        help: false,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const argument = argv[index];
        const readValue = (name) => {
            const value = argv[index + 1];
            if (value == null || value.startsWith("--")) {
                throw new Error(`${name} 需要参数值`);
            }
            index += 1;
            return value;
        };
        if (argument === "--plan") {
            options.plan = true;
        } else if (argument === "--json") {
            options.json = true;
        } else if (argument === "--unsigned") {
            options.unsigned = true;
        } else if (argument === "--require-signing") {
            options.requireSigning = true;
        } else if (argument === "--skip-build") {
            options.skipBuild = true;
        } else if (argument === "--dir") {
            options.dirOnly = true;
        } else if (argument === "--update-url") {
            options.updateUrl = readValue(argument);
        } else if (argument.startsWith("--update-url=")) {
            options.updateUrl = argument.slice("--update-url=".length);
        } else if (argument === "--update-channel") {
            options.updateChannel = readValue(argument);
        } else if (argument.startsWith("--update-channel=")) {
            options.updateChannel = argument.slice("--update-channel=".length);
        } else if (argument === "--help" || argument === "-h") {
            options.help = true;
        } else {
            throw new Error(`未知参数：${argument}`);
        }
    }
    return options;
}

export function resolveSigningPlan({ env = process.env, options }) {
    const certificateLink = firstNonEmpty(env.WIN_CSC_LINK, env.CSC_LINK);
    const certificatePassword = firstNonEmpty(env.WIN_CSC_KEY_PASSWORD, env.CSC_KEY_PASSWORD);
    const certificateConfigured = Boolean(certificateLink);
    const passwordConfigured = Boolean(certificatePassword);
    const requireSigning = Boolean(options.requireSigning) || envFlag(env.MINDCODE_REQUIRE_SIGNING);
    if (options.unsigned && requireSigning) {
        throw new Error("--unsigned 与 --require-signing / MINDCODE_REQUIRE_SIGNING=1 不能同时使用");
    }
    const mode = options.unsigned ? "unsigned" : certificateConfigured ? "signed" : "unsigned";
    if (requireSigning && mode !== "signed") {
        throw new Error(
            "要求签名但未检测到 WIN_CSC_LINK/CSC_LINK。请通过 CI secret 或本机环境变量提供 PFX 路径，且不要把证书或密码写入仓库。",
        );
    }
    return {
        mode,
        requireSigning,
        certificateConfigured,
        passwordConfigured,
        disabledByFlag: options.unsigned,
    };
}

export function resolveUpdatePlan({ env = process.env, options, version }) {
    const rawUrl = options.updateUrl ?? env.MINDCODE_UPDATE_URL ?? "";
    const url = validateUpdateUrl(rawUrl);
    const channel = resolveUpdateChannel(version, options.updateChannel ?? env.MINDCODE_UPDATE_CHANNEL);
    return {
        enabled: url != null,
        url,
        channel,
        expectedFile: `${channel}.yml`,
    };
}

function normalizeTargets(target) {
    if (target == null) {
        return [];
    }
    const targets = Array.isArray(target) ? target : [target];
    return targets.map((item) => (typeof item === "string" ? { target: item, arch: null } : item));
}

export function validateBuilderConfig(config, packageJson) {
    const errors = [];
    if (config.appId !== APP_ID) {
        errors.push(`appId 应为 ${APP_ID}，实际为 ${config.appId}`);
    }
    if (config.productName !== PRODUCT_NAME) {
        errors.push(`productName 应为 ${PRODUCT_NAME}，实际为 ${config.productName}`);
    }
    if (packageJson.name !== "mindcode") {
        errors.push(`package.json name 应为 mindcode，实际为 ${packageJson.name}`);
    }
    if (packageJson.main !== "./out/main/index.js") {
        errors.push(`package.json main 应为 ./out/main/index.js，实际为 ${packageJson.main}`);
    }
    if (config.directories?.buildResources !== "build" || config.directories?.output !== "dist") {
        errors.push("directories.buildResources/output 应为 build/dist");
    }
    const files = config.files ?? [];
    if (!files.includes("out/**/*") || !files.includes("package.json")) {
        errors.push("files 必须只包含 out/**/* 与 package.json");
    }
    if (files.some((entry) => String(entry).includes("src") || String(entry).includes("tests"))) {
        errors.push("files 不能包含源码或测试目录");
    }
    if (config.asar !== true) {
        errors.push("asar 必须为 true");
    }
    for (const [name, expected] of Object.entries(EXPECTED_FUSES)) {
        if (config.electronFuses?.[name] !== expected) {
            errors.push(`electronFuses.${name} 应为 ${expected}`);
        }
    }
    const windowsTargets = normalizeTargets(config.win?.target);
    const nsisTarget = windowsTargets.find((item) => item.target === "nsis");
    if (nsisTarget == null) {
        errors.push("win.target 必须包含 nsis");
    } else {
        const archs = nsisTarget.arch ?? [];
        if (Array.isArray(archs) && archs.length > 0 && !archs.includes(WINDOWS_ARCH)) {
            errors.push(`win.target nsis 必须包含 ${WINDOWS_ARCH}`);
        }
    }
    if (config.win?.signExecutable === false) {
        errors.push("electron-builder.yml 不能固定 signExecutable=false；未签名构建由脚本显式覆盖");
    }
    if (config.win?.icon !== "build/icon.ico") {
        errors.push("win.icon 必须指向 build/icon.ico");
    }
    if (config.win?.forceCodeSigning === true) {
        errors.push("electron-builder.yml 不能固定 forceCodeSigning=true；签名构建由脚本显式覆盖");
    }
    if (config.win?.signtoolOptions?.signingHashAlgorithms?.includes("sha256") !== true) {
        errors.push("win.signtoolOptions.signingHashAlgorithms 必须包含 sha256");
    }
    const nsis = config.nsis ?? {};
    if (nsis.oneClick !== false) {
        errors.push("nsis.oneClick 必须为 false（assisted 安装）");
    }
    if (nsis.allowToChangeInstallationDirectory !== true) {
        errors.push("nsis.allowToChangeInstallationDirectory 必须为 true");
    }
    if (nsis.createStartMenuShortcut === false) {
        errors.push("nsis.createStartMenuShortcut 不能为 false");
    }
    if (nsis.deleteAppDataOnUninstall !== false) {
        errors.push("nsis.deleteAppDataOnUninstall 必须为 false");
    }
    if (nsis.artifactName !== BUILDER_ARTIFACT_PATTERN) {
        errors.push(`nsis.artifactName 应为 ${BUILDER_ARTIFACT_PATTERN}`);
    }
    const languages = nsis.installerLanguages ?? [];
    if (!languages.includes("zh_CN") || !languages.includes("en_US")) {
        errors.push("nsis.installerLanguages 必须包含 zh_CN 与 en_US");
    }
    if (config.publish != null && (!Array.isArray(config.publish) || config.publish.length > 0)) {
        errors.push("electron-builder.yml 不能固定 publish；更新通道必须由脚本显式启用");
    }
    return errors;
}

export function buildBuilderArgs({ plan, rootDir = ROOT }) {
    const args = [
        "--win",
        `--${WINDOWS_ARCH}`,
        "--publish",
        "never",
        "--config.electronDist=node_modules/electron/dist",
    ];
    if (plan.dirOnly) {
        args.push("--dir");
    }
    args.push(`--config.nsis.artifactName=${plan.artifact.name}`);
    if (plan.signing.mode === "unsigned") {
        args.push("--config.win.signExecutable=false");
        if (existsSync(join(rootDir, "build", "installer-unsigned.nsh"))) {
            args.push("--config.nsis.include=build/installer-unsigned.nsh");
        }
    }
    if (plan.signing.mode === "signed") {
        args.push("--config.win.forceCodeSigning=true");
    }
    if (plan.update.enabled) {
        args.push(
            "--config.publish.provider=generic",
            `--config.publish.url=${plan.update.url}`,
            `--config.publish.channel=${plan.update.channel}`,
        );
    }
    return args;
}

export function createPackagePlan({ rootDir = ROOT, env = process.env, options = parseArgs([]) } = {}) {
    const packageJson = readJson(join(rootDir, "package.json"));
    const config = readBuilderConfig(rootDir);
    const configErrors = validateBuilderConfig(config, packageJson);
    if (configErrors.length > 0) {
        throw new Error(`electron-builder.yml 校验失败：\n- ${configErrors.join("\n- ")}`);
    }
    const missingAssets = ["build/icon.ico", "build/icon.png"].filter((file) => !existsSync(join(rootDir, file)));
    if (missingAssets.length > 0) {
        throw new Error(`缺少打包资源：${missingAssets.join(", ")}`);
    }
    const signing = resolveSigningPlan({ env, options });
    const update = resolveUpdatePlan({ env, options, version: packageJson.version });
    const artifactName = expectedArtifactName({
        productName: config.productName,
        version: packageJson.version,
        mode: signing.mode,
    });
    const plan = {
        rootDir,
        platform: "win32",
        arch: WINDOWS_ARCH,
        appId: config.appId,
        productName: config.productName,
        version: packageJson.version,
        dirOnly: options.dirOnly,
        skipBuild: options.skipBuild,
        signing,
        update,
        artifact: {
            name: artifactName,
            path: `dist/${artifactName}`,
            sizeLimit: PACKAGE_SIZE_LIMIT,
        },
        commands: {
            build: ["electron-vite", "build"],
            package: [
                "electron-builder",
                ...buildBuilderArgs({
                    plan: { signing, update, artifact: { name: artifactName }, dirOnly: options.dirOnly },
                    rootDir,
                }),
            ],
        },
        warnings: [],
    };
    if (!signing.requireSigning && signing.mode === "unsigned" && !signing.disabledByFlag) {
        plan.warnings.push("未检测到签名证书，按未签名内测包处理，产物名将包含 -unsigned。");
    }
    if (signing.disabledByFlag && signing.certificateConfigured) {
        plan.warnings.push("检测到签名证书，但已显式请求未签名包；产物名将包含 -unsigned。");
    }
    return plan;
}

function runStep(label, command, args, { rootDir, env }) {
    process.stdout.write(`[package] ${label}\n`);
    const result = spawnSync(command, args, {
        cwd: rootDir,
        env,
        stdio: "inherit",
        windowsHide: false,
    });
    if (result.error) {
        throw result.error;
    }
    if (result.status !== 0) {
        throw new Error(`${label} 失败，退出码 ${result.status ?? "unknown"}`);
    }
}

function buildChildEnv(plan, env) {
    const signingEnvironmentKeys = new Set(["WIN_CSC_LINK", "CSC_LINK", "WIN_CSC_KEY_PASSWORD", "CSC_KEY_PASSWORD"]);
    const entries =
        plan.signing.mode === "unsigned"
            ? Object.entries(env).filter(([key]) => !signingEnvironmentKeys.has(key))
            : Object.entries(env);
    const childEnv = Object.fromEntries(entries);
    if (plan.signing.mode === "unsigned") {
        childEnv.CSC_IDENTITY_AUTO_DISCOVERY = "false";
    }
    childEnv.MINDCODE_BUILD_VARIANT = plan.signing.mode;
    return childEnv;
}

function printPlan(plan, json) {
    if (json) {
        process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
        return;
    }
    const lines = [
        "MindCode Windows NSIS 打包计划",
        `应用：${plan.productName} ${plan.version}（${plan.appId}）`,
        `产物：${plan.artifact.path}，上限 ${plan.artifact.sizeLimit / 1024 / 1024} MB`,
        `签名：${plan.signing.mode === "signed" ? "已签名" : "未签名（文件名含 -unsigned）"}`,
        `更新：${plan.update.enabled ? `${plan.update.url}（${plan.update.expectedFile}）` : "关闭"}`,
    ];
    for (const warning of plan.warnings) {
        lines.push(`警告：${warning}`);
    }
    if (plan.dirOnly) {
        lines.push("模式：仅目录包（--dir）");
    }
    lines.push(`构建：${plan.commands.build.join(" ")}`);
    lines.push(`打包：${plan.commands.package.join(" ")}`);
    process.stdout.write(`${lines.join("\n")}\n`);
}

export async function main(argv = process.argv.slice(2)) {
    const options = parseArgs(argv);
    if (options.help) {
        process.stdout.write(
            `${[
                "用法：node scripts/package-win.mjs [选项]",
                "",
                "  --plan                只输出计划，不构建",
                "  --json                与 --plan 搭配输出 JSON",
                "  --unsigned            强制未签名包（文件名含 -unsigned）",
                "  --require-signing     缺少签名证书时失败",
                "  --skip-build          跳过 electron-vite build",
                "  --dir                 只打目录包（win-unpacked）",
                "  --update-url <url>    启用 HTTPS 更新源并生成 feed",
                "  --update-channel <c>  覆盖更新通道（默认取版本预发布标识）",
                "",
                "签名证书只从 WIN_CSC_LINK/CSC_LINK 与 WIN_CSC_KEY_PASSWORD/CSC_KEY_PASSWORD 读取。",
            ].join("\n")}\n`,
        );
        return 0;
    }
    const plan = createPackagePlan({ rootDir: ROOT, env: process.env, options });
    if (options.plan) {
        printPlan(plan, options.json);
        return 0;
    }
    if (process.platform !== "win32") {
        throw new Error("T6-02 当前只支持 Windows x64 打包；macOS/Linux 按发布范围后置。");
    }
    const distDir = join(ROOT, "dist");
    mkdirSync(distDir, { recursive: true });
    if (!plan.update.enabled) {
        const quarantined = quarantineStaleUpdateFeeds(distDir);
        if (quarantined.length > 0) {
            process.stdout.write(`[package] 更新通道关闭，已将遗留 feed 移到 dist/.stale：${quarantined.join(", ")}\n`);
        }
    }
    const childEnv = buildChildEnv(plan, process.env);
    if (!plan.skipBuild) {
        runStep(
            "构建应用",
            process.execPath,
            [join(ROOT, "node_modules", "electron-vite", "bin", "electron-vite.js"), "build"],
            { rootDir: ROOT, env: childEnv },
        );
    }
    runStep(
        "生成 Windows 安装包",
        process.execPath,
        [join(ROOT, "node_modules", "electron-builder", "cli.js"), ...buildBuilderArgs({ plan })],
        { rootDir: ROOT, env: childEnv },
    );
    const report = await writePackageReport({
        rootDir: ROOT,
        distDir,
        productName: plan.productName,
        appId: plan.appId,
        version: plan.version,
        mode: plan.signing.mode,
        requireSigning: plan.signing.requireSigning,
        certificateConfigured: plan.signing.certificateConfigured,
        update: plan.update,
        artifactName: plan.artifact.name,
        dirOnly: plan.dirOnly,
    });
    process.stdout.write(`\n${formatReportSummary(report)}\n`);
    if (!report.ok) {
        throw new Error("打包校验未通过，详见 dist/package-report.json");
    }
    return 0;
}

if (process.argv[1] != null && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
    main().then(
        (code) => {
            process.exitCode = code;
        },
        (error) => {
            process.stderr.write(`[package] ${error instanceof Error ? error.message : String(error)}\n`);
            process.exitCode = 1;
        },
    );
}
