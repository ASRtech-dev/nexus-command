import { useFollowUpProgram } from '../components/useFollowUpProgram';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { RadarChart } from '../components/RadarChart';
import { useTranslation } from '../../../i18n/I18nContext';
import { TeamService } from '../../../api/roadmap/program-team-service';
import { InitiativeService } from '../../../api/roadmap/initiative-service';
import { DependencyService } from '../../../api/roadmap/dependency-service';
import { RiskService } from '../../../api/risks/risk-service';
import { classifyRisk } from '../../../domain/risks/entities';
import { ArchNodeService, ArchEdgeService } from '../../../api/architecture/architecture-service';
import { ADRService } from '../../../api/adr/adr-service';
import { ReleaseService, CriterionService, EvaluationService } from '../../../api/releases/release-service';
import { calculateGoNoGo } from '../../../domain/releases/entities';
import { CommEventService } from '../../../api/communication/communication-service';
import { GeneratedReportService } from '../../../api/reports/report-service';
import { detectConflicts } from '../../../domain/roadmap/conflict-detector';
import { calculateOpiTForProgram } from '../../../api/opiT/opiT-service';
import { automationApi } from '../../../api/http-client';
import type { Program } from '../../../domain/shared/types';

export function ProgramHealthPage() {
    const { program, programs } = useFollowUpProgram();

    return (
        <div className="dashboard">
            <div className="page__header">
                <div>
                    <h2 className="page__title">Program health</h2>
                    <p className="page__subtitle">{program?.name ?? 'Program diagnostics for this company'}</p>
                </div>
                <Link className="btn btn--secondary" to="/roadmap">Open Roadmaps</Link>
            </div>
            {program
                ? <ProgramDiagnostics selectedProgram={program} />
                : <div className="card empty-state">
                    {programs.length ? 'Choose a program in Roadmaps to view its health.' : 'No delivery program yet.'}
                </div>}
        </div>
    );
}

