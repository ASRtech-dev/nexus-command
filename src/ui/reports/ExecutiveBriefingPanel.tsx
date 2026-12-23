// ============================================================
// Executive Briefing Panel (WF-J1) — Weekly & On-Demand Sponsor Digest
// Shows deterministic company metrics & sends numeric-locked briefing via WF-J1.
// ============================================================

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ExternalLink, Mail, Send, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import {
    briefingApi,
    type BriefingContextQuery,
    type BriefingDeliveryStatus,
    type BriefingDispatchResponse,
} from '../../api/briefing';
import { useAuth } from '../../domain/auth/auth-context';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { InfoPopover } from '../shared/components/InfoPopover';
import './executive-briefing.css';

const MAILPIT_URL = 'http://localhost:8025';

function fmtEur(value: number): string {
    return `€${Math.round(value).toLocaleString('en-IE')}`;
}

const STATUS_LABELS: Record<BriefingDeliveryStatus, { es: string; en: string; cls: string }> = {
    accepted_by_n8n: { es: 'Aceptado por n8n', en: 'Accepted by n8n', cls: 'badge--neutral' },
    accepted_by_smtp: { es: 'Aceptado por SMTP', en: 'Accepted by SMTP', cls: 'badge--success' },
    failed: { es: 'Fallido', en: 'Failed', cls: 'badge--danger' },
};

interface ExecutiveBriefingPanelProps {
    /** Explicit report / process revision / gate when opened from a process or gate. */
    context?: BriefingContextQuery;
}

