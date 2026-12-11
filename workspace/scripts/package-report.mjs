import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import asar from "@electron/asar";
import fuses from "@electron/fuses";
import yaml from "js-yaml";

export const APP_ID = "com.mindcode.desktop";
export const PRODUCT_NAME = "MindCode";
export const WINDOWS_ARCH = "x64";
export const PACKAGE_SIZE_LIMIT = 120 * 1024 * 1024;
export const UPDATE_FEED_FILES = ["latest.yml", "alpha.yml", "beta.yml"];

const REQUIRED_ASAR_ENTRIES = [
    "/out/main/index.js",
    "/out/preload/index.js",
    "/out/renderer/index.html",
    "/package.json",
];
const FORBIDDEN_ASAR_PREFIXES = [
    "/src",
    "/tests",
    "/test",
    "/coverage",
    "/test-results",
    "/playwright-report",
    "/blob-report",
];

const FUSE_OPTIONS = {
    runAsNode: "RunAsNode",
    enableCookieEncryption: "EnableCookieEncryption",
    enableNodeOptionsEnvironmentVariable: "EnableNodeOptionsEnvironmentVariable",
    enableNodeCliInspectArguments: "EnableNodeCliInspectArguments",
    enableEmbeddedAsarIntegrityValidation: "EnableEmbeddedAsarIntegrityValidation",
    onlyLoadAppFromAsar: "OnlyLoadAppFromAsar",
};

// @electron/fuses 的公开入口未导出 FuseState，wire 上 ENABLE=49、DISABLE=48。
const FUSE_STATE_ENABLE = 49;
const FUSE_STATE_DISABLE = 48;

export const EXPECTED_FUSES = {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
};

export function readJson(filePath) {
    return JSON.parse(readFileSync(filePath, "utf8"));
}

export function readBuilderConfig(rootDir) {
    const configPath = join(rootDir, "electron-builder.yml");
    return yaml.load(readFileSync(configPath, "utf8"));
}

export function resolveUpdateChannel(version, explicitChannel) {
    if (explicitChannel != null && explicitChannel.trim() !== "") {
        return validateChannel(explicitChannel.trim());
    }
    const prerelease = version.split("-")[1];
    if (!prerelease) {
        return "latest";
    }
    const channel = prerelease.split(".")[0];
    return channel === "" ? "latest" : validateChannel(channel);
}

export function validateChannel(channel) {
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/i.test(channel)) {
        throw new Error(`更新通道名不合法：${channel}（仅允许字母、数字和连字符）`);
    }
    return channel;
}

export function validateUpdateUrl(raw) {
    const trimmed = (raw ?? "").trim();
    if (trimmed === "") {
        return null;
    }
    let url;
    try {
        url = new URL(trimmed);
    } catch {
        throw new Error("MINDCODE_UPDATE_URL 不是合法 URL");
    }
    if (url.protocol !== "https:") {
        throw new Error("更新源必须使用 HTTPS（MINDCODE_UPDATE_URL）");
    }
    if (url.username || url.password) {
        throw new Error("更新源 URL 不能包含用户名或密码");
    }
    url.hash = "";
    url.search = "";
    return url.toString().replace(/\/$/, "");
}

export function expectedArtifactName({ productName = PRODUCT_NAME, version, mode }) {
    return `${productName}-Setup-${version}${mode === "unsigned" ? "-unsigned" : ""}.exe`;
}

export function normalizeAsarPath(entry) {
    const normalized = entry.replace(/\\/g, "/");
    return normalized.startsWith("/") ? normalized : `/${normalized}`;
}

