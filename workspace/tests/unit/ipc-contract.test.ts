import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { IPC_CHANNELS, IPC_VERSION, isIpcVersionCompatible } from "../../src/shared/ipc";
import {
    chatSendRequestSchema,
    chatStopRequestSchema,
    chooseDirectoryRequestSchema,
    chooseFileRequestSchema,
    configGetRequestSchema,
    configTestProviderRequestSchema,
    configUpdateRequestSchema,
    exportDiagnosticsRequestSchema,
    getInfoRequestSchema,
    mapApplyPatchRequestSchema,
    mapExportRequestSchema,
    mapHistoryRequestSchema,
    mapImportRequestSchema,
    mapLoadRequestSchema,
    mapRestoreRequestSchema,
    mapValidateRequestSchema,
    pingRequestSchema,
    prepareExampleRequestSchema,
    sessionCreateRequestSchema,
    sessionGetRequestSchema,
    sessionListRequestSchema,
    sessionSetModelRequestSchema,
    setPreferencesRequestSchema,
    showItemRequestSchema,
    workspaceCloseRequestSchema,
    workspaceCreateRequestSchema,
    workspaceDescribeFilesRequestSchema,
    workspaceListRequestSchema,
    workspaceOpenRequestSchema,
    workspaceRemoveRequestSchema,
    workspaceRenameRequestSchema,
    workspaceRevokeTrustRequestSchema,
    workspaceSearchFilesRequestSchema,
    workspaceSearchNodesRequestSchema,
} from "../../src/shared/ipc-schemas";

const projectRoot = process.cwd();

function collectSources(directory: string): string[] {
    const files: string[] = [];
    for (const name of readdirSync(directory)) {
        const fullPath = join(directory, name);
        const info = statSync(fullPath);
        if (info.isDirectory()) {
            files.push(...collectSources(fullPath));
        } else if (name.endsWith(".ts") || name.endsWith(".tsx")) {
            files.push(fullPath);
        }
    }
    return files;
}