function ProgramDiagnostics({ selectedProgram }: { selectedProgram: Program }) {
    const navigate = useNavigate();
    const { t, language } = useTranslation();
    const programId = selectedProgram.id;
    const liveBreakersQuery = useQuery({
        queryKey: ['automation', 'breakers'],
        queryFn: () => automationApi.getCircuitBreakers(),
        retry: 0,
        refetchInterval: 30_000,
    });
    const teams = TeamService.getByProgram(programId);
    const initiatives = InitiativeService.getByProgram(programId);
    const risks = RiskService.getByProgram(programId);
    const nodes = ArchNodeService.getAll().filter(node => node.program_id === programId);
    const edges = ArchEdgeService.getTechnicalByProgram(programId);
    const adrs = ADRService.getByProgram(programId);
    const releases = ReleaseService.getByProgram(programId);
    const commEvents = CommEventService.getAll().filter(event => event.program_id === programId);
    const reports = GeneratedReportService.getAll().filter(report => report.program_id === programId);
    const releaseAssessments = new Map(releases.flatMap(release => {
        const criteria = CriterionService.getByRelease(release.id);
        const evaluations = EvaluationService.getByRelease(release.id);
        return criteria.some(criterion => evaluations.some(evaluation => evaluation.criterion_id === criterion.id))
            ? [[release.id, calculateGoNoGo(criteria, evaluations)] as const]
            : [];
    }));

    // ---- Computed metrics (scoped) ----
    const blockedCount = initiatives.filter(i => i.status === 'blocked').length;
    const completedCount = initiatives.filter(i => i.status === 'completed').length;
    const inProgressCount = initiatives.filter(i => i.status === 'in_progress').length;
    const plannedCount = initiatives.filter(i => i.status === 'planned').length;
    const totalInit = initiatives.length;
    const velocityPct = Math.round((completedCount / Math.max(1, totalInit)) * 100);

    const criticalRisks = risks.filter(
        r => classifyRisk(r.risk_score) === 'critical' && (r.status === 'identified' || r.status === 'mitigating')
    ).length;
    const activeRisks = risks.filter(r => r.status === 'identified' || r.status === 'mitigating').length;
    const openADRs = adrs.filter(a => a.status === 'draft' || a.status === 'proposed').length;

    // Conflicts (scoped)
    const scopedConflicts = detectConflicts(initiatives, DependencyService.getAll(), [selectedProgram]);
    const blockingConflicts = scopedConflicts.filter(c => c.severity === 'error').length;

    const noGoReleases = releases.filter(release => releaseAssessments.get(release.id)?.result === 'NO_GO');
    const hasProgramEvidence = initiatives.length > 0 || risks.length > 0 || nodes.length > 0
        || adrs.length > 0 || releaseAssessments.size > 0;

    // ---- Attention items (scoped) ----
    interface AttentionItem { icon: string; label: string; detail: string; route: string; severity: 'error' | 'warning'; }
    const attentionItems: AttentionItem[] = [];
    if (blockedCount > 0) attentionItems.push({ icon: '🚫', label: `${blockedCount} Blocked Initiative${blockedCount > 1 ? 's' : ''}`, detail: 'Require immediate unblocking', route: '/roadmap', severity: 'error' });
    if (criticalRisks > 0) attentionItems.push({ icon: '💀', label: `${criticalRisks} Critical Risk${criticalRisks > 1 ? 's' : ''}`, detail: 'Score ≥ 80 — needs mitigation', route: '/risks', severity: 'error' });
    if (blockingConflicts > 0) attentionItems.push({ icon: '⛔', label: `${blockingConflicts} Roadmap Conflict${blockingConflicts > 1 ? 's' : ''}`, detail: 'Blocking violations detected', route: '/roadmap', severity: 'error' });
    if (noGoReleases.length > 0) attentionItems.push({ icon: '🔴', label: `${noGoReleases.length} local NO-GO estimate${noGoReleases.length > 1 ? 's' : ''}`, detail: 'Check the server decision in Release Gates', route: '/releases?program=' + programId, severity: 'warning' });
    if (openADRs > 0) attentionItems.push({ icon: '📝', label: `${openADRs} ADR${openADRs > 1 ? 's' : ''} Pending Review`, detail: 'Awaiting acceptance or rejection', route: '/adr', severity: 'warning' });

    // ---- OPI-T Calculation (SOP-Compliant Engine + Live n8n Breakers) ----
    // Ref: SOP 00 (OPI-T), SOP 01 (Circuit Breakers)
    const opiTResult = calculateOpiTForProgram(
        programId,
        liveBreakersQuery.data ?? null
    );
    const opiScore = opiTResult.totalScore;
    const opiColor = opiTResult.statusColor;
    const opiLabel = opiTResult.statusLabel;
    const activeCircuitBreakers = opiTResult.circuitBreakers.filter(cb => cb.active);

    // ---- Radar Chart Data (Quadrant-Driven — Deep Ocean Spectrum) ----
    const assessedReleases = [...releaseAssessments.values()];
    const releaseAxis = assessedReleases.length ? {
        label: 'REL', fullLabel: 'Release Readiness',
        value: Math.round(100 * assessedReleases.filter(assessment => assessment.result === 'GO').length / assessedReleases.length),
        color: noGoReleases.length ? '#fbbf24' : '#8ccbe9',
    } : undefined;
    const radarData = [
        { label: 'F&V', fullLabel: 'Flow & Velocity', value: Math.round((opiTResult.quadrants.flowVelocity.score / 25) * 100), color: '#8ccbe9' },
        { label: 'R&A', fullLabel: 'Risk & Architecture', value: Math.round((opiTResult.quadrants.riskArchHealth.score / 25) * 100), color: criticalRisks > 0 ? '#f87171' : '#34d399' },
        { label: 'DEP', fullLabel: 'Dependency Resolution', value: Math.round((opiTResult.quadrants.dependencyBlocker.score / 25) * 100), color: '#91ccff' },
        { label: 'DCS', fullLabel: 'Data Confidence (DCS)', value: Math.round((opiTResult.quadrants.dataConfidence.score / 25) * 100), color: '#38bdf8' },
        { label: 'OPI-T', fullLabel: 'Program OPI-T', value: opiScore, color: opiColor },
        ...(releaseAxis ? [releaseAxis] : []),
    ];

    return (
        <>
            <p className="text-sm text-muted" style={{ marginBottom: 'var(--space-md)' }}>
                Program data is scoped to this company.
            </p>
            {/* --- FULL SUITE NOTIFICATION BAR: ADRs, Communications, Reports --- */}
            <div className="exec-secondary-grid" style={{ marginBottom: 'var(--space-lg)' }}>
                <div
                    className="card card--interactive"
                    onClick={() => navigate('/adr')}
                    style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderLeft: '3px solid var(--color-accent-primary)' }}
                >
                    <div>
                        <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-accent-primary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Decisions (ADR)</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--color-text-primary)', marginTop: '3px' }} className="tabular-nums">
                            {openADRs > 0 ? <span style={{ color: 'var(--color-warning)' }}>{openADRs} pending</span> : <span style={{ color: 'var(--color-success)' }}>All resolved</span>}
                            <span className="text-muted" style={{ fontSize: '11.5px', marginLeft: '6px' }}>· {adrs.length} total</span>
                        </div>
                    </div>
                    <span className="text-muted">→</span>
                </div>

                <div
                    className="card card--interactive"
                    onClick={() => navigate('/communication')}
                    style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderLeft: '3px solid var(--color-accent-secondary)' }}
                >
                    <div>
                        <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-accent-secondary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Communications</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--color-text-primary)', marginTop: '3px' }} className="tabular-nums">
                            {commEvents.filter(e => e.status === 'draft').length > 0 ? (
                                <span style={{ color: 'var(--color-warning)' }}>{commEvents.filter(e => e.status === 'draft').length} drafts</span>
                            ) : (
                                <span style={{ color: 'var(--color-success)' }}>{commEvents.filter(e => e.status === 'sent' || e.status === 'delivered').length} sent</span>
                            )}
                            <span className="text-muted" style={{ fontSize: '11.5px', marginLeft: '6px' }}>· {commEvents.length} total</span>
                        </div>
                    </div>
                    <span className="text-muted">→</span>
                </div>

                <div
                    className="card card--interactive"
                    onClick={() => navigate('/reports')}
                    style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', borderLeft: '3px solid var(--color-success)' }}
                >
                    <div>
                        <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-success)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Executive Reports</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 600, color: 'var(--color-text-primary)', marginTop: '3px' }} className="tabular-nums">
                            {reports.length} generated
                        </div>
                    </div>
                    <span className="text-muted">→</span>
                </div>
            </div>

            {/* --- EXECUTIVE OVERVIEW HERO: Compact 2x2 KPIs + OPI-T Score --- */}
            <div className="exec-hero-grid">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>
                    <div className="exec-kpi-grid">
                        <div
                            className="exec-kpi-card"
                            style={{ borderLeftColor: 'var(--color-accent-primary)' }}
                            onClick={() => navigate('/initiatives')}
                        >
                            <div className="exec-kpi-card__top">
                                <span className="exec-kpi-card__label">{t('dashboard.initiatives')}</span>
                                <span className="exec-kpi-card__value" style={{ color: 'var(--color-accent-primary)' }}>
                                    {inProgressCount + plannedCount} <span style={{ fontSize: '1rem', color: 'var(--color-text-muted)' }}>/ {totalInit}</span>
                                </span>
                            </div>
                            <div className="text-xs text-muted">Active engineering tasks in progress or planned.</div>
                            {initiatives.length > 0 && (
                                <div className="exec-kpi-card__chips">
                                    {initiatives.filter(i => i.status === 'in_progress' || i.status === 'planned').slice(0, 2).map(i => (
                                        <span key={i.id} className="exec-kpi-chip" title={i.title}>{i.title}</span>
                                    ))}
                                    {initiatives.filter(i => i.status === 'in_progress' || i.status === 'planned').length > 2 && (
                                        <span className="exec-kpi-chip">+{initiatives.filter(i => i.status === 'in_progress' || i.status === 'planned').length - 2} more</span>
                                    )}
                                </div>
                            )}
                        </div>

                        <div
                            className="exec-kpi-card"
                            style={{ borderLeftColor: activeRisks > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}
                            onClick={() => navigate('/risks')}
                        >
                            <div className="exec-kpi-card__top">
                                <span className="exec-kpi-card__label">{t('dashboard.active_risks')}</span>
                                <span className="exec-kpi-card__value" style={{ color: activeRisks > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
                                    {activeRisks}
                                </span>
                            </div>
                            <div className="text-xs text-muted">Tracked risks requiring mitigation strategies.</div>
                            {activeRisks > 0 && (
                                <div className="exec-kpi-card__chips">
                                    {risks.filter(r => r.status === 'identified' || r.status === 'mitigating').slice(0, 2).map(r => (
                                        <span key={r.id} className="exec-kpi-chip" title={r.title}>{r.title}</span>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div
                            className="exec-kpi-card"
                            style={{ borderLeftColor: blockedCount > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}
                            onClick={() => navigate('/initiatives')}
                        >
                            <div className="exec-kpi-card__top">
                                <span className="exec-kpi-card__label">{t('dashboard.blocked')}</span>
                                <span className="exec-kpi-card__value" style={{ color: blockedCount > 0 ? 'var(--color-danger)' : 'var(--color-success)' }}>
                                    {blockedCount}
                                </span>
                            </div>
                            <div className="text-xs text-muted">Initiatives waiting on external dependencies.</div>
                            {blockedCount > 0 && (
                                <div className="exec-kpi-card__chips">
                                    {initiatives.filter(i => i.status === 'blocked').slice(0, 2).map(i => (
                                        <span key={i.id} className="exec-kpi-chip" style={{ borderColor: 'rgba(248,113,113,0.4)', color: 'var(--color-danger)' }} title={i.title}>{i.title}</span>
                                    ))}
                                </div>
                            )}
                        </div>

                        <div
                            className="exec-kpi-card"
                            style={{ borderLeftColor: 'var(--color-accent-secondary)' }}
                            onClick={() => navigate('/roadmap')}
                        >
                            <div className="exec-kpi-card__top">
                                <span className="exec-kpi-card__label">{t('dashboard.teams')}</span>
                                <span className="exec-kpi-card__value" style={{ color: 'var(--color-accent-secondary)' }}>
                                    {teams.length}
                                </span>
                            </div>
                            <div className="text-xs text-muted">Teams assigned to this program.</div>
                            {teams.length > 0 && (
                                <div className="exec-kpi-card__chips">
                                    {teams.slice(0, 2).map(tm => (
                                        <span key={tm.id} className="exec-kpi-chip" title={tm.name}>{tm.name}</span>
                                    ))}
                                    {teams.length > 2 && <span className="exec-kpi-chip">+{teams.length - 2} more</span>}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Program Context Description */}
                        <div className="card" style={{ padding: 'var(--space-md) var(--space-lg)', background: 'var(--gradient-ocean-sheen)', borderColor: 'rgba(140, 203, 233, 0.28)' }}>
                            <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-accent-primary)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Program Context</div>
                            <p style={{ margin: '6px 0 0', fontSize: '13px', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>
                                {selectedProgram.description || 'No executive summary provided for this program.'}
                            </p>
                        </div>
                </div>

                {/* Right Side: Primary Health Score Module (Unified Authoritative Legend) */}
                {hasProgramEvidence ? <div>
                    <div className="card" style={{
                        height: '100%', display: 'flex', flexDirection: 'column', padding: 'var(--space-lg)',
                        background: `linear-gradient(145deg, var(--color-bg-secondary) 0%, ${opiColor}14 100%)`,
                        border: `1px solid ${opiColor}38`,
                        position: 'relative', overflow: 'hidden',
                    }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                            <div>
                                <h3 style={{ margin: 0, fontSize: '12px', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase', letterSpacing: '0.08em' }}>{t('dashboard.health_score')}</h3>
                                <div style={{ fontSize: '56px', fontWeight: 800, color: opiColor, lineHeight: 1.05, marginTop: '6px', fontVariantNumeric: 'tabular-nums' }}>
                                    {opiScore}
                                </div>
                            </div>
                            <div style={{ background: `${opiColor}20`, color: opiColor, padding: '5px 13px', borderRadius: 'var(--radius-full)', fontWeight: 700, fontSize: '12px', border: `1px solid ${opiColor}45`, whiteSpace: 'nowrap' }}>
                                {opiLabel}
                            </div>
                        </div>
                        {/* Unified Authoritative OPI-T Ranges */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', background: 'rgba(6, 14, 24, 0.52)', border: '1px solid var(--color-border-subtle)', padding: '10px 12px', borderRadius: 'var(--radius-md)', marginTop: 'var(--space-md)' }}>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                <span style={{ color: '#34d399', fontWeight: 700, fontSize: '11px', minWidth: '46px' }} className="tabular-nums">86–100</span>
                                <span className="text-muted" style={{ fontSize: '11px', lineHeight: 1.35 }}><strong style={{ color: 'var(--color-text-secondary)' }}>Success:</strong> OPI-T &gt; 85, perfect DCS, mandatory gates certified.</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                <span style={{ color: '#8ccbe9', fontWeight: 700, fontSize: '11px', minWidth: '46px' }} className="tabular-nums">75–85</span>
                                <span className="text-muted" style={{ fontSize: '11px', lineHeight: 1.35 }}><strong style={{ color: 'var(--color-text-secondary)' }}>Pending Launch:</strong> Healthy; awaiting production gate certification.</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                <span style={{ color: '#fbbf24', fontWeight: 700, fontSize: '11px', minWidth: '46px' }} className="tabular-nums">60–74</span>
                                <span className="text-muted" style={{ fontSize: '11px', lineHeight: 1.35 }}><strong style={{ color: 'var(--color-text-secondary)' }}>Needs Attention:</strong> Warning zone or unmitigated high risk.</span>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                                <span style={{ color: '#f87171', fontWeight: 700, fontSize: '11px', minWidth: '46px' }} className="tabular-nums">&lt;60</span>
                                <span className="text-muted" style={{ fontSize: '11px', lineHeight: 1.35 }}><strong style={{ color: 'var(--color-text-secondary)' }}>Critical:</strong> Below 60 or a system condition is limiting readiness.</span>
                            </div>
                        </div>
                        {activeCircuitBreakers.length > 0 && (
                            <div
                                role="alert"
                                style={{
                                    marginTop: 'var(--space-md)',
                                    padding: '10px 12px',
                                    borderRadius: 'var(--radius-md)',
                                    background: 'rgba(239, 68, 68, 0.14)',
                                    border: '1px solid rgba(239, 68, 68, 0.45)',
                                }}
                            >
                                A system condition is limiting readiness. Contact your administrator.
                            </div>
                        )}
                    </div>
                </div> : (
                    <div className="card" style={{ padding: 'var(--space-lg)' }}>
                        <h3 className="card__title">{t('dashboard.health_score')}</h3>
                        <p className="text-muted">Not assessed. Add program evidence to calculate its health score.</p>
                    </div>
                )}
            </div>

            {/* Attention Required Strip */}
            {attentionItems.length > 0 && (
                <div className="attention-strip" style={{ marginBottom: 'var(--space-lg)' }}>
                    {attentionItems.map((item, idx) => (
                        <div
                            key={idx}
                            className={`attention-strip__item attention-strip__item--${item.severity}`}
                            onClick={() => navigate(item.route)}
                            style={{ flex: 1, minWidth: 'min-content' }}
                        >
                            <span className="attention-strip__icon">{item.icon}</span>
                            <div className="attention-strip__text">
                                <span className="attention-strip__label">{item.label}</span>
                                <span className="attention-strip__detail">{item.detail}</span>
                            </div>
                            <span className="attention-strip__arrow">→</span>
                        </div>
                    ))}
                </div>
            )}

            {/* ---- PROGRAM PROFILE: Radar Chart + Metric Legend (full width) ---- */}
            {hasProgramEvidence && <div className="card card--glass" style={{ marginBottom: 'var(--space-lg)' }}>
                <div className="card__header" style={{ marginBottom: 0 }}>
                    <h3 className="card__title">{t('dashboard.program_profile')}</h3>
                    <span className="text-xs text-muted">
                        0–100 normalized axes
                    </span>
                </div>
                <div style={{ padding: 'var(--space-md) var(--space-lg)', display: 'flex', gap: 'var(--space-xl)', alignItems: 'center', flexWrap: 'wrap' }}>
                    {/* Radar Chart */}
                    <div style={{
                        flex: '0 0 auto',
                        display: 'flex', justifyContent: 'center', alignItems: 'center',
                        background: 'rgba(0, 80, 141, 0.08)',
                        borderRadius: 'var(--radius-xl)',
                        border: '1px solid var(--color-border-subtle)',
                    }}>
                        <RadarChart data={radarData} size={280} />
                    </div>

                    {/* Metric Legend — compact 2-column grid */}
                    <div style={{ flex: '1 1 360px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px', alignSelf: 'center' }}>
                        {[
                            { ...radarData[0], desc: 'Delivery flow vs. planned lead time (−2 pts/day overdue).' },
                            { ...radarData[1], desc: 'Architectural governance & ADR decision latency (>7d penalty).' },
                            { ...radarData[2], desc: 'Dependency & blocker resolution across squads.' },
                            { ...radarData[3], desc: 'Confidence in the data used to assess the program.' },
                            { ...radarData[4], desc: 'Composite OPI-T program health index (0–100).' },
                            ...(releaseAxis ? [{ ...releaseAxis, desc: 'Share of assessed releases with a Go verdict.' }] : []),
                        ].map(item => (
                            <div key={item.label} style={{
                                display: 'flex', alignItems: 'flex-start', gap: '10px',
                                padding: '9px 11px',
                                background: 'var(--color-bg-tertiary)',
                                border: '1px solid var(--color-border-subtle)',
                                borderLeft: `3px solid ${item.color}`,
                                borderRadius: 'var(--radius-md)',
                            }}>
                                <div className="tabular-nums" style={{
                                    minWidth: '32px', height: '30px',
                                    borderRadius: 'var(--radius-sm)',
                                    background: `${item.color}1e`,
                                    border: `1px solid ${item.color}44`,
                                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                                    fontSize: '11.5px', fontWeight: 800, color: item.color,
                                    flexShrink: 0,
                                }}>
                                    {item.value}
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '2px' }}>
                                        <span style={{ fontSize: '10.5px', fontWeight: 800, color: item.color }}>{item.label}</span>
                                        <span style={{ fontSize: '10px', fontWeight: 700, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>{item.fullLabel}</span>
                                    </div>
                                    <div className="text-xs text-muted" style={{ lineHeight: 1.4 }}>{item.desc}</div>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>}


            {/* ---- SECONDARY ROW: Release Pipeline · ADR Status · Architecture Health ---- */}
            <div className="exec-secondary-grid">

                {/* Release Pipeline */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column' }}>
                    <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', paddingBottom: 'var(--space-xs)', marginBottom: 'var(--space-xs)' }}>
                        <h3 className="card__title" style={{ fontSize: 'var(--font-size-md)' }}>{t('dashboard.release_pipeline')} · {language === 'es' ? 'Evaluación local' : 'Local evaluation'}</h3>
                        <span className="text-xs text-muted">{releases.length} tracked</span>
                    </div>
                    <div style={{ padding: 'var(--space-sm) var(--space-md)', flex: 1, overflowY: 'auto', maxHeight: '260px', display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                        {releases.length === 0 ? (
                            <div className="text-muted text-sm" style={{ textAlign: 'center', padding: 'var(--space-xl) 0' }}>No releases planned. Release readiness is not assessed.</div>
                        ) : releases.map(rel => {
                            const criteria = CriterionService.getByRelease(rel.id);
                            const evals = EvaluationService.getByRelease(rel.id);
                            const goNoGo = releaseAssessments.get(rel.id);
                            const evaldCount = evals.length;
                            const statusColors: Record<string, string> = { planning: '#6366f1', in_progress: '#f59e0b', ready: '#10b981', released: '#06b6d4', cancelled: '#64748b' };
                            const goColors: Record<string, string> = { GO: '#10b981', NO_GO: '#ef4444', CONDITIONAL: '#f59e0b' };
                            return (
                                <div key={rel.id} style={{ padding: 'var(--space-sm) var(--space-md)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-tertiary)', borderLeft: `3px solid ${statusColors[rel.status] || '#64748b'}` }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                        <span style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)' }}>{rel.name}</span>
                                        <span style={{ fontSize: '10px', padding: '2px 8px', borderRadius: '10px', background: (statusColors[rel.status] || '#64748b') + '25', color: statusColors[rel.status] || '#64748b', fontWeight: 600, textTransform: 'uppercase' }}>{rel.status.replace('_', ' ')}</span>
                                    </div>
                                    <div className="text-xs text-muted" style={{ marginBottom: '6px' }}>{rel.version} · Target: {rel.target_date}</div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                                        <div style={{ flex: 1, height: '6px', borderRadius: '3px', background: 'var(--color-bg-secondary)', overflow: 'hidden' }}>
                                            <div style={{ height: '100%', width: criteria.length > 0 ? `${Math.round((evaldCount / criteria.length) * 100)}%` : '0%', background: '#6366f1', borderRadius: '3px', transition: 'width 0.5s ease' }} />
                                        </div>
                                        <span className="text-xs text-muted">{evaldCount}/{criteria.length}</span>
                                        {goNoGo ? (
                                            <span style={{ fontSize: '10px', padding: '1px 6px', borderRadius: '8px', background: (goColors[goNoGo.result] || '#64748b') + '25', color: goColors[goNoGo.result] || '#64748b', fontWeight: 700 }}>{goNoGo.result.replace('_', ' ')}</span>
                                        ) : <span className="text-xs text-muted">Not assessed</span>}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>

                {/* ADR Status Board */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column', cursor: 'pointer' }} onClick={() => navigate('/adr')}>
                    <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', paddingBottom: 'var(--space-xs)', marginBottom: 'var(--space-xs)' }}>
                        <h3 className="card__title" style={{ fontSize: 'var(--font-size-md)' }}>📋 ADR Status Board</h3>
                        <span className="text-xs text-muted">{adrs.length} decisions total →</span>
                    </div>
                    <div style={{ padding: 'var(--space-md) var(--space-lg)', flex: 1 }}>
                        {adrs.length === 0 ? (
                            <div className="text-muted text-sm" style={{ textAlign: 'center', padding: 'var(--space-xl) 0' }}>No ADRs recorded yet.</div>
                        ) : (() => {
                            const adrStatuses = [
                                { label: 'Accepted', status: 'accepted', color: '#10b981' },
                                { label: 'Proposed', status: 'proposed', color: '#6366f1' },
                                { label: 'Draft', status: 'draft', color: '#94a3b8' },
                                { label: 'Deprecated', status: 'deprecated', color: '#f59e0b' },
                                { label: 'Superseded', status: 'superseded', color: '#8b5cf6' },
                                { label: 'Rejected', status: 'rejected', color: '#ef4444' },
                            ];
                            const maxCount = Math.max(...adrStatuses.map(s => adrs.filter(a => a.status === s.status).length), 1);
                            return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                                    {adrStatuses.map(s => {
                                        const count = adrs.filter(a => a.status === s.status).length;
                                        if (count === 0) return null;
                                        return (
                                            <div key={s.status} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                                                <span style={{ width: '72px', fontSize: 'var(--font-size-xs)', color: s.color, fontWeight: 600, flexShrink: 0 }}>{s.label}</span>
                                                <div style={{ flex: 1, height: '18px', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-tertiary)', overflow: 'hidden', position: 'relative' }}>
                                                    <div style={{ height: '100%', width: `${Math.round((count / maxCount) * 100)}%`, background: s.color, borderRadius: 'var(--radius-sm)', opacity: 0.8, transition: 'width 0.5s ease', minWidth: count > 0 ? '20px' : '0' }} />
                                                    <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '11px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>{count}</span>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <div style={{ marginTop: 'var(--space-sm)', padding: 'var(--space-sm) var(--space-md)', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between' }}>
                                        <span className="text-xs text-muted">Pending Review</span>
                                        <span style={{ fontWeight: 700, color: openADRs > 0 ? '#f59e0b' : '#10b981' }}>{openADRs} ADR{openADRs !== 1 ? 's' : ''}</span>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>

                {/* Architecture Health */}
                <div className="card" style={{ display: 'flex', flexDirection: 'column', cursor: 'pointer' }} onClick={() => navigate('/architecture')}>
                    <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', paddingBottom: 'var(--space-xs)', marginBottom: 'var(--space-xs)' }}>
                        <h3 className="card__title" style={{ fontSize: 'var(--font-size-md)' }}>🏗️ Architecture Health</h3>
                        <span className="text-xs text-muted">{nodes.length} nodes · {edges.length} edges →</span>
                    </div>
                    <div style={{ padding: 'var(--space-md) var(--space-lg)', flex: 1 }}>
                        {nodes.length === 0 ? (
                            <div className="text-muted text-sm" style={{ textAlign: 'center', padding: 'var(--space-xl) 0' }}>No architecture nodes mapped yet.</div>
                        ) : (() => {
                            // Group by node type
                            const typeGroups: Record<string, number> = {};
                            nodes.forEach(n => { typeGroups[n.type] = (typeGroups[n.type] || 0) + 1; });

                            // High blast-radius: nodes with many incoming edges
                            const incomingCount: Record<string, number> = {};
                            edges.forEach(e => { incomingCount[e.target_node_id] = (incomingCount[e.target_node_id] || 0) + 1; });
                            const highBlast = nodes.filter(n => (incomingCount[n.id] || 0) >= 3);

                            const typeColors: Record<string, string> = {
                                service: '#6366f1', database: '#06b6d4', library: '#f59e0b',
                                queue: '#ec4899', external: '#94a3b8', frontend: '#10b981',
                            };

                            return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                                    {/* Node type breakdown */}
                                    {Object.entries(typeGroups).map(([type, count]) => (
                                        <div key={type} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                                            <span style={{ width: '72px', fontSize: 'var(--font-size-xs)', color: typeColors[type] || '#94a3b8', fontWeight: 600, flexShrink: 0, textTransform: 'capitalize' }}>{type}</span>
                                            <div style={{ flex: 1, height: '18px', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-tertiary)', overflow: 'hidden', position: 'relative' }}>
                                                <div style={{ height: '100%', width: `${Math.round((count / nodes.length) * 100)}%`, background: typeColors[type] || '#94a3b8', borderRadius: 'var(--radius-sm)', opacity: 0.8, transition: 'width 0.5s ease', minWidth: '20px' }} />
                                                <span style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', fontSize: '11px', fontWeight: 700, color: 'var(--color-text-secondary)' }}>{count}</span>
                                            </div>
                                        </div>
                                    ))}
                                    {/* High blast-radius alert */}
                                    <div style={{ marginTop: 'var(--space-sm)', padding: 'var(--space-sm) var(--space-md)', background: highBlast.length > 0 ? 'rgba(239,68,68,0.08)' : 'var(--color-bg-tertiary)', border: highBlast.length > 0 ? '1px solid rgba(239,68,68,0.25)' : 'none', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                        <span className="text-xs text-muted">High Blast-Radius Nodes</span>
                                        <span style={{ fontWeight: 700, color: highBlast.length > 0 ? '#ef4444' : '#10b981', fontSize: 'var(--font-size-sm)' }}>
                                            {highBlast.length > 0 ? `⚠️ ${highBlast.length}` : '✅ None'}
                                        </span>
                                    </div>
                                    {/* Total edges */}
                                    <div style={{ padding: 'var(--space-xs) var(--space-md)', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between' }}>
                                        <span className="text-xs text-muted">Service Dependencies</span>
                                        <span style={{ fontWeight: 700, color: 'var(--color-text-primary)', fontSize: 'var(--font-size-sm)' }}>{edges.length} edges</span>
                                    </div>
                                </div>
                            );
                        })()}
                    </div>
                </div>
            </div>


            {/* ---- Risk Severity & Team Workload ---- */}
            <div className="exec-split-grid">
                {/* Risk Severity Distribution */}
                <div className="card">
                    <div className="card__header">
                        <h3 className="card__title">{t('dashboard.risk_severity')}</h3>
                    </div>
                    <div style={{ padding: 'var(--space-lg)' }}>
                        {risks.length === 0 ? (
                            <div className="text-muted text-sm" style={{ textAlign: 'center', padding: 'var(--space-xl) 0' }}>No risks registered yet.</div>
                        ) : (() => {
                            const counts = [
                                { label: 'Critical', count: risks.filter(r => classifyRisk(r.risk_score) === 'critical').length, color: '#ef4444' },
                                { label: 'High', count: risks.filter(r => classifyRisk(r.risk_score) === 'high').length, color: '#f97316' },
                                { label: 'Medium', count: risks.filter(r => classifyRisk(r.risk_score) === 'medium').length, color: '#f59e0b' },
                                { label: 'Low', count: risks.filter(r => classifyRisk(r.risk_score) === 'low').length, color: '#10b981' },
                            ];
                            const max = Math.max(...counts.map(c => c.count), 1);
                            return (
                                <>
                                    {counts.map(item => (
                                        <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', marginBottom: 'var(--space-md)' }}>
                                            <span style={{ width: '60px', fontSize: 'var(--font-size-xs)', color: item.color, fontWeight: 600 }}>{item.label}</span>
                                            <div style={{ flex: 1, height: '18px', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-tertiary)', overflow: 'hidden', position: 'relative' }}>
                                                <div style={{
                                                    height: '100%', width: `${Math.round((item.count / max) * 100)}%`,
                                                    background: item.color, borderRadius: 'var(--radius-sm)',
                                                    transition: 'width 0.5s ease', minWidth: item.count > 0 ? '20px' : '0',
                                                    opacity: 0.85,
                                                }} />
                                                <span style={{
                                                    position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
                                                    fontSize: '11px', fontWeight: 700, color: 'var(--color-text-secondary)',
                                                }}>{item.count}</span>
                                            </div>
                                        </div>
                                    ))}
                                    <div style={{ marginTop: 'var(--space-sm)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-sm) var(--space-md)', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                                        <span className="text-xs text-muted">Total Active</span>
                                        <span style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>{risks.filter(r => r.status !== 'resolved').length} risks</span>
                                    </div>
                                </>
                            );
                        })()}
                    </div>
                </div>

                {/* Team Workload Distribution */}
                {teams.length > 0 ? (
                    <div className="card">
                        <div className="card__header">
                            <h3 className="card__title">{t('dashboard.team_workload')}</h3>
                            <span className="text-xs text-muted">{teams.length} team{teams.length > 1 ? 's' : ''} · initiative assignments</span>
                        </div>
                        <div style={{ padding: 'var(--space-lg)', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 'var(--space-md)' }}>
                            {teams.map(team => {
                                const teamInits = initiatives.filter(i => i.team_id === team.id);
                                const teamCompleted = teamInits.filter(i => i.status === 'completed').length;
                                const teamBlocked = teamInits.filter(i => i.status === 'blocked').length;
                                const teamInProgress = teamInits.filter(i => i.status === 'in_progress').length;
                                const teamPlanned = teamInits.filter(i => i.status === 'planned').length;
                                const accentColor = teamBlocked > 0 ? '#ef4444' : teamInProgress > 0 ? '#6366f1' : '#10b981';
                                return (
                                    <div key={team.id} style={{
                                        padding: 'var(--space-md)', borderRadius: 'var(--radius-md)',
                                        background: 'var(--color-bg-tertiary)',
                                        borderTop: `3px solid ${accentColor}`,
                                    }}>
                                        {/* Header row: name + total count */}
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 'var(--space-xs)' }}>
                                            <div style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)' }}>{team.name}</div>
                                            <div style={{ fontWeight: 700, fontSize: 'var(--font-size-lg)', color: 'var(--color-text-primary)', lineHeight: 1 }}>{teamInits.length}</div>
                                        </div>
                                        <div className="text-xs text-muted" style={{ marginBottom: 'var(--space-md)' }}>{team.technical_area.split(',')[0]}</div>

                                        {/* Labeled status rows */}
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-size-xs)' }}>
                                                <span style={{ color: '#10b981' }}>✅ Completed</span>
                                                <span style={{ fontWeight: 600, color: '#10b981' }}>{teamCompleted}</span>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-size-xs)' }}>
                                                <span style={{ color: '#6366f1' }}>🔄 In Progress</span>
                                                <span style={{ fontWeight: 600, color: '#6366f1' }}>{teamInProgress}</span>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-size-xs)' }}>
                                                <span style={{ color: 'var(--color-text-muted)' }}>🗓️ Planned</span>
                                                <span style={{ fontWeight: 600, color: 'var(--color-text-muted)' }}>{teamPlanned}</span>
                                            </div>
                                            {teamBlocked > 0 && (
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--font-size-xs)', marginTop: '2px', padding: '2px 6px', borderRadius: '4px', background: 'rgba(239,68,68,0.1)' }}>
                                                    <span style={{ color: '#ef4444' }}>🚫 Blocked</span>
                                                    <span style={{ fontWeight: 700, color: '#ef4444' }}>{teamBlocked}</span>
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : <div />}
            </div>

            {/* ---- Initiative Pipeline + Velocity ---- */}
            <div style={{ marginTop: 'var(--space-lg)' }}>
                <div className="card" style={{ cursor: 'pointer' }} onClick={() => navigate('/initiatives')}>
                    <div className="card__header">
                        <h3 className="card__title">{t('dashboard.pipeline')}</h3>
                        <span className="text-xs text-muted">{initiatives.length} total · Click to manage →</span>
                    </div>
                    <div style={{ padding: 'var(--space-lg)' }}>
                        {initiatives.length === 0 ? (
                            <div className="text-muted text-sm" style={{ textAlign: 'center', padding: 'var(--space-xl) 0' }}>No initiatives yet — create a program and add initiatives in the Roadmaps module.</div>
                        ) : (
                            <>
                                {([
                                    { label: 'Completed', count: completedCount, color: '#10b981', icon: '✅' },
                                    { label: 'In Progress', count: inProgressCount, color: '#6366f1', icon: '🔄' },
                                    { label: 'Planned', count: plannedCount, color: '#06b6d4', icon: '🗓️' },
                                    { label: 'Blocked', count: blockedCount, color: '#ef4444', icon: '🚫' },
                                ] as const).map(item => (
                                    <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)', marginBottom: 'var(--space-md)' }}>
                                        <span style={{ width: '24px', textAlign: 'center' }}>{item.icon}</span>
                                        <span style={{ width: '100px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>{item.label}</span>
                                        <div style={{ flex: 1, height: '20px', borderRadius: 'var(--radius-sm)', background: 'var(--color-bg-tertiary)', overflow: 'hidden', position: 'relative' }}>
                                            <div style={{
                                                height: '100%', width: `${Math.round((item.count / Math.max(1, totalInit)) * 100)}%`,
                                                background: item.color, borderRadius: 'var(--radius-sm)',
                                                transition: 'width 0.5s ease', minWidth: item.count > 0 ? '24px' : '0',
                                            }} />
                                            <span style={{
                                                position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)',
                                                fontSize: '11px', fontWeight: 700, color: 'var(--color-text-secondary)',
                                            }}>{item.count}</span>
                                        </div>
                                    </div>
                                ))}
                                <div style={{ marginTop: 'var(--space-md)', padding: 'var(--space-sm) var(--space-md)', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                    <span className="text-sm text-muted">Delivery Velocity</span>
                                    <span style={{ fontSize: 'var(--font-size-lg)', fontWeight: 700, color: velocityPct >= 50 ? '#10b981' : '#f59e0b' }}>{velocityPct}%</span>
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>

        </>
    );
}
