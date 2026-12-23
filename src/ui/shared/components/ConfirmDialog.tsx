// ============================================================
// Nexus Command — Accessible Native <dialog> Confirmation Provider
// Follows modern-web-guidance `dialog` best practices:
// - Native showModal(), Esc & backdrop handling, no redundant ARIA
// - Safe Cancel button receives initial autoFocus on destructive actions
// - Resets dialog.returnValue = '' on close to prevent stale values
// ============================================================

import React, { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';

export interface ConfirmOptions {
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    destructive?: boolean;
}

type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>;

const ConfirmContext = createContext<ConfirmFn | null>(null);

export function ConfirmDialogProvider({ children }: { children: React.ReactNode }) {
    const dialogRef = useRef<HTMLDialogElement | null>(null);
    const titleId = useId();
    const [queue, setQueue] = useState<
        Array<{ options: ConfirmOptions; resolve: (value: boolean) => void }>
    >([]);
    const pending = queue[0] ?? null;

    const confirmAction = useCallback<ConfirmFn>(options => {
        return new Promise<boolean>(resolve => {
            setQueue(prev => [...prev, { options, resolve }]);
        });
    }, []);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!pending || !dialog) return;

        if (!dialog.open) {
            if (typeof dialog.showModal === 'function') {
                dialog.showModal();
            } else {
                dialog.setAttribute('open', '');
            }
        }

        const handleClose = () => {
            const accepted = dialog.returnValue === 'confirm';
            dialog.returnValue = '';
            const resolver = pending.resolve;
            setQueue(prev => prev.slice(1));
            resolver(accepted);
        };

        dialog.addEventListener('close', handleClose, { once: true });
        return () => {
            dialog.removeEventListener('close', handleClose);
        };
    }, [pending]);

    const handleChoice = (value: 'cancel' | 'confirm') => {
        const dialog = dialogRef.current;
        if (!dialog) return;
        if (typeof dialog.close === 'function') {
            dialog.close(value);
        } else {
            dialog.returnValue = value;
            dialog.removeAttribute('open');
            dialog.dispatchEvent(new Event('close'));
        }
    };

    const opts = pending?.options;
    const isDestructive = opts?.destructive ?? true;

    return (
        <ConfirmContext.Provider value={confirmAction}>
            {children}
            <dialog
                ref={dialogRef}
                className="nexus-confirm-dialog"
                aria-labelledby={titleId}
            >
                {opts && (
                    <form method="dialog" className="nexus-confirm-dialog__body">
                        <h1 id={titleId} className="nexus-confirm-dialog__title">
                            {opts.title}
                        </h1>
                        <p className="nexus-confirm-dialog__message">{opts.message}</p>
                        <div className="nexus-confirm-dialog__actions">
                            <button
                                type="button"
                                value="cancel"
                                className="btn btn--secondary btn--sm"
                                autoFocus={isDestructive}
                                onClick={() => handleChoice('cancel')}
                            >
                                {opts.cancelLabel ?? 'Cancel'}
                            </button>
                            <button
                                type="button"
                                value="confirm"
                                className={`btn btn--sm ${isDestructive ? 'btn--danger' : 'btn--primary'}`}
                                autoFocus={!isDestructive}
                                onClick={() => handleChoice('confirm')}
                            >
                                {opts.confirmLabel ?? (isDestructive ? 'Delete' : 'Confirm')}
                            </button>
                        </div>
                    </form>
                )}
            </dialog>
        </ConfirmContext.Provider>
    );
}

export function useConfirm(): ConfirmFn {
    const ctx = useContext(ConfirmContext);
    if (!ctx) {
        return async () => false;
    }
    return ctx;
}
