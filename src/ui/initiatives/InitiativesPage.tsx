import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';
import { Link, useSearchParams } from 'react-router-dom';
// ============================================================
// Module — Initiatives Command (Risk-style FM card design + Comments)
// ============================================================

import React, { useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { useProgram, ALL_PROGRAMS } from '../../domain/program/program-context';
import { ID } from '../../domain/shared/types';
import { ProgramService, TeamService } from '../../api/roadmap/program-team-service';
import { InitiativeService } from '../../api/roadmap/initiative-service';
import { DependencyService } from '../../api/roadmap/dependency-service';
import { InitiativeCommentService } from '../../api/roadmap/initiative-comment-service';
import { useTranslation } from '../../i18n/I18nContext';
import { RiskService, MitigationService } from '../../api/risks/risk-service';
import { processTrace } from '../../api/shared/process-trace';
import { InitiativeForm } from './InitiativeForm';

// ---- Colour maps ----
const CRITICALITY_COLORS: Record<string, string> = {
    highest: '#ef4444',
    high: '#f97316',
    medium: '#6366f1',
    low: '#94a3b8',
};

const STATUS_CONFIG: Record<string, { bg: string; color: string; label: string }> = {
    planned: { bg: 'rgba(148,163,184,0.12)', color: '#94a3b8', label: 'PLANNED' },
    in_progress: { bg: 'rgba(99,102,241,0.12)', color: '#818cf8', label: 'IN PROGRESS' },
    completed: { bg: 'rgba(16,185,129,0.12)', color: '#10b981', label: 'COMPLETED' },
    blocked: { bg: 'rgba(239,68,68,0.12)', color: '#ef4444', label: 'BLOCKED' },
};

const daysLeft = (end: string) => Math.ceil((new Date(end).getTime() - Date.now()) / 86_400_000);

const getProgressPct = (start: string, end: string) => {
    const s = new Date(start).getTime(), e = new Date(end).getTime(), now = Date.now();
    if (now <= s) return 0;
    if (now >= e) return 100;
    return Math.round(((now - s) / (e - s)) * 100);
};

export function InitiativesPage() {
    const { currentUser } = useAuth();
    const confirmAction = useConfirm();
    const { t, language } = useTranslation();
    const es = language === 'es';
    const actor = currentUser.name;

    const [_refreshKey, setRefreshKey] = useState(0);
    const [activeModal, setActiveModal] = useState<'create' | 'edit' | 'mitigation' | null>(null);
    const [editingItem, setEditingItem] = useState<any>(null);
    const [contextParams, setContextParams] = useSearchParams();
    const [expandedId, setExpandedId] = useState<ID | null>(() => contextParams.get('record') as ID | null);
    const [commentTexts, setCommentTexts] = useState<Record<ID, string>>({});
    const [validationUrls, setValidationUrls] = useState<Record<ID, string>>({});
    const { selectedProgramId, setSelectedProgramId: selectProgram } = useProgram();
    const contextProgram = contextParams.get('program');
    const setSelectedProgramId = (id: ID) => {
        selectProgram(id);
        if (contextParams.has('program')) setContextParams({}, { replace: true });
    };

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);

    const programs = ProgramService.getAll();
    const selectedProgram = programs.find(p => p.id === contextProgram) ?? ((selectedProgramId && selectedProgramId !== ALL_PROGRAMS)
        ? programs.find(p => p.id === selectedProgramId) || programs[0]
        : programs[0]);

    const allTeams = TeamService.getAll();
    const teams = selectedProgram ? allTeams.filter(t => t.program_id === selectedProgram.id) : [];
    const allInits = InitiativeService.getAll();
    const initiatives = selectedProgram ? allInits.filter(i => i.program_id === selectedProgram.id) : [];

    const programRisks = selectedProgram ? RiskService.getByProgram(selectedProgram.id) : [];
    const sourceRisk = programRisks.find(risk => risk.id === contextParams.get('risk'));
    const sourceMitigation = sourceRisk && MitigationService.getByRisk(sourceRisk.id)
        .find(mitigation => mitigation.id === contextParams.get('mitigation'));
    const linkedInitiative = sourceMitigation && initiatives
        .find(initiative => initiative.source_mitigation_id === sourceMitigation.id);

    const completedCount = initiatives.filter(i => i.status === 'completed').length;
    const inProgressCount = initiatives.filter(i => i.status === 'in_progress').length;
    const blockedCount = initiatives.filter(i => i.status === 'blocked').length;

    const handleCreate = (data: any) => {
        try {
            if (!selectedProgram) return;
            const mitigation = activeModal === 'mitigation' ? sourceMitigation : null;
            if (activeModal === 'mitigation' && !mitigation) return;
            const initiative = InitiativeService.create({
                ...data, program_id: selectedProgram.id, source_mitigation_id: mitigation?.id,
            }, actor);
            if (mitigation && sourceRisk && selectedProgram.client_id) {
                for (const { origin } of processTrace.forRecord(selectedProgram.client_id, 'risk', sourceRisk.id)) {
                    processTrace.record(origin, 'initiative', initiative.id, initiative.title);
                }
            }
            setExpandedId(initiative.id);
            setActiveModal(null); toast.success('Initiative created.'); refresh();
        } catch (e: any) { toast.error(e.message); }
    };

    const handleEdit = (data: any) => {
        try {
            if (!editingItem) return;
            InitiativeService.update(editingItem.id, data, actor);
            setActiveModal(null); setEditingItem(null); toast.success('Initiative updated.'); refresh();
        } catch (e: any) { toast.error(e.message); }
    };

    const handleDelete = async (id: ID) => {
        const confirmed = await confirmAction({
            title: 'Delete Initiative?',
            message: t('roadmap.init_delete_confirm'),
            confirmLabel: 'Delete',
            destructive: true,
        });
        if (!confirmed) return;
        DependencyService.deleteByInitiative(id);
        InitiativeService.delete(id);
        if (expandedId === id) setExpandedId(null);
        toast.success('Initiative deleted.');
        refresh();
    };

    const handlePostComment = (initiativeId: ID) => {
        const text = (commentTexts[initiativeId] || '').trim();
        if (!text) return;
        InitiativeCommentService.create({ initiative_id: initiativeId, content: text }, actor);
        setCommentTexts(prev => ({ ...prev, [initiativeId]: '' }));
        refresh();
    };

    return (
        <div className="initiatives-page" style={{ paddingBottom: '100px' }}>

            {/* ---- PAGE HEADER ---- */}
            <div className="page__header" style={{ marginBottom: 'var(--space-xl)' }}>
                <div>
                    <h2 className="page__title">Initiatives Command</h2>
                    <p className="page__subtitle">Strategic engineering tasks and feature delivery pipeline.</p>
                </div>
                {programs.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)' }}>
                        <div style={{
                            display: 'flex', alignItems: 'center', background: 'var(--color-bg-secondary)',
                            border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', padding: '4px 16px',
                        }}>
                            <span style={{ fontSize: '11px', fontWeight: 800, color: 'var(--color-primary)', marginRight: '8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Program</span>
                            <select
                                className="form-select"
                                style={{ background: 'transparent', border: 'none', color: 'var(--color-text-primary)', fontWeight: 600, padding: '4px 24px 4px 0', fontSize: '14px', outline: 'none', cursor: 'pointer' }}
                                value={selectedProgram?.id || ''}
                                onChange={e => { setSelectedProgramId(e.target.value as ID); refresh(); }}
                            >
                                {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>
                        <button
                            className="btn btn--primary"
                            style={{ padding: '8px 24px', borderRadius: 'var(--radius-full)' }}
                            onClick={() => { setEditingItem(null); setActiveModal('create'); }}
                        >
                            🎯 + New Initiative
                        </button>
                    </div>
                )}
            </div>

            {sourceMitigation && !linkedInitiative && (
                <button type="button" className="btn btn--secondary" onClick={() => setActiveModal('mitigation')}>
                    {es ? 'Planificar mitigación' : 'Plan mitigation'} · {sourceMitigation.title}
                </button>
            )}
            {/* ---- STATS TOOLBAR ---- */}
            {initiatives.length > 0 && (
                <div style={{ display: 'flex', gap: 'var(--space-md)', marginBottom: 'var(--space-lg)', flexWrap: 'wrap' }}>
                    <div className="badge" style={{ padding: '6px 12px', fontSize: '11px', background: 'rgba(255,255,255,0.06)', border: '1px solid var(--color-border)' }}>
                        <strong>{initiatives.length}</strong><span style={{ opacity: 0.7, marginLeft: '5px' }}>Total</span>
                    </div>
                    <div className="badge" style={{ padding: '6px 12px', fontSize: '11px', background: 'rgba(99,102,241,0.12)', color: '#818cf8', border: '1px solid rgba(99,102,241,0.2)' }}>
                        <strong>{inProgressCount}</strong><span style={{ opacity: 0.7, marginLeft: '5px' }}>In Progress</span>
                    </div>
                    <div className="badge" style={{ padding: '6px 12px', fontSize: '11px', background: 'rgba(16,185,129,0.12)', color: '#10b981', border: '1px solid rgba(16,185,129,0.2)' }}>
                        <strong>{completedCount}</strong><span style={{ opacity: 0.7, marginLeft: '5px' }}>Completed</span>
                    </div>
                    {blockedCount > 0 && (
                        <div className="badge" style={{ padding: '6px 12px', fontSize: '11px', background: 'rgba(239,68,68,0.12)', color: '#ef4444', border: '1px solid rgba(239,68,68,0.2)', animation: 'pulseGlow 2s infinite' }}>
                            <strong>{blockedCount}</strong><span style={{ opacity: 0.7, marginLeft: '5px' }}>Blocked</span>
                        </div>
                    )}
                </div>
            )}

            {/* ---- CARDS GRID ---- */}
            {selectedProgram ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(400px, 1fr))', gap: 'var(--space-lg)', alignItems: 'flex-start' }}>

                    {initiatives.map(init => {
                        const critColor = CRITICALITY_COLORS[init.criticality || 'medium'] || '#6366f1';
                        const sConf = STATUS_CONFIG[init.status] || STATUS_CONFIG['planned'];
                        const assignedTeam = teams.find(t => t.id === init.team_id);
                        const isExpanded = expandedId === init.id;
                        const isBlocked = init.status === 'blocked';
                        const isCompleted = init.status === 'completed';
                        const progress = getProgressPct(init.start_date, init.end_date);
                        const remaining = daysLeft(init.end_date);

                        // Comments for this initiative (only load when expanded)
                        const comments = isExpanded ? InitiativeCommentService.getByInitiative(init.id) : [];
                        const commentText = commentTexts[init.id] || '';

                        // Card theming
                        let cardBg = 'var(--color-bg-elevated)';
                        let cardBorder = '1px solid var(--color-border)';
                        let headerBg = 'rgba(0,0,0,0.2)';
                        let glow = 'none';

                        if (isBlocked) {
                            cardBg = 'rgba(239,68,68,0.08)'; cardBorder = '1px solid rgba(239,68,68,0.35)';
                            headerBg = 'rgba(239,68,68,0.15)'; glow = '0 8px 32px rgba(239,68,68,0.15)';
                        } else if (init.status === 'in_progress') {
                            cardBg = 'rgba(99,102,241,0.06)'; cardBorder = '1px solid rgba(99,102,241,0.3)';
                            headerBg = 'rgba(99,102,241,0.12)'; glow = '0 8px 32px rgba(99,102,241,0.10)';
                        } else if (isCompleted) {
                            cardBorder = '1px solid rgba(16,185,129,0.25)';
                        }

                        return (
                            <div key={init.id} id={init.id} style={{
                                background: cardBg, border: cardBorder, borderRadius: 'var(--radius-lg)',
                                overflow: 'hidden', transition: 'all 0.3s ease', boxShadow: glow,
                                display: 'flex', flexDirection: 'column', opacity: isCompleted ? 0.88 : 1,
                            }}>

                                {/* ---- CARD HEADER ---- */}
                                <div style={{ padding: 'var(--space-lg)', background: headerBg, borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                    <div style={{ flex: 1, paddingRight: 'var(--space-md)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '10px' }}>
                                            <span style={{ fontSize: '10px', fontWeight: 800, letterSpacing: '0.6px', padding: '3px 8px', borderRadius: 'var(--radius-full)', background: sConf.bg, color: sConf.color, border: `1px solid ${sConf.color}30` }}>
                                                {sConf.label}
                                            </span>
                                            <span style={{ fontSize: '11px', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.8px' }}>
                                                {init.criticality || 'MEDIUM'}
                                            </span>
                                        </div>
                                        <h3 style={{ fontSize: '1.05rem', fontWeight: 700, margin: '0 0 4px 0', lineHeight: 1.3, color: isBlocked ? '#fca5a5' : isCompleted ? '#6ee7b7' : '#fff' }}>
                                            {init.title}
                                        </h3>
                                        <LinkedProcessOrigin kind="initiative" recordId={init.id} />
                                                {init.source_mitigation_id && (() => {
                                                    const risk = programRisks.find(item => MitigationService.getByRisk(item.id)
                                                        .some(mitigation => mitigation.id === init.source_mitigation_id));
                                                    return risk && <Link className="text-sm" to={'/risks?' + new URLSearchParams({
                                                        program: risk.program_id, record: risk.id,
                                                    })}>{es ? 'Riesgo de origen' : 'Source risk'} · {risk.title}</Link>;
                                                })()}
                                        {assignedTeam && (
                                            <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                                <span style={{ opacity: 0.6 }}>👥</span> {assignedTeam.name}
                                            </div>
                                        )}
                                    </div>
                                    {/* Criticality badge */}
                                    <div style={{ width: '52px', height: '52px', borderRadius: '8px', background: `${critColor}20`, border: `2px solid ${critColor}50`, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', boxShadow: `inset 0 3px 6px rgba(0,0,0,0.3), 0 0 12px ${critColor}20`, flexShrink: 0, color: critColor }}>
                                        <span style={{ fontSize: '9px', fontWeight: 700, opacity: 0.8, marginBottom: '2px', letterSpacing: '0.3px' }}>CRIT</span>
                                        <span style={{ fontSize: '18px', lineHeight: 1 }}>
                                            {({ highest: '🔴', high: '🟠', medium: '🔵', low: '⚪' } as Record<string, string>)[init.criticality || 'medium'] ?? '🔵'}
                                        </span>
                                    </div>
                                </div>

                                {/* ---- CARD BODY ---- */}
                                <div style={{ padding: 'var(--space-lg)', flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>

                                    {/* Description — always visible */}
                                    {init.description && (
                                        <div style={{ fontSize: '13px', lineHeight: '1.6', color: 'var(--color-text-secondary)', padding: '10px 12px', background: 'rgba(0,0,0,0.2)', borderRadius: '6px', borderLeft: `2px solid ${critColor}40` }}>
                                            {init.description}
                                        </div>
                                    )}

                                    {/* Timeline */}
                                    <div>
                                        <h4 style={{ fontSize: '10px', textTransform: 'uppercase', color: 'var(--color-text-muted)', letterSpacing: '1px', marginBottom: '8px' }}>Timeline & Delivery</h4>
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px', background: 'rgba(0,0,0,0.2)', borderRadius: '4px' }}>
                                                <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>Start</span>
                                                <span style={{ fontSize: '11px', fontWeight: 700, fontFamily: 'monospace', color: '#cbd5e1' }}>{new Date(init.start_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 8px', background: 'rgba(0,0,0,0.2)', borderRadius: '4px' }}>
                                                <span style={{ fontSize: '11px', color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>Deadline</span>
                                                <span style={{ fontSize: '11px', fontWeight: 700, fontFamily: 'monospace', color: remaining < 0 ? '#f87171' : remaining < 14 ? '#fbbf24' : '#6ee7b7' }}>
                                                    {new Date(init.end_date).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                                                    {!isCompleted && <span style={{ marginLeft: '6px', fontSize: '10px', opacity: 0.8 }}>({remaining < 0 ? `${Math.abs(remaining)}d overdue` : `${remaining}d left`})</span>}
                                                </span>
                                            </div>
                                        </div>
                                        {!isCompleted && (
                                            <div style={{ marginTop: '10px' }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                                                    <span style={{ fontSize: '10px', color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.5px' }}>Time elapsed</span>
                                                    <span style={{ fontSize: '10px', fontWeight: 700, color: progress >= 100 ? '#f87171' : '#cbd5e1' }}>{progress}%</span>
                                                </div>
                                                <div style={{ height: '5px', background: 'rgba(255,255,255,0.08)', borderRadius: '3px', overflow: 'hidden' }}>
                                                    <div style={{ height: '100%', width: `${Math.min(progress, 100)}%`, background: progress >= 100 ? '#ef4444' : progress > 75 ? '#f97316' : critColor, borderRadius: '3px', boxShadow: `0 0 6px ${critColor}60`, transition: 'width 0.8s cubic-bezier(0.2,1,0.4,1)' }} />
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {/* Expand / Collapse */}
                                    <button
                                        onClick={() => setExpandedId(isExpanded ? null : init.id)}
                                        className={`btn ${isBlocked ? 'btn--danger' : init.status === 'in_progress' ? 'btn--primary' : 'btn--secondary'} btn--sm`}
                                        style={{ width: '100%' }}
                                    >
                                        {isExpanded ? '▲ Collapse' : `▼ Discussion (${InitiativeCommentService.getByInitiative(init.id).length})`}
                                    </button>
                                </div>

                                {/* ---- EXPANDED PANEL ---- */}
                                {isExpanded && (
                                    <div style={{ padding: 'var(--space-lg)', background: 'rgba(0,0,0,0.25)', borderTop: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', gap: 'var(--space-lg)' }}>

                                        {/* Status override + v3.0 Delivery Validation URL Enforcement */}
                                        <div style={{ background: 'rgba(255,255,255,0.03)', padding: '12px', borderRadius: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            <label style={{ fontSize: '12px', color: 'var(--color-text-secondary)', display: 'block', textTransform: 'uppercase', letterSpacing: '0.5px', fontWeight: 600 }}>Override Status (Delivery URL required to Complete)</label>
                                            <input
                                                type="url"
                                                className="form-input"
                                                style={{ fontSize: '12px', padding: '6px 10px' }}
                                                placeholder="Validation evidence URL (https://... PR, UAT sign-off, or n8n run)"
                                                value={validationUrls[init.id] ?? init.validation_url ?? ''}
                                                onChange={e => setValidationUrls(prev => ({ ...prev, [init.id]: e.target.value }))}
                                            />
                                            <select
                                                className="form-select"
                                                style={{ fontSize: '13px', padding: '8px 12px', background: 'rgba(0,0,0,0.3)', border: '1px solid var(--color-border)' }}
                                                value={init.status}
                                                onChange={e => {
                                                    const nextStatus = e.target.value;
                                                    const evidenceUrl = (validationUrls[init.id] ?? init.validation_url ?? '').trim();
                                                    if (nextStatus === 'completed' && !/^https?:\/\/\S+/i.test(evidenceUrl)) {
                                                        toast.warning('Provide a valid Delivery Validation URL (https://...) before marking Completed.');
                                                        return;
                                                    }
                                                    try {
                                                        InitiativeService.update(
                                                            init.id,
                                                            {
                                                                status: nextStatus,
                                                                validation_url: nextStatus === 'completed' ? evidenceUrl : undefined,
                                                            },
                                                            actor
                                                        );
                                                        if (nextStatus === 'completed' && evidenceUrl) {
                                                            InitiativeCommentService.create(
                                                                { initiative_id: init.id, content: `✅ Delivery Validation Evidence: ${evidenceUrl}` },
                                                                actor
                                                            );
                                                        }
                                                        toast.success(`Initiative marked ${nextStatus.replace('_', ' ').toUpperCase()}.`);
                                                        refresh();
                                                    } catch (err: any) {
                                                        toast.error(err?.message || 'SOP 02 transition blocked.');
                                                    }
                                                }}
                                            >
                                                {['planned', 'in_progress', 'completed', 'blocked'].map(s => (
                                                    <option key={s} value={s}>{s.replace('_', ' ').toUpperCase()}</option>
                                                ))}
                                            </select>
                                        </div>

                                        {/* ---- DISCUSSION THREAD ---- */}
                                        <div>
                                            <h4 style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-text-primary)', marginBottom: 'var(--space-md)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                💬 Discussion <span style={{ fontSize: '11px', color: 'var(--color-text-muted)', fontWeight: 400 }}>({comments.length})</span>
                                            </h4>

                                            {/* Comments list */}
                                            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-md)', marginBottom: 'var(--space-lg)', maxHeight: '220px', overflowY: 'auto' }}>
                                                {comments.length === 0 && (
                                                    <div style={{ padding: '20px', textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: '8px', border: '1px dashed var(--color-border)', color: 'var(--color-text-muted)', fontSize: '13px' }}>
                                                        No comments yet. Start the discussion!
                                                    </div>
                                                )}
                                                {comments.map(c => (
                                                    <div key={c.id} style={{ display: 'flex', gap: 'var(--space-md)' }}>
                                                        <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: 'linear-gradient(135deg, var(--color-bg-tertiary), var(--color-bg-secondary))', border: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: '12px', flexShrink: 0, color: 'var(--color-text-primary)' }}>
                                                            {c.author.slice(0, 2).toUpperCase()}
                                                        </div>
                                                        <div style={{ flex: 1, background: 'rgba(0,0,0,0.2)', border: '1px solid var(--color-border)', padding: '10px 12px', borderRadius: '0 10px 10px 10px' }}>
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', alignItems: 'center' }}>
                                                                <span style={{ fontSize: '13px', fontWeight: 700, color: 'var(--color-text-primary)' }}>{c.author}</span>
                                                                <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>{new Date(c.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                                                            </div>
                                                            <div style={{ fontSize: '13px', lineHeight: 1.5, color: 'var(--color-text-secondary)' }}>{c.content}</div>
                                                        </div>
                                                    </div>
                                                ))}
                                            </div>

                                            {/* Comment input */}
                                            <div style={{ display: 'flex', gap: 'var(--space-md)', alignItems: 'flex-start' }}>
                                                <div style={{ width: '32px', height: '32px', borderRadius: '50%', background: 'var(--color-primary)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 800, fontSize: '12px', flexShrink: 0 }}>
                                                    {actor.slice(0, 2).toUpperCase()}
                                                </div>
                                                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                                                    <textarea
                                                        className="form-input"
                                                        value={commentText}
                                                        onChange={e => setCommentTexts(prev => ({ ...prev, [init.id]: e.target.value }))}
                                                        placeholder="Add a comment..."
                                                        style={{ minHeight: '72px', padding: '10px', borderRadius: '8px', fontSize: '13px', resize: 'vertical' }}
                                                        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handlePostComment(init.id); } }}
                                                    />
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                        <span style={{ fontSize: '11px', color: 'var(--color-text-muted)' }}>Enter to post · Shift+Enter for newline</span>
                                                        <button className="btn btn--primary btn--sm" onClick={() => handlePostComment(init.id)} disabled={!commentText.trim()} style={{ padding: '6px 20px' }}>
                                                            Post
                                                        </button>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        {/* Edit & Delete */}
                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)', borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 'var(--space-md)' }}>
                                            <button className="btn btn--secondary btn--sm" onClick={() => { setEditingItem(init); setActiveModal('edit'); }}>
                                                ✏️ Edit
                                            </button>
                                            <button className="btn btn--danger btn--sm" onClick={() => handleDelete(init.id)}>
                                                🗑️ Delete
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Empty state */}
                    {initiatives.length === 0 && (
                        <div style={{ gridColumn: '1 / -1', padding: 'var(--space-3xl)', textAlign: 'center', background: 'rgba(255,255,255,0.02)', borderRadius: 'var(--radius-lg)', border: '1px dashed var(--color-border)' }}>
                            <div style={{ fontSize: '32px', marginBottom: '8px' }}>🎯</div>
                            <h3 style={{ fontSize: '18px', color: 'var(--color-text-primary)', marginBottom: '4px' }}>No Initiatives Found</h3>
                            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-lg)' }}>Create strategic initiatives to populate the delivery pipeline.</p>
                            <button className="btn btn--primary" onClick={() => setActiveModal('create')}>+ Create Initiative</button>
                        </div>
                    )}
                </div>
            ) : (
                <div style={{ padding: 'var(--space-3xl)', textAlign: 'center', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)' }}>
                    <p style={{ color: 'var(--color-text-secondary)' }}>Please map a Program to manage initiatives.</p>
                </div>
            )}

            {/* Modals */}
            {activeModal === 'create' && (
                <InitiativeForm teams={teams} onClose={() => setActiveModal(null)} onSubmit={handleCreate} />
            )}
            {activeModal === 'mitigation' && sourceMitigation && (
                <InitiativeForm teams={teams} draft={{
                    title: sourceMitigation.title, description: sourceMitigation.description, end_date: sourceMitigation.due_date,
                }} onClose={() => setActiveModal(null)} onSubmit={handleCreate} />
            )}
            {activeModal === 'edit' && editingItem && (
                <InitiativeForm teams={teams} initialData={editingItem} onClose={() => { setActiveModal(null); setEditingItem(null); }} onSubmit={handleEdit} />
            )}
        </div>
    );
}
