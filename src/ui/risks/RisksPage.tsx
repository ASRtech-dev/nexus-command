import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';
import { Link } from 'react-router-dom';
// ============================================================
// Module 03 — Risk Management Page
// ============================================================

import React, { useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useFollowUpProgram } from '../shared/components/useFollowUpProgram';
import { useQuery } from '@tanstack/react-query';
import { crmApi } from '../../api/http-client';
import { followUpHref, processTrace } from '../../api/shared/process-trace';
import { isProgramProcess } from '../../api/shared/program-process';
import { ID } from '../../domain/shared/types';
import { TeamMemberService } from '../../api/roadmap/program-team-service';
import { InitiativeService } from '../../api/roadmap/initiative-service';
import { useTranslation } from '../../i18n/I18nContext';
import { RiskService, MitigationService } from '../../api/risks/risk-service';
import { intelligenceApi } from '../../api/http-client';
import { classifyRisk, getRiskHeatmap, prioritizeRisks, RISK_STATUSES, MITIGATION_STATUSES } from '../../domain/risks/entities';

interface PfmeaSuggestion {
    title: string;
    description: string;
    category: 'technical' | 'operational' | 'security' | 'compliance' | 'integration';
    probability: number;
    impact: number;
    detectability: number;
    rpn: number;
    stack_component: string;
    mitigations: string[];
}

const SEVERITY_COLORS: Record<string, string> = {
    low: 'var(--color-success)',
    medium: 'var(--color-warning)',
    high: '#f97316', // Orange
    critical: 'var(--color-danger)',
};

function offsetDaysIso(days: number): string {
    return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

const getFmStyle = (val: number, isGood = false) => {
    if (isGood) {
        if (val >= 4) return { bg: '#22c55e', text: '#000' };
        if (val === 3) return { bg: '#eab308', text: '#000' };
        if (val === 2) return { bg: '#f97316', text: '#fff' };
        return { bg: '#ef4444', text: '#fff' };
    } else {
        if (val >= 4) return { bg: '#ef4444', text: '#fff' };
        if (val === 3) return { bg: '#f97316', text: '#fff' };
        if (val === 2) return { bg: '#eab308', text: '#000' };
        return { bg: '#22c55e', text: '#000' };
    }
};

const getRpnStyle = (score: number) => {
    if (score >= 80) return { bg: '#ef4444', text: '#fff' };
    if (score >= 40) return { bg: '#f97316', text: '#fff' };
    if (score >= 15) return { bg: '#eab308', text: '#000' };
    return { bg: '#22c55e', text: '#000' };
};

const FmAttribute = ({ label, value, tooltip, onEdit }: { label: string, value: number, tooltip: string, onEdit?: (val: number) => void }) => {
    const style = getFmStyle(value);
    return (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px', background: 'rgba(0,0,0,0.2)', borderRadius: '4px', marginBottom: '4px' }} title={tooltip}>
            <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>{label}</span>
            {onEdit ? (
                <select
                    value={value}
                    onChange={(e) => onEdit(Number(e.target.value))}
                    style={{
                        background: style.bg, color: style.text,
                        padding: '2px 4px', borderRadius: '4px', fontWeight: 800, fontSize: '12px', minWidth: '32px', textAlign: 'center',
                        boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.3), 0 1px 2px rgba(255,255,255,0.1)', border: 'none', cursor: 'pointer', appearance: 'none', outline: 'none'
                    }}
                >
                    {[1, 2, 3, 4, 5].map(v => <option key={v} value={v} style={{ background: '#333', color: '#fff' }}>{v}</option>)}
                </select>
            ) : (
                <div style={{
                    background: style.bg, color: style.text,
                    padding: '2px 8px', borderRadius: '4px', fontWeight: 800, fontSize: '12px', minWidth: '28px', textAlign: 'center',
                    boxShadow: 'inset 0 2px 4px rgba(0,0,0,0.3), 0 1px 2px rgba(255,255,255,0.1)'
                }}>{value}</div>
            )}
        </div>
    );
};

