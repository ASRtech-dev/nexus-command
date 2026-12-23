// ============================================================
// Nexus Command — In-Place Session Re-Authentication Modal
// Keeps <AppShell> mounted so unsaved forms, transcripts & What-If
// state are never destroyed when the 60-minute JWT expires.
// Follows modern-web-guidance `dialog` best practices:
// - Native <dialog> opened via showModal() (no role="dialog" / aria-modal)
// - closedby="none" + cancel event guard fallback for Safari
// - Level-1 heading linked via aria-labelledby; autoFocus on password
// ============================================================

import React, { useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '../../../domain/auth/auth-context';

export function ReAuthModal() {
    const { currentUser, sessionExpired, login, logout } = useAuth();
    const dialogRef = useRef<HTMLDialogElement | null>(null);
    const titleId = useId();
    const [emailOverride, setEmailOverride] = useState<string | null>(null);
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    const email = emailOverride ?? currentUser.email;

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (sessionExpired) {
            if (!dialog.open) {
                if (typeof dialog.showModal === 'function') {
                    dialog.showModal();
                } else {
                    dialog.setAttribute('open', '');
                }
            }
        } else if (dialog.open) {
            if (typeof dialog.close === 'function') {
                dialog.close();
            } else {
                dialog.removeAttribute('open');
            }
        }

        // Fallback guard for browsers lacking closedby="none" (e.g., Safari)
        const onCancel = (e: Event) => {
            if (sessionExpired) {
                e.preventDefault();
            }
        };
        dialog.addEventListener('cancel', onCancel);
        return () => dialog.removeEventListener('cancel', onCancel);
    }, [sessionExpired]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (!email.trim() || !password.trim()) {
            setError('Enter your email and password to renew your session.');
            return;
        }
        setIsSubmitting(true);
        const res = await login(email, password);
        setIsSubmitting(false);
        if (!res.ok) {
            setError(res.error || 'Authentication failed.');
        } else {
            setPassword('');
            setEmailOverride(null);
        }
    };

    return (
        <dialog
            ref={dialogRef}
            className="nexus-confirm-dialog nexus-reauth-dialog"
            aria-labelledby={titleId}
            {...({ closedby: 'none' } as Record<string, string>)}
        >
            {sessionExpired && (
                <form className="nexus-confirm-dialog__body" onSubmit={handleSubmit}>
                    <h1 id={titleId} className="nexus-confirm-dialog__title">
                        🔒 Session Expired — Re-Authenticate
                    </h1>
                    <p className="nexus-confirm-dialog__message">
                        Your 60-minute security token expired. Sign in again to keep working without losing your
                        unsaved forms, transcripts, or What-If edits.
                    </p>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="reauth-email" className="form-label">
                            Email
                        </label>
                        <input
                            id="reauth-email"
                            type="email"
                            className="form-input"
                            value={email}
                            onChange={e => setEmailOverride(e.target.value)}
                            autoComplete="email"
                            required
                        />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                        <label htmlFor="reauth-password" className="form-label">
                            Password
                        </label>
                        <input
                            id="reauth-password"
                            type="password"
                            className="form-input"
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            placeholder="Enter your password"
                            autoComplete="current-password"
                            autoFocus
                            required
                        />
                    </div>
                    {error && (
                        <div className="login-card__error" role="alert">
                            {error}
                        </div>
                    )}
                    <div
                        className="nexus-confirm-dialog__actions"
                        style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}
                    >
                        {import.meta.env.DEV && import.meta.env.VITE_HIDE_DEMO_LOGIN !== 'true' ? (
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                onClick={() => {
                                    setEmailOverride('admin@nexuscommand.local');
                                    setPassword('NexusDemo2026!');
                                    setError('');
                                }}
                            >
                                🔑 Fill Dev Demo
                            </button>
                        ) : (
                            <span />
                        )}
                        <div style={{ display: 'flex', gap: 'var(--space-sm)' }}>
                            <button type="button" className="btn btn--danger btn--sm" onClick={logout}>
                                Sign Out
                            </button>
                            <button type="submit" className="btn btn--primary btn--sm" disabled={isSubmitting}>
                                {isSubmitting ? 'Renewing...' : 'Renew Session'}
                            </button>
                        </div>
                    </div>
                </form>
            )}
        </dialog>
    );
}
