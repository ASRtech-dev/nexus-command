// ============================================================
// Nexus Command — AI As-Is draft from ALL linked evidence (HITL)
// The backend synthesizes a draft (writes nothing); the consultant
// reviews the evidence status per step and applies it explicitly.
// ============================================================

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { crmApi, intelligenceApi, type AsIsDraftResponse } from '../../api/http-client';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';

interface DraftEvidence {
    doc_ref: string;
    filename: string;
    quote: string;
}

interface DraftStep {
    id: string;
    name: string;
    role_lane: string;
    system?: string;
    duration_min: number;
    wait_min: number;
    evidence_status: 'verified' | 'unverified' | 'heuristic' | string;
    evidence?: DraftEvidence[];
}

interface DraftShape {
    name?: string;
    steps?: DraftStep[];
    graph_nodes?: Array<Record<string, unknown>>;
    graph_edges?: Array<Record<string, unknown>>;
}

const STATUS_STYLE: Record<string, { label: string; color: string }> = {
    verified: { label: 'Verified quote', color: '#10b981' },
    unverified: { label: 'No anchored quote', color: '#f59e0b' },
    heuristic: { label: 'Heuristic', color: '#94a3b8' },
};

const MODE_LABEL: Record<string, string> = {
    gemini_evidence_verified: 'AI · evidence-verified',
    deterministic_fallback: 'Deterministic fallback (AI draft rejected)',
    deterministic: 'Deterministic extraction',
};

export interface AsIsDraftPanelProps {
    processId: string;
    processName: string;
    linkedEvidenceCount: number;
}