export function summarizeAsarEntries(entries, packageJson) {
    const normalized = Array.from(new Set(entries.map(normalizeAsarPath))).sort();
    const required = Object.fromEntries(REQUIRED_ASAR_ENTRIES.map((entry) => [entry, normalized.includes(entry)]));
    const forbidden = normalized.filter((entry) => {
        const base = entry.slice(entry.lastIndexOf("/") + 1);
        if (base === ".env" || base.startsWith(".env.") || entry.endsWith(".map")) {
            return true;
        }
        return FORBIDDEN_ASAR_PREFIXES.some((prefix) => entry === prefix || entry.startsWith(`${prefix}/`));
    });
    const devDependencies = Object.keys(packageJson.devDependencies ?? {});
    const devPackages = normalized.filter((entry) =>
        devDependencies.some((name) => entry === `/node_modules/${name}` || entry.startsWith(`/node_modules/${name}/`)),
    );
    return {
        entries: normalized.length,
        required,
        missingRequired: Object.entries(required)
            .filter(([, present]) => !present)
            .map(([entry]) => entry),
        forbidden,
        devPackages,
        ok: Object.values(required).every(Boolean) && forbidden.length === 0 && devPackages.length === 0,
    };
}

function cleanYamlScalar(value) {
    return value
        .trim()
        .replace(/^"(.*)"$/, "$1")
        .replace(/^'(.*)'$/, "$1");
}

export function parseUpdateInfo(text) {
    const topLevel = {};
    const files = [];
    let currentFile = null;
    for (const line of text.split(/\r?\n/)) {
        if (/^files:\s*$/.test(line)) {
            continue;
        }
        const fileStart = /^\s*-\s+url:\s*(.+)$/.exec(line);
        if (fileStart) {
            currentFile = { url: cleanYamlScalar(fileStart[1]) };
            files.push(currentFile);
            continue;
        }
        const indented = /^\s+(sha512|size):\s*(.+)$/.exec(line);
        if (indented && currentFile != null) {
            currentFile[indented[1]] =
                indented[1] === "size" ? Number(cleanYamlScalar(indented[2])) : cleanYamlScalar(indented[2]);
            continue;
        }
        const top = /^([A-Za-z][\w]*):\s*(.*)$/.exec(line);
        if (top) {
            currentFile = null;
            topLevel[top[1]] = cleanYamlScalar(top[2]);
        }
    }
    const file = files[0] ?? null;
    return {
        version: topLevel.version ?? null,
        path: topLevel.path ?? null,
        sha512: topLevel.sha512 ?? file?.sha512 ?? null,
        size: file?.size ?? null,
        releaseDate: topLevel.releaseDate ?? null,
        files,
    };
}

export function verifyUpdateInfo({ text, artifactName, artifactSize, artifactSha512, version }) {
    const info = parseUpdateInfo(text);
    const checks = {
        version: info.version === version,
        path: info.path === artifactName,
        size: info.size === artifactSize,
        sha512: info.sha512 === artifactSha512,
        releaseDate: typeof info.releaseDate === "string" && info.releaseDate.length > 0,
    };
    return { info, checks, ok: Object.values(checks).every(Boolean) };
}

export async function hashFile(filePath) {
    const sha256 = createHash("sha256");
    const sha512 = createHash("sha512");
    for await (const chunk of createReadStream(filePath)) {
        sha256.update(chunk);
        sha512.update(chunk);
    }
    return {
        sha256: sha256.digest("hex"),
        sha512Base64: sha512.digest("base64"),
    };
}

