// ============================================================
// Module 08 — Executive Reporting Page
// ============================================================

import React, { useState, useCallback } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useProgram, ALL_PROGRAMS } from '../../domain/program/program-context';
import { ID } from '../../domain/shared/types';
import { ProgramService } from '../../api/roadmap/program-team-service';
import { InitiativeService } from '../../api/roadmap/initiative-service';
import { RiskService } from '../../api/risks/risk-service';
import { ReleaseService } from '../../api/releases/release-service';
import { HealthEvaluationService } from '../../api/metrics/metrics-service';
import { calculateOpiTForProgram } from '../../api/opiT/opiT-service';
import { ReportTemplateService, GeneratedReportService } from '../../api/reports/report-service';
import { REPORT_TYPES, REPORT_FORMATS, ReportSection } from '../../domain/reports/entities';
import { ReportDocument } from './ReportDocument';
import { SealedReportsPanel } from './SealedReportsPanel';
import { ReviewDispatchPanel } from './ReviewDispatchPanel';
import { ExecutiveBriefingPanel } from './ExecutiveBriefingPanel';
import { useUIStore } from '../../domain/ui/ui-store';
import { useTranslation } from '../../i18n/I18nContext';

type Tab = 'reports' | 'templates';

export function ReportsPage() {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const [params, setParams] = useSearchParams();
    const { currentUser, authMode } = useAuth();
    const actor = currentUser.name;
    const { reportsMode, setReportsMode } = useUIStore();
    const [_refreshKey, setRefreshKey] = useState(0);
    const [activeTab, setActiveTab] = useState<Tab>('reports');
    const [showTemplateForm, setShowTemplateForm] = useState(false);
    const [showGenerateForm, setShowGenerateForm] = useState(false);
    const { selectedProgramId, setSelectedProgramId } = useProgram();
    const [selectedReportId, setSelectedReportId] = useState<ID | null>(null);
    const [sections, setSections] = useState<ReportSection[]>([{ title: 'Summary', content_template: '{{summary}}', order: 1 }]);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);
    const programs = ProgramService.getAll();
    const program = (selectedProgramId && selectedProgramId !== ALL_PROGRAMS)
        ? programs.find(p => p.id === selectedProgramId) || programs[0]
        : programs[0];
    const templates = program ? ReportTemplateService.getByProgram(program.id) : [];
    const reports = program ? GeneratedReportService.getByProgram(program.id) : [];
    const activeReport = selectedReportId ? reports.find(r => r.id === selectedReportId) : null;

    // --- Actions ---

    const handleCreateTemplate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program) return;
        try {
            ReportTemplateService.create({
                name: fd.get('name') as string, type: fd.get('type') as string,
                sections, program_id: program.id,
            }, actor);
            setShowTemplateForm(false); setSections([{ title: 'Summary', content_template: '{{summary}}', order: 1 }]); toast.success('Report template created.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleGenerate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program) return;
        try {
            const progInits = InitiativeService.getByProgram(program.id);
            const doneInits = progInits.filter(i => i.status === 'completed').length;
            const progRisks = RiskService.getByProgram(program.id);
            const openRisks = progRisks.filter(r => r.status === 'identified' || r.status === 'mitigating').length;
            const progReleases = ReleaseService.getByProgram(program.id);
            const liveOpi = calculateOpiTForProgram(program.id);
            const metricEvals = HealthEvaluationService.evaluateProgram(program.id);
            const healthyMetrics = metricEvals.filter(m => m.status === 'healthy').length;
            const warningMetrics = metricEvals.filter(m => m.status === 'warning').length;
            const criticalMetrics = metricEvals.filter(m => m.status === 'critical').length;
            const metricsSummary =
                metricEvals.length > 0
                    ? `${metricEvals.length} CTQ metric(s) evaluated: ${healthyMetrics} healthy, ${warningMetrics} warning, ${criticalMetrics} critical.`
                    : 'No CTQ health metric records logged for this program yet.';

            const report = GeneratedReportService.generate({
                template_id: fd.get('template_id') as ID,
                variables: {
                    summary: `Program "${program.name}" — OPI-T ${liveOpi.totalScore}/100 (${liveOpi.statusLabel}) · ${doneInits}/${progInits.length} initiatives completed.`,
                    risks: `${openRisks} active PFMEA risk(s) tracked across ${progRisks.length} total registered items.`,
                    metrics: metricsSummary,
                    releases: `${progReleases.length} release gate(s) tracked under Go/No-Go governance.`,
                    opi: String(liveOpi.totalScore),
                    status: liveOpi.statusLabel,
                    program_name: program.name,
                    date: new Date().toLocaleDateString(),
                    author: actor,
                },
                format: fd.get('format') as string,
                program_id: program.id,
            }, actor);
            setSelectedReportId(report.id); setShowGenerateForm(false); toast.success('Local draft generated.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleDownloadLocalReport = () => {
        if (!activeReport) return;
        const ext = activeReport.format === 'html' ? 'html' : 'md';
        const mime = activeReport.format === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8';
        const slug = activeReport.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'report';
        const blob = new Blob([activeReport.content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `${slug}.${ext}`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        toast.success(`Downloaded ${slug}.${ext}`);
    };

    const addSection = () => {
        setSections(prev => [...prev, { title: '', content_template: '', order: prev.length + 1 }]);
    };

    return (
        <div className="reports-page">
            <div className="page__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 'var(--space-md)' }}>
                <div>
                    <h2 className="page__title">{t('rep.title')}</h2>
                    <p className="page__subtitle">{t('rep.subtitle')}</p>
                </div>
                <div className="segmented-control">
                    <button
                        className={`segmented-control__btn ${reportsMode === 'sealed' ? 'segmented-control__btn--active' : ''}`}
                        onClick={() => setReportsMode('sealed')}
                    >
                        {t('rep.mode_sealed')}
                    </button>
                    <button
                        className={`segmented-control__btn ${reportsMode === 'local' ? 'segmented-control__btn--active' : ''}`}
                        onClick={() => { setReportsMode('local'); if (params.has('record')) setParams({}); }}
                    >
                        {t('rep.mode_local')}
                    </button>
                </div>
            </div>

            {reportsMode === 'sealed' || params.has('record') ? (
                <>
                    <ExecutiveBriefingPanel context={{
                        report_id: params.get('record'),
                        process_id: params.get('process'),
                        graph_revision: Number(params.get('revision')) || null,
                        release_gate_id: params.get('gate'),
                    }} />
                    <SealedReportsPanel linkedReportId={params.get('record')} />
                    <ReviewDispatchPanel linkedReportId={params.get('record')} />
                    {currentUser.role === 'admin' && authMode === 'backend_jwt' && (
                        <Link className="btn btn--secondary btn--sm"
                            to="/studio?commercial=1" state={{ studioTab: 'methodologies' }}
                        >
                            {language === 'es' ? 'Propuestas para clientes externos' : 'External client proposals'}
                        </Link>
                    )}
                </>
            ) : programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">📑</div>
                    <div className="empty-state__title">{t('rep.empty_prog_title')}</div>
                    <div className="empty-state__text">{t('rep.empty_prog_desc')}</div>
                </div>
            ) : (
                <>
                    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 'var(--space-md)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)' }}>
                            <label style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                                {t('rep.program_lbl')}
                            </label>
                            <select
                                className="form-select"
                                style={{ width: 'auto', minWidth: '220px', padding: '8px 12px' }}
                                value={program?.id || ''}
                                onChange={e => { setSelectedProgramId(e.target.value as ID); setSelectedReportId(null); refresh(); }}
                            >
                                {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>

                        <div className="toolbar__spacer" />

                        <div className="segmented-control">
                            {([
                                { id: 'reports', label: t('rep.tab_reports'), icon: '📑' },
                                { id: 'templates', label: t('rep.tab_templates'), icon: '📋' },
                            ] as { id: Tab; label: string; icon: string }[]).map(tab => (
                                <button
                                    key={tab.id}
                                    className={`segmented-control__btn ${activeTab === tab.id ? 'segmented-control__btn--active' : ''}`}
                                    onClick={() => setActiveTab(tab.id)}
                                >
                                    <span style={{ marginRight: '6px' }}>{tab.icon}</span>
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* --- REPORTS TAB --- */}
                    {activeTab === 'reports' && (
                        <div className="exec-reports-layout">

                            {/* Left Pane: Filter & List */}
                            <div className="card glass-panel exec-reports-ledger">
                                <div className="card__header" style={{ padding: 'var(--space-md)' }}>
                                    <button
                                        className="btn btn--primary btn--full"
                                        onClick={() => setShowGenerateForm(true)}
                                        disabled={templates.length === 0}
                                        title={templates.length === 0 ? t('rep.btn_gen_disabled') : t('rep.btn_gen_enabled')}
                                    >
                                        {t('rep.btn_gen_report')}
                                    </button>
                                </div>

                                <div className="list-group">
                                    {reports.length === 0 ? (
                                        <div style={{ padding: 'var(--space-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                                            {t('rep.empty_reports')}
                                        </div>
                                    ) : reports.map(r => (
                                        <button
                                            type="button"
                                            key={r.id}
                                            className="exec-report-entry glass-panel-interactive"
                                            aria-current={selectedReportId === r.id ? 'true' : undefined}
                                            onClick={() => { setSelectedReportId(r.id); setShowGenerateForm(false); }}
                                        >
                                            <span className="exec-report-entry__title">{r.title}</span>
                                            <span className="exec-report-entry__meta">
                                                <time dateTime={r.generated_at}>{new Date(r.generated_at).toLocaleDateString(language)}</time>
                                                <span>{r.format.toUpperCase()}</span>
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Right Pane: Content or Form */}
                            <div style={{ position: 'relative' }}>
                                {showGenerateForm ? (
                                    <div className="card glass-panel animate-fade-in">
                                        <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                            <h3 className="card__title">{t('rep.gen_title')}</h3>
                                            <button className="btn btn--secondary btn--sm" onClick={() => setShowGenerateForm(false)}>✕</button>
                                        </div>
                                        <div style={{ padding: 'var(--space-2xl)', maxWidth: '600px', margin: '0 auto' }}>
                                            <form onSubmit={handleGenerate}>
                                                <div className="form-group">
                                                    <label className="form-label">{t('rep.gen_sel_tpl')}</label>
                                                    <select className="form-select" name="template_id" required autoFocus size={5} style={{ height: 'auto' }}>
                                                        {templates.map(tpl => <option key={tpl.id} value={tpl.id}>{tpl.name} ({tpl.type})</option>)}
                                                    </select>
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">{t('rep.gen_format')}</label>
                                                    <div style={{ display: 'flex', gap: 'var(--space-md)' }}>
                                                        {REPORT_FORMATS.map(f => (
                                                            <label key={f} style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                                                <input type="radio" name="format" value={f} defaultChecked={f === 'markdown'} />
                                                                {f}
                                                            </label>
                                                        ))}
                                                    </div>
                                                </div>

                                                <div style={{ marginTop: 'var(--space-xl)', padding: 'var(--space-md)', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                                                    <h4 style={{ fontSize: '12px', fontWeight: 600, marginBottom: '8px' }}>{t('rep.gen_avail_vars')}</h4>
                                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
                                                        {['summary', 'risks', 'metrics', 'releases', 'program_name', 'date', 'author'].map(v => (
                                                            <span key={v} className="badge badge--neutral" style={{ fontFamily: 'monospace' }}>{v}</span>
                                                        ))}
                                                    </div>
                                                </div>

                                                <div style={{ marginTop: 'var(--space-xl)', display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-md)' }}>
                                                    <button type="button" className="btn btn--secondary" onClick={() => setShowGenerateForm(false)}>{t('action.cancel')}</button>
                                                    <button type="submit" className="btn btn--primary">{t('rep.btn_gen')}</button>
                                                </div>
                                            </form>
                                        </div>
                                    </div>
                                ) : activeReport ? (
                                    <div className="exec-report-reader">
                                        <div className="exec-report-reader__actions">
                                            <button className="btn btn--secondary btn--sm" onClick={handleDownloadLocalReport}>{t('rep.btn_dl')}</button>
                                        </div>
                                        <ReportDocument
                                            title={activeReport.title}
                                            label={es ? 'Informe ejecutivo' : 'Executive report'}
                                            status={es ? 'Borrador local' : 'Local draft'}
                                            fields={[
                                                ...(program ? [{ label: es ? 'Programa' : 'Program', value: program.name }] : []),
                                                { label: es ? 'Generado el' : 'Generated on', value: new Date(activeReport.generated_at).toLocaleString(language) },
                                                { label: es ? 'Autor' : 'Author', value: activeReport.generated_by },
                                                { label: es ? 'Formato' : 'Format', value: activeReport.format.toUpperCase() },
                                            ]}
                                            content={activeReport.content}
                                            allowHtml={activeReport.format === 'html'}
                                        />
                                    </div>
                                ) : (
                                    <div className="empty-state" style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                                        <div style={{ textAlign: 'center' }}>
                                            <div style={{ fontSize: '3rem', opacity: 0.3, marginBottom: 'var(--space-md)' }}>👈</div>
                                            <div className="text-muted">{t('rep.select_report_msg')}</div>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* --- TEMPLATES TAB --- */}
                    {activeTab === 'templates' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 className="card__title">{t('rep.tpl_title')}</h3>
                                <button className="btn btn--primary btn--sm" onClick={() => { setShowTemplateForm(!showTemplateForm); setShowGenerateForm(false); }}>{t('rep.btn_new_tpl')}</button>
                            </div>

                            {showTemplateForm && (
                                <div style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)' }}>
                                    <form onSubmit={handleCreateTemplate}>
                                        <div className="form-row">
                                            <div className="form-group"><label className="form-label">{t('rep.tpl_name')}</label><input className="form-input" name="name" required placeholder={t('rep.tpl_name_ph')} autoFocus /></div>
                                            <div className="form-group"><label className="form-label">{t('rep.tpl_type')}</label><select className="form-select" name="type">{REPORT_TYPES.map(typeOpt => <option key={typeOpt} value={typeOpt}>{typeOpt}</option>)}</select></div>
                                        </div>

                                        <div style={{ margin: 'var(--space-lg) 0' }}>
                                            <h4 style={{ marginBottom: 'var(--space-md)', fontSize: '14px', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                <span>{t('rep.tpl_sections_title')}</span>
                                                <hr style={{ flex: 1, border: 0, borderTop: '1px solid var(--color-border)' }} />
                                            </h4>

                                            {sections.map((s, i) => (
                                                <div key={i} className="card glass-panel animate-fade-in" style={{ padding: 'var(--space-md)', marginBottom: 'var(--space-md)', borderLeft: '4px solid var(--color-accent-primary)' }}>
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                                                        <span style={{ fontWeight: 600, fontSize: '12px' }}>{t('rep.tpl_sec_num')} {i + 1}</span>
                                                        {sections.length > 1 && (
                                                            <button
                                                                type="button"
                                                                className="btn-icon"
                                                                onClick={() => setSections(sections.filter((_, idx) => idx !== i))}
                                                                title={t('rep.btn_remove_sec')}
                                                                style={{ color: 'var(--color-error)' }}
                                                            >✕</button>
                                                        )}
                                                    </div>
                                                    <div className="form-row">
                                                        <div className="form-group">
                                                            <label className="form-label">{t('rep.tpl_sec_title')}</label>
                                                            <input
                                                                className="form-input"
                                                                value={s.title}
                                                                onChange={e => { const ns = [...sections]; ns[i] = { ...s, title: e.target.value }; setSections(ns); }}
                                                                placeholder={t('rep.tpl_sec_title_ph')}
                                                            />
                                                        </div>
                                                        <div className="form-group" style={{ flex: 2 }}>
                                                            <label className="form-label">{t('rep.tpl_sec_content')}</label>
                                                            <input
                                                                className="form-input"
                                                                value={s.content_template}
                                                                onChange={e => { const ns = [...sections]; ns[i] = { ...s, content_template: e.target.value }; setSections(ns); }}
                                                                placeholder={t('rep.tpl_sec_content_ph')}
                                                            />
                                                        </div>
                                                    </div>
                                                </div>
                                            ))}
                                            <button type="button" className="btn btn--secondary btn--sm" onClick={addSection}>{t('rep.btn_add_sec')}</button>
                                        </div>

                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                            <button type="button" className="btn btn--secondary" onClick={() => setShowTemplateForm(false)}>{t('action.cancel')}</button>
                                            <button type="submit" className="btn btn--primary">{t('rep.btn_create_tpl')}</button>
                                        </div>
                                    </form>
                                </div>
                            )}

                            <div style={{ padding: 'var(--space-md)' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 'var(--space-md)' }}>
                                    {templates.map(tpl => (
                                        <div key={tpl.id} style={{
                                            border: '1px solid var(--color-border)',
                                            borderRadius: 'var(--radius-md)',
                                            padding: 'var(--space-lg)',
                                            background: 'var(--color-bg-primary)',
                                            display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)',
                                            boxShadow: 'var(--shadow-sm)'
                                        }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                                <h4 style={{ fontWeight: 600, color: 'var(--color-primary)', fontSize: '15px' }}>{tpl.name}</h4>
                                                <span className="badge badge--neutral" style={{ fontSize: '10px' }}>{tpl.type}</span>
                                            </div>

                                            <div style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
                                                {tpl.sections.length} {t('rep.lbl_sec_def')}
                                            </div>

                                            <div style={{ marginTop: 'var(--space-xs)', display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                                                {tpl.sections.slice(0, 3).map((s, i) => (
                                                    <span key={i} className="badge badge--neutral" style={{ fontSize: '9px' }}>{s.title}</span>
                                                ))}
                                                {tpl.sections.length > 3 && <span className="badge badge--neutral" style={{ fontSize: '9px' }}>+{tpl.sections.length - 3}</span>}
                                            </div>
                                        </div>
                                    ))}
                                    {templates.length === 0 && (
                                        <div style={{ gridColumn: '1 / -1', padding: 'var(--space-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                                            {t('rep.empty_tpl')}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