export function RisksPage() {
    const { language } = useTranslation();
    const es = language === 'es';
    const { company, currentUser } = useAuth();
    const canWrite = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const actor = currentUser.name;
    const [, setRefreshKey] = useState(0);
    const [showForm, setShowForm] = useState(false);
    const { program, programs, params: contextParams } = useFollowUpProgram();
    const [showHistory, setShowHistory] = useState(false);
    const [expandedRisk, setExpandedRisk] = useState<ID | null>(() => contextParams.get('record') as ID | null);
    const [pfmeaLoading, setPfmeaLoading] = useState(false);
    const [pfmeaMode, setPfmeaMode] = useState<string | null>(null);
    const [pfmeaSuggestions, setPfmeaSuggestions] = useState<PfmeaSuggestion[]>([]);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);
    const processId = contextParams.get('process');
    const revision = Number(contextParams.get('revision'));
    const processQuery = useQuery({ queryKey: ['crm', 'processes', company?.id],
        queryFn: () => crmApi.listProcesses(company!.id), enabled: Boolean(company && program && processId) });
    const process = program && company ? processQuery.data?.find(row => row.id === processId
        && isProgramProcess(program, row, company.id)) : undefined;
    const origin = program && company && process ? {
        companyId: company.id, programId: program.id, processId: process.id,
        revision: Number.isSafeInteger(revision) && revision > 0 ? revision : process.graph_revision ?? 1,
    } : undefined;
    const canCreate = canWrite && (!processId || Boolean(origin && origin.revision === (process?.graph_revision ?? 1)));
    const risks = program ? prioritizeRisks(RiskService.getByProgram(program.id)) : [];
    const scope = origin ? processTrace.forRevision(origin) : [];
    const riskIds = new Set(scope.filter(link => link.kind === 'risk').map(link => link.recordId));
    const scopedRisks = processId ? risks.filter(risk => riskIds.has(risk.id)) : risks;
    const requestedRisk = scopedRisks.find(risk => risk.id === contextParams.get('record'));
    const activeRisks = scopedRisks.filter(risk => risk.status === 'identified' || risk.status === 'mitigating');
    const visibleRisks = showHistory ? scopedRisks : activeRisks;
    const displayedRisks = requestedRisk ? [requestedRisk, ...visibleRisks.filter(risk => risk !== requestedRisk)] : visibleRisks;
    const programMembers = program ? TeamMemberService.getByProgram(program.id) : [];
    const selectableMembers = programMembers.length > 0 ? programMembers : TeamMemberService.getAll();

    const handleCreate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canCreate) return;
        try {
            const newRisk = RiskService.create({
                title: fd.get('title') as string, description: fd.get('description') as string,
                program_id: program.id, probability: Number(fd.get('probability')),
                impact: Number(fd.get('impact')), detectability: Number(fd.get('detectability')),
                category: fd.get('category') as string, owner: fd.get('owner') as string,
            }, actor);
            if (origin) processTrace.record(origin, 'risk', newRisk.id, newRisk.title);
            setExpandedRisk(newRisk.id);
            setShowForm(false); toast.success('Risk created.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleAddMitigation = (riskId: ID, e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fd = new FormData(form);
        if (!canWrite) return;
        try {
            MitigationService.create({
                risk_id: riskId, title: fd.get('title') as string,
                description: fd.get('description') as string,
                due_date: fd.get('due_date') as string, assignee: fd.get('assignee') as string,
            }, actor);
            // Auto update risk status to mitigating
            RiskService.update(riskId, { status: 'mitigating' }, actor);
            form.reset();
            toast.success('Mitigation tactic added.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleRunPfmeaAdvisor = async () => {
        if (!program) return;
        setPfmeaLoading(true);
        try {
            const techStack = `${program.name} ${program.description ?? ''}`
                .split(/[\s,;/]+/)
                .filter(w => w.length >= 3)
                .slice(0, 12);
            const res = await intelligenceApi.runPfmeaAdvisor({
                industry: program.name,
                tech_stack: techStack,
                process_name: program.name,
                existing_risk_titles: risks.map(r => r.title),
                use_llm: true,
            });
            setPfmeaMode(res.verification_mode);
            setPfmeaSuggestions(res.suggestions);
            toast.success(`PFMEA Advisor returned ${res.suggestions.length} RPN-verified risk(s).`);
        } catch {
            // Deterministic offline SME catalog fallback (RPN = P * I * D computed locally)
            const existingNorm = new Set(risks.map(r => r.title.trim().toLowerCase()));
            const offlineBase: PfmeaSuggestion[] = [
                {
                    title: 'Silent n8n Workflow Failure / Blind Flight',
                    description: 'Workflow errors swallowed without Error Watchdog leave queues stalled unnoticed.',
                    category: 'technical',
                    probability: 3,
                    impact: 4,
                    detectability: 4,
                    rpn: 3 * 4 * 4,
                    stack_component: 'N8N',
                    mitigations: [
                        'Bind global WF-G1 Error Watchdog with direct WAR_ROOM_WEBHOOK_URL bypass',
                        'Maintain 15-minute WF-B1 heartbeat telemetry to clear CB-1 Blind Flight',
                    ],
                },
                {
                    title: 'Unstructured Intake & PII Leakage',
                    description: 'Sensitive customer identifiers arrive via email/chat without local 4-Layer PII redaction.',
                    category: 'compliance',
                    probability: 4,
                    impact: 5,
                    detectability: 3,
                    rpn: 4 * 5 * 3,
                    stack_component: 'PII FIREWALL',
                    mitigations: [
                        'Route all intake text through local 4-Layer PII Firewall before AI parsing',
                        'Enforce HITL confirmation card for high-impact commercial edits',
                    ],
                },
            ];
            const offlineCatalog = offlineBase.filter(
                item => !existingNorm.has(item.title.toLowerCase())
            );
            setPfmeaMode('deterministic_offline_catalog');
            setPfmeaSuggestions(offlineCatalog);
            toast.info('Backend unavailable — loaded deterministic local PFMEA catalog.');
        } finally {
            setPfmeaLoading(false);
        }
    };

    const handleAcceptPfmeaSuggestion = (s: PfmeaSuggestion) => {
        if (!program || !canWrite) return;
        try {
            const created = RiskService.create(
                {
                    title: s.title,
                    description: `[${s.stack_component}] ${s.description}`,
                    program_id: program.id,
                    probability: s.probability,
                    impact: s.impact,
                    detectability: s.detectability,
                    category: s.category,
                    owner: actor,
                },
                actor
            );
            const due30 = offsetDaysIso(30);
            for (const mit of s.mitigations) {
                MitigationService.create(
                    {
                        risk_id: created.id,
                        title: mit,
                        description: 'Verified PFMEA Poka-Yoke mitigation (HITL approved)',
                        due_date: due30,
                        assignee: actor,
                    },
                    actor
                );
            }
            setPfmeaSuggestions(prev => prev.filter(item => item.title !== s.title));
            toast.success(`Added risk "${s.title}" (RPN ${s.rpn}) + ${s.mitigations.length} mitigation(s).`);
            refresh();
        } catch (err: unknown) {
            toast.error(err instanceof Error ? err.message : 'Failed to create risk');
        }
    };

    const riskHeatmap = getRiskHeatmap(scopedRisks);

    const criticalCount = activeRisks.filter(risk => classifyRisk(risk.risk_score) === 'critical').length;
    const pendingMitigations = scopedRisks.flatMap(risk => MitigationService.getByRisk(risk.id))
        .filter(mitigation => mitigation.status !== 'completed').length;

    const getStatusTooltip = (status: string) => {
        switch (status) {
            case 'identified': return "Identified: Risk is documented but no action is taken yet.";
            case 'mitigating': return "Mitigating: We are actively executing tactics to reduce this risk.";
            case 'accepted': return "Accepted: We acknowledge this risk and its consequences, but will not dedicate resources to mitigate it (tolerated).";
            case 'resolved': return "Resolved: The risk has been eliminated or mitigated to an acceptable level and is no longer an active threat.";
            default: return "";
        }
    };

    return (
        <div className="risks-page">
            <div className="page__header">
                <div>
                    <h2 className="page__title">Risk Intelligence Center</h2>
                    <p className="page__subtitle">Quantitative risk scoring (P×I×D) and mitigation tracking</p>
                </div>
            </div>

            {programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">⚠️</div>
                    <div className="empty-state__title">No programs yet</div>
                    <div className="empty-state__text">Create a program to start tracking risks.</div>
                </div>
            ) : (
                <>
                    <div className="toolbar follow-up-actions">
                        <span>{activeRisks.length} {es ? 'riesgos activos' : 'active risks'} · {criticalCount} {es ? 'críticos' : 'critical'} · {pendingMitigations} {es ? 'mitigaciones pendientes' : 'open mitigations'}</span>
                        <label><input type="checkbox" checked={showHistory} onChange={event => setShowHistory(event.target.checked)} />
                            {' '}{es ? 'Incluir aceptados y resueltos' : 'Include accepted and resolved'}
                        </label>
                        {canCreate && <button className="btn btn--primary btn--sm" onClick={() => setShowForm(!showForm)}>
                            {showForm ? (es ? 'Cancelar' : 'Cancel') : (es ? 'Nuevo riesgo' : 'New risk')}
                        </button>}
                    </div>
                    {origin && <p className="text-sm">{process?.name} · r{origin.revision}{' · '}
                        <Link to={followUpHref('/releases', origin)}>{es ? 'Ver gates de la revisión' : 'View revision gates'}</Link>
                        {' · '}<Link to={'/risks?program=' + program?.id}>{es ? 'Ver riesgos del programa' : 'View program risks'}</Link>
                    </p>}
                    {processId && !origin && processQuery.isSuccess && (
                        <p role="status">{es ? 'El proceso no pertenece a este programa.' : 'The process is outside this program.'}</p>
                    )}
                    {contextParams.has('record') && !requestedRisk && (
                        <p role="status">{es ? 'El riesgo vinculado no está disponible en este alcance.' : 'The linked risk is unavailable in this scope.'}</p>
                    )}
                    {/* Phase 2B: Sectoral PFMEA Advisor Suggestions (RPN computed deterministically in Python) */}
                    {pfmeaSuggestions.length > 0 && (
                        <div className="card glass-panel" style={{ padding: 'var(--space-md) var(--space-lg)', marginBottom: 'var(--space-lg)', borderColor: 'rgba(16, 185, 129, 0.35)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <strong style={{ fontSize: 13 }}>🛡️ Sectoral PFMEA Failure Mode Suggestions</strong>
                                    <span className={`badge ${pfmeaMode === 'gemini_rpn_verified' ? 'badge--success' : 'badge--neutral'}`}>
                                        {pfmeaMode === 'gemini_rpn_verified'
                                            ? '✨ Borrador IA Verificado (RPN Determinista)'
                                            : '📐 Catálogo Determinista'}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    className="btn btn--secondary btn--sm"
                                    onClick={() => setPfmeaSuggestions([])}
                                >
                                    ✕ Close
                                </button>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 10 }}>
                                {pfmeaSuggestions.map(s => (
                                    <div
                                        key={s.title}
                                        style={{
                                            padding: 12,
                                            borderRadius: 8,
                                            background: 'var(--color-bg-tertiary)',
                                            border: '1px solid var(--color-border)',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: 8,
                                        }}
                                    >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                                            <div>
                                                <div style={{ fontWeight: 700, fontSize: 13 }}>{s.title}</div>
                                                <div className="text-xs text-muted">
                                                    Stack: {s.stack_component} · Category: {s.category}
                                                </div>
                                            </div>
                                            <span
                                                className="badge"
                                                style={{
                                                    background: getRpnStyle(s.rpn).bg,
                                                    color: getRpnStyle(s.rpn).text,
                                                    fontWeight: 800,
                                                }}
                                            >
                                                RPN {s.rpn} ({s.probability}×{s.impact}×{s.detectability})
                                            </span>
                                        </div>
                                        <p className="text-xs" style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
                                            {s.description}
                                        </p>
                                        {s.mitigations.length > 0 && (
                                            <ul className="text-xs text-muted" style={{ margin: 0, paddingLeft: 16 }}>
                                                {s.mitigations.map((m, idx) => (
                                                    <li key={idx}>{m}</li>
                                                ))}
                                            </ul>
                                        )}
                                        <div style={{ marginTop: 'auto', display: 'flex', justifyContent: 'flex-end' }}>
                                            <button
                                                type="button"
                                                className="btn btn--primary btn--sm"
                                                onClick={() => handleAcceptPfmeaSuggestion(s)}
                                            >
                                                ＋ Add Risk + Mitigations (HITL)
                                            </button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* 5x5 PFMEA Probability x Impact Heatmap (wired to getRiskHeatmap) */}
                    {(scopedRisks.length > 0 || (canWrite && !processId)) && (
                        <details className="card glass-panel" style={{ padding: 'var(--space-md)', marginBottom: 'var(--space-lg)' }}>
                            <summary>{es ? 'Análisis PFMEA' : 'PFMEA analysis'}</summary>
                            {canWrite && !processId && <button type="button" className="btn btn--secondary btn--sm"
                                disabled={pfmeaLoading} onClick={handleRunPfmeaAdvisor}>
                                {pfmeaLoading ? (es ? 'Analizando…' : 'Analyzing…') : 'PFMEA Stack Advisor'}
                            </button>}
                            <div className="risk-heatmap">
                                <div className="text-xs text-muted" style={{ textAlign: 'center', fontWeight: 700 }}>P\I</div>
                                {[1, 2, 3, 4, 5].map(imp => (
                                    <div key={`ih-${imp}`} className="text-xs text-muted" style={{ textAlign: 'center', fontWeight: 700 }}>
                                        I={imp}
                                    </div>
                                ))}
                                {[5, 4, 3, 2, 1].map(prob => (
                                    <React.Fragment key={`row-${prob}`}>
                                        <div className="text-xs text-muted" style={{ textAlign: 'center', fontWeight: 700 }}>
                                            P={prob}
                                        </div>
                                        {[1, 2, 3, 4, 5].map(imp => {
                                            const items = riskHeatmap.get(`${prob}-${imp}`) ?? [];
                                            const prod = prob * imp;
                                            const bg =
                                                prod >= 16
                                                    ? 'rgba(239, 68, 68, 0.28)'
                                                    : prod >= 9
                                                    ? 'rgba(249, 115, 22, 0.24)'
                                                    : prod >= 4
                                                    ? 'rgba(234, 179, 8, 0.20)'
                                                    : 'rgba(16, 185, 129, 0.16)';
                                            return (
                                                <button
                                                    key={`c-${prob}-${imp}`}
                                                    type="button"
                                                    className="risk-heatmap__cell"
                                                    style={{
                                                        background: bg,
                                                        color: items.length > 0 ? '#f8fafc' : 'var(--color-text-muted)',
                                                        cursor: items.length > 0 ? 'pointer' : 'default',
                                                    }}
                                                    title={items.map(r => `${r.title} (RPN ${r.risk_score})`).join('\n') || `P=${prob}, I=${imp}: 0 risks`}
                                                    onClick={() => {
                                                        if (!items[0]) return;
                                                        setShowHistory(true);
                                                        setExpandedRisk(items[0].id);
                                                    }}
                                                >
                                                    <span>{items.length > 0 ? items.length : '·'}</span>
                                                </button>
                                            );
                                        })}
                                    </React.Fragment>
                                ))}
                            </div>
                        </details>
                    )}

                    {showForm && (
                        <div className="card mb-lg" style={{ animation: 'slideUp 0.3s ease', border: '1px solid var(--color-border)', marginBottom: 'var(--space-xl)' }}>
                            <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-tertiary)' }}>
                                <h3 className="card__title">⚠️ New Risk Scout Report</h3>
                            </div>
                            <form onSubmit={handleCreate} style={{ padding: 'var(--space-lg)' }}>
                                <div className="form-row">
                                    <div className="form-group"><label className="form-label">Risk Title *</label><input className="form-input" name="title" required autoFocus placeholder="e.g. Database Scalability Limit" /></div>
                                    <div className="form-group"><label className="form-label">Category</label><input className="form-input" name="category" placeholder="e.g. Infrastructure, Security, Process" /></div>
                                </div>
                                <div className="form-group"><label className="form-label">Description</label><textarea className="form-textarea" name="description" placeholder="Detailed description of the risk..." rows={3} /></div>

                                <div style={{ background: 'var(--color-bg-tertiary)', padding: 'var(--space-md)', borderRadius: 'var(--radius-md)', marginBottom: 'var(--space-lg)' }}>
                                    <label className="form-label" style={{ marginBottom: 'var(--space-md)', display: 'block' }}>Risk Attributes (1-Low to 5-High) — These indicate risk factors, not personnel performance</label>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label text-xs" title="Likelihood of the risk occurring">Probability</label><input className="form-input" name="probability" type="number" min="1" max="5" defaultValue="3" required /></div>
                                        <div className="form-group"><label className="form-label text-xs" title="Business impact if the risk occurs">Impact</label><input className="form-input" name="impact" type="number" min="1" max="5" defaultValue="3" required /></div>
                                        <div className="form-group"><label className="form-label text-xs" title="How hard is it to detect the failure? (5 = very hard to detect)">Detectability</label><input className="form-input" name="detectability" type="number" min="1" max="5" defaultValue="3" required /></div>
                                    </div>
                                </div>

                                <div className="form-group">
                                    <label className="form-label">Owner</label>
                                    {selectableMembers.length > 0 ? (
                                        <select className="form-select" name="owner" required defaultValue="" style={{ border: '1px solid var(--color-border)', cursor: 'pointer' }}>
                                            <option value="" disabled>-- Select Program Member --</option>
                                            {selectableMembers.map(tm => <option key={tm.id} value={tm.name}>{tm.name} ({tm.role})</option>)}
                                        </select>
                                    ) : (
                                        <input className="form-input" name="owner" required defaultValue={actor} placeholder="Owner name..." />
                                    )}
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                    <button type="button" className="btn btn--secondary" onClick={() => setShowForm(false)}>Cancel</button>
                                    <button type="submit" className="btn btn--primary">File Report</button>
                                </div>
                            </form>
                        </div>
                    )}

                    {displayedRisks.length === 0 ? (
                        <div className="empty-state" style={{ padding: 'var(--space-xl)' }}>
                            <div className="empty-state__icon" style={{ fontSize: '2.5rem' }}>✅</div>
                            <div className="empty-state__title">No risks identified</div>
                            <div className="empty-state__text">Great job! This program has no recorded risks yet.</div>
                        </div>
                    ) : (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(380px, 1fr))', gap: 'var(--space-lg)', alignItems: 'flex-start' }}>
                            {displayedRisks.map(risk => {
                                const severity = classifyRisk(risk.risk_score);
                                const mitigations = MitigationService.getByRisk(risk.id);
                                const isExpanded = expandedRisk === risk.id;
                                const isMitigating = risk.status === 'mitigating';
                                const rpnStyle = getRpnStyle(risk.risk_score);

                                // Base colors
                                let cardBg = 'var(--color-bg-elevated)';
                                let cardBorder = '1px solid var(--color-border)';
                                let headerBg = 'rgba(0,0,0,0.2)';
                                let glow = 'none';

                                if (isMitigating) {
                                    cardBg = 'rgba(6, 182, 212, 0.08)';
                                    cardBorder = '1px solid rgba(6, 182, 212, 0.4)';
                                    headerBg = 'rgba(6, 182, 212, 0.15)';
                                    glow = '0 8px 32px rgba(6, 182, 212, 0.15)';
                                } else if (severity === 'critical') {
                                    cardBorder = '1px solid rgba(239, 68, 68, 0.3)';
                                }

                                return (
                                    <div key={risk.id} style={{
                                        background: cardBg,
                                        border: cardBorder,
                                        borderRadius: 'var(--radius-lg)',
                                        overflow: 'hidden',
                                        transition: 'all 0.3s ease',
                                        boxShadow: glow,
                                        display: 'flex',
                                        flexDirection: 'column',
                                        opacity: risk.status === 'accepted' ? 0.7 : 1
                                    }}>
                                        {/* Risk Header Style */}
                                        <div style={{
                                            padding: 'var(--space-lg)',
                                            background: headerBg,
                                            borderBottom: '1px solid rgba(255,255,255,0.05)',
                                            display: 'flex',
                                            justifyContent: 'space-between',
                                            alignItems: 'flex-start'
                                        }}>
                                            <div style={{ flex: 1, paddingRight: 'var(--space-md)' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                                                    <span
                                                        title={getStatusTooltip(risk.status)}
                                                        className={`badge ${isMitigating ? '' : risk.status === 'resolved' ? 'badge--planned' : risk.status === 'accepted' ? 'badge--neutral' : 'badge--blocks'}`}
                                                        style={isMitigating ? { background: '#06b6d4', color: '#fff', cursor: 'help' } : { fontSize: '10px', cursor: 'help' }}>
                                                        {risk.status.toUpperCase()}
                                                    </span>
                                                    <span style={{ fontSize: '11px', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '1px' }}>
                                                        {risk.category || 'General'}
                                                    </span>
                                                </div>
                                                <h3 style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 4px 0', lineHeight: 1.3, height: '2.6em', overflow: 'hidden', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', color: isMitigating ? '#22d3ee' : risk.status === 'resolved' ? '#10b981' : '#fff' }}>
                                                    {risk.title}
                                                </h3>
                                                <LinkedProcessOrigin kind="risk" recordId={risk.id} />
                                                <div style={{ fontSize: '13px', color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                    <span style={{ opacity: 0.6 }}>👤 Scouted:</span> {risk.owner || 'Unassigned'}
                                                </div>
                                            </div>

                                            {/* RPN Overall Score */}
                                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                                                <div title="Risk Priority Number (RPN) = Probability × Impact × Detectability" style={{
                                                    background: rpnStyle.bg,
                                                    color: rpnStyle.text,
                                                    width: '54px',
                                                    height: '54px',
                                                    borderRadius: '8px',
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    justifyContent: 'center',
                                                    boxShadow: 'inset 0 3px 6px rgba(0,0,0,0.3)',
                                                    border: '2px solid rgba(255,255,255,0.1)',
                                                    flexShrink: 0,
                                                    cursor: 'help'
                                                }}>
                                                    <span style={{ fontSize: '10px', opacity: 0.8, fontWeight: 700, marginTop: '-2px' }}>RPN</span>
                                                    <span style={{ fontSize: '22px', fontWeight: 900, lineHeight: 1 }}>{risk.risk_score}</span>
                                                </div>
                                                <span style={{ fontSize: '9px', color: 'var(--color-text-muted)', marginTop: '6px', textAlign: 'center', lineHeight: 1.2 }}>
                                                    Prob × Imp <br /> × Det
                                                </span>
                                            </div>
                                        </div>

                                        <div style={{ padding: 'var(--space-lg)', flex: 1 }}>
                                            {/* Attributes Grid */}
                                            <div style={{ marginBottom: 'var(--space-lg)' }}>
                                                <h4 style={{ fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-text-muted)', letterSpacing: '1px', marginBottom: '8px' }}>Technical Attributes</h4>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                                    <FmAttribute label="Probability" value={risk.probability} tooltip="Likelihood of risk occurring (1=Rare, 5=Almost Certain)" onEdit={isExpanded ? (v) => { RiskService.update(risk.id, { probability: v }, actor); refresh(); } : undefined} />
                                                    <FmAttribute label="Impact" value={risk.impact} tooltip="Business impact if risk occurs (1=Negligible, 5=Catastrophic)" onEdit={isExpanded ? (v) => { RiskService.update(risk.id, { impact: v }, actor); refresh(); } : undefined} />
                                                    <FmAttribute label="Detectability" value={risk.detectability} tooltip="How hard is it to detect before failure? (1=Obvious, 5=Impossible to detect)" onEdit={isExpanded ? (v) => { RiskService.update(risk.id, { detectability: v }, actor); refresh(); } : undefined} />
                                                </div>
                                                {isExpanded && <div style={{ fontSize: '10px', color: 'var(--color-text-muted)', textAlign: 'right', marginTop: '4px' }}>Click numbers to edit</div>}
                                            </div>

                                            <div style={{ display: 'flex', justifyContent: 'center' }}>
                                                <button
                                                    onClick={() => setExpandedRisk(isExpanded ? null : risk.id)}
                                                    className={`btn ${isMitigating ? 'btn--primary' : 'btn--secondary'} btn--sm`}
                                                    style={{ width: '100%', background: isMitigating && !isExpanded ? 'rgba(6, 182, 212, 0.2)' : undefined, color: isMitigating && !isExpanded ? '#22d3ee' : undefined, borderColor: isMitigating && !isExpanded ? 'rgba(6, 182, 212, 0.4)' : undefined }}
                                                >
                                                    {isExpanded ? 'Close Report ▲' : 'View Full Report ▼'}
                                                </button>
                                            </div>
                                        </div>

                                        {isExpanded && (
                                            <div style={{ padding: 'var(--space-lg)', background: 'rgba(0,0,0,0.2)', borderTop: '1px solid rgba(255,255,255,0.05)' }}>

                                                <div style={{ marginBottom: 'var(--space-md)' }}>
                                                    <h4 style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Scout Notes</h4>
                                                    <p className="text-muted" style={{ fontSize: '13px', lineHeight: '1.5', background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: '6px' }}>
                                                        {risk.description || 'No detailed scout notes provided.'}
                                                    </p>
                                                </div>

                                                <div style={{ marginBottom: 'var(--space-lg)', background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: '8px' }}>
                                                    <label style={{ fontSize: '12px', color: 'var(--color-text-secondary)', display: 'block', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>Override Status</label>
                                                    <select
                                                        className="form-select"
                                                        style={{ width: '100%', fontSize: '13px', padding: '8px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--color-border)' }}
                                                        value={risk.status}
                                                        onChange={e => { RiskService.update(risk.id, { status: e.target.value }, actor); refresh(); }}
                                                    >
                                                        {RISK_STATUSES.map(s => <option key={s} value={s}>{s.toUpperCase()}</option>)}
                                                    </select>
                                                    <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', marginTop: '6px' }}>
                                                        {getStatusTooltip(risk.status)}
                                                    </div>
                                                </div>

                                                <div style={{ borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: 'var(--space-md)' }}>
                                                    <h4 style={{ fontSize: '12px', fontWeight: 600, color: 'var(--color-text-secondary)', marginBottom: '12px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                                                        🛡️ Progress Plan (Tactics)
                                                    </h4>

                                                    {mitigations.length > 0 ? (
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0', position: 'relative', paddingLeft: '24px', marginBottom: 'var(--space-lg)' }}>
                                                            {/* Timeline Line */}
                                                            <div style={{ position: 'absolute', left: '11px', top: '16px', bottom: '16px', width: '2px', background: 'rgba(255,255,255,0.1)' }}></div>
                                                            {mitigations.sort((a, b) => new Date(a.due_date).getTime() - new Date(b.due_date).getTime()).map((m, index) => {
                                                                const linkedInitiative = InitiativeService.getByProgram(risk.program_id)
                                                                    .find(initiative => initiative.source_mitigation_id === m.id);
                                                                const isDone = m.status === 'completed';
                                                                return (
                                                                    <div key={m.id} style={{ position: 'relative', padding: '12px 16px', background: isDone ? 'rgba(16, 185, 129, 0.05)' : 'rgba(255,255,255,0.02)', borderRadius: '8px', border: `1px solid ${isDone ? 'rgba(16, 185, 129, 0.2)' : 'rgba(255,255,255,0.05)'}`, marginBottom: index === mitigations.length - 1 ? 0 : '12px', transition: 'all 0.2s' }}>
                                                                        {/* Timeline Dot */}
                                                                        <div style={{ position: 'absolute', left: '-17px', top: '18px', width: '10px', height: '10px', borderRadius: '50%', background: isDone ? '#10b981' : '#06b6d4', border: '2px solid var(--color-bg-elevated)', zIndex: 1, boxShadow: `0 0 8px ${isDone ? '#10b981' : '#06b6d4'}` }}></div>

                                                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '6px' }}>
                                                                            <div style={{ flex: 1, paddingRight: '12px' }}>
                                                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                                                    <span style={{ color: isDone ? '#10b981' : '#e8eaf0', fontWeight: 600, fontSize: '13px', textDecoration: isDone ? 'line-through' : 'none' }}>{m.title}</span>
                                                                                    {m.due_date && <span className="text-xs" style={{ color: 'var(--color-text-muted)', background: 'rgba(0,0,0,0.3)', padding: '2px 6px', borderRadius: '4px' }}>📅 {new Date(m.due_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
                                                                                </div>
                                                                                <Link className="text-sm" to={'/initiatives?' + new URLSearchParams({
                                                                                    program: risk.program_id, risk: risk.id, mitigation: m.id,
                                                                                    ...(linkedInitiative && { record: linkedInitiative.id }),
                                                                                })}>
                                                                                    {linkedInitiative
                                                                                        ? es ? 'Ver iniciativa' : 'View initiative'
                                                                                        : es ? 'Planificar mitigación' : 'Plan mitigation'}
                                                                                </Link>
                                                                                {m.description && <div className="text-muted" style={{ fontSize: '12px', marginTop: '4px' }}>{m.description}</div>}
                                                                                {m.assignee && <div className="text-xs" style={{ color: 'var(--color-text-secondary)', marginTop: '4px' }}>👤 {m.assignee}</div>}
                                                                            </div>

                                                                            <div>
                                                                                <select
                                                                                    className="form-select"
                                                                                    style={{ width: 'auto', fontSize: '11px', padding: '4px 24px 4px 8px', background: isDone ? 'rgba(16, 185, 129, 0.2)' : 'rgba(0,0,0,0.3)', color: isDone ? '#10b981' : 'var(--color-text-secondary)', border: `1px solid ${isDone ? 'rgba(16, 185, 129, 0.4)' : 'rgba(255,255,255,0.1)'}`, borderRadius: '4px', textTransform: 'uppercase', fontWeight: 600 }}
                                                                                    value={m.status}
                                                                                    onChange={e => { MitigationService.updateStatus(m.id, e.target.value, actor); refresh(); }}
                                                                                >
                                                                                    {MITIGATION_STATUSES.map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
                                                                                </select>
                                                                            </div>
                                                                        </div>
                                                                    </div>
                                                                )
                                                            })}
                                                        </div>
                                                    ) : (
                                                        <div className="text-muted text-sm" style={{ fontStyle: 'italic', marginBottom: 'var(--space-md)', padding: '12px', background: 'rgba(255,255,255,0.02)', borderRadius: '6px', textAlign: 'center' }}>
                                                            No tactical mitigation set yet.
                                                        </div>
                                                    )}

                                                    <form onSubmit={(e) => handleAddMitigation(risk.id, e)} style={{ background: 'rgba(0,0,0,0.3)', padding: '12px', borderRadius: '8px', border: '1px dashed rgba(255,255,255,0.1)' }}>
                                                        <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.5px', color: '#06b6d4', marginBottom: '12px' }}>+ Assign New Tactic</div>
                                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                                            <input className="form-input" name="title" placeholder="Tactic title..." required style={{ fontSize: '13px', padding: '6px 10px', background: 'rgba(255,255,255,0.05)' }} />
                                                            <input className="form-input" name="description" placeholder="Details (optional)" style={{ fontSize: '13px', padding: '6px 10px', background: 'rgba(255,255,255,0.05)' }} />
                                                            <div style={{ display: 'flex', gap: '8px' }}>
                                                                {selectableMembers.length > 0 ? (
                                                                    <select className="form-select" name="assignee" required defaultValue="" style={{ flex: 1, fontSize: '13px', padding: '6px 10px', border: '1px solid rgba(255,255,255,0.1)' }}>
                                                                        <option value="" disabled>-- Assignee --</option>
                                                                        {selectableMembers.map(tm => <option key={tm.id} value={tm.name}>{tm.name}</option>)}
                                                                    </select>
                                                                ) : (
                                                                    <input className="form-input" name="assignee" required defaultValue={actor} placeholder="Assignee..." style={{ flex: 1, fontSize: '13px', padding: '6px 10px', background: 'rgba(255,255,255,0.05)' }} />
                                                                )}
                                                                <input className="form-input" name="due_date" type="date" required style={{ flex: 1, fontSize: '13px', padding: '6px 10px', background: 'rgba(255,255,255,0.05)' }} />
                                                            </div>
                                                            <button type="submit" className="btn btn--primary btn--sm" style={{ marginTop: '4px', background: '#06b6d4', color: '#000', fontWeight: 700 }}>{es ? 'Añadir mitigación' : 'Add mitigation'}</button>
                                                        </div>
                                                    </form>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
