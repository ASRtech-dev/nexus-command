// ============================================================
// Public review page (/review/:token) — the assignee records their own decision.
// No app session: the single-use link token is the only credential.
// ============================================================

import React, { useEffect, useState } from 'react';
import { MarkdownRenderer } from '../shared/components/MarkdownRenderer';
import {
    DECISION_LABELS,
    publicReviewApi,
    type PublicReviewView,
    type ReviewDecision,
} from '../../api/reviews/review-api';

const TASK_HELP: Record<string, string> = {
    analyse: 'Check that the As-Is steps, times and owners match how the work really happens.',
    modify: 'Propose concrete corrections to the To-Be steps, owners or controls.',
    validate: 'Confirm the To-Be design is operable and its controls are adequate.',
    accept: 'Approve the design for a controlled pilot. Nothing is activated without your sign-off.',
};

const TASK_COLORS: Record<string, string> = {
    analyse: '#2563eb',
    modify: '#7c3aed',
    validate: '#d97706',
    accept: '#059669',
};

export function PublicReviewPage({ token }: { token: string }) {
    const [view, setView] = useState<PublicReviewView | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [decision, setDecision] = useState<ReviewDecision | ''>('');
    const [comment, setComment] = useState('');
    const [typedName, setTypedName] = useState('');
    const [confirm, setConfirm] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    useEffect(() => {
        let cancelled = false;
        publicReviewApi
            .open(token)
            .then(data => { if (!cancelled) setView(data); })
            .catch((err: Error) => { if (!cancelled) setError(err.message); });
        return () => { cancelled = true; };
    }, [token]);

    const needsComment = decision === 'changes_requested' || decision === 'rejected';
    const canSubmit =
        Boolean(decision) &&
        confirm &&
        typedName.trim().length >= 2 &&
        (!needsComment || comment.trim().length >= 5) &&
        !submitting;

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!canSubmit || !decision) return;
        setSubmitting(true);
        setError(null);
        try {
            const result = await publicReviewApi.decide(token, {
                decision,
                comment: comment.trim(),
                typed_name: typedName.trim(),
                confirm,
            });
            setView(result);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setSubmitting(false);
        }
    };

    const accent = view ? TASK_COLORS[view.task_type] ?? '#0f172a' : '#0f172a';

    return (
        <div style={{ minHeight: '100vh', background: '#f1f5f9', color: '#0f172a', padding: '32px 16px' }}>
            <div style={{ maxWidth: 920, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 20 }}>
                <header style={{ background: '#0f172a', color: '#fff', borderRadius: 12, padding: '18px 24px' }}>
                    <div style={{ fontSize: 12, letterSpacing: '.12em', opacity: 0.75 }}>NEXUS COMMAND · REVIEW</div>
                    {view && (
                        <>
                            <h1 style={{ fontSize: 22, margin: '8px 0 4px' }}>{view.report_title}</h1>
                            <div style={{ fontSize: 13, opacity: 0.85 }}>
                                {view.company} · sealed report #{view.snapshot_hash.slice(0, 8)}
                                {view.due_at ? ` · due ${new Date(view.due_at).toLocaleDateString('en-IE')}` : ''}
                            </div>
                        </>
                    )}
                </header>

                {!view && !error && <div style={{ padding: 24 }}>Loading review…</div>}
                {error && (
                    <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', borderRadius: 10, padding: 16 }}>
                        {error}
                    </div>
                )}

                {view && (
                    <>
                        <section style={{ background: '#fff', borderRadius: 12, padding: 24, border: '1px solid #e2e8f0' }}>
                            <span style={{ background: accent, color: '#fff', borderRadius: 999, padding: '4px 12px', fontSize: 12, fontWeight: 600 }}>
                                Your task: {view.task_label}
                            </span>
                            <p style={{ margin: '14px 0 6px', fontWeight: 600 }}>Hello {view.recipient_name},</p>
                            <p style={{ margin: '0 0 12px', color: '#334155' }}>{TASK_HELP[view.task_type]}</p>
                            <div style={{ whiteSpace: 'pre-wrap', fontSize: 14, color: '#475569', borderLeft: `3px solid ${accent}`, paddingLeft: 12 }}>
                                {view.cover_message}
                            </div>
                            <a
                                href={publicReviewApi.pdfUrl(token)}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{ display: 'inline-block', marginTop: 16, color: accent, fontWeight: 600 }}
                            >
                                Open the sealed PDF ↗
                            </a>
                        </section>

                        <section style={{ background: '#fff', borderRadius: 12, padding: 24, border: '1px solid #e2e8f0' }}>
                            <MarkdownRenderer content={view.report_markdown} theme="light" />
                        </section>

                        <section style={{ background: '#fff', borderRadius: 12, padding: 24, border: `2px solid ${accent}` }}>
                            {view.decision ? (
                                <div>
                                    <h2 style={{ fontSize: 18, margin: '0 0 8px' }}>Decision recorded</h2>
                                    <p style={{ margin: 0 }}>
                                        <strong>{DECISION_LABELS[view.decision]}</strong>
                                        {view.decided_at ? ` on ${new Date(view.decided_at).toLocaleString('en-IE')}` : ''}.
                                        It is linked to report fingerprint <code>{view.snapshot_hash.slice(0, 16)}…</code>.
                                        This link is now closed. Thank you.
                                    </p>
                                </div>
                            ) : (
                                <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                    <h2 style={{ fontSize: 18, margin: 0 }}>Your decision</h2>
                                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                        {view.allowed_decisions.map(option => (
                                            <label
                                                key={option}
                                                style={{
                                                    border: `1px solid ${decision === option ? accent : '#cbd5e1'}`,
                                                    background: decision === option ? `${accent}14` : '#fff',
                                                    borderRadius: 8,
                                                    padding: '10px 14px',
                                                    cursor: 'pointer',
                                                    fontWeight: 600,
                                                }}
                                            >
                                                <input
                                                    type="radio"
                                                    name="decision"
                                                    value={option}
                                                    checked={decision === option}
                                                    onChange={() => setDecision(option)}
                                                    style={{ marginRight: 8 }}
                                                />
                                                {DECISION_LABELS[option]}
                                            </label>
                                        ))}
                                    </div>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                                        Comments {needsComment ? '(required: what should change?)' : '(optional)'}
                                        <textarea
                                            value={comment}
                                            onChange={e => setComment(e.target.value)}
                                            rows={4}
                                            maxLength={4000}
                                            style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 10, font: 'inherit' }}
                                        />
                                    </label>
                                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 14 }}>
                                        Type your full name to sign
                                        <input
                                            value={typedName}
                                            onChange={e => setTypedName(e.target.value)}
                                            maxLength={200}
                                            autoComplete="name"
                                            style={{ border: '1px solid #cbd5e1', borderRadius: 8, padding: 10, font: 'inherit' }}
                                        />
                                    </label>
                                    <label style={{ fontSize: 14, display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                                        <input type="checkbox" checked={confirm} onChange={e => setConfirm(e.target.checked)} />
                                        I confirm this is my decision on sealed report #{view.snapshot_hash.slice(0, 8)}. It is recorded once and cannot be changed through this link.
                                    </label>
                                    <button
                                        type="submit"
                                        disabled={!canSubmit}
                                        style={{
                                            alignSelf: 'flex-start',
                                            background: canSubmit ? accent : '#94a3b8',
                                            color: '#fff',
                                            border: 0,
                                            borderRadius: 8,
                                            padding: '12px 22px',
                                            fontWeight: 600,
                                            cursor: canSubmit ? 'pointer' : 'not-allowed',
                                        }}
                                    >
                                        {submitting ? 'Recording…' : 'Record decision'}
                                    </button>
                                </form>
                            )}
                        </section>
                    </>
                )}
                <footer style={{ fontSize: 12, color: '#64748b', textAlign: 'center' }}>
                    Personal data is pseudonymised before any AI processing. Decisions are always made by people.
                </footer>
            </div>
        </div>
    );
}
