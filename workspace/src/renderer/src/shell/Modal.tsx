import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";

export type ModalWidth = "sm" | "md" | "lg" | "xl";

export interface ModalProps {
    title: string;
    subtitle?: string;
    icon?: ReactNode;
    onClose: () => void;
    children: ReactNode;
    footer?: ReactNode;
    width?: ModalWidth;
    testId?: string;
}

/** 统一弹层：遮罩是可聚焦按钮，Esc 由外壳统一处理。 */
export function Modal({ title, subtitle, icon, onClose, children, footer, width = "md", testId }: ModalProps) {
    const panelRef = useRef<HTMLDialogElement>(null);

    useEffect(() => {
        const preferred = panelRef.current?.querySelector<HTMLElement>("[data-autofocus]");
        const fallback = panelRef.current?.querySelector<HTMLElement>("input, select, textarea, button");
        preferred?.focus();
        if (!preferred) {
            fallback?.focus();
        }
    }, []);

    return (
        <div className="mc-modal" data-testid={testId}>
            <button type="button" className="mc-modal__backdrop" aria-label="关闭对话框" onClick={onClose} />
            <dialog
                open
                className={`mc-modal__panel mc-modal__panel--${width}`}
                aria-modal="true"
                aria-label={title}
                ref={panelRef}
            >
                <header className="mc-modal__header">
                    {icon ? <span className="mc-modal__icon">{icon}</span> : null}
                    <div className="mc-modal__titles">
                        <h2>{title}</h2>
                        {subtitle ? <p>{subtitle}</p> : null}
                    </div>
                    <button type="button" className="mc-icon-button" aria-label="关闭" onClick={onClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                </header>
                <div className="mc-modal__body">{children}</div>
                {footer ? <footer className="mc-modal__footer">{footer}</footer> : null}
            </dialog>
        </div>
    );
}
