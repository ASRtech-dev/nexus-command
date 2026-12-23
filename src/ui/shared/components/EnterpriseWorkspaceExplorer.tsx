// ============================================================
// Nexus Command — Enterprise Workspace Explorer (Level 1)
// Read-only hierarchical folder view of ONE company: its Business
// Processes (by Department), Discovery Docs and SOP 04 Sealed
// Executive Reports. Every query uses the existing client_id API
// filter and rendering is re-filtered by client_id, so another
// company's items never show, not even while a new query loads.
// ============================================================

import React, { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
    Folder,
    FolderOpen,
    Workflow,
    BookOpen,
    CornerDownRight,
    FileAudio,
    FileText,
    ShieldCheck,
    Search,
    LayoutGrid,
    List,
    Layers,
    Plus,
} from 'lucide-react';
import { crmApi, ingestionApi, sealedReportsApi } from '../../../api/http-client';
import { orderProcessesHierarchically } from '../../../domain/process/process-lineage';
import { useUIStore } from '../../../domain/ui/ui-store';
import {
    getApprovedReplacement,
    getProcessUsage,
    getProcessFilterTrack,
    getProcessDepartment,
    getProcessOpiScore,
    getProcessStage,
    getProcessTrack,
    PROCESS_STAGES,
    type ProcessRecord,
    type ProcessTrack,
} from '../../../domain/process/process-stage';
import { useTranslation } from '../../../i18n/I18nContext';
import { InfoPopover, ProcessStatesHelpPopover } from './InfoPopover';
import { ProcessStageBadge } from './ProcessStageBadge';

export type CompanyRecord = Awaited<ReturnType<typeof crmApi.listClients>>[number];

type Selection =
    | { kind: 'client'; clientId: string }
    | { kind: 'dept'; clientId: string; deptKey: string; deptLabel: string }
    | { kind: 'kb'; clientId: string };

function extractUniqueLanes(graphNodes: unknown): string[] {
    if (!Array.isArray(graphNodes)) return [];
    const seen = new Set<string>();
    for (const n of graphNodes) {
        if (n && typeof n === 'object' && 'role_lane' in n) {
            const lane = String((n as { role_lane?: unknown }).role_lane || '').trim();
            if (lane) seen.add(lane);
        }
    }
    return Array.from(seen);
}