export function ExecutiveBriefingPanel({ context }: ExecutiveBriefingPanelProps = {}) {
    const { company, currentUser, authMode } = useAuth();
    const { language } = useTranslation();
    const es = language === 'es';
    const confirmAction = useConfirm();
    const queryClient = useQueryClient();
    const contextKey = [
        context?.report_id ?? null, context?.process_id ?? null,
        context?.graph_revision ?? null, context?.release_gate_id ?? null,
    ];
    const canSend = currentUser.role === 'admin' || currentUser.role === 'consultant';

    const [expanded, setExpanded] = useState(false);
    const [recipientEmailOverride, setRecipientEmailOverride] = useState<string | null>(null);
    const [recipientNameOverride, setRecipientNameOverride] = useState<string | null>(null);
    const [includeAi, setIncludeAi] = useState(true);
    const [customNote, setCustomNote] = useState('');
    const [lastDispatch, setLastDispatch] = useState<BriefingDispatchResponse | null>(null);

    const previewQuery = useQuery({
        queryKey: ['briefings', 'preview', company?.id, ...contextKey],
        queryFn: () => briefingApi.preview(company?.id, context),
        enabled: Boolean(company?.id && authMode === 'backend_jwt'),
        retry: false,
    });

    const dispatchesQuery = useQuery({
        queryKey: ['briefings', 'dispatches', company?.id],
        queryFn: () => briefingApi.dispatches(company?.id),
        enabled: Boolean(company?.id && authMode === 'backend_jwt'),
        retry: false,
        refetchInterval: 15_000,
    });

    const preview = previewQuery.data;
    const primarySponsor = preview?.suggested_sponsors[0];
    const recipientEmail = recipientEmailOverride ?? primarySponsor?.email ?? '';
    const recipientName = recipientNameOverride ?? primarySponsor?.full_name ?? '';

    const sendMutation = useMutation({
        mutationFn: () =>
            briefingApi.dispatch({
                client_id: company?.id,
                recipient_email: recipientEmail.trim(),
                recipient_name: recipientName.trim() || recipientEmail.trim(),
                include_ai_narrative: includeAi,
                custom_note: customNote.trim(),
                ...context,
            }),
        onSuccess: res => {
            setLastDispatch(res);
            setCustomNote('');
            void queryClient.invalidateQueries({ queryKey: ['briefings', 'dispatches', company?.id] });
            (res.n8n_forwarded ? toast.success : toast.error)(
                res.n8n_forwarded
                    ? es
                        ? 'Briefing aceptado por n8n (WF-J1). El estado SMTP aparecerá abajo.'
                        : 'Briefing accepted by n8n (WF-J1). The SMTP result will appear below.'
                    : res.detail
            );
        },
        onError: err => {
            toast.error(err instanceof Error ? err.message : 'Failed to dispatch briefing');
        },
    });

    if (!company || authMode !== 'backend_jwt') return null;

    const handleSend = async () => {
        if (!recipientEmail.trim() || !recipientEmail.includes('@')) {
            toast.error(es ? 'Indica un correo de destinatario válido.' : 'Enter a valid recipient email.');
            return;
        }
        const ok = await confirmAction({
            title: es ? 'Enviar briefing ejecutivo (WF-J1)' : 'Send executive briefing (WF-J1)',
            message: es
                ? `Se enviará el resumen determinista de ${company.name} a ${recipientName || recipientEmail} (${recipientEmail})${preview?.latest_report ? ` con el PDF sellado "${preview.latest_report.title}" adjunto` : ''}.`
                : `Send ${company.name}'s deterministic briefing to ${recipientName || recipientEmail} (${recipientEmail})${preview?.latest_report ? ` with sealed PDF "${preview.latest_report.title}" attached` : ''}.`,
            confirmLabel: es ? 'Enviar ahora' : 'Send now',
            destructive: false,
        });
        if (!ok) return;
        sendMutation.mutate();
    };

    const m = preview?.metrics;
    const ctx = preview?.context;
    const dispatches = dispatchesQuery.data ?? [];

    return (
        <section
            className="card glass-panel briefing-card"
            aria-label={es ? 'Briefing ejecutivo semanal (WF-J1)' : 'Executive briefing (WF-J1)'}
        >
            <div className="briefing-card__head">
                <div className="briefing-card__title-group">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <Sparkles size={16} color="#7dd3fc" aria-hidden="true" />
                        <h3 className="briefing-card__title">
                            {es ? 'Briefing ejecutivo semanal y bajo demanda (WF-J1)' : 'Executive briefing — weekly & on-demand (WF-J1)'}
                        </h3>
                        <InfoPopover
                            wide
                            label={es ? 'Cómo funciona el Briefing ejecutivo WF-J1' : 'How WF-J1 Executive Briefing works'}
                            title={es ? 'Cifras deterministas + prosa con candado numérico' : 'Deterministic KPIs + numeric-locked prose'}
                            body={es
                                ? 'WF-J1 envía un resumen ejecutivo a Dirección cada lunes a las 08:00 o al pulsar Enviar ahora. Todas las cifras (ahorro, VAN, procesos aprobados, revisiones pendientes y adopción SOP CB-6) se calculan en Python; la prosa opcional de IA pasa por el candado numérico y se adjunta el último informe sellado.'
                                : 'WF-J1 emails leadership every Monday at 08:00 or on demand. Every metric (savings, NPV, approved processes, pending reviews, and CB-6 SOP adoption) is computed deterministically; optional AI prose passes through the numeric lock, with the latest sealed PDF attached.'}
                        />
                    </div>
                    <p className="briefing-card__sub">
                        {es
                            ? 'Envía a Dirección el estado consolidado de procesos, ahorro estimado, firmas pendientes y adopción de SOPs.'
                            : 'Send leadership a consolidated digest of process readiness, estimated savings, pending reviews, and SOP adoption.'}
                    </p>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <a
                        href={MAILPIT_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn--secondary btn--sm"
                    >
                        <Mail size={13} aria-hidden="true" />
                        <span>{es ? 'Buzón local' : 'Local mailbox'}</span>
                        <ExternalLink size={11} aria-hidden="true" />
                    </a>
                    <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(prev => !prev)}
                    >
                        <span>{expanded ? (es ? 'Ocultar envío' : 'Hide dispatch') : (es ? 'Preparar y enviar' : 'Prepare & send')}</span>
                        <ChevronDown
                            size={14}
                            aria-hidden="true"
                            style={{ transform: expanded ? 'rotate(180deg)' : undefined, transition: 'transform 0.15s ease' }}
                        />
                    </button>
                </div>
            </div>

            {previewQuery.isPending && (
                <div className="text-xs text-muted" role="status">
                    {es ? 'Calculando resumen ejecutivo determinista…' : 'Computing deterministic executive digest…'}
                </div>
            )}

            {ctx && (ctx.process_id || ctx.report_id || ctx.release_gate_id) && (
                <div className="text-xs" role="note" style={{ margin: '4px 0 8px', color: 'var(--color-text-secondary)' }}>
                    <strong>{es ? 'Contexto del briefing:' : 'Briefing context:'}</strong>{' '}
                    {ctx.process_name && <>{ctx.process_name}{ctx.graph_revision ? ` · To-Be r${ctx.graph_revision}` : ''}</>}
                    {ctx.release_gate_name && <> · {es ? 'gate' : 'gate'} {ctx.release_gate_name}</>}
                    {preview?.report_source === 'explicit' && preview.latest_report && (
                        <> · {es ? 'informe' : 'report'} {preview.latest_report.title} (#{preview.latest_report.snapshot_hash8})</>
                    )}
                </div>
            )}

            {m && (
                <div className="briefing-kpi-grid">
                    <div className="briefing-kpi">
                        <span className="briefing-kpi__label">{es ? 'To-Be aprobados' : 'Approved To-Be'}</span>
                        <strong className="briefing-kpi__val tabular-nums">
                            {m.approved_streams}/{m.total_streams}
                        </strong>
                        <span className="briefing-kpi__sub">
                            {es ? `Madurez ${m.readiness_pct}%` : `Readiness ${m.readiness_pct}%`}
                        </span>
                    </div>
                    <div className="briefing-kpi">
                        <span className="briefing-kpi__label">{es ? 'Ahorro anual proyectado (estimación)' : 'Projected annual savings (estimate)'}</span>
                        <strong className="briefing-kpi__val tabular-nums">{fmtEur(m.annual_savings_eur)}</strong>
                        <span className="briefing-kpi__sub">{es ? 'VAN 3 años proyectado' : 'Projected 3Y NPV'} {fmtEur(m.npv_3yr_eur)}</span>
                    </div>
                    <div className="briefing-kpi">
                        <span className="briefing-kpi__label">{es ? 'Revisiones pendientes' : 'Pending reviews'}</span>
                        <strong className="briefing-kpi__val tabular-nums">{m.pending_reviews_count}</strong>
                        <span className="briefing-kpi__sub">
                            {m.overdue_reviews_count > 0
                                ? `${m.overdue_reviews_count} ${es ? 'vencidas' : 'overdue'}`
                                : es ? 'Al día' : 'On schedule'}
                        </span>
                    </div>
                    <div className="briefing-kpi">
                        <span className="briefing-kpi__label">{es ? 'Lectura del SOP declarada (CB-6)' : 'Declared SOP reading (CB-6)'}</span>
                        <strong className="briefing-kpi__val tabular-nums">
                            {m.sop_adoption_pct !== null ? `${m.sop_adoption_pct}%` : '—'}
                        </strong>
                        <span className="briefing-kpi__sub">
                            {m.sop_eligible_count > 0
                                ? `${m.sop_acknowledged_count}/${m.sop_eligible_count} ${es ? 'la han declarado' : 'declared'}`
                                : es ? 'Sin SOP distribuido' : 'No SOP distributed'}
                        </span>
                    </div>
                </div>
            )}

            {expanded && preview && (
                <div className="briefing-drawer">
                    {preview.highlights.length > 0 && (
                        <div className="briefing-preview-block">
                            <strong className="text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--color-text-secondary)' }}>
                                {es ? 'Vista previa del contenido' : 'Digest preview'}
                            </strong>
                            <p className="text-xs" style={{ margin: '6px 0 0', lineHeight: 1.55, color: 'var(--color-text-primary)', whiteSpace: 'pre-line' }}>
                                {preview.deterministic_narrative}
                            </p>
                            {preview.latest_report && (
                                <div className="text-xs text-muted" style={{ marginTop: 6 }}>
                                    {preview.report_source === 'explicit'
                                        ? es ? 'PDF del informe indicado:' : 'Referenced sealed PDF:'
                                        : es ? 'PDF adjunto automático (último sellado):' : 'Auto-attached sealed PDF (latest):'}{' '}
                                    <strong>{preview.latest_report.title}</strong> (#{preview.latest_report.snapshot_hash8})
                                </div>
                            )}
                        </div>
                    )}

                    {canSend && (
                        <div className="briefing-form">
                            {preview.suggested_sponsors.length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                    {preview.suggested_sponsors.slice(0, 5).map(s => (
                                        <button
                                            key={s.contact_id}
                                            type="button"
                                            className={`btn ${recipientEmail.toLowerCase() === s.email.toLowerCase() ? 'btn--primary' : 'btn--secondary'} btn--sm`}
                                            style={{ fontSize: '11px', padding: '3px 8px' }}
                                            onClick={() => {
                                                setRecipientEmailOverride(s.email);
                                                setRecipientNameOverride(s.full_name);
                                            }}
                                        >
                                            {s.full_name} ({s.stakeholder_role})
                                        </button>
                                    ))}
                                </div>
                            )}

                            <div className="briefing-form__row">
                                <input
                                    className="form-input"
                                    value={recipientName}
                                    onChange={e => setRecipientNameOverride(e.target.value)}
                                    placeholder={es ? 'Nombre del sponsor…' : 'Sponsor name…'}
                                    aria-label={es ? 'Nombre del sponsor' : 'Sponsor name'}
                                />
                                <input
                                    className="form-input"
                                    type="email"
                                    value={recipientEmail}
                                    onChange={e => setRecipientEmailOverride(e.target.value)}
                                    placeholder="sponsor@company.example"
                                    aria-label={es ? 'Correo del sponsor' : 'Sponsor email'}
                                />
                            </div>

                            <input
                                className="form-input"
                                value={customNote}
                                onChange={e => setCustomNote(e.target.value)}
                                placeholder={
                                    es
                                        ? 'Nota opcional del equipo de mejora para Dirección…'
                                        : 'Optional note from the improvement team for leadership…'
                                }
                            />

                            <div className="briefing-form__footer">
                                <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: '12px', color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
                                    <input
                                        type="checkbox"
                                        checked={includeAi}
                                        onChange={e => setIncludeAi(e.target.checked)}
                                    />
                                    <span>
                                        {es
                                            ? 'Redactar prosa ejecutiva con IA (bajo candado numérico)'
                                            : 'Draft executive prose with AI (numeric-locked)'}
                                    </span>
                                </label>
                                <button
                                    type="button"
                                    className="btn btn--primary btn--sm"
                                    disabled={sendMutation.isPending || !recipientEmail.includes('@')}
                                    onClick={() => void handleSend()}
                                >
                                    <Send size={13} aria-hidden="true" />
                                    <span>
                                        {sendMutation.isPending
                                            ? es ? 'Enviando…' : 'Sending…'
                                            : es ? 'Enviar briefing ahora (WF-J1)' : 'Send briefing now (WF-J1)'}
                                    </span>
                                </button>
                            </div>
                        </div>
                    )}

                    {lastDispatch && (
                        <div className="text-xs" role="status" style={{ color: 'var(--color-text-secondary)' }}>
                            <strong>{STATUS_LABELS[lastDispatch.status][es ? 'es' : 'en']}:</strong>{' '}
                            {lastDispatch.detail} ({lastDispatch.narrative_source === 'gemini_numeric_locked' ? 'AI numeric-locked' : 'Deterministic'})
                        </div>
                    )}
                </div>
            )}

            {dispatches.length > 0 && (
                <div className="briefing-history" aria-label={es ? 'Envíos recientes del briefing' : 'Recent briefing sends'}>
                    <strong className="text-xs" style={{ textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--color-text-secondary)' }}>
                        {es ? 'Envíos recientes' : 'Recent sends'}
                    </strong>
                    <ul style={{ listStyle: 'none', margin: '6px 0 0', padding: 0 }}>
                        {dispatches.slice(0, 5).map(item => {
                            const label = STATUS_LABELS[item.status];
                            return (
                                <li key={item.dispatch_id} className="text-xs" style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap', padding: '3px 0' }}>
                                    <span className={`badge ${label.cls}`}>{es ? label.es : label.en}</span>
                                    <span>{new Date(item.created_at).toLocaleString(es ? 'es-ES' : 'en-GB')}</span>
                                    <span>{item.recipient_email}</span>
                                    {item.mode === 'weekly' && <span>{es ? '(semanal)' : '(weekly)'}</span>}
                                    {item.context.process_name && (
                                        <span>{item.context.process_name}{item.context.graph_revision ? ` r${item.context.graph_revision}` : ''}</span>
                                    )}
                                    <span className="text-muted" title={item.dispatch_id}>{item.detail}</span>
                                </li>
                            );
                        })}
                    </ul>
                </div>
            )}
        </section>
    );
}
