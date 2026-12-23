// ============================================================
// Nexus Command — Dashboard Page (Executive Command Center)
// Active company, process library, and actionable governance alerts.
// ============================================================

import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, ArrowRight } from 'lucide-react';
import { EnterpriseWorkspaceExplorer, type CompanyRecord } from '../components/EnterpriseWorkspaceExplorer';
import { InfoPopover, ProcessStatesHelpPopover } from '../components/InfoPopover';
import { ProcessStageBadge } from '../components/ProcessStageBadge';
import {
    getProcessDepartment,
    getProcessOpiScore,
    getProcessStage,
    getProcessTrack,
    getProcessUsage,
    type ProcessUsage,
    type ProcessRecord,
} from '../../../domain/process/process-stage';
import { useTranslation } from '../../../i18n/I18nContext';
import { formatPlainDate } from '../../../domain/shared/types';
import { crmApi, ingestionApi, sealedReportsApi } from '../../../api/http-client';
import { useUIStore } from '../../../domain/ui/ui-store';
import { impactReadings } from '../../../api/metrics/process-impact';
import { DashboardGovernance } from './DashboardGovernance';
import './company-workspace.css';

// ------------------------------------------------------------
// Active company block (primary)
// ------------------------------------------------------------

const eyebrowStyle: React.CSSProperties = {
    fontSize: '11px',
    fontWeight: 700,
    color: 'var(--color-accent-primary)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
};

interface WorkspaceAction {
    label: string;
    detail: string;
    onClick: () => void;
}

function CompanySelect({ clients, value, onChange }: { clients: CompanyRecord[]; value: string; onChange: (id: string) => void }) {
    return (
        <select
            className="form-select"
            aria-label="Company context"
            value={value}
            onChange={e => onChange(e.target.value)}
            style={{ width: 'auto', minWidth: '220px', fontSize: '13px', paddingTop: '6px', paddingBottom: '6px' }}
        >
            <option value="" disabled>
                Select a company…
            </option>
            {clients.map(c => (
                <option key={c.id} value={c.id}>
                    {c.name}
                </option>
            ))}
        </select>
    );
}