export function getAuthenticodeSignature(filePath) {
    if (process.platform !== "win32") {
        return { status: "Unsupported", signed: false, timestamped: false, signerSubject: null };
    }
    const powershell =
        process.env.SystemRoot == null
            ? "powershell.exe"
            : join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const script = [
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
        "$sig = Get-AuthenticodeSignature -LiteralPath $env:MINDCODE_SIGN_PATH",
        "$signerSubject = $null",
        "$signerThumbprint = $null",
        "$timestamped = $false",
        "if ($sig.SignerCertificate) {",
        "  $signerSubject = [string]$sig.SignerCertificate.Subject",
        "  $signerThumbprint = [string]$sig.SignerCertificate.Thumbprint",
        "}",
        "if ($sig.TimeStamperCertificate) { $timestamped = $true }",
        "[pscustomobject]@{",
        "  status = [string]$sig.Status",
        "  signerSubject = $signerSubject",
        "  signerThumbprint = $signerThumbprint",
        "  timestamped = $timestamped",
        "} | ConvertTo-Json -Compress",
    ].join("\n");
    let output;
    try {
        output = execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", script], {
            encoding: "utf8",
            env: { ...process.env, MINDCODE_SIGN_PATH: filePath },
            windowsHide: true,
        });
    } catch (error) {
        return {
            status: "CheckFailed",
            signed: false,
            timestamped: false,
            signerSubject: null,
            error: error instanceof Error ? error.message : String(error),
        };
    }
    const parsed = JSON.parse(output.trim());
    const status = parsed.status ?? "Unknown";
    return {
        status,
        signed: status === "Valid",
        timestamped: Boolean(parsed.timestamped),
        signerSubject: parsed.signerSubject ?? null,
        signerThumbprint: parsed.signerThumbprint ?? null,
    };
}

export async function readFuseStates(executablePath) {
    const wire = await fuses.getCurrentFuseWire(executablePath);
    const states = {};
    for (const [name, optionName] of Object.entries(FUSE_OPTIONS)) {
        const option = fuses.FuseV1Options[optionName];
        const value = wire[option];
        states[name] = value === FUSE_STATE_ENABLE ? true : value === FUSE_STATE_DISABLE ? false : null;
    }
    return states;
}

function addCheck(checks, id, ok, detail, severity = "error") {
    checks.push({ id, ok, detail, severity });
}

export function writeSha256Sums(distDir, entries) {
    const content = entries.map(({ name, sha256 }) => `${sha256}  ${name}`).join("\n");
    writeFileSync(join(distDir, "SHA256SUMS"), `${content}\n`, "utf8");
}

/**
 * 收集安装包、asar、Fuses、签名与更新源证据。只在本地读取构建产物，不上传任何内容。
 */
