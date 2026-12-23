// ============================================================
// Module 02 — Health Metrics Page
// Ref: module-02-program-health-metrics.md, section 6
// ============================================================

import React, { useState, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import {
    ResponsiveContainer,
    AreaChart,
    Area,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
} from 'recharts';
import { useAuth } from '../../domain/auth/auth-context';
import { useFollowUpProgram } from '../shared/components/useFollowUpProgram';
import { ID } from '../../domain/shared/types';
import {
    MetricSourceService, MetricDefinitionService, MetricRecordService,
    HealthRuleService, HealthEvaluationService,
} from '../../api/metrics/metrics-service';
import {
    METRIC_CATEGORIES, METRIC_UNITS, AGGREGATION_METHODS,
    THRESHOLD_TYPES, SEVERITIES, HealthEvaluation, TrendResult,
} from '../../domain/metrics/entities';
import { useTranslation } from '../../i18n/I18nContext';
import { ProcessImpactPanel } from './ProcessImpactPanel';

export function MetricsPage() {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const { currentUser } = useAuth();
    const actor = currentUser.name;
    const [refreshKey, setRefreshKey] = useState(0);
    const { program, programs, params } = useFollowUpProgram();
    const [tab, setActiveTab] = useState<'impact' | 'dashboard' | 'definitions' | 'records' | 'rules'>();
    const activeTab = tab ?? (params.has('process') ? 'impact' : 'dashboard');
    const [showDefForm, setShowDefForm] = useState(false);
    const [showRuleForm, setShowRuleForm] = useState(false);
    const [showRecordForm, setShowRecordForm] = useState(false);
    const [selectedChartMetricId, setSelectedChartMetricId] = useState<string>('');

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);

    const definitions = MetricDefinitionService.getAll();
    const sources = MetricSourceService.getAll();
    const rules = HealthRuleService.getAll();

    // Evaluations (memoized; HealthEvaluationService.evaluateProgram is strictly read-only)
    const evaluations: HealthEvaluation[] = useMemo(
        () => (program ? HealthEvaluationService.evaluateProgram(program.id) : []),
        [program?.id, refreshKey]
    );

    const trends: TrendResult[] = useMemo(
        () => (program ? HealthEvaluationService.detectProgramTrends(program.id) : []),
        [program?.id, refreshKey]
    );

    const healthyCount = evaluations.filter(e => e.status === 'healthy').length;
    const warningCount = evaluations.filter(e => e.status === 'warning').length;
    const criticalCount = evaluations.filter(e => e.status === 'critical').length;

    // ---- Form Handlers ----
    const handleCreateDefinition = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
            MetricDefinitionService.create({
                name: fd.get('name') as string,
                category: fd.get('category') as string,
                unit: fd.get('unit') as string,
                aggregation_method: fd.get('aggregation_method') as string,
                description: fd.get('description') as string,
            }, actor);
            setShowDefForm(false);
            toast.success('Metric definition created.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleCreateRule = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
            const rawMax = fd.get('threshold_value_max');
            const parsedMax =
                rawMax !== null && String(rawMax).trim() !== '' ? Number(rawMax) : undefined;
            HealthRuleService.create({
                metric_definition_id: fd.get('metric_definition_id') as ID,
                threshold_type: fd.get('threshold_type') as string,
                threshold_value: Number(fd.get('threshold_value')),
                threshold_value_max: parsedMax,
                severity: fd.get('severity') as string,
                description: fd.get('description') as string,
            }, actor);
            setShowRuleForm(false);
            toast.success('Health rule saved.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleCreateRecord = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program) return;

        // Auto-create a manual source if none exists
        let sourceId: ID;
        const manualSources = sources.filter(s => s.type === 'manual');
        if (manualSources.length === 0) {
            const s = MetricSourceService.create({
                name: 'Manual Entry',
                type: 'manual',
                description: 'Manually entered metrics',
                connected_system: '',
            }, actor);
            sourceId = s.id;
        } else {
            sourceId = manualSources[0].id;
        }

        try {
            MetricRecordService.create({
                metric_definition_id: fd.get('metric_definition_id') as ID,
                program_id: program.id,
                team_id: null,
                value: Number(fd.get('value')),
                source_id: sourceId,
            }, actor);
            setShowRecordForm(false);
            toast.success('Metric record logged.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const activeChartMetric = useMemo(() => {
        if (definitions.length === 0) return null;
        return definitions.find(d => d.id === selectedChartMetricId) || definitions[0];
    }, [definitions, selectedChartMetricId]);

    const chartSeries = useMemo(() => {
        if (!program || !activeChartMetric) return [];
        const recs = MetricRecordService.getByProgram(program.id)
            .filter(r => r.metric_definition_id === activeChartMetric.id)
            .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime())
            .slice(-14)
            .map((r, i) => ({
                label: new Date(r.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) || `#${i + 1}`,
                value: r.value,
            }));
        return recs;
    }, [program?.id, activeChartMetric?.id, refreshKey]);

    const STATUS_COLORS: Record<string, string> = {
        healthy: 'var(--color-success)',
        warning: 'var(--color-warning)',
        critical: 'var(--color-danger)',
    };

    const TREND_ICONS: Record<string, string> = {
        improving: '📈',
        stable: '➡️',
        degrading: '📉',
    };

    // ---- Render ----
    return (
        <div className="metrics-page">
            <div className="page__header">
                <div>
                    <h2 className="page__title">{t('nav.improvement_metrics')}</h2>
                    <p className="page__subtitle">{t('metrics.subtitle')}</p>
                </div>
                <Link className="btn btn--secondary btn--sm" to={'/metrics/program-health' + (program ? '?' + new URLSearchParams({ program: program.id }) : '')}>{es ? 'Salud del programa' : 'Program health'}</Link>
            </div>


            {programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">💓</div>
                    <div className="empty-state__title">{t('metrics.empty_prog_title')}</div>
                    <div className="empty-state__text">{t('metrics.empty_prog_desc')}</div>
                </div>
            ) : (
                <>
                    {/* Program Selector & Tabs Toolbar */}
                    <div className="toolbar" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                        {/* Tabs as Pills */}
                        <div style={{ display: 'flex', background: 'var(--color-bg-tertiary)', padding: '4px', borderRadius: 'var(--radius-md)' }}>
                            {([['impact', es ? 'Impacto del proceso' : 'Process impact'], ['dashboard', t('metrics.tab_dash')], ['definitions', t('metrics.tab_def')], ['records', t('metrics.tab_rec')], ['rules', t('metrics.tab_rules')]] as const).map(([tab, label]) => (
                                <button
                                    key={tab}
                                    style={{
                                        border: 'none',
                                        background: activeTab === tab ? 'var(--color-bg-secondary)' : 'transparent',
                                        color: activeTab === tab ? 'var(--color-accent-primary)' : 'var(--color-text-muted)',
                                        padding: '6px 16px',
                                        borderRadius: '6px',
                                        fontSize: 'var(--font-size-sm)',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        transition: 'all 0.2s ease',
                                        boxShadow: activeTab === tab ? 'var(--shadow-sm)' : 'none',
                                    }}
                                    onClick={() => setActiveTab(tab)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {activeTab === 'impact' && program && <ProcessImpactPanel program={program} />}

                    {/* Dashboard Tab */}
                    {activeTab === 'dashboard' && (
                        <div className="dashboard-view">
                            <div className="stats-grid">
                                <div className="stat-card">
                                    <div className="stat-card__label">{t('metrics.stat_healthy')}</div>
                                    <div className="stat-card__value stat-card__value--success">{healthyCount}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-card__label">{t('metrics.stat_warning')}</div>
                                    <div className="stat-card__value stat-card__value--warning">{warningCount}</div>
                                </div>
                                <div className="stat-card" style={{ animation: criticalCount > 0 ? 'pulseGlow 2s infinite' : 'none' }}>
                                    <div className="stat-card__label">{t('metrics.stat_critical')}</div>
                                    <div className="stat-card__value stat-card__value--danger">{criticalCount}</div>
                                </div>
                                <div className="stat-card">
                                    <div className="stat-card__label">{t('metrics.stat_def')}</div>
                                    <div className="stat-card__value stat-card__value--primary">{definitions.length}</div>
                                </div>
                            </div>

                            {/* Executive Recharts Time-Series Trend */}
                            {definitions.length > 0 && (
                                <div className="card glass-panel" style={{ padding: 'var(--space-md)', marginBottom: 'var(--space-lg)' }}>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                                        <strong style={{ fontSize: '13px' }}>📈 Metric Telemetry Time-Series ({activeChartMetric?.unit || 'value'})</strong>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            <select
                                                className="form-select"
                                                style={{ width: 'auto', minWidth: '180px', padding: '4px 28px 4px 8px', fontSize: '12px' }}
                                                value={activeChartMetric?.id || ''}
                                                onChange={e => setSelectedChartMetricId(e.target.value)}
                                            >
                                                {definitions.map(d => (
                                                    <option key={d.id} value={d.id}>{d.name} ({d.unit})</option>
                                                ))}
                                            </select>
                                            <span className="text-xs text-muted">{chartSeries.length} pts</span>
                                        </div>
                                    </div>
                                    <div style={{ width: '100%', height: 210 }}>
                                        <ResponsiveContainer width="100%" height="100%">
                                            <AreaChart data={chartSeries} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(140,203,233,0.14)" />
                                                <XAxis dataKey="label" stroke="#7693b0" fontSize={11} />
                                                <YAxis stroke="#7693b0" fontSize={11} />
                                                <Tooltip contentStyle={{ background: '#0b1726', border: '1px solid #1b324b', borderRadius: 8, color: '#e9edf2' }} />
                                                <Area type="monotone" dataKey="value" stroke="#8ccbe9" fill="rgba(140, 203, 233, 0.22)" strokeWidth={2} />
                                            </AreaChart>
                                        </ResponsiveContainer>
                                    </div>
                                </div>
                            )}

                            {/* Health Evaluations */}
                            <div className="card glass-panel animate-fade-in" style={{ boxShadow: 'var(--shadow-md)' }}>
                                <div className="card__header" style={{ paddingBottom: 'var(--space-md)', borderBottom: '1px solid var(--color-border)' }}>
                                    <h3 className="card__title">{t('metrics.health_status_title')}</h3>
                                    {evaluations.length === 0 && <span className="text-muted text-sm">{t('metrics.no_eval')}</span>}
                                </div>

                                {evaluations.length > 0 ? (
                                    <div className="evaluations-list">
                                        {evaluations.map((ev, idx) => (
                                            <div key={idx} style={{
                                                padding: 'var(--space-md) var(--space-lg)',
                                                borderBottom: '1px solid var(--color-border)',
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 'var(--space-md)',
                                                background: idx % 2 === 0 ? 'rgba(255,255,255,0.01)' : 'transparent',
                                                transition: 'background 0.2s',
                                            }}
                                                onMouseEnter={(e) => e.currentTarget.style.background = 'var(--color-bg-hover)'}
                                                onMouseLeave={(e) => e.currentTarget.style.background = idx % 2 === 0 ? 'rgba(255,255,255,0.01)' : 'transparent'}
                                            >
                                                <div style={{
                                                    width: '12px', height: '12px', borderRadius: '50%',
                                                    background: STATUS_COLORS[ev.status],
                                                    boxShadow: `0 0 8px ${STATUS_COLORS[ev.status]}`,
                                                    flexShrink: 0,
                                                }} />
                                                <div style={{ flex: 1 }}>
                                                    <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>{ev.metric_name}</div>
                                                    <div className="text-xs text-muted" style={{ marginTop: '4px' }}>{ev.explanation}</div>
                                                </div>
                                                <div style={{
                                                    fontWeight: 700,
                                                    fontSize: 'var(--font-size-xl)',
                                                    color: STATUS_COLORS[ev.status],
                                                    minWidth: '60px',
                                                    textAlign: 'right'
                                                }}>
                                                    {ev.current_value}
                                                </div>
                                                <span className={`badge badge--${ev.status === 'healthy' ? 'success' : ev.status === 'warning' ? 'warning' : 'danger'}`}
                                                    style={{ minWidth: '84px', justifyContent: 'center' }}>
                                                    {ev.status.toUpperCase()}
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                ) : (
                                    <div className="empty-state" style={{ padding: 'var(--space-xl)' }}>
                                        <div className="empty-state__icon" style={{ fontSize: '2rem' }}>📊</div>
                                        <div className="empty-state__title">{t('metrics.empty_metrics_title')}</div>
                                        <div className="empty-state__text">{t('metrics.empty_metrics_desc')}</div>
                                    </div>
                                )}
                            </div>

                            {/* Trends */}
                            {trends.length > 0 && (
                                <div className="card glass-panel animate-fade-in mt-lg" style={{ marginTop: 'var(--space-xl)', boxShadow: 'var(--shadow-md)' }}>
                                    <div className="card__header">
                                        <h3 className="card__title">{t('metrics.trends_title')}</h3>
                                    </div>
                                    {trends.map((t, idx) => (
                                        <div key={idx} style={{
                                            padding: 'var(--space-md) var(--space-lg)',
                                            borderBottom: '1px solid var(--color-border)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            gap: 'var(--space-md)',
                                        }}>
                                            <span style={{ fontSize: '1.5rem', filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.2))' }}>{TREND_ICONS[t.trend]}</span>
                                            <div style={{ flex: 1 }}>
                                                <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>{t.metric_name}</div>
                                                <div className="text-xs text-muted">{t.explanation}</div>
                                            </div>
                                            <span className={`badge ${t.trend === 'improving' ? 'badge--success' : t.trend === 'degrading' ? 'badge--danger' : 'badge--warning'}`}>
                                                {t.trend.toUpperCase()}
                                            </span>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Definitions Tab */}
                    {activeTab === 'definitions' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header">
                                <div>
                                    <h3 className="card__title">{t('metrics.def_title')}</h3>
                                    <p className="text-sm text-muted">{t('metrics.def_subtitle')}</p>
                                </div>
                                <button className="btn btn--primary btn--sm" onClick={() => setShowDefForm(!showDefForm)}>
                                    {showDefForm ? t('metrics.btn_cancel') : t('metrics.btn_add_def')}
                                </button>
                            </div>

                            {showDefForm && (
                                <form onSubmit={handleCreateDefinition} style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)', animation: 'slideUp 0.3s ease' }}>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label">{t('metrics.def_name')}</label><input className="form-input" name="name" required placeholder={t('metrics.def_name_ph')} autoFocus /></div>
                                        <div className="form-group"><label className="form-label">{t('metrics.def_cat')}</label>
                                            <select className="form-select" name="category">{METRIC_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}</select>
                                        </div>
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label">{t('metrics.def_unit')}</label>
                                            <select className="form-select" name="unit">{METRIC_UNITS.map(u => <option key={u} value={u}>{u}</option>)}</select>
                                        </div>
                                        <div className="form-group"><label className="form-label">{t('metrics.def_agg')}</label>
                                            <select className="form-select" name="aggregation_method">{AGGREGATION_METHODS.map(a => <option key={a} value={a}>{a}</option>)}</select>
                                        </div>
                                    </div>
                                    <div className="form-group"><label className="form-label">{t('metrics.def_desc')}</label><textarea className="form-textarea" name="description" placeholder={t('metrics.def_desc_ph')} /></div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                        <button type="button" className="btn btn--secondary" onClick={() => setShowDefForm(false)}>{t('action.cancel')}</button>
                                        <button type="submit" className="btn btn--primary">{t('metrics.btn_create_def')}</button>
                                    </div>
                                </form>
                            )}

                            <div className="table-container">
                                <table>
                                    <thead><tr><th>{t('metrics.th_name')}</th><th>{t('metrics.th_cat')}</th><th>{t('metrics.th_unit')}</th><th>{t('metrics.th_agg')}</th></tr></thead>
                                    <tbody>
                                        {definitions.map(d => (
                                            <tr key={d.id} className="hover-row">
                                                <td style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>{d.name}</td>
                                                <td><span className="badge" style={{ background: 'var(--color-bg-elevated)', border: '1px solid var(--color-border)' }}>{d.category}</span></td>
                                                <td className="text-muted">{d.unit}</td>
                                                <td className="text-muted">{d.aggregation_method}</td>
                                            </tr>
                                        ))}
                                        {definitions.length === 0 && <tr><td colSpan={4} className="empty-state__text" style={{ textAlign: 'center', padding: 'var(--space-xl)' }}>{t('metrics.empty_def')}</td></tr>}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* Records Tab */}
                    {activeTab === 'records' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header">
                                <div>
                                    <h3 className="card__title">{t('metrics.rec_title')}</h3>
                                    <p className="text-sm text-muted">{t('metrics.rec_subtitle')}</p>
                                </div>
                                <button className="btn btn--primary btn--sm" onClick={() => setShowRecordForm(!showRecordForm)}>
                                    {showRecordForm ? t('metrics.btn_cancel') : t('metrics.btn_add_rec')}
                                </button>
                            </div>

                            {showRecordForm && (
                                <form onSubmit={handleCreateRecord} style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)', animation: 'slideUp 0.3s ease' }}>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label">{t('metrics.rec_metric')}</label>
                                            <select className="form-select" name="metric_definition_id" required autoFocus>
                                                <option value="">{t('metrics.rec_sel_metric')}</option>
                                                {definitions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                                            </select>
                                        </div>
                                        <div className="form-group"><label className="form-label">{t('metrics.rec_val')}</label>
                                            <input className="form-input" name="value" type="number" step="any" required placeholder="0.00" />
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                        <button type="button" className="btn btn--secondary" onClick={() => setShowRecordForm(false)}>{t('action.cancel')}</button>
                                        <button type="submit" className="btn btn--primary">{t('metrics.btn_save_rec')}</button>
                                    </div>
                                </form>
                            )}

                            <div className="table-container">
                                <table>
                                    <thead><tr><th>{t('metrics.th_metric')}</th><th>{t('metrics.th_val')}</th><th>{t('metrics.th_recorded')}</th></tr></thead>
                                    <tbody>
                                        {(program ? MetricRecordService.getByProgram(program.id) : []).map(r => {
                                            const def = definitions.find(d => d.id === r.metric_definition_id);
                                            return (
                                                <tr key={r.id} className="hover-row">
                                                    <td style={{ color: 'var(--color-text-primary)', fontWeight: 500 }}>{def?.name || t('metrics.lbl_unknown')}</td>
                                                    <td style={{ fontWeight: 700, fontFamily: 'monospace', fontSize: '1.1em' }}>{r.value}</td>
                                                    <td className="text-muted">{new Date(r.timestamp).toLocaleString()}</td>
                                                </tr>
                                            );
                                        })}
                                        {(!program || MetricRecordService.getByProgram(program.id).length === 0) &&
                                            <tr><td colSpan={3} className="empty-state__text" style={{ textAlign: 'center', padding: 'var(--space-xl)' }}>{t('metrics.empty_rec')}</td></tr>
                                        }
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}

                    {/* Rules Tab */}
                    {activeTab === 'rules' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header">
                                <div>
                                    <h3 className="card__title">{t('metrics.rules_title')}</h3>
                                    <p className="text-sm text-muted">{t('metrics.rules_subtitle')}</p>
                                </div>
                                <button className="btn btn--primary btn--sm" onClick={() => setShowRuleForm(!showRuleForm)}>
                                    {showRuleForm ? t('metrics.btn_cancel') : t('metrics.btn_add_rule')}
                                </button>
                            </div>

                            {showRuleForm && (
                                <form onSubmit={handleCreateRule} style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)', animation: 'slideUp 0.3s ease' }}>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label">{t('metrics.rule_metric')}</label>
                                            <select className="form-select" name="metric_definition_id" required autoFocus>
                                                <option value="">{t('metrics.rec_sel_metric')}</option>
                                                {definitions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
                                            </select>
                                        </div>
                                        <div className="form-group"><label className="form-label">{t('metrics.rule_type')}</label>
                                            <select className="form-select" name="threshold_type">{THRESHOLD_TYPES.map(t => <option key={t} value={t}>{t}</option>)}</select>
                                        </div>
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group"><label className="form-label">{t('metrics.rule_thresh')}</label><input className="form-input" name="threshold_value" type="number" step="any" required /></div>
                                        <div className="form-group"><label className="form-label">{t('metrics.rule_max')}</label><input className="form-input" name="threshold_value_max" type="number" step="any" /></div>
                                        <div className="form-group"><label className="form-label">{t('metrics.rule_sev')}</label>
                                            <select className="form-select" name="severity">{SEVERITIES.map(s => <option key={s} value={s}>{s}</option>)}</select>
                                        </div>
                                    </div>
                                    <div className="form-group"><label className="form-label">{t('metrics.rule_desc')}</label><input className="form-input" name="description" required placeholder={t('metrics.rule_desc_ph')} /></div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                        <button type="button" className="btn btn--secondary" onClick={() => setShowRuleForm(false)}>{t('action.cancel')}</button>
                                        <button type="submit" className="btn btn--primary">{t('metrics.btn_create_rule')}</button>
                                    </div>
                                </form>
                            )}

                            <div className="table-container">
                                <table>
                                    <thead><tr><th>{t('metrics.th_metric')}</th><th>{t('metrics.th_type')}</th><th>{t('metrics.th_thresh')}</th><th>{t('metrics.th_sev')}</th><th>{t('metrics.th_desc')}</th></tr></thead>
                                    <tbody>
                                        {rules.map(r => {
                                            const def = definitions.find(d => d.id === r.metric_definition_id);
                                            return (
                                                <tr key={r.id} className="hover-row">
                                                    <td style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>{def?.name || t('metrics.lbl_unknown')}</td>
                                                    <td><span className="badge" style={{ background: 'var(--color-bg-elevated)' }}>{r.threshold_type}</span></td>
                                                    <td style={{ fontWeight: 600, fontFamily: 'monospace' }}>{r.threshold_value}{r.threshold_value_max !== undefined ? ` – ${r.threshold_value_max}` : ''}</td>
                                                    <td><span className={`badge badge--${r.severity === 'critical' ? 'danger' : r.severity === 'warning' ? 'warning' : 'informs'}`}>{r.severity.toUpperCase()}</span></td>
                                                    <td className="text-muted">{r.description}</td>
                                                </tr>
                                            );
                                        })}
                                        {rules.length === 0 && <tr><td colSpan={5} className="empty-state__text" style={{ textAlign: 'center', padding: 'var(--space-xl)' }}>{t('metrics.empty_rules')}</td></tr>}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
