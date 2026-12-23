import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';
import { Link, useSearchParams } from 'react-router-dom';
// ============================================================
// Module 05 — ADR Page
// ============================================================

import React, { useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useProgram, ALL_PROGRAMS } from '../../domain/program/program-context';
import { ID } from '../../domain/shared/types';
import { ProgramService } from '../../api/roadmap/program-team-service';
import { ADRService, ADRCommentService } from '../../api/adr/adr-service';
import { ArchNodeService, ArchEdgeService } from '../../api/architecture/architecture-service';
import { RiskService } from '../../api/risks/risk-service';
import { useQuery } from '@tanstack/react-query';
import { processHref, processTrace } from '../../api/shared/process-trace';
import { useTranslation } from '../../i18n/I18nContext';
import { crmApi, intelligenceApi } from '../../api/http-client';
import { ADR_STATUSES, ADRStatus } from '../../domain/adr/entities';

const STATUS_CONFIG: Record<ADRStatus, { color: string; icon: string; label: string }> = {
    draft: { color: '#64748b', icon: '📝', label: 'Draft' },
    proposed: { color: '#3b82f6', icon: '✋', label: 'Proposed' },
    accepted: { color: '#10b981', icon: '✅', label: 'Accepted' },
    deprecated: { color: '#f59e0b', icon: '⚠️', label: 'Deprecated' },
    superseded: { color: '#8b5cf6', icon: '⏭️', label: 'Superseded' },
    rejected: { color: '#ef4444', icon: '❌', label: 'Rejected' },
};

