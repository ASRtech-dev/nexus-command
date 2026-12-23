import { useEffect, useId, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** Right-hand drawer used by Studio for secondary content (toolbox, history). */
export function StudioSidePanel({
    open,
    title,
    subtitle,
    onClose,
    children,
}: {
    open: boolean;
    title: string;
    subtitle?: string;
    onClose: () => void;
    children: ReactNode;
}) {
    const titleId = useId();
    useEffect(() => {
        if (!open) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onClose();
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open, onClose]);

    return (
        <>
            <div
                className={`studio-side-panel__scrim${open ? ' studio-side-panel__scrim--open' : ''}`}
                aria-hidden="true"
                onClick={onClose}
            />
            <aside
                className={`studio-side-panel${open ? ' studio-side-panel--open' : ''}`}
                role="dialog"
                aria-modal="false"
                aria-labelledby={titleId}
                aria-hidden={!open}
                inert={!open}
            >
                <header className="studio-side-panel__header">
                    <div>
                        <h3 id={titleId} className="studio-side-panel__title">{title}</h3>
                        {subtitle && <p className="studio-side-panel__subtitle">{subtitle}</p>}
                    </div>
                    <button type="button" className="header__icon-btn" aria-label={`Close ${title}`} onClick={onClose}>
                        <X size={18} aria-hidden="true" />
                    </button>
                </header>
                <div className="studio-side-panel__body">{open ? children : null}</div>
            </aside>
        </>
    );
}
