// ============================================================
// Public SOP Read-Acknowledgment Page (/sop-ack/:token)
// Operational employees do NOT need a Nexus Command login:
// the single-use token is the credential and updates CB-6 Adoption.
// ============================================================

import React, { useEffect, useState } from 'react';
import { publicSopAckApi, type PublicSopAckView } from '../../api/sop-distribution';
import { MarkdownRenderer } from '../shared/components/MarkdownRenderer';

export function PublicSopAckPage({ token }: { token: string }) {
    const [view, setView] = useState<PublicSopAckView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [typedName, setTypedName] = useState('');
    const [note, setNote] = useState('');
    const [confirm, setConfirm] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    useEffect(() => {
        let cancelled = false;
        publicSopAckApi
            .open(token)
            .then(data => {
                if (!cancelled) {
                    setView(data);
                    setTypedName(data.recipient_name || '');
                }
            })
            .catch((err: Error) => {
                if (!cancelled) setError(err.message);
            });
        return () => {
            cancelled = true;
        };
    }, [token]);

    const canSubmit = confirm && typedName.trim().length >= 2 && !submitting;

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!canSubmit) return;
        setSubmitting(true);
        setError(null);
        try {
            const updated = await publicSopAckApi.acknowledge(token, {
                typed_name: typedName.trim(),
                confirm: true,
                note: note.trim(),
            });
            setView(updated);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <div style={{ minHeight: '100vh', background: '#f1f5f9', color: '#0f172a', padding: '32px 16px' }}>
            <div style={{ maxWidth: 920, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
                <header style={{ background: '#061a2e', color: '#fff', borderRadius: 12, padding: '18px 24px' }}>
                    <div style={{ fontSize: 12, letterSpacing: '.12em', opacity: 0.78 }}>
                        NEXUS COMMAND · CONTROLLED SOP ACKNOWLEDGMENT
                    </div>
                    {view && (
                        <>
                            <h1 style={{ fontSize: 22, margin: '8px 0 4px' }}>{view.process_name}</h1>
                            <div style={{ fontSize: 13, opacity: 0.85 }}>
                                {view.company} · {view.department} · {view.document_number} · v{view.sop_version}.0 · SHA-256 #
                                {view.sop_sha256.slice(0, 12)}
                            </div>
                        </>
                    )}
                </header>

                {!view && !error && <div style={{ padding: 24 }}>Loading controlled SOP…</div>}
                {error && (
                    <div
                        role="alert"
                        style={{
                            background: '#fef2f2',
                            border: '1px solid #fecaca',
                            color: '#991b1b',
                            borderRadius: 10,
                            padding: 16,
                        }}
                    >
                        {error}
                    </div>
                )}

                {view && (
                    <>
                        <section style={{ background: '#fff', borderRadius: 12, padding: 22, border: '1px solid #e2e8f0' }}>
                            <span
                                style={{
                                    background: '#047857',
                                    color: '#fff',
                                    borderRadius: 999,
                                    padding: '4px 12px',
                                    fontSize: 12,
                                    fontWeight: 600,
                                }}
                            >
                                APPROVED SOP · v{view.sop_version}.0
                            </span>
                            <p style={{ margin: '14px 0 6px', fontWeight: 600 }}>
                                Hello {view.recipient_name}
                                {view.recipient_role ? ` (${view.recipient_role})` : ''},
                            </p>
                            <p style={{ margin: '0 0 12px', color: '#334155', fontSize: 14 }}>
                                Please review this approved Standard Operating Procedure and confirm below that you have read and understood it. No Nexus Command login is required.
                            </p>
                            {!view.acknowledged_at && (
                                <a
                                    href={publicSopAckApi.pdfUrl(token)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    style={{ display: 'inline-block', color: '#00508d', fontWeight: 600, fontSize: 14 }}
                                >
                                    Open / Download controlled SOP PDF ↗
                                </a>
                            )}
                        </section>

                        <section style={{ background: '#fff', borderRadius: 12, padding: 24, border: '1px solid #e2e8f0' }}>
                            <MarkdownRenderer content={view.sop_markdown} theme="light" />
                        </section>

                        <section style={{ background: '#fff', borderRadius: 12, padding: 24, border: '2px solid #047857' }}>
                            {view.acknowledged_at ? (
                                <div>
                                    <h2 style={{ fontSize: 18, margin: '0 0 8px', color: '#047857' }}>
                                        SOP acknowledgment recorded
                                    </h2>
                                    <p style={{ margin: 0, fontSize: 14 }}>
                                        Confirmed by <strong>{view.acknowledged_by_name}</strong> on{' '}
                                        {new Date(view.acknowledged_at).toLocaleString('en-IE')}. Linked to SOP fingerprint{' '}
                                        <code>{view.sop_sha256.slice(0, 16)}…</code>. Team adoption telemetry (CB-6) has been updated. This personal link is now closed.
                                    </p>
                                </div>
                            ) : (
                                <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                    <h2 style={{ fontSize: 18, margin: 0 }}>Confirm read receipt</h2>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                                        Type your full name
                                        <input
                                            value={typedName}
                                            onChange={e => setTypedName(e.target.value)}
                                            maxLength={200}
                                            autoComplete="name"
                                            required
                                            style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 10, font: 'inherit' }}
                                        />
                                    </label>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                                        Operational feedback or question (optional)
                                        <textarea
                                            value={note}
                                            onChange={e => setNote(e.target.value)}
                                            rows={3}
                                            maxLength={1500}
                                            placeholder="Optional: flag a missing tool, edge case, or training question…"
                                            style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 10, font: 'inherit' }}
                                        />
                                    </label>
                                    <label style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 14, cursor: 'pointer' }}>
                                        <input
                                            type="checkbox"
                                            checked={confirm}
                                            onChange={e => setConfirm(e.target.checked)}
                                        />
                                        <span>
                                            I confirm I have read and understood{' '}
                                            <strong>
                                                {view.document_number} v{view.sop_version}.0
                                            </strong>{' '}
                                            ({view.process_name}).
                                        </span>
                                    </label>
                                    <div>
                                        <button
                                            type="submit"
                                            disabled={!canSubmit}
                                            style={{
                                                background: canSubmit ? '#047857' : '#94a3b8',
                                                color: '#fff',
                                                border: 0,
                                                borderRadius: 8,
                                                padding: '11px 20px',
                                                fontWeight: 700,
                                                cursor: canSubmit ? 'pointer' : 'not-allowed',
                                            }}
                                        >
                                            {submitting ? 'Recording confirmation…' : 'Confirm I have read this SOP'}
                                        </button>
                                    </div>
                                </form>
                            )}
                        </section>
                    </>
                )}
            </div>
        </div>
    );
}
