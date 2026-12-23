// ============================================================
// Review dispatch — send a sealed report to the right people for their task:
// analyse → modify → validate → accept (sign-off). Emails go through n8n WF-H1.
// ============================================================

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { sealedReportsApi } from '../../api/http-client';
import {
    DECISION_LABELS,
    STATUS_LABELS,
    reviewApi,
    type ReviewAssignment,
    type RoutedAssignment,
} from '../../api/reviews/review-api';

type SealedReport = Awaited<ReturnType<typeof sealedReportsApi.list>>[number];

const TASK_COLORS: Record<string, string> = {
    analyse: '#3b82f6',
    modify: '#8b5cf6',
    validate: '#f59e0b',
    accept: '#10b981',
};
const MAILPIT_URL = 'http://localhost:8025';
const EDITABLE = new Set(['draft', 'queued_local', 'delivery_failed']);

function TaskChip({ task, label }: { task: string; label: string }) {
    return (
        <span
            style={{
                background: TASK_COLORS[task] ?? '#64748b',
                color: '#fff',
                borderRadius: 999,
                padding: '2px 10px',
                fontSize: 11,
                fontWeight: 600,
                whiteSpace: 'nowrap',
            }}
        >
            {label}
        </span>
    );
}

export function ReviewDispatchPanel({ linkedReportId }: { linkedReportId?: string | null } = {}) {
    const { company } = useAuth();
    const [reports, setReports] = useState<SealedReport[]>([]);
    const [reportId, setReportId] = useState('');
    const [routed, setRouted] = useState<RoutedAssignment[] | null>(null);
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [assignments, setAssignments] = useState<ReviewAssignment[]>([]);
    const [drafts, setDrafts] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<string | null>(null);

    useEffect(() => {
        if (!company) return;
        let cancelled = false;
        sealedReportsApi
            .list(company.id)
            .then(rows => {
                if (cancelled) return;
                const scoped = rows.filter(row => row.client_id === company.id);
                setReports(scoped);
                setReportId(current => scoped.find(row => row.id === linkedReportId)?.id
                    || scoped.find(row => row.id === current)?.id || scoped[0]?.id || '');
            })
            .catch(() => { if (!cancelled) setReports([]); });
        return () => { cancelled = true; };
    }, [company, linkedReportId]);

    const loadAssignments = useCallback(async () => {
        if (!reportId) return;
        try {
            setAssignments(await reviewApi.list(reportId));
        } catch {
            setAssignments([]);
        }
    }, [reportId]);

    useEffect(() => {
        if (!reportId) return;
        let cancelled = false;
        reviewApi
            .list(reportId)
            .then(rows => { if (!cancelled) setAssignments(rows); })
            .catch(() => { if (!cancelled) setAssignments([]); });
        return () => { cancelled = true; };
    }, [reportId]);

    const inFlight = assignments.some(a => ['dispatched', 'delivered', 'opened'].includes(a.status));
    useEffect(() => {
        if (!inFlight) return;
        const timer = window.setInterval(() => void loadAssignments(), 6000);
        return () => window.clearInterval(timer);
    }, [inFlight, loadAssignments]);

    const rounds = useMemo(() => {
        const map = new Map<string, ReviewAssignment[]>();
        for (const a of assignments) {
            map.set(a.round_id, [...(map.get(a.round_id) ?? []), a]);
        }
        return [...map.entries()].map(([roundId, rows]) => ({
            roundId,
            rows: rows.sort((x, y) => x.sequence - y.sequence || x.contact_name.localeCompare(y.contact_name)),
            createdAt: rows[0]?.created_at ?? '',
        }));
    }, [assignments]);

    const keyOf = (r: RoutedAssignment) => `${r.contact_id}:${r.task_type}`;

    const proposeRouting = async () => {
        setBusy('routing');
        try {
            const rows = await reviewApi.previewRouting(reportId);
            setRouted(rows);
            setSelected(new Set(rows.map(keyOf)));
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    const createRound = async () => {
        if (!routed) return;
        const chosen = routed.filter(r => selected.has(keyOf(r)));
        if (chosen.length === 0) {
            toast.error('Select at least one reviewer.');
            return;
        }
        setBusy('round');
        try {
            await reviewApi.createRound(
                reportId,
                chosen.map(r => ({ contact_id: r.contact_id, task_type: r.task_type })),
            );
            setRouted(null);
            toast.success('Review round created. Check the messages, then send.');
            await loadAssignments();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    const draftWithAi = async (a: ReviewAssignment) => {
        setBusy(`ai:${a.id}`);
        try {
            const updated = await reviewApi.draftCover(a.id);
            setDrafts(d => ({ ...d, [a.id]: updated.cover_message }));
            toast.success(updated.cover_source === 'gemini_draft' ? 'AI drafted the message. Review it before sending.' : 'AI unavailable; template kept.');
            await loadAssignments();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    const saveMessage = async (a: ReviewAssignment) => {
        const text = drafts[a.id];
        if (text === undefined) return;
        setBusy(`save:${a.id}`);
        try {
            await reviewApi.saveCover(a.id, text);
            setDrafts(d => {
                const next = { ...d };
                delete next[a.id];
                return next;
            });
            toast.success('Message saved.');
            await loadAssignments();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    const dispatch = async (roundId: string) => {
        setBusy(`send:${roundId}`);
        try {
            const res = await reviewApi.dispatch(roundId);
            toast.success(res.detail);
            await loadAssignments();
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(null);
        }
    };

    if (!company) return null;

    return (
        <div className="card glass-panel" style={{ padding: 'var(--space-lg)', marginTop: 'var(--space-lg)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                <div>
                    <h3 className="card__title" style={{ margin: 0 }}>Review &amp; sign-off dispatch</h3>
                    <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                        Sends the sealed report to each person for their task: analyse → modify → validate → sign off.
                        Each stage goes out automatically when the previous one is decided.
                    </div>
                </div>
                <a className="btn btn--secondary btn--sm" href={MAILPIT_URL} target="_blank" rel="noopener noreferrer">
                    Open local mailbox ↗
                </a>
            </div>

            <div className="form-row" style={{ marginTop: 'var(--space-md)', alignItems: 'flex-end' }}>
                <div className="form-group" style={{ flex: 1 }}>
                    <label className="form-label" htmlFor="review-report">Sealed report</label>
                    <select
                        id="review-report"
                        className="form-select"
                        value={reportId}
                        onChange={e => {
                            setRouted(null);
                            setReportId(e.target.value);
                        }}
                    >
                        {reports.length === 0 && <option value="">No sealed reports yet</option>}
                        {reports.map(r => (
                            <option key={r.id} value={r.id}>
                                {r.title} · #{r.snapshot_hash.slice(0, 8)}
                            </option>
                        ))}
                    </select>
                </div>
                <button
                    className="btn btn--primary"
                    disabled={!reportId || busy !== null}
                    onClick={proposeRouting}
                >
                    {busy === 'routing' ? 'Routing…' : 'Propose reviewers'}
                </button>
            </div>

            {routed && (
                <div style={{ marginTop: 'var(--space-md)' }}>
                    <table className="data-table" style={{ width: '100%' }}>
                        <thead>
                            <tr>
                                <th />
                                <th>Person</th>
                                <th>Task</th>
                                <th>Why</th>
                            </tr>
                        </thead>
                        <tbody>
                            {routed.map(r => (
                                <tr key={keyOf(r)}>
                                    <td>
                                        <input
                                            type="checkbox"
                                            aria-label={`Include ${r.full_name} for ${r.task_label}`}
                                            checked={selected.has(keyOf(r))}
                                            onChange={e => setSelected(prev => {
                                                const next = new Set(prev);
                                                if (e.target.checked) next.add(keyOf(r));
                                                else next.delete(keyOf(r));
                                                return next;
                                            })}
                                        />
                                    </td>
                                    <td>
                                        <strong>{r.full_name}</strong>
                                        <div className="text-xs text-muted">{r.title} · {r.email}</div>
                                    </td>
                                    <td><TaskChip task={r.task_type} label={r.task_label} /></td>
                                    <td className="text-xs text-muted">{r.rule}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    <div style={{ display: 'flex', gap: 8, marginTop: 'var(--space-sm)' }}>
                        <button className="btn btn--primary btn--sm" disabled={busy !== null} onClick={createRound}>
                            {busy === 'round' ? 'Creating…' : `Create round (${selected.size})`}
                        </button>
                        <button className="btn btn--secondary btn--sm" onClick={() => setRouted(null)}>Cancel</button>
                    </div>
                </div>
            )}

            {rounds.map(({ roundId, rows, createdAt }) => {
                const signed = rows.find(r => r.task_type === 'accept' && r.decision === 'signed_off');
                const canSend = rows.some(r => EDITABLE.has(r.status));
                return (
                    <div key={roundId} style={{ marginTop: 'var(--space-lg)', borderTop: '1px solid var(--color-border)', paddingTop: 'var(--space-md)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div className="text-sm">
                                <strong>Round</strong> · {new Date(createdAt).toLocaleString('en-IE')}
                                {signed && (
                                    <span style={{ marginLeft: 8, color: '#10b981', fontWeight: 600 }}>
                                        Signed off by {signed.decided_by_name}
                                    </span>
                                )}
                            </div>
                            <div style={{ display: 'flex', gap: 8 }}>
                                <button className="btn btn--secondary btn--sm" onClick={() => void loadAssignments()}>Refresh</button>
                                {canSend && (
                                    <button className="btn btn--primary btn--sm" disabled={busy !== null} onClick={() => dispatch(roundId)}>
                                        {busy === `send:${roundId}` ? 'Sending…' : 'Send ready stages'}
                                    </button>
                                )}
                            </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 'var(--space-sm)' }}>
                            {rows.map(a => {
                                const editable = EDITABLE.has(a.status);
                                const draft = drafts[a.id];
                                return (
                                    <div key={a.id} className="card" style={{ padding: 'var(--space-md)' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                                            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                                <span className="text-xs text-muted">{a.sequence}.</span>
                                                <TaskChip task={a.task_type} label={a.task_label} />
                                                <strong>{a.contact_name}</strong>
                                                <span className="text-xs text-muted">{a.contact_email}</span>
                                            </div>
                                            <div className="text-xs" style={{ textAlign: 'right' }}>
                                                <span style={{ fontWeight: 600 }}>{STATUS_LABELS[a.status] ?? a.status}</span>
                                                {a.decision && (
                                                    <span> · {DECISION_LABELS[a.decision]} by {a.decided_by_name}</span>
                                                )}
                                                {a.delivery_detail && <div className="text-muted">{a.delivery_detail}</div>}
                                            </div>
                                        </div>
                                        {a.decision_comment && (
                                            <div className="text-sm" style={{ marginTop: 8, borderLeft: `3px solid ${TASK_COLORS[a.task_type]}`, paddingLeft: 10 }}>
                                                “{a.decision_comment}”
                                            </div>
                                        )}
                                        {editable && (
                                            <div style={{ marginTop: 8 }}>
                                                <textarea
                                                    className="form-input"
                                                    rows={4}
                                                    aria-label={`Message to ${a.contact_name}`}
                                                    value={draft ?? a.cover_message}
                                                    onChange={e => setDrafts(d => ({ ...d, [a.id]: e.target.value }))}
                                                    style={{ width: '100%', fontSize: 13 }}
                                                />
                                                <div style={{ display: 'flex', gap: 8, marginTop: 6, alignItems: 'center' }}>
                                                    <button className="btn btn--secondary btn--sm" disabled={busy !== null} onClick={() => draftWithAi(a)}>
                                                        {busy === `ai:${a.id}` ? 'Drafting…' : '✦ Draft with AI'}
                                                    </button>
                                                    {draft !== undefined && (
                                                        <button className="btn btn--primary btn--sm" disabled={busy !== null} onClick={() => saveMessage(a)}>
                                                            Save message
                                                        </button>
                                                    )}
                                                    <span className="text-xs text-muted">
                                                        {a.cover_source === 'gemini_draft' ? 'AI draft — review before sending' : a.cover_source === 'human_reviewed' ? 'Reviewed by you' : 'Template'}
                                                    </span>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
