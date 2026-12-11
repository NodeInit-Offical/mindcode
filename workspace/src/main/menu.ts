import { Menu, type MenuItemConstructorOptions, app, dialog } from "electron";
import type { AppMenuAction } from "../shared/ipc";

export interface AppMenuOptions {
    /** 开发构建显示重新加载与开发者工具。 */
    isDevelopment: boolean;
    onAction: (action: AppMenuAction) => void;
    /** 按预设比例缩放界面；用于验收 125%/150%/200%。 */
    onZoom?: (factor: number) => void;
}

function aboutDialog(): void {
    void dialog.showMessageBox({
        type: "info",
        title: "关于 MindCode",
        message: `MindCode ${app.getVersion()}`,
        detail: "本地优先的 AI 软件设计桌面应用。",
        buttons: ["知道了"],
        noLink: true,
    });
}

/**
 * 安装原生菜单。快捷键统一由菜单加速器处理，渲染进程只消费 `app:menu-action`，
 * 避免菜单与页面 keydown 重复触发同一动作。
 */
export function installAppMenu(options: AppMenuOptions): void {
    const send = (action: AppMenuAction): (() => void) => {
        return () => options.onAction(action);
    };

    const template: MenuItemConstructorOptions[] = [];

    if (process.platform === "darwin") {
        template.push({
            label: app.name,
            submenu: [
                { role: "about", label: "关于 MindCode" },
                { type: "separator" },
                { role: "services", label: "服务" },
                { type: "separator" },
                { role: "hide", label: "隐藏 MindCode" },
                { role: "hideOthers", label: "隐藏其他" },
                { role: "unhide", label: "全部显示" },
                { type: "separator" },
                { role: "quit", label: "退出 MindCode" },
            ],
        });
    }

    template.push({
        label: "文件",
        submenu: [
            { label: "新建工作区…", accelerator: "CmdOrCtrl+N", click: send("new") },
            { label: "打开工作区…", accelerator: "CmdOrCtrl+O", click: send("open-workspace") },
            { type: "separator" },
            { label: "设置…", accelerator: "CmdOrCtrl+,", click: send("settings") },
            { type: "separator" },
            ...(process.platform === "darwin" ? [] : [{ role: "quit" as const, label: "退出" }]),
        ],
    });

    template.push({
        label: "编辑",
        submenu: [
            { role: "undo", label: "撤销" },
            { role: "redo", label: "重做" },
            { type: "separator" },
            { role: "cut", label: "剪切" },
            { role: "copy", label: "复制" },
            { role: "paste", label: "粘贴" },
            { role: "selectAll", label: "全选" },
        ],
    });

    const viewSubmenu: MenuItemConstructorOptions[] = [
        { label: "命令面板…", accelerator: "CmdOrCtrl+K", click: send("command-palette") },
        { type: "separator" },
        { label: "对话", accelerator: "CmdOrCtrl+1", click: send("show-chat") },
        { label: "总图", accelerator: "CmdOrCtrl+2", click: send("show-map") },
        { type: "separator" },
        { label: "显示/隐藏左侧栏", accelerator: "CmdOrCtrl+B", click: send("toggle-sidebar") },
        { label: "显示/隐藏右侧栏", accelerator: "CmdOrCtrl+Shift+I", click: send("toggle-inspector") },
        { label: "切换主题", click: send("toggle-theme") },
        { type: "separator" },
        {
            label: "界面缩放",
            submenu: [1, 1.25, 1.5, 2].map((factor) => ({
                label: `${Math.round(factor * 100)}%`,
                click: () => options.onZoom?.(factor),
            })),
        },
        { role: "resetZoom", label: "实际大小" },
        { role: "zoomIn", label: "放大" },
        { role: "zoomOut", label: "缩小" },
    ];

    if (options.isDevelopment) {
        viewSubmenu.push(
            { type: "separator" },
            { role: "reload", label: "重新加载" },
            { role: "toggleDevTools", label: "开发者工具" },
        );
    }

    template.push({ label: "视图", submenu: viewSubmenu });

    template.push({
        label: "窗口",
        submenu: [
            { role: "minimize", label: "最小化" },
            ...(process.platform === "darwin"
                ? [{ role: "front" as const, label: "前置全部窗口" }]
                : [{ role: "close" as const, label: "关闭窗口" }]),
        ],
    });

    template.push({
        label: "帮助",
        submenu: [
            { label: "快捷键与帮助", accelerator: "F1", click: send("help") },
            { label: "关于 MindCode", click: aboutDialog },
        ],
    });

    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