export function ADRPage() {
    const { company, currentUser } = useAuth();
    const { language } = useTranslation();
    const es = language === 'es';
    const canEdit = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const actor = currentUser.name;
    const [, setRefreshKey] = useState(0);
    const { selectedProgramId, setSelectedProgramId: selectProgram } = useProgram();
    const [contextParams, setContextParams] = useSearchParams();
    const contextProgram = contextParams.get('program');
    const processId = contextParams.get('process');
    const revision = Number(contextParams.get('revision'));
    const processScoped = Boolean(processId && Number.isSafeInteger(revision) && revision > 0);
    const [showForm, setShowForm] = useState(() => canEdit && contextParams.get('new') === '1');
    const processes = useQuery({
        queryKey: ['crm', 'processes', company?.id],
        queryFn: () => crmApi.listProcesses(company!.id),
        enabled: Boolean(company && processScoped && showForm),
        retry: false,
    });
    const originProcess = processes.data?.find(process => process.id === processId && process.client_id === company?.id);
    const isCurrentRevision = Boolean(originProcess && (originProcess.graph_revision ?? 1) === revision);
    const clearContext = () => {
        const next = new URLSearchParams(contextParams);
        for (const key of ['process', 'revision', 'new', 'status', 'record']) next.delete(key);
        if (program) next.set('program', program.id);
        setContextParams(next, { replace: true });
        setShowForm(false);
    };
    const setSelectedProgramId = (id: ID) => {
        selectProgram(id);
        const next = new URLSearchParams(contextParams);
        next.set('program', id);
        next.delete('record');
        setContextParams(next, { replace: true });
    };
    const [selectedADRId, setSelectedADRId] = useState<ID | null>(() => contextParams.get('record') as ID | null);
    const [commentText, setCommentText] = useState('');
    const [criticLoading, setCriticLoading] = useState(false);
    const [criticResult, setCriticResult] = useState<{
        adrId: ID;
        verification_mode: string;
        verdict_summary: string;
        pre_mortem_scenarios: Array<{ failure_mode: string; trigger: string; mitigation: string }>;
        alternatives: Array<{ option: string; pros: string[]; cons: string[] }>;
        blind_spots: string[];
        referenced_nodes: Array<{ id: string; name: string }>;
        stripped_invalid_ids: string[];
    } | null>(null);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);
    const programs = ProgramService.getAll();
    const programForProcess = originProcess && programs.find(item => item.client_id === company?.id
        && (item.id === originProcess.program_id || item.process_ids?.includes(originProcess.id)));
    const program = programs.find(p => p.id === contextProgram) ?? programForProcess ?? ((selectedProgramId && selectedProgramId !== ALL_PROGRAMS)
        ? programs.find(p => p.id === selectedProgramId) || programs[0]
        : programs[0]);
    const allDecisions = program ? ADRService.getByProgram(program.id) : [];
    const linkedDecisions = new Set(company && processScoped
        ? processTrace.forProcess(company.id, processId!).filter(link => link.kind === 'decision'
            && link.origin.revision === revision && link.origin.programId === program?.id).map(link => link.recordId)
        : []);
    const pendingOnly = contextParams.get('status') === 'proposed';
    const adrs = allDecisions.filter(adr => adr.id === selectedADRId ||
        ((!processScoped || linkedDecisions.has(adr.id)) && (!pendingOnly || adr.status === 'proposed')));
    const canCreate = canEdit && Boolean(program) && (!processScoped || Boolean(isCurrentRevision && company
        && program?.client_id === company.id));

    // Ensure selected ADR still exists in the list
    const activeADR = selectedADRId ? adrs.find(a => a.id === selectedADRId) : null;
    const comments = activeADR ? ADRCommentService.getByADR(activeADR.id) : [];

    const handleCreate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canCreate) return;
        try {
            const adr = ADRService.create({
                title: fd.get('title') as string, context: fd.get('context') as string,
                decision: fd.get('decision') as string, consequences: fd.get('consequences') as string,
                program_id: program.id, tags: (fd.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
                review: {
                    owner: String(fd.get('owner') ?? '').trim(),
                    alternative: String(fd.get('alternative') ?? '').trim(),
                    evidence: String(fd.get('evidence') ?? '').trim(),
                    replaces: (String(fd.get('replaces') ?? '') || undefined) as ID | undefined,
                },
            }, actor);
            if (company && processScoped) {
                processTrace.record({ companyId: company.id, programId: program.id, processId: processId!, revision },
                    'decision', adr.id, adr.title);
            }
            setShowForm(false);
            setSelectedADRId(adr.id);
            toast.success('ADR created.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleComment = () => {
        if (!canEdit || !activeADR || !commentText.trim()) return;
        ADRCommentService.create({ adr_id: activeADR.id, content: commentText }, actor);
        setCommentText(''); refresh();
    };

    const activeConfig = activeADR ? (STATUS_CONFIG[activeADR.status] || STATUS_CONFIG['draft']) : null;

    const handleRunDevilsAdvocate = async () => {
        if (!activeADR || !program) return;
        setCriticLoading(true);
        const progNodes = ArchNodeService.getByProgram(program.id);
        const progRisks = RiskService.getByProgram(program.id);
        try {
            const res = await intelligenceApi.runAdrCritic({
                title: activeADR.title,
                context: activeADR.context,
                decision: activeADR.decision,
                consequences: activeADR.consequences,
                tags: activeADR.tags,
                nodes: progNodes.map(n => ({
                    id: n.id,
                    name: n.name,
                    type: n.type,
                    critical: n.critical,
                    tags: n.tags,
                })),
                risks: progRisks.map(r => ({
                    id: r.id,
                    title: r.title,
                    rpn: r.probability * r.impact * r.detectability,
                    status: r.status,
                })),
                existing_adrs: adrs
                    .filter(a => a.id !== activeADR.id)
                    .map(a => ({ id: a.id, title: a.title, status: a.status })),
                use_llm: true,
            });
            setCriticResult({ adrId: activeADR.id, ...res });
            toast.success(`ADR Devil's Advocate completed (${res.verification_mode}).`);
        } catch {
            // Offline demo fallback — 100% deterministic Pre-Mortem with Strict ID Grounding
            const critical = progNodes.filter(n => n.critical);
            const openRisks = progRisks.filter(r => r.status !== 'resolved');
            setCriticResult({
                adrId: activeADR.id,
                verification_mode: 'deterministic_local',
                verdict_summary: `Local Pre-Mortem checked ${progNodes.length} node(s) (${critical.length} critical) and ${openRisks.length} active PFMEA risk(s).`,
                pre_mortem_scenarios: [
                    {
                        failure_mode: critical.length > 0
                            ? `Cascade across critical node(s): ${critical.map(c => c.name).join(', ')}`
                            : 'Undocumented rollback path on dependency change',
                        trigger: 'Unstaged schema or API change applied without Go/No-Go verification.',
                        mitigation: 'Stage behind inactive toggle and validate blast radius in Module 04.',
                    },
                ],
                alternatives: [
                    {
                        option: 'Option B — Phased Pilot Behind HITL Gate',
                        pros: ['Limits initial blast radius', 'Reversible without downtime'],
                        cons: ['Adds one validation sprint'],
                    },
                ],
                blind_spots: [
                    ...(!activeADR.consequences.trim() ? ['Consequences section is empty — quantify rollback cost.'] : []),
                    ...(openRisks.length > 0 ? [`${openRisks.length} open PFMEA risk(s) in program require explicit linkage.`] : []),
                ],
                referenced_nodes: critical.slice(0, 5).map(n => ({ id: n.id, name: n.name })),
                stripped_invalid_ids: [],
            });
            toast.info('Backend offline — generated deterministic local Pre-Mortem critique.');
        } finally {
            setCriticLoading(false);
        }
    };

    const activeCritic = activeADR && criticResult?.adrId === activeADR.id ? criticResult : null;

    // Deterministic Architecture & PFMEA Impact Summary
    const generateDeterministicImpact = () => {
        if (!activeADR || !program) return '';
        const progNodes = ArchNodeService.getByProgram(program.id);
        const progEdges = ArchEdgeService.getTechnicalByProgram(program.id);
        const progRisks = RiskService.getByProgram(program.id).filter(r => r.status !== 'resolved');
        const adrTags = activeADR.tags.map(t => t.toLowerCase());
        const matchingNodes = progNodes.filter(n =>
            n.tags.some(t => adrTags.includes(t.toLowerCase())) ||
            adrTags.some(t => n.name.toLowerCase().includes(t))
        );
        const criticalNodes = progNodes.filter(n => n.critical).length;
        const matchedText = matchingNodes.length > 0
            ? `Directly touches ${matchingNodes.length} component(s) (${matchingNodes.map(n => n.name).join(', ')})`
            : `Applies across ${progNodes.length} mapped component(s)`;
        return `${matchedText} and ${progEdges.length} dependency link(s) in "${program.name}" (${criticalNodes} marked high blast-radius). Active unresolved PFMEA risks in scope: ${progRisks.length}. Current governance status: ${activeADR.status.toUpperCase()}.`;
    };

    return (
        <div className="adr-page" style={{ paddingBottom: '100px' }}>
            <style>{`
                .hide-scroll::-webkit-scrollbar { display: none; }
                @keyframes pulseGlow { 0% { opacity: 0.6; } 50% { opacity: 1; } 100% { opacity: 0.6; } }
            `}</style>

            <div className="page__header" style={{ marginBottom: 'var(--space-2xl)' }}>
                <div>
                    <h2 className="page__title">Architecture Decision Records</h2>
                    <p className="page__subtitle">Structured, versioned, and traceable architectural decisions.</p>
                </div>
                {programs.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)' }}>
                        <div style={{
                            display: 'flex', alignItems: 'center', background: 'var(--color-bg-secondary)',
                            border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', padding: '4px 16px',
                            boxShadow: '0 2px 4px rgba(0,0,0,0.1)'
                        }}>
                            <span style={{ fontSize: '11px', fontWeight: 800, color: 'var(--color-primary)', marginRight: '8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Program</span>
                            <select
                                className="form-select"
                                style={{ background: 'transparent', border: 'none', color: 'var(--color-text-primary)', fontWeight: 600, padding: '4px 24px 4px 0', fontSize: '14px', outline: 'none', cursor: 'pointer' }}
                                value={program?.id || ''}
                                onChange={e => { setSelectedProgramId(e.target.value as ID); setSelectedADRId(null); refresh(); }}
                            >
                                {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>
                        <button className="btn btn--primary" style={{ padding: '8px 24px', borderRadius: 'var(--radius-full)' }} disabled={!canEdit} onClick={() => setShowForm(!showForm)}>
                            {showForm ? (es ? 'Cancelar' : 'Cancel') : (es ? 'Nueva decisión' : 'New decision')}
                        </button>
                    </div>
                )}
            </div>

            {programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">📝</div>
                    <div className="empty-state__title">No programs yet</div>
                    <div className="empty-state__text">Create a program to start recording decisions.</div>
                </div>
            ) : (
                <>
                    {program && (processScoped || pendingOnly) && (
                        <p className="text-sm">
                            {processScoped && company
                                ? <Link to={processHref({ companyId: company.id, programId: program.id, processId: processId!, revision })}>
                                    {originProcess?.name ?? (es ? 'Proceso vinculado' : 'Linked process')} · r{revision}
                                </Link>
                                : (es ? 'Pendientes de revisión' : 'Awaiting review')}
                            {' · '}
                            <button type="button" className="btn btn--secondary btn--sm" onClick={clearContext}>
                                {es ? 'Ver todas las decisiones del programa' : 'View all program decisions'}
                            </button>
                        </p>
                    )}
                    {/* New ADR Form Modal overlay equivalent */}
                    {showForm && (
                        <div className="card mb-2xl" style={{ animation: 'slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1)', border: '1px solid var(--color-primary)', boxShadow: '0 20px 40px -10px rgba(0,0,0,0.3)', position: 'relative', overflow: 'hidden' }}>
                            <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '4px', background: 'var(--color-primary)' }} />
                            <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', padding: 'var(--space-md) var(--space-xl)' }}>
                                <h3 className="card__title" style={{ fontSize: '1.25rem' }}>✨ Log New Architecture Decision</h3>
                            </div>
                            <form onSubmit={handleCreate} style={{ padding: 'var(--space-xl)' }}>
                                <div className="form-group"><label className="form-label">Title *</label><input className="form-input" name="title" required placeholder="e.g. Use PostgreSQL for primary data store" autoFocus /></div>

                                <div className="form-row" style={{ marginTop: 'var(--space-md)' }}>
                                    <div className="form-group"><label className="form-label">Tags (comma-separated)</label><input className="form-input" name="tags" placeholder="security, performance, scalability" /></div>
                                </div>

                                <div className="form-group">
                                    <label className="form-label" htmlFor="decision-owner">{es ? 'Responsable de la decisión' : 'Decision owner'}</label>
                                    <input id="decision-owner" className="form-input" name="owner" defaultValue={actor} required />
                                </div>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="decision-alternative">{es ? 'Alternativa considerada' : 'Alternative considered'}</label>
                                    <input id="decision-alternative" className="form-input" name="alternative" required />
                                </div>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="decision-evidence">{es ? 'Evidencia o referencia' : 'Evidence or reference'}</label>
                                    <input id="decision-evidence" className="form-input" name="evidence" required />
                                </div>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="decision-replaces">{es ? 'Decisión que sustituye' : 'Decision this replaces'}</label>
                                    <select id="decision-replaces" className="form-select" name="replaces">
                                        <option value="">{es ? 'Ninguna' : 'None'}</option>
                                        {allDecisions.map(adr => <option key={adr.id} value={adr.id}>{adr.title}</option>)}
                                    </select>
                                </div>
                                <div className="form-group" style={{ marginTop: 'var(--space-md)' }}><label className="form-label">Context</label><textarea className="form-textarea" name="context" placeholder="What is the issue motivating this decision?" rows={3} /></div>
                                <div className="form-group" style={{ marginTop: 'var(--space-md)' }}><label className="form-label">Decision</label><textarea className="form-textarea" name="decision" required placeholder="What is the change proposed?" rows={3} /></div>
                                <div className="form-group" style={{ marginTop: 'var(--space-md)' }}><label className="form-label">Consequences</label><textarea className="form-textarea" name="consequences" placeholder="What becomes easier or harder?" rows={3} /></div>

                                <div style={{ display: 'flex', justifySelf: 'flex-end', justifyContent: 'flex-end', gap: 'var(--space-sm)', marginTop: 'var(--space-xl)' }}>
                                    <button type="button" className="btn btn--secondary" onClick={() => setShowForm(false)}>Cancel</button>
                                    {processScoped && !canCreate && <p role="status" className="text-sm">
                                        {es ? 'Selecciona un programa de esta empresa y comprueba la revisión vigente.' : 'Select a program for this company and check the current revision.'}
                                    </p>}
                                    <button type="submit" disabled={!canCreate} className="btn btn--primary" style={{ minWidth: '150px' }}>Create ADR</button>
                                </div>
                            </form>
                        </div>
                    )}

                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(240px, 280px) 1fr', gap: 'var(--space-2xl)', height: 'calc(100vh - 220px)', minHeight: '600px' }}>

                        {/* LEFT COLUMN: Premium Glassmorphism List */}
                        <div className="hide-scroll" style={{ display: 'flex', flexDirection: 'column', overflowY: 'auto', paddingRight: 'var(--space-sm)' }}>
                            <div style={{ marginBottom: 'var(--space-md)', padding: '0 4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 style={{ fontSize: '1.1rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)' }}>Records Log</h3>
                                <div className="badge" style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', fontWeight: 700 }}>{adrs.length} Total</div>
                            </div>

                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>
                                {adrs.length === 0 ? (
                                    <div style={{ padding: '40px 20px', textAlign: 'center', background: 'rgba(255,255,255,0.02)', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-xl)' }}>
                                        <div style={{ fontSize: '2rem', marginBottom: '12px', opacity: 0.5 }}>📝</div>
                                        <div style={{ color: 'var(--color-text-primary)', fontWeight: 600, fontSize: '15px' }}>No records found</div>
                                        <div style={{ color: 'var(--color-text-muted)', fontSize: '13px', marginTop: '4px' }}>Draft your first ADR.</div>
                                    </div>
                                ) : (
                                    adrs.map(adr => {
                                        const config = STATUS_CONFIG[adr.status] || STATUS_CONFIG['draft'];
                                        const isActive = selectedADRId === adr.id;
                                        return (
                                            <div
                                                key={adr.id}
                                                style={{
                                                    padding: 'var(--space-lg)',
                                                    cursor: 'pointer',
                                                    background: isActive ? 'linear-gradient(135deg, rgba(255,255,255,0.05), rgba(0,0,0,0.1))' : 'rgba(255,255,255,0.02)',
                                                    border: `1px solid ${isActive ? config.color + '50' : 'var(--color-border)'}`,
                                                    boxShadow: isActive ? `0 8px 24px ${config.color}15` : '0 2px 8px rgba(0,0,0,0.05)',
                                                    borderRadius: 'var(--radius-xl)',
                                                    transition: 'all 0.2s cubic-bezier(0.16, 1, 0.3, 1)',
                                                    transform: isActive ? 'scale(1.02)' : 'scale(1)',
                                                    position: 'relative',
                                                    overflow: 'hidden'
                                                }}
                                                className={!isActive ? "hover:scale-[1.01]" : ""}
                                                onClick={() => setSelectedADRId(adr.id)}
                                            >
                                                {isActive && <div style={{ position: 'absolute', top: 0, left: 0, width: '4px', height: '100%', background: config.color }} />}

                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                                                    <span style={{ fontWeight: 800, color: 'var(--color-text-primary)', fontSize: '15px', lineHeight: '1.4' }}>{adr.title}</span>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px', fontSize: '11px' }}>
                                                    <span className="badge" style={{
                                                        color: config.color,
                                                        background: `${config.color}15`,
                                                        border: `1px solid ${config.color}30`,
                                                        padding: '4px 8px',
                                                        fontWeight: 800,
                                                        textTransform: 'uppercase',
                                                        letterSpacing: '0.05em'
                                                    }}>
                                                        {config.icon} {config.label}
                                                    </span>
                                                    <span style={{ fontWeight: 700, color: 'var(--color-text-secondary)', background: 'var(--color-bg-primary)', padding: '2px 8px', borderRadius: '12px', border: '1px solid var(--color-border)' }}>v{adr.version}</span>
                                                    <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>{new Date(adr.audit.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                                                </div>
                                            </div>
                                        );
                                    })
                                )}
                            </div>
                        </div>

                        {/* RIGHT COLUMN: Dynamic Context Detail View */}
                        <div style={{ height: '100%', position: 'relative' }}>
                            {activeADR && activeConfig ? (
                                <div style={{
                                    animation: 'fadeIn 0.4s ease-out',
                                    height: '100%',
                                    display: 'flex',
                                    flexDirection: 'column',
                                    background: 'linear-gradient(180deg, var(--color-bg-secondary) 0%, var(--color-bg-primary) 100%)',
                                    borderRadius: 'var(--radius-2xl)',
                                    border: `1px solid ${activeConfig.color}40`,
                                    boxShadow: `0 12px 40px -12px ${activeConfig.color}30, inset 0 1px 0 rgba(255,255,255,0.05)`,
                                    position: 'relative',
                                    overflow: 'hidden'
                                }}>
                                    {/* Generative Ambient Glow */}
                                    <div style={{ position: 'absolute', top: 0, left: '50%', transform: 'translate(-50%, -30%)', width: '200%', height: '300px', background: `radial-gradient(ellipse, ${activeConfig.color}15 0%, transparent 60%)`, pointerEvents: 'none', zIndex: 0 }} />

                                    <div style={{ position: 'relative', zIndex: 1, padding: 'var(--space-2xl)', borderBottom: '1px solid var(--color-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'start' }}>
                                        <div style={{ flex: 1, paddingRight: 'var(--space-md)' }}>
                                            <div style={{ display: 'flex', gap: 'var(--space-sm)', marginBottom: '12px' }}>
                                                <span style={{ fontSize: '12px', fontWeight: 800, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.1em' }}>ADR-{activeADR.id.slice(0, 4)}</span>
                                                {activeADR.tags.map(t => <span key={t} className="badge" style={{ fontSize: '11px', background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', color: 'var(--color-text-secondary)', fontWeight: 700 }}>#{t}</span>)}
                                            </div>
                                            <h2 style={{ fontSize: '2.5rem', fontWeight: 900, lineHeight: '1.2', margin: 0, color: 'var(--color-text-primary)', letterSpacing: '-0.02em' }}>{activeADR.title}</h2>
                                            <LinkedProcessOrigin kind="decision" recordId={activeADR.id} />
                                                {activeADR.review && <dl className="text-sm">
                                                    <dt>{es ? 'Responsable' : 'Decision owner'}</dt><dd>{activeADR.review.owner}</dd>
                                                    <dt>{es ? 'Alternativa' : 'Alternative'}</dt><dd>{activeADR.review.alternative}</dd>
                                                    <dt>{es ? 'Evidencia' : 'Evidence'}</dt><dd>{activeADR.review.evidence}</dd>
                                                    {activeADR.review.replaces && <>
                                                        <dt>{es ? 'Sustituye a' : 'Replaces'}</dt>
                                                        <dd><Link to={'/adr?' + new URLSearchParams({ program: activeADR.program_id, record: activeADR.review.replaces })}>
                                                            {allDecisions.find(item => item.id === activeADR.review?.replaces)?.title ?? activeADR.review.replaces}
                                                        </Link></dd>
                                                    </>}
                                                </dl>}
                                        </div>

                                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '8px' }}>
                                            <label style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--color-text-muted)' }}>Status Cycle</label>
                                            <div style={{ position: 'relative', display: 'inline-block' }}>
                                                <select
                                                    className="form-select"
                                                    style={{ width: 'auto', background: 'var(--color-bg-primary)', border: `1px solid ${activeConfig.color}`, color: 'var(--color-text-primary)', fontWeight: 700, padding: '10px 40px 10px 16px', borderRadius: 'var(--radius-md)', cursor: 'pointer', appearance: 'none', boxShadow: `0 4px 10px ${activeConfig.color}20`, transition: 'all 0.2s' }}
                                                    value={activeADR.status}
                                                    disabled={!canEdit}
                                                    onChange={e => {
                                                        try {
                                                            ADRService.update(activeADR.id, { status: e.target.value }, actor);
                                                            refresh();
                                                        } catch (err: unknown) {
                                                            toast.error(err instanceof Error ? err.message : 'Failed to update ADR status');
                                                        }
                                                    }}
                                                >
                                                    {ADR_STATUSES.map(s => <option key={s} value={s} style={{ background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>{STATUS_CONFIG[s].icon} {STATUS_CONFIG[s].label}</option>)}
                                                </select>
                                                <div style={{ position: 'absolute', right: '16px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: '10px', color: 'var(--color-text-primary)', opacity: 0.7 }}>▼</div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="hide-scroll" style={{ position: 'relative', zIndex: 1, flex: 1, overflowY: 'auto', padding: 'var(--space-2xl)' }}>
                                        {/* Honest Deterministic Impact + Verified ADR Devil's Advocate (Phase 1B) */}
                                        <div style={{ marginBottom: 'var(--space-2xl)', padding: 'var(--space-xl)', background: 'linear-gradient(135deg, rgba(99, 102, 241, 0.08), rgba(139, 92, 246, 0.05))', border: '1px solid rgba(139, 92, 246, 0.25)', borderRadius: 'var(--radius-xl)', display: 'flex', flexDirection: 'column', gap: 'var(--space-md)', position: 'relative', overflow: 'hidden', boxShadow: '0 8px 30px rgba(99, 102, 241, 0.05)' }}>
                                            <div style={{ position: 'absolute', top: 0, left: 0, width: '4px', height: '100%', background: 'linear-gradient(180deg, #6366f1, #8b5cf6)' }} />
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#818cf8', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.12em', fontSize: '11.5px' }}>
                                                    <span>📐</span> Deterministic Architecture Impact
                                                </div>
                                                <button
                                                    type="button"
                                                    className="btn btn--primary btn--sm"
                                                    disabled={criticLoading}
                                                    onClick={handleRunDevilsAdvocate}
                                                >
                                                    {criticLoading ? 'Critiquing ADR...' : "😈 Run ADR Devil's Advocate (Verified AI)"}
                                                </button>
                                            </div>
                                            <p style={{ color: 'var(--color-text-primary)', lineHeight: 1.65, fontSize: '14px', margin: 0 }}>
                                                {generateDeterministicImpact()}
                                            </p>

                                            {activeCritic && (
                                                <div style={{ marginTop: 6, paddingTop: 12, borderTop: '1px dashed var(--color-border)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                                                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                                            <span className={`badge ${activeCritic.verification_mode === 'gemini_id_grounded' ? 'badge--success' : 'badge--neutral'}`}>
                                                                {activeCritic.verification_mode === 'gemini_id_grounded'
                                                                    ? '✨ Borrador IA Verificado (Strict ID Grounding)'
                                                                    : '📐 Pre-Mortem Determinista'}
                                                            </span>
                                                            {activeCritic.stripped_invalid_ids.length > 0 && (
                                                                <span className="badge badge--warning" style={{ fontSize: 10 }}>
                                                                    🛡 {activeCritic.stripped_invalid_ids.length} invalid ID(s) stripped
                                                                </span>
                                                            )}
                                                        </div>
                                                        <button
                                                            type="button"
                                                            className="btn btn--secondary btn--sm"
                                                            onClick={() => {
                                                                const summary = [
                                                                    `[Devil's Advocate — ${activeCritic.verification_mode}] ${activeCritic.verdict_summary}`,
                                                                    ...activeCritic.pre_mortem_scenarios.map(s => `• Pre-Mortem: ${s.failure_mode} → Mitigation: ${s.mitigation}`),
                                                                    ...activeCritic.blind_spots.map(b => `• Blind Spot: ${b}`),
                                                                ].join('\n');
                                                                if (!canEdit) return;
                                                                ADRCommentService.create({ adr_id: activeADR.id, content: summary }, actor);
                                                                toast.success("Devil's Advocate critique logged to ADR discussion.");
                                                                refresh();
                                                            }}
                                                        >
                                                            💬 Append Critique to Discussion (HITL)
                                                        </button>
                                                    </div>

                                                    <div className="text-xs" style={{ color: 'var(--color-text-secondary)' }}>
                                                        {activeCritic.verdict_summary}
                                                    </div>

                                                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                                                        <div style={{ padding: 10, borderRadius: 8, background: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.22)' }}>
                                                            <strong className="text-xs" style={{ color: '#f87171' }}>🔥 Pre-Mortem Scenarios</strong>
                                                            {activeCritic.pre_mortem_scenarios.map((s, i) => (
                                                                <div key={i} className="text-xs" style={{ marginTop: 6 }}>
                                                                    <strong>{s.failure_mode}</strong>
                                                                    <div className="text-muted">Mitigation: {s.mitigation}</div>
                                                                </div>
                                                            ))}
                                                        </div>
                                                        <div style={{ padding: 10, borderRadius: 8, background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.22)' }}>
                                                            <strong className="text-xs" style={{ color: '#34d399' }}>⚖️ Alternatives &amp; Blind Spots</strong>
                                                            {activeCritic.alternatives.map((a, i) => (
                                                                <div key={i} className="text-xs" style={{ marginTop: 6 }}>
                                                                    <strong>{a.option}</strong>
                                                                    <div className="text-muted">+ {a.pros.join('; ')}</div>
                                                                </div>
                                                            ))}
                                                            {activeCritic.blind_spots.map((b, i) => (
                                                                <div key={`bs-${i}`} className="text-xs" style={{ marginTop: 4, color: '#fbbf24' }}>
                                                                    ⚠ {b}
                                                                </div>
                                                            ))}
                                                        </div>
                                                    </div>

                                                    {activeCritic.referenced_nodes.length > 0 && (
                                                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                                                            <span className="text-xs text-muted">Grounded Nodes:</span>
                                                            {activeCritic.referenced_nodes.map(n => (
                                                                <span key={n.id} className="badge badge--informs" style={{ fontSize: 10 }}>
                                                                    🧩 {n.name}
                                                                </span>
                                                            ))}
                                                        </div>
                                                    )}
                                                </div>
                                            )}
                                        </div>

                                        {/* Content Sections */}
                                        <div style={{ display: 'grid', gap: 'var(--space-2xl)' }}>
                                            <section>
                                                <h4 style={{ display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--color-text-primary)', marginBottom: 'var(--space-md)', fontSize: '1.2rem', fontWeight: 800 }}>
                                                    <span style={{ opacity: 0.5 }}>01 /</span> Context
                                                </h4>
                                                <div style={{ padding: 'var(--space-lg)', background: 'rgba(0,0,0,0.2)', borderRadius: 'var(--radius-lg)', borderLeft: '2px solid var(--color-border)' }}>
                                                    <p style={{ lineHeight: '1.8', color: 'var(--color-text-secondary)', fontSize: '16px', margin: 0 }}>{activeADR.context || <span className="text-muted italic">No context provided.</span>}</p>
                                                </div>
                                            </section>

                                            <section>
                                                <h4 style={{ display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--color-success)', marginBottom: 'var(--space-md)', fontSize: '1.2rem', fontWeight: 800 }}>
                                                    <span style={{ opacity: 0.5 }}>02 /</span> Decision
                                                </h4>
                                                <div style={{ padding: 'var(--space-lg)', background: 'rgba(16, 185, 129, 0.05)', borderRadius: 'var(--radius-lg)', borderLeft: '2px solid var(--color-success)' }}>
                                                    <p style={{ lineHeight: '1.8', color: 'var(--color-text-secondary)', fontSize: '16px', margin: 0 }}>{activeADR.decision || <span className="text-muted italic">No decision recorded.</span>}</p>
                                                </div>
                                            </section>

                                            <section>
                                                <h4 style={{ display: 'flex', alignItems: 'center', gap: '10px', color: 'var(--color-warning)', marginBottom: 'var(--space-md)', fontSize: '1.2rem', fontWeight: 800 }}>
                                                    <span style={{ opacity: 0.5 }}>03 /</span> Consequences
                                                </h4>
                                                <div style={{ padding: 'var(--space-lg)', background: 'rgba(245, 158, 11, 0.05)', borderRadius: 'var(--radius-lg)', borderLeft: '2px solid var(--color-warning)' }}>
                                                    <p style={{ lineHeight: '1.8', color: 'var(--color-text-secondary)', fontSize: '16px', margin: 0 }}>{activeADR.consequences || <span className="text-muted italic">No consequences listed.</span>}</p>
                                                </div>
                                            </section>
                                        </div>

                                        {/* Discussion */}
                                        <div style={{ marginTop: 'var(--space-3xl)', paddingTop: 'var(--space-2xl)', borderTop: '1px dashed var(--color-border)' }}>
                                            <h4 style={{ marginBottom: 'var(--space-xl)', fontSize: '1.2rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>💬 Collaborative Discussion ({comments.length})</h4>

                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-lg)', marginBottom: 'var(--space-2xl)' }}>
                                                {comments.length === 0 && <div style={{ padding: '40px', textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: 'var(--radius-lg)', border: '1px dashed var(--color-border)', color: 'var(--color-text-muted)', fontSize: '14px', fontWeight: 600 }}>No comments yet. Start the architectural discussion!</div>}
                                                {comments.map((c, index) => (
                                                    <div key={c.id} style={{ display: 'flex', gap: 'var(--space-lg)', animation: 'slideUp 0.3s ease-out forwards', animationDelay: `${index * 0.05}s`, opacity: 0, transform: 'translateY(10px)' }}>
                                                        <div style={{ width: '40px', height: '40px', borderRadius: '50%', background: 'linear-gradient(135deg, var(--color-bg-tertiary), var(--color-bg-secondary))', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '14px', flexShrink: 0, color: 'var(--color-text-primary)', boxShadow: '0 4px 10px rgba(0,0,0,0.1)' }}>
                                                            {c.author.slice(0, 2).toUpperCase()}
                                                        </div>
                                                        <div style={{ flex: 1 }}>
                                                            <div style={{ background: 'rgba(0,0,0,0.2)', border: '1px solid var(--color-border)', padding: 'var(--space-lg)', borderRadius: '0 16px 16px 16px', position: 'relative' }}>
                                                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', alignItems: 'center' }}>
                                                                    <span style={{ fontSize: '14px', fontWeight: 800, color: 'var(--color-text-primary)' }}>{c.author}</span>
                                                                    <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-muted)' }}>{new Date(c.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                                                                </div>
                                                                <div style={{ fontSize: '15px', lineHeight: '1.6', color: 'var(--color-text-secondary)' }}>{c.content}</div>
                                                            </div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>

                                            <div style={{ display: 'flex', gap: 'var(--space-lg)', alignItems: 'flex-start' }}>
                                                <div style={{ width: '40px', height: '40px', borderRadius: '50%', background: 'var(--color-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: '14px', flexShrink: 0, boxShadow: '0 4px 10px var(--color-primary)' }}>
                                                    {actor.slice(0, 2).toUpperCase()}
                                                </div>
                                                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>
                                                    <textarea
                                                        className="form-input"
                                                        value={commentText}
                                                        onChange={e => setCommentText(e.target.value)}
                                                        placeholder="Add your architectural insight..."
                                                        style={{ flex: 1, minHeight: '80px', padding: '16px', borderRadius: 'var(--radius-lg)' }}
                                                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleComment(); } }}
                                                    />
                                                    <div style={{ alignSelf: 'flex-end' }}>
                                                        <button className="btn btn--primary" onClick={handleComment} disabled={!canEdit || !commentText.trim()} style={{ padding: '10px 32px', borderRadius: '8px', fontWeight: 700 }}>Post Comment</button>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div style={{
                                    height: '100%', display: 'flex', flexDirection: 'column',
                                    alignItems: 'center', justifyContent: 'center',
                                    background: 'linear-gradient(135deg, rgba(99,102,241,0.03) 0%, rgba(139,92,246,0.02) 100%)',
                                    borderRadius: 'var(--radius-2xl)',
                                    border: '1px solid rgba(99,102,241,0.15)',
                                    textAlign: 'center', padding: 'var(--space-2xl)',
                                    position: 'relative', overflow: 'hidden',
                                }}>
                                    {/* Ambient glow */}
                                    <div style={{ position: 'absolute', top: '30%', left: '50%', transform: 'translate(-50%, -50%)', width: '300px', height: '300px', background: 'radial-gradient(ellipse, rgba(99,102,241,0.08) 0%, transparent 70%)', pointerEvents: 'none' }} />

                                    {/* Icon orb */}
                                    <div style={{
                                        width: '72px', height: '72px', borderRadius: '50%',
                                        background: 'linear-gradient(135deg, rgba(99,102,241,0.15), rgba(139,92,246,0.1))',
                                        border: '1px solid rgba(99,102,241,0.25)',
                                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                                        marginBottom: '20px', fontSize: '28px',
                                        boxShadow: '0 8px 24px rgba(99,102,241,0.15)',
                                        position: 'relative', zIndex: 1,
                                    }}>📋</div>

                                    {/* Heading */}
                                    <div style={{ fontSize: '1.3rem', fontWeight: 800, color: 'var(--color-text-primary)', letterSpacing: '-0.02em', position: 'relative', zIndex: 1 }}>
                                        Select a Decision Record
                                    </div>
                                    <p style={{ color: 'var(--color-text-muted)', fontSize: '13px', marginTop: '8px', maxWidth: '260px', lineHeight: 1.6, position: 'relative', zIndex: 1 }}>
                                        Choose an item from the Records Log to view its context, decision, consequences, and AI impact analysis.
                                    </p>

                                    {/* Stats pills */}
                                    {adrs.length > 0 && (
                                        <div style={{ display: 'flex', gap: '10px', marginTop: '28px', position: 'relative', zIndex: 1 }}>
                                            {[
                                                { label: 'Total', value: adrs.length, color: '#94a3b8' },
                                                { label: 'Pending', value: adrs.filter(a => a.status === 'draft' || a.status === 'proposed').length, color: '#f59e0b' },
                                                { label: 'Accepted', value: adrs.filter(a => a.status === 'accepted').length, color: '#10b981' },
                                            ].map(s => (
                                                <div key={s.label} style={{ padding: '8px 16px', borderRadius: 'var(--radius-full)', background: `${s.color}12`, border: `1px solid ${s.color}30`, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                                                    <span style={{ fontSize: '18px', fontWeight: 800, color: s.color }}>{s.value}</span>
                                                    <span style={{ fontSize: '10px', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{s.label}</span>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