export async function createPackageReport(options) {
    const {
        rootDir,
        distDir = join(rootDir, "dist"),
        productName = PRODUCT_NAME,
        appId = APP_ID,
        version,
        mode,
        requireSigning = false,
        certificateConfigured = false,
        update = { enabled: false, url: null, channel: resolveUpdateChannel(version) },
        artifactName = expectedArtifactName({ productName, version, mode }),
        dirOnly = false,
    } = options;
    if (!["signed", "unsigned"].includes(mode)) {
        throw new Error(`未知的打包模式：${mode}`);
    }
    const packageJson = readJson(join(rootDir, "package.json"));
    const unpackedDir = join(distDir, "win-unpacked");
    const executablePath = join(unpackedDir, `${productName}.exe`);
    const asarPath = join(unpackedDir, "resources", "app.asar");
    const artifactPath = dirOnly ? null : join(distDir, artifactName);
    const checks = [];

    addCheck(checks, "app-id", appId === APP_ID, `appId=${appId}`);
    addCheck(
        checks,
        "app-version",
        packageJson.version === version,
        `package.json=${packageJson.version}, 构建=${version}`,
    );
    if (!dirOnly) {
        const namingOk =
            mode === "unsigned" ? artifactName.endsWith("-unsigned.exe") : !artifactName.endsWith("-unsigned.exe");
        addCheck(checks, "artifact-naming", namingOk, artifactName);
        if (!existsSync(artifactPath)) {
            throw new Error(`安装包不存在：${artifactPath}`);
        }
    }

    let artifact = null;
    if (artifactPath != null) {
        const size = statSync(artifactPath).size;
        const hashes = await hashFile(artifactPath);
        artifact = {
            name: artifactName,
            path: relative(distDir, artifactPath).replace(/\\/g, "/"),
            size,
            sha256: hashes.sha256,
            sha512Base64: hashes.sha512Base64,
            withinSizeLimit: size <= PACKAGE_SIZE_LIMIT,
        };
        addCheck(
            checks,
            "package-size",
            size <= PACKAGE_SIZE_LIMIT,
            `${(size / 1024 / 1024).toFixed(1)} MB / 上限 ${PACKAGE_SIZE_LIMIT / 1024 / 1024} MB`,
            "warning",
        );
    }

    const signatureChecks = [];
    const inspectSignature = (filePath, label, requiredStatus) => {
        const signature = getAuthenticodeSignature(filePath);
        const ok = signature.status === requiredStatus;
        signatureChecks.push({
            label,
            file: relative(distDir, filePath).replace(/\\/g, "/"),
            status: signature.status,
            signed: signature.signed,
            timestamped: signature.timestamped,
            signerSubject: signature.signerSubject,
            ok,
        });
        return ok;
    };
    const signingOk = dirOnly
        ? true
        : inspectSignature(artifactPath, "installer", mode === "signed" ? "Valid" : "NotSigned");
    const appSignatureOk = inspectSignature(
        executablePath,
        "app-executable",
        mode === "signed" ? "Valid" : "NotSigned",
    );
    if (mode === "signed") {
        for (const signature of signatureChecks) {
            if (signature.ok && !signature.timestamped) {
                signature.warning = "已签名但未时间戳";
            }
        }
    }
    addCheck(
        checks,
        "signing",
        signingOk && appSignatureOk,
        mode === "signed" ? "要求 Authenticode 状态为 Valid" : "未签名包要求状态为 NotSigned",
    );
    if (mode === "signed" && requireSigning && !certificateConfigured) {
        addCheck(checks, "signing-certificate", false, "要求签名但未检测到签名证书环境变量");
    }

    let asarSummary = null;
    if (existsSync(asarPath)) {
        const entries = asar.listPackage(asarPath);
        asarSummary = {
            file: relative(distDir, asarPath).replace(/\\/g, "/"),
            size: statSync(asarPath).size,
            ...summarizeAsarEntries(entries, packageJson),
        };
        addCheck(
            checks,
            "asar-content",
            asarSummary.ok,
            asarSummary.ok
                ? `${asarSummary.entries} 项，无源码/测试/.env/sourcemap/开发依赖`
                : `缺失 ${asarSummary.missingRequired.join(", ") || "无"}；禁止项 ${asarSummary.forbidden.length}；开发依赖 ${asarSummary.devPackages.length}`,
        );
    } else {
        addCheck(checks, "asar-content", false, `未找到 ${asarPath}`);
    }

    let fuseReport = null;
    if (existsSync(executablePath)) {
        const states = await readFuseStates(executablePath);
        const mismatches = Object.entries(EXPECTED_FUSES).filter(([name, expected]) => states[name] !== expected);
        fuseReport = { states, expected: EXPECTED_FUSES, ok: mismatches.length === 0 };
        addCheck(
            checks,
            "electron-fuses",
            fuseReport.ok,
            fuseReport.ok ? "安全 Fuses 已启用" : `不匹配：${mismatches.map(([name]) => name).join(", ")}`,
        );
    } else {
        addCheck(checks, "electron-fuses", false, `未找到 ${executablePath}`);
    }

    let updateReport = {
        enabled: Boolean(update.enabled),
        url: update.url ?? null,
        channel: update.channel,
        expectedFile: `${update.channel}.yml`,
        present: false,
        checks: null,
        ok: true,
    };
    const updateFilePath = join(distDir, `${update.channel}.yml`);
    const strayFeedFiles = UPDATE_FEED_FILES.filter(
        (file) => file !== `${update.channel}.yml` && existsSync(join(distDir, file)),
    );
    updateReport.strayFiles = strayFeedFiles;
    if (update.enabled) {
        if (!existsSync(updateFilePath)) {
            updateReport.ok = false;
            addCheck(checks, "update-feed", false, `更新已启用但缺少 ${basename(updateFilePath)}`);
        } else if (artifact != null) {
            const verified = verifyUpdateInfo({
                text: readFileSync(updateFilePath, "utf8"),
                artifactName,
                artifactSize: artifact.size,
                artifactSha512: artifact.sha512Base64,
                version,
            });
            updateReport = {
                ...updateReport,
                present: true,
                info: verified.info,
                checks: verified.checks,
                ok: verified.ok,
            };
            addCheck(
                checks,
                "update-feed",
                verified.ok,
                verified.ok
                    ? `${basename(updateFilePath)} 与产物一致`
                    : `字段不一致：${Object.entries(verified.checks)
                          .filter(([, ok]) => !ok)
                          .map(([key]) => key)
                          .join(", ")}`,
            );
        }
    } else {
        updateReport.present = existsSync(updateFilePath);
        if (strayFeedFiles.length > 0 || updateReport.present) {
            addCheck(checks, "update-feed", true, "更新通道默认关闭；忽略遗留 feed 文件", "warning");
        }
    }

    const errors = checks.filter((check) => !check.ok && check.severity !== "warning");
    const warnings = checks.filter((check) => !check.ok && check.severity === "warning");
    const report = {
        schemaVersion: 1,
        generatedAt: new Date().toISOString(),
        app: {
            name: productName,
            appId,
            version,
            platform: process.platform,
            arch: WINDOWS_ARCH,
        },
        variant: mode,
        artifact,
        signing: {
            mode,
            requireSigning,
            certificateConfigured,
            checks: signatureChecks,
            ok: signingOk && appSignatureOk,
        },
        asar: asarSummary,
        fuses: fuseReport,
        update: updateReport,
        sizeLimit: PACKAGE_SIZE_LIMIT,
        checks,
        warnings,
        ok: errors.length === 0,
    };
    return { report, artifact, distDir };
}