const FORBIDDEN_IMPORT =
    /(?:from\s+|require\s*\()\s*["'](node:[^"']+|electron|fs|path|os|crypto|child_process|url)["']/;

describe("IPC 契约", () => {
    it("通道使用命名空间前缀且不重复", () => {
        const values = Object.values(IPC_CHANNELS);
        expect(new Set(values).size).toBe(values.length);
        for (const channel of values) {
            expect(channel).toMatch(/^(app|workspace|config|session|chat|history|map):[a-z-]+$/);
        }
        expect(IPC_CHANNELS.ping).toBe("app:ping");
    });

    it("版本握手常量可用于渲染进程", () => {
        expect(isIpcVersionCompatible({ ipcVersion: IPC_VERSION })).toBe(true);
        expect(isIpcVersionCompatible({ ipcVersion: IPC_VERSION + 1 })).toBe(false);
    });

    it("ping 参数缺省为空字符串", () => {
        expect(pingRequestSchema.parse({})).toEqual({ message: "" });
    });

    it("拒绝超长 ping 消息", () => {
        expect(() => pingRequestSchema.parse({ message: "x".repeat(201) })).toThrow();
    });

    it("无参数通道只接受 undefined", () => {
        expect(getInfoRequestSchema.parse(undefined)).toBeUndefined();
        expect(configGetRequestSchema.parse(undefined)).toBeUndefined();
        expect(exportDiagnosticsRequestSchema.parse(undefined)).toBeUndefined();
        expect(() => getInfoRequestSchema.parse({})).toThrow();
        expect(() => configGetRequestSchema.parse({})).toThrow();
        expect(() => exportDiagnosticsRequestSchema.parse({})).toThrow();
    });

    it("模型连接测试参数受约束", () => {
        expect(configTestProviderRequestSchema.parse({ providerId: "hedu" })).toEqual({ providerId: "hedu" });
        expect(configTestProviderRequestSchema.parse({ providerId: "hedu", model: "deepseek-v4-flash" })).toEqual({
            providerId: "hedu",
            model: "deepseek-v4-flash",
        });
        expect(() => configTestProviderRequestSchema.parse({ providerId: "" })).toThrow();
        expect(() => configTestProviderRequestSchema.parse({ providerId: "bad id" })).toThrow();
        expect(() => configTestProviderRequestSchema.parse({ providerId: "hedu", extra: true })).toThrow();
    });

    it("设置更新参数校验 Provider、权限与密钥", () => {
        const parsed = configUpdateRequestSchema.parse({
            defaultProvider: "hedu",
            providers: {
                hedu: {
                    type: "openai-compatible",
                    baseUrl: "https://token.example.com/v1",
                    models: ["deepseek-v4-flash", "deepseek-v4-flash", "deepseek-chat"],
                    apiKeyEnv: "HEDU_API_KEY",
                    enabled: true,
                },
            },
            permissions: {
                mode: "auto",
                allowPaths: ["D:\\shared"],
                allow: ["fs.read"],
                deny: ["shell.exec"],
            },
            apiKey: { providerId: "hedu", action: "set", value: "sk-test" },
        });

        expect(parsed.providers?.hedu.models).toEqual(["deepseek-v4-flash", "deepseek-chat"]);
        expect(parsed.providers?.hedu.baseUrl).toBe("https://token.example.com/v1");
        expect(parsed.permissions).toEqual({
            mode: "auto",
            allowPaths: ["D:\\shared"],
            allow: ["fs.read"],
            deny: ["shell.exec"],
        });
        expect(parsed.apiKey).toEqual({ providerId: "hedu", action: "set", value: "sk-test" });
    });

    it("设置更新拒绝空请求、未知字段与非法值", () => {
        expect(() => configUpdateRequestSchema.parse({})).toThrow();
        expect(() => configUpdateRequestSchema.parse({ defaultProvider: "hedu", unknown: true })).toThrow();
        expect(() => configUpdateRequestSchema.parse({ providers: { hedu: { baseUrl: "not a url" } } })).toThrow();
        expect(() => configUpdateRequestSchema.parse({ providers: { hedu: { models: [] } } })).toThrow();
        expect(() => configUpdateRequestSchema.parse({ providers: { hedu: { apiKeyEnv: "1BAD" } } })).toThrow();
        expect(() => configUpdateRequestSchema.parse({ apiKey: { providerId: "hedu", action: "set" } })).toThrow();
        expect(() =>
            configUpdateRequestSchema.parse({
                apiKey: { providerId: "hedu", action: "clear", value: "sk-test" },
            }),
        ).toThrow();
        expect(() => configUpdateRequestSchema.parse({ permissions: { mode: "always" } })).toThrow();
    });

    it("列表参数有默认值并拒绝越界 limit", () => {
        expect(workspaceListRequestSchema.parse(undefined)).toEqual({});
        expect(workspaceListRequestSchema.parse({ sort: "created", limit: 20 })).toEqual({
            sort: "created",
            limit: 20,
        });
        expect(() => workspaceListRequestSchema.parse({ limit: 0 })).toThrow();
        expect(() => workspaceListRequestSchema.parse({ unknown: true })).toThrow();
    });

    it("创建工作区补默认值并拒绝非法输入", () => {
        expect(workspaceCreateRequestSchema.parse({ path: "C:\\design" })).toMatchObject({
            path: "C:\\design",
            description: "",
            tags: [],
            settings: {},
            template: "blank",
        });
        expect(workspaceCreateRequestSchema.parse({ path: "C:\\design", template: "mobile-app" }).template).toBe(
            "mobile-app",
        );
        expect(() => workspaceCreateRequestSchema.parse({ path: "" })).toThrow();
        expect(() => workspaceCreateRequestSchema.parse({ path: "C:\\design", kind: "design" })).toThrow();
        expect(() => workspaceCreateRequestSchema.parse({ path: "C:\\design", template: "unknown" })).toThrow();
        expect(() =>
            workspaceCreateRequestSchema.parse({
                path: "C:\\design",
                tags: Array.from({ length: 21 }, (_, index) => `tag-${index}`),
            }),
        ).toThrow();
    });

    it("目录与文件选择参数有默认值并校验扩展名过滤器", () => {
        expect(chooseDirectoryRequestSchema.parse(undefined)).toEqual({});
        expect(chooseDirectoryRequestSchema.parse({ title: "选择位置", defaultPath: "D:\\design" })).toEqual({
            title: "选择位置",
            defaultPath: "D:\\design",
        });

        expect(chooseFileRequestSchema.parse(undefined)).toEqual({});
        expect(
            chooseFileRequestSchema.parse({
                title: "选择需求文档",
                filters: [{ name: "需求文档", extensions: ["md", "txt"] }],
            }),
        ).toMatchObject({
            title: "选择需求文档",
            filters: [{ name: "需求文档", extensions: ["md", "txt"] }],
        });
        expect(() => chooseFileRequestSchema.parse({ filters: [{ name: "文档", extensions: [".md"] }] })).toThrow();
        expect(() => chooseFileRequestSchema.parse({ filters: [{ name: "", extensions: ["md"] }] })).toThrow();
        expect(() => chooseFileRequestSchema.parse({ filters: [{ name: "全部", extensions: [] }] })).toThrow();
    });

    it("偏好补丁接受 mapView 并拒绝未知视图", () => {
        expect(setPreferencesRequestSchema.parse({ mapView: "table" })).toEqual({ mapView: "table" });
        expect(setPreferencesRequestSchema.parse({})).toEqual({});
        expect(() => setPreferencesRequestSchema.parse({ mapView: "diagram" })).toThrow();
        expect(() => setPreferencesRequestSchema.parse({ unknown: true })).toThrow();
    });

    it("示例准备只接受随包示例标识", () => {
        expect(prepareExampleRequestSchema.parse({ name: "cfuq-demo" })).toEqual({ name: "cfuq-demo" });
        expect(() => prepareExampleRequestSchema.parse({ name: "system-admin-demo" })).toThrow();
        expect(() => prepareExampleRequestSchema.parse({ name: "../escape" })).toThrow();
        expect(() => prepareExampleRequestSchema.parse({ name: "cfuq-demo", extra: true })).toThrow();
    });

    it("打开、关闭与撤销信任参数受约束", () => {
        expect(workspaceOpenRequestSchema.parse({ target: "C:\\design" })).toEqual({
            target: "C:\\design",
            trust: "prompt",
        });
        expect(() => workspaceOpenRequestSchema.parse({ target: "C:\\design", trust: "always" })).toThrow();
        expect(workspaceCloseRequestSchema.parse({ path: "C:\\design" })).toEqual({ path: "C:\\design" });
        expect(() => workspaceRevokeTrustRequestSchema.parse({ path: "" })).toThrow();
    });

    it("删除工作区要求合法 ws_ id 并默认移入回收站", () => {
        const id = `ws_${"0".repeat(26)}`;
        expect(workspaceRemoveRequestSchema.parse({ id })).toEqual({ id, moveToTrash: true });
        expect(() => workspaceRemoveRequestSchema.parse({ id: "ws_bad" })).toThrow();
    });

    it("重命名显示名与在文件管理器中显示使用受约束的路径/名称", () => {
        const id = `ws_${"0".repeat(26)}`;
        expect(workspaceRenameRequestSchema.parse({ id, name: " 晨风 面料 " })).toEqual({
            id,
            name: "晨风 面料",
        });
        expect(() => workspaceRenameRequestSchema.parse({ id, name: "   " })).toThrow();
        expect(() => workspaceRenameRequestSchema.parse({ id, name: "a\u0000b" })).toThrow();
        expect(showItemRequestSchema.parse({ path: "C:\\design\\cfuq" })).toEqual({
            path: "C:\\design\\cfuq",
        });
        expect(() => showItemRequestSchema.parse({ path: "" })).toThrow();
    });

    it("会话参数校验工作区路径、id 与模型", () => {
        const sessionId = `ses_${"0".repeat(26)}`;
        expect(sessionListRequestSchema.parse({ workspacePath: "C:\\design" })).toEqual({
            workspacePath: "C:\\design",
        });
        expect(() => sessionListRequestSchema.parse({ workspacePath: "" })).toThrow();
        expect(() => sessionListRequestSchema.parse({ workspacePath: "C:\\design", extra: true })).toThrow();

        expect(
            sessionCreateRequestSchema.parse({
                workspacePath: "C:\\design",
                title: " 晨风设计 ",
                mode: "plan",
                model: { providerId: "hedu", modelId: "deepseek-v4-flash" },
            }),
        ).toEqual({
            workspacePath: "C:\\design",
            title: "晨风设计",
            mode: "plan",
            model: { providerId: "hedu", modelId: "deepseek-v4-flash" },
        });
        expect(() => sessionCreateRequestSchema.parse({ workspacePath: "C:\\design", title: "   " })).toThrow();
        expect(() => sessionCreateRequestSchema.parse({ workspacePath: "C:\\design", mode: "review" })).toThrow();

        expect(sessionGetRequestSchema.parse({ workspacePath: "C:\\design", sessionId })).toEqual({
            workspacePath: "C:\\design",
            sessionId,
        });
        expect(() => sessionGetRequestSchema.parse({ workspacePath: "C:\\design", sessionId: "ses_bad" })).toThrow();

        expect(
            sessionSetModelRequestSchema.parse({
                workspacePath: "C:\\design",
                sessionId,
                model: { providerId: "hedu", modelId: "deepseek-v4-pro" },
            }),
        ).toMatchObject({ sessionId, model: { providerId: "hedu", modelId: "deepseek-v4-pro" } });
        expect(() =>
            sessionSetModelRequestSchema.parse({
                workspacePath: "C:\\design",
                sessionId,
                model: { providerId: "", modelId: "deepseek-v4-pro" },
            }),
        ).toThrow();
    });

    it("引用搜索与拖入解析参数有默认值并限制数量", () => {
        const workspacePath = "C:\\design";
        expect(workspaceSearchFilesRequestSchema.parse({ workspacePath })).toEqual({
            workspacePath,
            query: "",
            limit: 50,
        });
        expect(workspaceSearchFilesRequestSchema.parse({ workspacePath, query: " 需求 ", limit: 10 })).toEqual({
            workspacePath,
            query: "需求",
            limit: 10,
        });
        expect(() => workspaceSearchFilesRequestSchema.parse({ workspacePath, limit: 0 })).toThrow();
        expect(() => workspaceSearchFilesRequestSchema.parse({ workspacePath, limit: 201 })).toThrow();
        expect(() => workspaceSearchFilesRequestSchema.parse({ workspacePath, unknown: true })).toThrow();

        expect(workspaceSearchNodesRequestSchema.parse({ workspacePath })).toEqual({
            workspacePath,
            query: "",
            limit: 50,
        });
        expect(() => workspaceSearchNodesRequestSchema.parse({ workspacePath, query: "x".repeat(201) })).toThrow();

        expect(
            workspaceDescribeFilesRequestSchema.parse({
                workspacePath,
                paths: ["C:\\design\\a.md", "C:\\design\\a.md", "docs\\b.md"],
            }),
        ).toEqual({
            workspacePath,
            paths: ["C:\\design\\a.md", "docs\\b.md"],
        });
        expect(() => workspaceDescribeFilesRequestSchema.parse({ workspacePath, paths: [] })).toThrow();
        expect(() =>
            workspaceDescribeFilesRequestSchema.parse({
                workspacePath,
                paths: Array.from({ length: 21 }, (_, index) => `docs/${index}.md`),
            }),
        ).toThrow();
        expect(() => workspaceDescribeFilesRequestSchema.parse({ workspacePath, paths: [""] })).toThrow();
        expect(() => workspaceDescribeFilesRequestSchema.parse({ workspacePath, paths: ["a\0b"] })).toThrow();
    });

    it("对话发送与停止参数校验消息、模型、turnId 与引用", () => {
        const sessionId = `ses_${"0".repeat(26)}`;
        const turnId = "11111111-1111-4111-8111-111111111111";
        const request = {
            workspacePath: "C:\\design",
            sessionId,
            text: "帮我梳理登录流程",
            model: { providerId: "hedu", modelId: "deepseek-v4-flash" },
            turnId,
        };

        expect(chatSendRequestSchema.parse(request)).toEqual(request);
        expect(() => chatSendRequestSchema.parse({ ...request, text: "" })).toThrow();
        expect(() => chatSendRequestSchema.parse({ ...request, text: " \n\t " })).toThrow();
        expect(() => chatSendRequestSchema.parse({ ...request, turnId: "turn-1" })).toThrow();
        expect(() => chatSendRequestSchema.parse({ ...request, model: { providerId: "hedu", modelId: "" } })).toThrow();
        expect(chatStopRequestSchema.parse({ turnId })).toEqual({ turnId });
        expect(() => chatStopRequestSchema.parse({ turnId: "" })).toThrow();
    });

    it("对话引用按 kind+id 去重，拒绝未知类型与越界数量", () => {
        const sessionId = `ses_${"0".repeat(26)}`;
        const turnId = "11111111-1111-4111-8111-111111111111";
        const request = {
            workspacePath: "C:\\design",
            sessionId,
            text: "看看这些引用",
            model: { providerId: "hedu", modelId: "deepseek-v4-flash" },
            turnId,
        };

        const parsed = chatSendRequestSchema.parse({
            ...request,
            references: [
                { kind: "file", id: "docs/a.md" },
                { kind: "file", id: "docs/a.md" },
                { kind: "node", id: "n_login" },
                { kind: "image", id: "assets/logo.png" },
            ],
        });
        expect(parsed.references).toEqual([
            { kind: "file", id: "docs/a.md" },
            { kind: "node", id: "n_login" },
            { kind: "image", id: "assets/logo.png" },
        ]);

        expect(() =>
            chatSendRequestSchema.parse({ ...request, references: [{ kind: "url", id: "https://example.com" }] }),
        ).toThrow();
        expect(() => chatSendRequestSchema.parse({ ...request, references: [{ kind: "file", id: "" }] })).toThrow();
        expect(() =>
            chatSendRequestSchema.parse({
                ...request,
                references: [{ kind: "file", id: "a\0b" }],
            }),
        ).toThrow();
        expect(() =>
            chatSendRequestSchema.parse({
                ...request,
                references: Array.from({ length: 21 }, (_, index) => ({ kind: "file", id: `docs/${index}.md` })),
            }),
        ).toThrow();
    });

    it("总图 IPC 参数校验补丁、并发戳与导出格式", () => {
        const workspacePath = "C:\\design";
        expect(mapLoadRequestSchema.parse({ workspacePath })).toEqual({ workspacePath });
        const patch = mapApplyPatchRequestSchema.parse({
            workspacePath,
            ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
            scope: "function",
            message: "新增库存分组",
            expectedRevision: 2,
        });
        expect(patch).toMatchObject({
            workspacePath,
            scope: "function",
            message: "新增库存分组",
            expectedRevision: 2,
            ops: [{ op: "add", parentId: "n_func", node: { type: "functionGroup", name: "库存" } }],
        });
        expect(() => mapApplyPatchRequestSchema.parse({ workspacePath, ops: [] })).toThrow();
        expect(() =>
            mapApplyPatchRequestSchema.parse({
                workspacePath,
                ops: [{ op: "remove", id: "n_func" }],
                scope: "function",
                expectedHash: "not-a-hash",
            }),
        ).toThrow();

        expect(mapValidateRequestSchema.parse({ workspacePath })).toEqual({ workspacePath, strict: false });
        expect(mapHistoryRequestSchema.parse({ workspacePath })).toEqual({ workspacePath, limit: 50 });
        expect(mapRestoreRequestSchema.parse({ workspacePath, revision: 3 })).toEqual({
            workspacePath,
            revision: 3,
        });
        expect(mapExportRequestSchema.parse({ workspacePath, format: "ddl" })).toEqual({
            workspacePath,
            format: "ddl",
        });
        expect(
            mapExportRequestSchema.parse({
                workspacePath,
                format: "png",
                scope: "function",
                pngBase64: "iVBORw0KGgo=",
            }),
        ).toEqual({
            workspacePath,
            format: "png",
            scope: "function",
            pngBase64: "iVBORw0KGgo=",
        });
        expect(() => mapExportRequestSchema.parse({ workspacePath, format: "pdf" })).toThrow();
        expect(() => mapExportRequestSchema.parse({ workspacePath, format: "json", outPath: "" })).toThrow();
        expect(() => mapExportRequestSchema.parse({ workspacePath, format: "ddl", scope: "unknown" })).toThrow();

        const importRequest = {
            workspacePath,
            filePath: "C:\\design\\exports\\map-rev3.json",
            expectedRevision: 3,
        };
        expect(mapImportRequestSchema.parse(importRequest)).toEqual(importRequest);
        expect(() => mapImportRequestSchema.parse({ workspacePath, filePath: "" })).toThrow();
        expect(() => mapImportRequestSchema.parse({ ...importRequest, expectedRevision: -1 })).toThrow();
    });

    it("渲染进程与 shared 不直接导入 Node/Electron", () => {
        const sources = [
            ...collectSources(join(projectRoot, "src/renderer/src")),
            ...collectSources(join(projectRoot, "src/shared")),
        ];

        expect(sources.length).toBeGreaterThan(0);
        for (const file of sources) {
            const source = readFileSync(file, "utf8");
            const relativePath = relative(projectRoot, file).replaceAll("\\", "/");
            expect(source, `禁止导入 Node/Electron：${relativePath}`).not.toMatch(FORBIDDEN_IMPORT);
            if (relativePath.startsWith("src/shared/")) {
                expect(source, `shared 不能依赖 core：${relativePath}`).not.toMatch(/from\s+["'][^"']*core\//);
            }
        }
    });
});
