import { RotateCcw, TriangleAlert } from "lucide-react";
import { Component, type ErrorInfo, type ReactNode } from "react";

interface ErrorBoundaryProps {
    children: ReactNode;
}

interface ErrorBoundaryState {
    message: string | null;
}

/** 渲染崩溃兜底：给出原因与可点击的下一步（FR-UI-13）。 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    state: ErrorBoundaryState = { message: null };

    static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
        return { message: error instanceof Error ? error.message : "界面发生未知错误" };
    }

    componentDidCatch(error: unknown, info: ErrorInfo): void {
        // 不把堆栈写进界面，只保留控制台便于本地排查。
        console.error("MindCode 界面崩溃", error, info.componentStack);
    }

    render(): ReactNode {
        if (this.state.message === null) {
            return this.props.children;
        }
        return (
            <main className="mc-crash">
                <section className="mc-crash__card" role="alert">
                    <span className="mc-crash__icon" aria-hidden="true">
                        <TriangleAlert size={26} />
                    </span>
                    <p className="mc-eyebrow">界面未完成加载</p>
                    <h1>MindCode 遇到了一个界面错误</h1>
                    <p className="mc-crash__detail">{this.state.message}</p>
                    <p className="mc-muted">重新加载不会影响已保存的工作区与会话文件。</p>
                    <div className="mc-crash__actions">
                        <button
                            type="button"
                            className="mc-button mc-button--primary"
                            onClick={() => window.location.reload()}
                        >
                            <RotateCcw size={15} aria-hidden="true" />
                            重新加载界面
                        </button>
                    </div>
                </section>
            </main>
        );
    }
}