export async function writePackageReport(options) {
    const { report, artifact, distDir } = await createPackageReport(options);
    writeFileSync(join(distDir, "package-report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    if (artifact != null) {
        writeSha256Sums(distDir, [artifact]);
    }
    return report;
}

export function formatReportSummary(report) {
    const lines = [];
    lines.push(`产物：${report.artifact?.name ?? "（仅目录包）"}`);
    lines.push(`模式：${report.variant === "signed" ? "已签名" : "未签名（文件名含 -unsigned）"}`);
    if (report.artifact != null) {
        lines.push(`大小：${(report.artifact.size / 1024 / 1024).toFixed(1)} MB，SHA256：${report.artifact.sha256}`);
    }
    lines.push(`签名：${report.signing.checks.map((item) => `${item.label}=${item.status}`).join("，")}`);
    lines.push(`asar：${report.asar?.entries ?? 0} 项，Fuses：${report.fuses?.ok ? "通过" : "未通过"}`);
    lines.push(`更新通道：${report.update.enabled ? `${report.update.url}（${report.update.channel}.yml）` : "关闭"}`);
    for (const check of report.checks.filter((item) => !item.ok)) {
        lines.push(`${check.severity === "warning" ? "警告" : "失败"}：${check.id} - ${check.detail}`);
    }
    lines.push(report.ok ? "打包校验通过" : "打包校验失败");
    return lines.join("\n");
}

/** 把遗留的更新 feed 移到 dist/.stale，避免关闭更新后误发布旧 latest.yml / alpha.yml。 */
export function quarantineStaleUpdateFeeds(distDir) {
    const stale = UPDATE_FEED_FILES.map((file) => join(distDir, file)).filter((file) => existsSync(file));
    if (stale.length === 0) {
        return [];
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const targetDir = resolve(distDir, ".stale", stamp);
    if (!targetDir.startsWith(`${resolve(distDir)}${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error(`拒绝写入 dist 之外的目录：${targetDir}`);
    }
    for (const file of stale) {
        if (dirname(resolve(file)) !== resolve(distDir)) {
            throw new Error(`拒绝移动 dist 之外的文件：${file}`);
        }
    }
    mkdirSync(targetDir, { recursive: true });
    for (const file of stale) {
        renameSync(file, join(targetDir, basename(file)));
    }
    return stale.map((file) => basename(file));
}