function ActiveCompanyOverview({ client, clients }: { client: CompanyRecord; clients: CompanyRecord[] }) {
    const navigate = useNavigate();
    const { language } = useTranslation();
    const es = language === 'es';
    const { activeClientId, setActiveClientId, setActiveProcessId, setReportsMode } = useUIStore();
    const companyId = client.id;

    // Same keys and client_id API filters as the Explorer, Studio and Reports (shared cache).
    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', companyId],
        queryFn: () => crmApi.listProcesses(companyId),
        retry: 0,
    });
    const docsQuery = useQuery({
        queryKey: ['ingestion', 'documents', companyId],
        queryFn: () => ingestionApi.listDocuments(companyId),
        retry: 0,
    });
    const reportsQuery = useQuery({
        queryKey: ['reports', 'sealed', companyId],
        queryFn: () => sealedReportsApi.list(companyId),
        retry: 0,
    });

    // Render only rows that belong to this company, even while another key is loading.
    const processes = (processesQuery.data ?? []).filter(p => p.client_id === companyId);
    const latestImpact = impactReadings.list(companyId).find(reading =>
        processes.some(process => process.id === reading.origin.processId));
    const docs = (docsQuery.data ?? []).filter(d => d.client_id === companyId);
    const reports = (reportsQuery.data ?? []).filter(r => r.client_id === companyId);
    // A methodology run stores `opi_p` in last_analysis; process creation only stores the graph analysis.
    const workingProcesses = processes.filter(process => getProcessStage(process) !== 'catalog');
    const analysed = workingProcesses.filter(process => getProcessOpiScore(process.last_analysis) !== null);
    const usageCount = (usage: ProcessUsage) => processes.filter(process => getProcessUsage(process) === usage).length;
    const inUseCount = usageCount('in_use');
    const replacedCount = usageCount('replaced');
    const approvedNotLiveCount = usageCount('approved_not_live');
    const proposalCount = usageCount('proposal');
    const undocumentedCount = processes.length - workingProcesses.length;
    const toBeProcesses = processes.filter(process => getProcessTrack(process) === 'to_be');
    const toBeApprovedCount = toBeProcesses.filter(process => {
        const s = getProcessStage(process);
        return s === 'to_be_approved' || s === 'automation';
    }).length;
    const toBeInProgressCount = toBeProcesses.length - toBeApprovedCount;
    const sortedWork = [...workingProcesses].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    const recentProcesses = sortedWork.slice(0, 3);
    const toAnalyse = sortedWork.find(process => {
        const stage = getProcessStage(process);
        return stage === 'as_is' || stage === 'analyzing';
    });
    const latestReport = reports[0];
    const hasIndexedEvidence = docs.some(doc => doc.status === 'completed');

    const ensureCompany = () => {
        if (activeClientId !== companyId) setActiveClientId(companyId);
    };
    const openStudio = (process?: ProcessRecord) => {
        ensureCompany();
        setActiveProcessId(process?.id ?? null);
        const stage = process && getProcessStage(process);
        const studioTab = stage === 'to_be' || stage === 'to_be_approved' ? 'generator'
            : stage && stage !== 'discovery' && stage !== 'catalog' ? 'methodologies' : 'discovery';
        navigate('/studio', { state: { studioTab } });
    };
    const openReports = () => {
        ensureCompany();
        setReportsMode('sealed');
        navigate(latestReport ? '/reports?record=' + encodeURIComponent(latestReport.id) : '/reports');
    };

    const queries = [processesQuery, docsQuery, reportsQuery];
    const allLoaded = queries.every(query => query.isSuccess);
    const failedQueries = queries.filter(query => query.isError);
    const loadFailed = failedQueries.length > 0;
    let nextAction: WorkspaceAction | undefined;

    if (loadFailed) {
        nextAction = {
            label: 'Retry loading',
            detail: 'Some company data could not be loaded. The indicators may be incomplete.',
            onClick: () => failedQueries.forEach(query => { void query.refetch(); }),
        };
    } else if (allLoaded && sortedWork.length === 0) {
        nextAction = {
            label: hasIndexedEvidence ? 'Create the As-Is map' : 'Start Discovery',
            detail: hasIndexedEvidence
                ? 'Use the indexed evidence in Studio to map how the process works today.'
                : 'Add an interview or SOP in Studio to create your first process map.',
            onClick: () => openStudio(),
        };
    } else if (allLoaded) {
        const process = toAnalyse ?? sortedWork[0];
        nextAction = toAnalyse ? {
            label: `Analyze ${process.name}`,
            detail: 'Run the methodology analysis in Studio.',
            onClick: () => openStudio(process),
        } : getProcessStage(process) === 'discovery' ? {
            label: 'Continue Discovery',
            detail: 'Gather the evidence you need to create the process map.',
            onClick: () => openStudio(process),
        } : getProcessStage(process) === 'to_be' || getProcessStage(process) === 'to_be_approved' ? {
            label: `Review ${process.name}`,
            detail: getProcessStage(process) === 'to_be_approved'
                ? 'Approved To-Be design ready for SOP documentation and rollout in Studio.'
                : 'Open the proposed future-state map in Studio.',
            onClick: () => openStudio(process),
        } : {
            label: `Review ${process.name}`,
            detail: latestReport
                ? 'Open the latest process analysis in Studio.'
                : 'This workspace has no sealed reports. Review the analysis before sealing an ROI audit.',
            onClick: () => openStudio(process),
        };
    }

    const count = (q: { isSuccess: boolean; isError: boolean }, n: number) => (q.isSuccess ? n : q.isError ? '!' : '…');

    return (
        <>
            <div className="company-home__header">
                <div className="company-home__identity">
                    <span className="company-home__eyebrow">Company workspace</span>
                    <h3>{client.name}</h3>
                    <p className="company-home__metadata">{[client.industry, client.country].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="company-home__actions">
                    {clients.length > 1 && (
                        <CompanySelect clients={clients} value={companyId} onChange={id => setActiveClientId(id)} />
                    )}
                    <button type="button" className="btn btn--secondary btn--sm" onClick={openReports}>
                        {latestReport ? 'Latest sealed report' : 'Reports'}
                    </button>
                    <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() => {
                            ensureCompany();
                            navigate('/clients');
                        }}
                    >
                        Company profile
                    </button>
                </div>
            </div>

            <dl className="company-home__metrics tabular-nums" aria-label="Company indicators">
                <div className="company-home__metric company-home__metric--catalog">
                    <dt>Process catalog</dt>
                    <dd>{count(processesQuery, processes.length)}</dd>
                    <InfoPopover
                        label={es ? 'Ayuda sobre Catálogo de procesos' : 'Help for Process catalog'}
                        title={es ? 'Catálogo de procesos' : 'Process catalog'}
                        body={es
                            ? 'Total de procesos de la empresa, combinando procesos actuales (As-Is) y propuestas futuras (To-Be).'
                            : 'Total company processes, combining current baselines (As-Is) and proposed future designs (To-Be).'}
                    />
                </div>
                <div className="company-home__metric company-home__metric--analysed">
                    <dt>Analysed</dt>
                    <dd>{count(processesQuery, analysed.length)}</dd>
                    <InfoPopover
                        label={es ? 'Ayuda sobre Procesos evaluados (Analysed)' : 'Help for Analysed processes'}
                        title={es ? '¿Qué significa Evaluado (Analysed)?' : 'What does Analysed mean?'}
                        body={es
                            ? 'Procesos que ya han pasado la evaluación de las 17 metodologías en Studio y tienen su puntuación OPI-P y ROI calculados. Están listos para diseñar su versión To-Be.'
                            : 'Processes with a completed 17-methodology diagnostic and calculated OPI-P / ROI score in Studio. Ready to design a To-Be improvement.'}
                    />
                </div>
                <div className="company-home__metric company-home__metric--evidence">
                    <dt>Evidence files</dt>
                    <dd>{count(docsQuery, docs.length)}</dd>
                    <InfoPopover
                        label={es ? 'Ayuda sobre Evidencias' : 'Help for Evidence files'}
                        title={es ? 'Archivos de evidencia' : 'Evidence files'}
                        body={es
                            ? 'Entrevistas, PDFs, notas o procedimientos indexados en el conocimiento de esta empresa para construir mapas As-Is y citas del Copilot.'
                            : 'Interviews, PDFs, notes, or SOPs indexed for this company to build As-Is maps and ground Copilot citations.'}
                    />
                </div>
                <div className="company-home__metric company-home__metric--reports">
                    <dt>Sealed reports</dt>
                    <dd>{count(reportsQuery, reports.length)}</dd>
                    <InfoPopover
                        align="end"
                        label={es ? 'Ayuda sobre Informes sellados' : 'Help for Sealed reports'}
                        title={es ? 'Informes sellados (SOP 04)' : 'Sealed reports (SOP 04)'}
                        body={es
                            ? 'Informes ejecutivos inmutables con huella SHA-256 verificable y exportación a PDF listos para revisión o firma.'
                            : 'Immutable executive reports with verifiable SHA-256 integrity hashes and PDF export ready for review or sign-off.'}
                    />
                </div>
            </dl>

            {latestImpact && (
                <p className="text-sm">
                    <Link to={'/metrics?' + new URLSearchParams({
                        process: latestImpact.origin.processId, revision: String(latestImpact.origin.revision), record: latestImpact.id,
                    })}>
                        {es ? 'Último impacto medido' : 'Latest measured impact'} · {latestImpact.actual} min
                    </Link>
                    {' · '}{es ? 'Objetivo' : 'Target'} {latestImpact.target} min
                    {' · '}{es ? 'Desviación' : 'Variance'} {Number((latestImpact.actual - latestImpact.target).toFixed(2))} min
                </p>
            )}

            {processesQuery.isSuccess && processes.length > 0 && (
                <div className="company-home__track-strip" aria-label={es ? 'Resumen As-Is y To-Be' : 'As-Is and To-Be summary'}>
                    <span className="track-summary-pill track-summary-pill--in-use tabular-nums" title="Processes the team works with today">
                        <span className="track-summary-pill__dot" aria-hidden="true" />
                        <strong>{inUseCount}</strong> in use
                    </span>
                    {approvedNotLiveCount > 0 && (
                        <span className="track-summary-pill track-summary-pill--approved tabular-nums" title="Approved To-Be designs that have not gone live yet">
                            <span className="track-summary-pill__dot" aria-hidden="true" />
                            <strong>{approvedNotLiveCount}</strong> approved · not live
                        </span>
                    )}
                    {proposalCount > 0 && (
                        <span className="track-summary-pill track-summary-pill--draft tabular-nums" title="To-Be proposals still being designed">
                            <span className="track-summary-pill__dot" aria-hidden="true" />
                            <strong>{proposalCount}</strong> {proposalCount === 1 ? 'proposal' : 'proposals'}
                        </span>
                    )}
                    {replacedCount > 0 && (
                        <span className="track-summary-pill track-summary-pill--replaced tabular-nums" title="Former processes replaced by a process that went live (kept as history)">
                            <span className="track-summary-pill__dot" aria-hidden="true" />
                            <strong>{replacedCount}</strong> replaced
                        </span>
                    )}
                    {undocumentedCount > 0 && (
                        <span className="track-summary-pill track-summary-pill--undocumented tabular-nums">
                            <span className="track-summary-pill__dot" aria-hidden="true" />
                            <strong>{undocumentedCount}</strong> not documented
                        </span>
                    )}
                    <ProcessStatesHelpPopover align="start" />
                </div>
            )}

            <div className="company-home__work">
                <div className="company-home__next">
                    <div className="company-home__section-head">
                        <h4>Next action</h4>
                        <InfoPopover
                            label={es ? 'Ayuda sobre Siguiente acción' : 'Help for Next action'}
                            title={es ? 'Siguiente paso sugerido' : 'Suggested next step'}
                            body={es
                                ? 'Nexus detecta automáticamente el paso prioritario según tus evidencias, procesos As-Is pendientes de análisis y propuestas To-Be activas.'
                                : 'Nexus recommends the highest-priority step based on your indexed evidence, As-Is processes awaiting analysis, and active To-Be proposals.'}
                        />
                    </div>
                    {nextAction ? (
                        <>
                            <p className={`company-home__metadata${loadFailed ? ' company-home__error' : ''}`} role={loadFailed ? 'alert' : undefined}>
                                {loadFailed && <AlertCircle size={16} aria-hidden="true" />}
                                {nextAction.detail}
                            </p>
                            <button type="button" className="btn btn--primary" onClick={nextAction.onClick} disabled={failedQueries.some(query => query.isFetching)}>
                                <span>{nextAction.label}</span>
                                <ArrowRight size={16} aria-hidden="true" />
                            </button>
                        </>
                    ) : (
                        <p className="company-home__metadata" role="status">Checking company data…</p>
                    )}
                </div>

                <div>
                    <div className="company-home__section-head">
                        <h4>Resume work</h4>
                        <ProcessStatesHelpPopover align="end" />
                    </div>
                    {processesQuery.isLoading ? (
                        <div className="text-sm text-muted" role="status">Loading processes…</div>
                    ) : processesQuery.isError ? (
                        <div className="text-sm" role="alert" style={{ color: 'var(--color-danger)' }}>
                            Processes could not be loaded for {client.name}.
                        </div>
                    ) : recentProcesses.length === 0 ? (
                        <p className="company-home__empty">Processes appear here once they have a map or baseline data. Browse the catalog below.</p>
                    ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                            {recentProcesses.map(p => {
                                const stage = getProcessStage(p);
                                const track = getProcessTrack(p);
                                const accentTone = stage === 'to_be_approved' || stage === 'automation'
                                    ? 'approved'
                                    : track === 'to_be'
                                      ? 'to-be'
                                      : stage === 'analysed'
                                        ? 'analysed'
                                        : 'as-is';
                                return (
                                    <div key={p.id} className={`company-home__recent company-home__recent--${accentTone}`}>
                                        <div className="company-home__recent-info">
                                            <div className="company-home__recent-title" title={p.name}>
                                                {p.name}
                                            </div>
                                            <div className="company-home__metadata text-xs">
                                                {getProcessDepartment(p.department).label} · updated {formatPlainDate(p.updated_at)}
                                            </div>
                                        </div>
                                        <div className="company-home__recent-controls">
                                            <ProcessStageBadge process={p} />
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                aria-label={`Resume ${p.name} in Studio`}
                                                onClick={() => openStudio(p)}
                                            >
                                                Resume →
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </>
    );
}

function CompanyHome() {
    const navigate = useNavigate();
    const { activeClientId, setActiveClientId } = useUIStore();

    const clientsQuery = useQuery({
        queryKey: ['crm', 'clients'],
        queryFn: () => crmApi.listClients(),
        retry: 0,
    });

    const clients = clientsQuery.data ?? [];
    // Only decide once the real list is loaded: never from a pending or failed request.
    const onlyClient = clientsQuery.isSuccess && clients.length === 1 ? clients[0] : null;
    const activeClient = clientsQuery.isSuccess
        ? onlyClient ?? clients.find(c => c.id === activeClientId) ?? null
        : null;

    // Single company: open its space directly and publish it to the shared context
    // so Studio and Reports open with the same company.
    useEffect(() => {
        if (onlyClient && activeClientId !== onlyClient.id) setActiveClientId(onlyClient.id);
    }, [onlyClient, activeClientId, setActiveClientId]);

    let body: React.ReactNode;
    if (clientsQuery.isPending) {
        body = (
            <div role="status" className="text-sm text-muted" style={{ padding: 'var(--space-md) 0' }}>
                Loading companies…
            </div>
        );
    } else if (clientsQuery.isError) {
        body = (
            <div role="alert">
                <div style={{ ...eyebrowStyle, color: 'var(--color-danger)' }}>Companies unavailable</div>
                <p className="text-sm" style={{ margin: '6px 0 12px', color: 'var(--color-text-secondary)' }}>
                    The company list could not be loaded from the API. This is a connection or server error, not an empty portfolio.
                </p>
                <div style={{ display: 'flex', gap: '8px' }}>
                    <button type="button" className="btn btn--primary btn--sm" onClick={() => void clientsQuery.refetch()}>
                        Retry
                    </button>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => navigate('/clients')}>
                        Open Clients CRM
                    </button>
                </div>
            </div>
        );
    } else if (clients.length === 0) {
        body = (
            <div>
                <div style={eyebrowStyle}>Get started</div>
                <h3 style={{ margin: '4px 0 6px', fontSize: '22px', fontWeight: 800, color: 'var(--color-text-primary)' }}>
                    Add your first company
                </h3>
                <p className="text-sm text-muted" style={{ margin: '0 0 12px', maxWidth: '620px' }}>
                    Nexus Command works company by company. Create the company in Clients CRM to start Discovery, process maps and sealed reports.
                </p>
                <button type="button" className="btn btn--primary" onClick={() => navigate('/clients')}>
                    Add first company
                </button>
            </div>
        );
    } else if (!activeClient) {
        body = (
            <div>
                <div style={eyebrowStyle}>Choose a company</div>
                <p className="text-sm text-muted" style={{ margin: '6px 0 12px', maxWidth: '620px' }}>
                    There are {clients.length} companies. Select one to open its workspace; AI Process Studio and Reports will open with the same company.
                </p>
                <CompanySelect clients={clients} value="" onChange={id => setActiveClientId(id)} />
            </div>
        );
    } else {
        body = <ActiveCompanyOverview client={activeClient} clients={clients} />;
    }

    return (
        <>
            <section
                className="card company-home"
                aria-label="Active company workspace"
            >
                {body}
            </section>
            {activeClient && (
                <>
                    <EnterpriseWorkspaceExplorer key={activeClient.id} client={activeClient} />
                    <DashboardGovernance companyId={activeClient.id} />
                </>
            )}
        </>
    );
}

// ------------------------------------------------------------
// Dashboard
// ------------------------------------------------------------

export function DashboardPage() {
    const { t } = useTranslation();

    return (
        <div className="dashboard">
            <div className="page__header" style={{ marginBottom: 'var(--space-xl)' }}>
                <div>
                    <h2 className="page__title">{t('dashboard.title')}</h2>
                    <p className="page__subtitle">Evidence, processes and decisions for your company.</p>
                </div>
            </div>
            <CompanyHome />
        </div>
    );
}