function formatShortDate(iso: string | null | undefined): string {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** One quiet line of facts under a process name: size, lead time and last change. */
function describeProcessFacts(proc: ProcessRecord, isCatalog: boolean): string {
    if (isCatalog) return 'No evidence or map yet';
    const steps = Array.isArray(proc.graph_nodes) ? proc.graph_nodes.length : 0;
    const lead = (proc.avg_process_time_min ?? 0) + (proc.avg_wait_time_min ?? 0);
    const parts = [`${steps} step${steps === 1 ? '' : 's'}`];
    if (lead > 0) parts.push(`${Math.round(lead).toLocaleString()} min lead time`);
    if ((proc.graph_revision ?? 1) > 1) parts.push(`rev. ${proc.graph_revision}`);
    parts.push(proc.approved_at
        ? `approved ${formatShortDate(proc.approved_at)}${proc.approved_by ? ` by ${proc.approved_by}` : ''}`
        : `updated ${formatShortDate(proc.updated_at)}`);
    return parts.join(' · ');
}

export function EnterpriseWorkspaceExplorer({ client }: { client: CompanyRecord }) {
    const navigate = useNavigate();
    const { language } = useTranslation();
    const es = language === 'es';
    const { setActiveClientId, setActiveProcessId, setReportsMode } = useUIStore();
    const companyId = client.id;

    const [searchQuery, setSearchQuery] = useState('');
    const [trackFilter, setTrackFilter] = useState<'all' | ProcessTrack>('all');
    const [stageFilter, setStageFilter] = useState('all');
    const [viewMode, setViewMode] = useState<'cards' | 'list'>('list');
    const [rawSelection, setSelection] = useState<Selection>({ kind: 'client', clientId: companyId });

    // A folder selected for another company never applies to this one.
    const selection = useMemo<Selection>(
        () => (rawSelection.clientId === companyId ? rawSelection : { kind: 'client', clientId: companyId }),
        [rawSelection, companyId]
    );

    // Same key and API filter as Process Studio, so the cache is shared.
    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', companyId],
        queryFn: () => crmApi.listProcesses(companyId),
        retry: 0,
    });

    const allProcesses = useMemo(
        () => (processesQuery.data ?? []).filter(p => p.client_id === companyId),
        [processesQuery.data, companyId]
    );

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

    const departments = useMemo(() => {
        const counts = new Map<string, { key: string; label: string; count: number }>();
        for (const process of allProcesses) {
            const { key, label } = getProcessDepartment(process.department);
            const count = counts.get(key)?.count ?? 0;
            counts.set(key, { key, label, count: count + 1 });
        }
        return [...counts.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [allProcesses]);

    const q = searchQuery.trim().toLowerCase();
    const visibleProcesses = useMemo(() => {
        if (selection.kind === 'kb') return [];
        return allProcesses.filter(process => {
            const department = getProcessDepartment(process.department);
            const stage = getProcessStage(process);
            const track = getProcessTrack(process);
            if (selection.kind === 'dept' && department.key !== selection.deptKey) return false;
            if (trackFilter !== 'all' && getProcessFilterTrack(process) !== trackFilter) return false;
            if (stageFilter !== 'all' && stage !== stageFilter) return false;
            const lanes = extractUniqueLanes(process.graph_nodes).join(' ');
            const stageMeta = PROCESS_STAGES[stage];
            return !q || `${process.name} ${department.label} ${stageMeta.label} ${stageMeta.labelEs} ${track} ${process.description ?? ''} ${lanes}`.toLowerCase().includes(q);
        });
    }, [allProcesses, q, selection, stageFilter, trackFilter]);

    const visibleDocs = useMemo(() => {
        const docs = (docsQuery.data ?? []).filter(d => d.client_id === companyId);
        if (!q) return docs;
        return docs.filter(d =>
            `${d.filename} ${d.source_type} ${d.status}`.toLowerCase().includes(q)
        );
    }, [docsQuery.data, companyId, q]);

    const visibleReports = useMemo(() => {
        const reps = (reportsQuery.data ?? []).filter(r => r.client_id === companyId);
        if (!q) return reps;
        return reps.filter(r => `${r.title} ${r.report_type}`.toLowerCase().includes(q));
    }, [reportsQuery.data, companyId, q]);

    const selectedClient = client;

    const openProcessInStudio = (clientId: string, processId: string) => {
        setActiveClientId(clientId);
        setActiveProcessId(processId);
        navigate('/studio');
    };

    const openSealedReports = () => {
        setActiveClientId(companyId);
        setReportsMode('sealed');
        navigate('/reports');
    };

    return (
        <section className="workspace-explorer workspace-explorer--company" aria-label="Enterprise Workspace Explorer">
            {/* Header Bar */}
            <div className="workspace-explorer__header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                    <h3 className="card__title" style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
                        <Layers size={17} color="var(--color-accent-primary)" aria-hidden="true" />
                        Process library
                    </h3>
                    <InfoPopover
                        label={es ? 'Ayuda sobre la biblioteca de procesos' : 'Help for Process library'}
                        title={es ? 'Biblioteca de procesos y evidencias' : 'Process & evidence library'}
                        body={es
                            ? 'Filtra por departamento, por tipo (As-Is actual o To-Be propuesto) o por estado. Desde aquí puedes abrir cualquier proceso directamente en Studio.'
                            : 'Filter by department, track (current As-Is vs. future To-Be), or lifecycle stage. Open any process directly in Studio.'}
                    />
                    <span className="badge badge--primary tabular-nums">
                        {processesQuery.isSuccess ? `${allProcesses.length} ${allProcesses.length === 1 ? 'process' : 'processes'}` : 'Processes…'}
                    </span>
                    <details className="workspace-add-process">
                        <summary className="btn btn--secondary btn--sm"><Plus size={14} aria-hidden="true" /> Add process</summary>
                        <div className="card workspace-add-process__choices">
                            <Link className="btn btn--secondary btn--sm" to="/studio" onClick={() => {
                                setActiveClientId(companyId);
                                setActiveProcessId(null);
                            }}>From evidence</Link>
                            <Link className="btn btn--secondary btn--sm" to="/clients" state={{ openProcessForm: true }}
                                onClick={() => setActiveClientId(companyId)}>Manual registration</Link>
                        </div>
                    </details>
                </div>

                <div className="workspace-explorer__tools">
                    <div className="workspace-explorer__search">
                        <Search size={15} aria-hidden="true" />
                        <input
                            type="search"
                            className="form-input"
                            aria-label="Search departments, processes or documents"
                            placeholder="Search library"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                        />
                    </div>

                    <div className="segmented-control" style={{ padding: '2px' }} role="group" aria-label={es ? 'Filtrar por tipo As-Is o To-Be' : 'Filter by As-Is or To-Be'}>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'all' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: '11px' }}
                            onClick={() => setTrackFilter('all')}
                            aria-pressed={trackFilter === 'all'}
                        >
                            {es ? 'Todos' : 'All'}
                        </button>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'as_is' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: '11px' }}
                            onClick={() => setTrackFilter('as_is')}
                            aria-pressed={trackFilter === 'as_is'}
                        >
                            As-Is
                        </button>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'to_be' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: '11px' }}
                            onClick={() => setTrackFilter('to_be')}
                            aria-pressed={trackFilter === 'to_be'}
                        >
                            To-Be
                        </button>
                    </div>

                    <select
                        className="form-select"
                        aria-label="Filter processes by stage"
                        value={stageFilter}
                        onChange={e => setStageFilter(e.target.value)}
                    >
                        <option value="all">{es ? 'Todos los estados' : 'All stages'}</option>
                        {Object.entries(PROCESS_STAGES).map(([key, stage]) => (
                            <option key={key} value={key}>{es ? stage.labelEs : stage.label}</option>
                        ))}
                    </select>

                    <div className="segmented-control" style={{ padding: '2px' }} role="group" aria-label="Workspace view mode">
                        <button
                            type="button"
                            className={`segmented-control__btn ${viewMode === 'cards' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: '11px', gap: '4px' }}
                            onClick={() => setViewMode('cards')}
                            aria-pressed={viewMode === 'cards'}
                            title="Folder Cards View"
                        >
                            <LayoutGrid size={13} aria-hidden="true" /> Cards
                        </button>
                        <button
                            type="button"
                            className={`segmented-control__btn ${viewMode === 'list' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 8px', fontSize: '11px', gap: '4px' }}
                            onClick={() => setViewMode('list')}
                            aria-pressed={viewMode === 'list'}
                            title="Compact List View"
                        >
                            <List size={13} aria-hidden="true" /> List
                        </button>
                    </div>
                </div>
            </div>

            {/* Dual-Pane Body: Folder Tree + Contextual Content */}
            <div className="workspace-explorer__body">
                <nav className="workspace-tree" aria-label="Workspace folders">
                    <span className="workspace-tree__label">Browse</span>
                    <button
                        type="button"
                        aria-pressed={selection.kind === 'client'}
                        className={`workspace-tree__node ${selection.kind === 'client' ? 'workspace-tree__node--active' : ''}`}
                        onClick={() => setSelection({ kind: 'client', clientId: companyId })}
                    >
                        <span className="workspace-tree__title"><Layers size={15} aria-hidden="true" /> All processes</span>
                        <span className="tabular-nums">{allProcesses.length}</span>
                    </button>
                    {departments.length > 0 && <span className="workspace-tree__label">Departments</span>}
                    {departments.map(department => {
                        const active = selection.kind === 'dept' && selection.deptKey === department.key;
                        const FolderIcon = active ? FolderOpen : Folder;
                        return (
                            <button
                                key={department.key}
                                type="button"
                                aria-pressed={active}
                                className={`workspace-tree__node ${active ? 'workspace-tree__node--active' : ''}`}
                                onClick={() => setSelection({
                                    kind: 'dept', clientId: companyId, deptKey: department.key, deptLabel: department.label,
                                })}
                            >
                                <span className="workspace-tree__title"><FolderIcon size={15} aria-hidden="true" /> <span>{department.label}</span></span>
                                <span className="tabular-nums">{department.count}</span>
                            </button>
                        );
                    })}
                    <span className="workspace-tree__label">Evidence</span>
                    <button
                        type="button"
                        aria-pressed={selection.kind === 'kb'}
                        className={`workspace-tree__node ${selection.kind === 'kb' ? 'workspace-tree__node--active' : ''}`}
                        onClick={() => setSelection({ kind: 'kb', clientId: companyId })}
                    >
                        <span className="workspace-tree__title"><BookOpen size={15} aria-hidden="true" /> Knowledge Base</span>
                    </button>
                </nav>

                <div className="workspace-pane">
                    <div className="workspace-breadcrumb">
                        <h4>{selection.kind === 'dept' ? selection.deptLabel : selection.kind === 'kb' ? 'Knowledge Base' : 'All processes'}</h4>
                        {selection.kind !== 'kb' && !processesQuery.isLoading && !processesQuery.isError && (
                            <span className="text-sm">{visibleProcesses.length} shown</span>
                        )}
                    </div>

                    {/* Knowledge Base View */}
                    {selection.kind === 'kb' && selectedClient ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            <div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                                    <span className="text-xs font-semibold" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-text-secondary)' }}>
                                        Indexed Discovery Artifacts ({visibleDocs.length})
                                    </span>
                                    {docsQuery.data && docsQuery.data.length >= 50 && (
                                        <span className="text-xs text-muted">Showing latest 50 indexed files</span>
                                    )}
                                </div>
                                {docsQuery.isLoading ? (
                                    <div className="text-xs text-muted">Loading discovery artifacts...</div>
                                ) : docsQuery.isError ? (
                                    <div className="text-xs" role="alert" style={{ color: 'var(--color-danger)' }}>
                                        Discovery documents could not be loaded for {selectedClient.name}.
                                    </div>
                                ) : visibleDocs.length === 0 ? (
                                    <div className="text-xs text-muted" style={{ padding: '16px', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                                        No discovery documents indexed for {selectedClient.name} yet. Ingest interviews, PDFs or DOCX files in AI Process Studio.
                                    </div>
                                ) : (
                                    <div className="workspace-cards">
                                        {visibleDocs.map(doc => {
                                            const piiTotal = Object.values(doc.pii_entity_counts ?? {}).reduce(
                                                (sum, n) => sum + Number(n || 0),
                                                0
                                            );
                                            const isAudio = doc.source_type === 'audio';
                                            return (
                                                <div key={doc.id} className="workspace-item-card">
                                                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                                                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '12.5px', color: 'var(--color-text-primary)', wordBreak: 'break-word' }}>
                                                            {isAudio ? (
                                                                <FileAudio size={14} color="var(--color-accent-primary)" style={{ flexShrink: 0 }} aria-hidden="true" />
                                                            ) : (
                                                                <FileText size={14} color="var(--color-accent-primary)" style={{ flexShrink: 0 }} aria-hidden="true" />
                                                            )}
                                                            {doc.filename}
                                                        </span>
                                                        <span className="badge badge--neutral" style={{ fontSize: '10px', textTransform: 'uppercase', flexShrink: 0 }}>
                                                            {doc.source_type}
                                                        </span>
                                                    </div>
                                                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', color: 'var(--color-text-muted)' }}>
                                                        <span>🛡️ {piiTotal} PII shielded</span>
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setActiveClientId(selectedClient.id);
                                                                navigate('/studio');
                                                            }}
                                                            style={{ background: 'none', border: 'none', color: 'var(--color-accent-primary)', cursor: 'pointer', fontSize: '11px', fontWeight: 600 }}
                                                        >
                                                            Inspect in Studio →
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>

                            <div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                                    <span className="text-xs font-semibold" style={{ textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--color-text-secondary)' }}>
                                        SOP 04 Sealed Executive Reports ({visibleReports.length})
                                    </span>
                                    <button
                                        type="button"
                                        onClick={openSealedReports}
                                        style={{ background: 'none', border: 'none', color: 'var(--color-accent-primary)', cursor: 'pointer', fontSize: '11.5px', fontWeight: 600 }}
                                    >
                                        Open Executive Reports →
                                    </button>
                                </div>
                                {reportsQuery.isLoading ? (
                                    <div className="text-xs text-muted">Loading sealed reports...</div>
                                ) : reportsQuery.isError ? (
                                    <div className="text-xs" role="alert" style={{ color: 'var(--color-danger)' }}>
                                        Sealed reports could not be loaded for {selectedClient.name}.
                                    </div>
                                ) : visibleReports.length === 0 ? (
                                    <div className="text-xs text-muted" style={{ padding: '14px', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                                        No sealed SHA-256 reports recorded for this client yet.
                                    </div>
                                ) : (
                                    <div className="workspace-cards">
                                        {visibleReports.map(rep => (
                                            <div key={rep.id} className="workspace-item-card">
                                                <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: 700, fontSize: '12.5px', color: 'var(--color-text-primary)' }}>
                                                        <ShieldCheck size={14} color="var(--color-success)" style={{ flexShrink: 0 }} aria-hidden="true" />
                                                        {rep.title}
                                                    </span>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', color: 'var(--color-text-muted)' }}>
                                                    <span className="badge badge--success" style={{ fontSize: '10px' }}>
                                                        SHA-256: {rep.snapshot_hash.slice(0, 10)}…
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={openSealedReports}
                                                        style={{ background: 'none', border: 'none', color: 'var(--color-accent-primary)', cursor: 'pointer', fontSize: '11px', fontWeight: 600 }}
                                                    >
                                                        Verify &amp; PDF →
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </div>
                    ) : processesQuery.isLoading ? (
                        <div className="text-sm text-muted" role="status" style={{ padding: '28px 16px', textAlign: 'center', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                            Loading {client.name} processes...
                        </div>
                    ) : processesQuery.isError ? (
                        <div className="text-sm" role="alert" style={{ padding: '28px 16px', textAlign: 'center', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)', color: 'var(--color-danger)' }}>
                            Processes could not be loaded for {client.name}. Check the API and try again.
                        </div>
                    ) : visibleProcesses.length === 0 ? (
                        <div className="text-sm text-muted" style={{ padding: '28px 16px', textAlign: 'center', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)' }}>
                            {allProcesses.length === 0
                                ? `No processes mapped for ${client.name} yet. Start with Discovery in AI Process Studio.`
                                : 'No processes match the active folder or search filter.'}
                        </div>
                    ) : viewMode === 'list' ? (
                        <div className="table-wrapper" tabIndex={0} role="region" aria-label="Workspace processes list">
                            <table className="data-table">
                                <thead>
                                    <tr>
                                        <th>Process</th>
                                        <th>Department</th>
                                        <th>
                                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px' }}>
                                                Stage
                                                <ProcessStatesHelpPopover align="end" />
                                            </span>
                                        </th>
                                        <th>OPI-P</th>
                                        <th>Volume / mo</th>
                                        <th>Action</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {orderProcessesHierarchically(visibleProcesses, allProcesses).map(({ process: proc, isChild, parentName }) => {
                                        const stage = getProcessStage(proc);
                                        const track = getProcessTrack(proc);
                                        const isCatalog = stage === 'catalog';
                                        const opiP = getProcessOpiScore(proc.last_analysis);
                                        const lanes = extractUniqueLanes(proc.graph_nodes);
                                        const rowAccent = stage === 'to_be_approved' || stage === 'automation'
                                            ? 'approved'
                                            : track === 'to_be'
                                              ? 'to-be'
                                              : stage === 'analysed'
                                                ? 'analysed'
                                                : 'as-is';
                                        return (
                                            <tr key={proc.id} className={`hover-row process-row--${rowAccent}${getProcessUsage(proc) === 'replaced' ? ' process-row--replaced' : ''}`}>
                                                <td style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                                                    <div className={`process-row__name-wrap ${isChild ? 'process-row__name-wrap--child' : ''}`}>
                                                        {isChild && (
                                                            <CornerDownRight size={14} className="process-row__branch-icon" aria-hidden="true" />
                                                        )}
                                                        <div>
                                                            <div>{proc.name}</div>
                                                            {!isChild && parentName && (
                                                                <div className="process-row__parent-hint">
                                                                    {es ? 'Base As-Is:' : 'From As-Is:'} {parentName}
                                                                </div>
                                                            )}
                                                            {lanes.length > 1 && (
                                                                <div className="text-xs text-muted">
                                                                    {lanes.length} lanes: {lanes.slice(0, 3).join(' · ')}
                                                                    {lanes.length > 3 ? ` +${lanes.length - 3}` : ''}
                                                                </div>
                                                            )}
                                                            <div className="text-xs text-muted tabular-nums process-row__facts">
                                                                {describeProcessFacts(proc, isCatalog)}
                                                            </div>
                                                        </div>
                                                    </div>
                                                </td>
                                                <td>{getProcessDepartment(proc.department).label}</td>
                                                <td>
                                                    <ProcessStageBadge process={proc} showEvidence replacedBy={getApprovedReplacement(proc, allProcesses)} replacedByName={allProcesses.find(p => p.id === proc.replaced_by_id)?.name} />
                                                </td>
                                                <td className="tabular-nums" style={{ fontWeight: 700, color: opiP !== null ? 'var(--color-accent-primary)' : 'var(--color-text-muted)' }}>
                                                    {opiP !== null ? `${Math.round(opiP)}/100` : '—'}
                                                </td>
                                                <td className="tabular-nums">{isCatalog ? '—' : proc.volume_per_month.toLocaleString()}</td>
                                                <td>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        aria-label={`Open ${proc.name} in Studio`}
                                                        onClick={() => openProcessInStudio(proc.client_id, proc.id)}
                                                    >
                                                        Studio →
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    ) : (
                        <div className="workspace-cards">
                            {orderProcessesHierarchically(visibleProcesses, allProcesses).map(({ process: proc, parentName }) => {
                                const stage = getProcessStage(proc);
                                const track = getProcessTrack(proc);
                                const isCatalog = stage === 'catalog';
                                const opiP = getProcessOpiScore(proc.last_analysis);
                                const lanes = extractUniqueLanes(proc.graph_nodes);
                                const nodeCount = Array.isArray(proc.graph_nodes) ? proc.graph_nodes.length : 0;
                                const cardAccent = stage === 'to_be_approved' || stage === 'automation'
                                    ? 'approved'
                                    : track === 'to_be'
                                      ? 'to-be'
                                      : stage === 'analysed'
                                        ? 'analysed'
                                        : 'as-is';

                                return (
                                    <div key={proc.id} className={`workspace-item-card workspace-item-card--${cardAccent}${getProcessUsage(proc) === 'replaced' ? ' workspace-item-card--replaced' : ''}`}>
                                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
                                            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '7px', minWidth: 0 }}>
                                                <Workflow size={15} color="var(--color-accent-primary)" style={{ marginTop: '2px', flexShrink: 0 }} aria-hidden="true" />
                                                <div style={{ minWidth: 0 }}>
                                                    <div style={{ fontWeight: 700, fontSize: '13px', color: 'var(--color-text-primary)', lineHeight: 1.3 }}>
                                                        {proc.name}
                                                    </div>
                                                    <div className="text-xs text-muted" style={{ marginTop: '2px' }}>
                                                        {getProcessDepartment(proc.department).label}
                                                        {parentName ? ` · ${es ? 'Base:' : 'From:'} ${parentName}` : ''}
                                                    </div>
                                                </div>
                                            </div>
                                            <ProcessStageBadge process={proc} showEvidence replacedBy={getApprovedReplacement(proc, allProcesses)} replacedByName={allProcesses.find(p => p.id === proc.replaced_by_id)?.name} />
                                        </div>

                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', fontSize: '11px' }}>
                                            {opiP !== null && (
                                                <span className="badge badge--primary tabular-nums" style={{ fontSize: '10px' }}>
                                                    OPI-P {Math.round(opiP)}
                                                </span>
                                            )}
                                            {!isCatalog && <span className="badge badge--neutral tabular-nums" style={{ fontSize: '10px' }}>
                                                {nodeCount} steps · {proc.volume_per_month.toLocaleString()}/mo
                                            </span>}
                                            {lanes.length > 1 && (
                                                <span
                                                    className="badge badge--neutral"
                                                    style={{ fontSize: '10px' }}
                                                    title={`Cross-lane roles: ${lanes.join(', ')}`}
                                                >
                                                    {lanes.length} lanes
                                                </span>
                                            )}
                                        </div>

                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto', paddingTop: '6px', borderTop: '1px solid var(--color-border-subtle)' }}>
                                            <span className="text-xs text-muted tabular-nums">
                                                {isCatalog ? 'Awaiting process data' : `Touch ${proc.avg_process_time_min}m · Err ${proc.error_rate_pct}%`}
                                            </span>
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                aria-label={`Open ${proc.name} in Studio`}
                                                style={{ padding: '3px 9px', fontSize: '11px' }}
                                                onClick={() => openProcessInStudio(proc.client_id, proc.id)}
                                            >
                                                Open Studio →
                                            </button>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>
        </section>
    );
}