export function AsIsDraftPanel({ processId, processName, linkedEvidenceCount }: AsIsDraftPanelProps) {
    const { language } = useTranslation();
    const es = language === 'es';
    const queryClient = useQueryClient();
    const confirmAction = useConfirm();
    const [result, setResult] = useState<{ processId: string; data: AsIsDraftResponse } | null>(null);
    const current = result && result.processId === processId ? result.data : null;
    const draft = (current?.draft ?? {}) as DraftShape;
    const steps = draft.steps ?? [];
    const validation = (current?.validation ?? {}) as {
        anchored_ratio?: number | null;
        dropped?: number;
        warnings?: string[];
    };

    const draftMutation = useMutation({
        mutationFn: (id: string) => intelligenceApi.draftAsIsFromEvidence(id, true),
        onSuccess: (data, id) => {
            setResult({ processId: id, data });
            queryClient.invalidateQueries({ queryKey: ['process-history', id] });
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'As-Is draft failed'),
    });

    const applyMutation = useMutation({
        mutationFn: async (vars: { id: string; nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>> }) => {
            await crmApi.updateProcess(vars.id, { graph_nodes: vars.nodes, graph_edges: vars.edges, graph_change_source: 'ai_draft' });
            return crmApi.analyzeProcess(vars.id);
        },
        onSuccess: (_res, vars) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            queryClient.invalidateQueries({ queryKey: ['process-map-versions', vars.id] });
            queryClient.invalidateQueries({ queryKey: ['process-history', vars.id] });
            if (vars.id === processId) setResult(null);
            toast.success('As-Is draft applied and graph analysis re-run.');
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to apply draft'),
    });

    const handleApply = async () => {
        if (!draft.graph_nodes?.length) return;
        const ok = await confirmAction({
            title: 'Apply AI As-Is draft?',
            message: `This replaces the current map of "${processName}" with ${draft.graph_nodes.length} drafted steps. Review unverified steps first.`,
            confirmLabel: 'Apply draft',
            destructive: false,
        });
        if (!ok) return;
        applyMutation.mutate({ id: processId, nodes: draft.graph_nodes, edges: draft.graph_edges ?? [] });
    };

    const anchoredPct =
        typeof validation.anchored_ratio === 'number' ? `${Math.round(validation.anchored_ratio * 100)}%` : 'n/a';

    return (
        <section className="card glass-panel discovery-step-card discovery-step-card--step3" aria-label="AI As-Is draft">
            <div className="discovery-step__header">
                <div className="discovery-step__heading-group">
                    <span className="discovery-step__number-pill discovery-step__number-pill--3" aria-hidden="true">1</span>
                    <div className="discovery-step__title-wrap">
                        <span className="discovery-step__eyebrow discovery-step__eyebrow--3">
                            {es ? 'Paso 1 de 2' : 'Step 1 of 2'}
                        </span>
                        <h3 className="discovery-step__title">
                            <Sparkles size={17} color="#a5b4fc" aria-hidden="true" />
                            <span>{es ? 'Construir mapa As-Is desde las evidencias vinculadas' : 'AI As-Is draft from all evidence'}</span>
                        </h3>
                    </div>
                </div>
                <button
                    type="button"
                    className="btn btn--primary btn--sm"
                    disabled={linkedEvidenceCount === 0 || draftMutation.isPending}
                    onClick={() => draftMutation.mutate(processId)}
                >
                    {draftMutation.isPending ? 'Synthesizing…' : '✨ AI As-Is draft from all evidence'}
                </button>
            </div>
            <p className="discovery-step__guide discovery-step__guide--3">
                {es ? (
                    <>
                        <strong>Qué haces aquí:</strong> cuando tengas al menos un documento vinculado en el Paso 2 ({linkedEvidenceCount} actual), pulsa el botón para que Nexus combine todas las evidencias en un <strong>borrador de mapa As-Is paso a paso</strong> con citas verificadas. <strong>Nada se guarda</strong> hasta que revises el borrador y pulses aplicar.
                    </>
                ) : (
                    <>
                        <strong>What you do here:</strong> once at least one document is linked in Step 2 ({linkedEvidenceCount} linked), click the button to synthesize all linked evidence into a <strong>step-by-step As-Is map draft</strong> with source-verified quotes. <strong>Nothing is saved</strong> until you review the steps and apply the draft.
                    </>
                )}
            </p>

            {current && (
                <div style={{ marginTop: 'var(--space-md)', display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                    <div className="text-xs" style={{ display: 'flex', gap: 'var(--space-md)', flexWrap: 'wrap' }}>
                        <span className="badge badge--primary">{MODE_LABEL[current.mode] ?? current.mode}</span>
                        <span>Anchored quotes: <strong>{anchoredPct}</strong></span>
                        <span>Dropped quotes: <strong>{validation.dropped ?? 0}</strong></span>
                        <span>
                            Sources:{' '}
                            {(current.source_documents ?? [])
                                .map(src => `${String(src.doc_ref ?? '')} ${String(src.filename ?? '')}`)
                                .join(' · ')}
                        </span>
                    </div>
                    {(validation.warnings ?? []).length > 0 && (
                        <ul className="text-xs text-muted" style={{ margin: 0, paddingLeft: 18 }}>
                            {(validation.warnings ?? []).map(w => (
                                <li key={w}>{w}</li>
                            ))}
                        </ul>
                    )}
                    <div style={{ overflowX: 'auto' }}>
                        <table className="data-table text-xs" style={{ width: '100%' }}>
                            <thead>
                                <tr>
                                    <th>Step</th>
                                    <th>Lane</th>
                                    <th>System</th>
                                    <th>Touch / wait (min)</th>
                                    <th>Evidence</th>
                                </tr>
                            </thead>
                            <tbody>
                                {steps.map(step => {
                                    const st = STATUS_STYLE[step.evidence_status] ?? STATUS_STYLE.heuristic;
                                    const quote = step.evidence?.[0];
                                    return (
                                        <tr key={step.id}>
                                            <td><strong>{step.name}</strong></td>
                                            <td>{step.role_lane}</td>
                                            <td>{step.system || '—'}</td>
                                            <td className="tabular-nums">{step.duration_min} / {step.wait_min}</td>
                                            <td>
                                                <span style={{ color: st.color, fontWeight: 700 }}>{st.label}</span>
                                                {quote && (
                                                    <div className="text-muted" style={{ marginTop: 2 }}>
                                                        [{quote.doc_ref}] “{quote.quote}”
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--space-sm)', justifyContent: 'flex-end' }}>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setResult(null)}>
                            Discard draft
                        </button>
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={!draft.graph_nodes?.length || applyMutation.isPending}
                            onClick={() => void handleApply()}
                        >
                            {applyMutation.isPending ? 'Applying…' : 'Apply draft'}
                        </button>
                    </div>
                </div>
            )}
        </section>
    );
}
