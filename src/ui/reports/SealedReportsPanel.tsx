// ============================================================
// Module 08 — SOP 04 Sealed Immutable Reports (PostgreSQL + SHA-256 + WeasyPrint PDF)
// ============================================================

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { crmApi, sealedReportsApi } from '../../api/http-client';
import { ReportDocument } from './ReportDocument';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { useTranslation } from '../../i18n/I18nContext';
import { Link } from 'react-router-dom';
import { impactReadings } from '../../api/metrics/process-impact';
import { processTrace, traceHref } from '../../api/shared/process-trace';
import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';
import { useUIStore } from '../../domain/ui/ui-store';

/** Structured dossier reports carry a versioned schema inside the hashed snapshot. */
function isClientDossier(snapshot: Record<string, unknown> | null | undefined): boolean {
    const dossier = snapshot?.['dossier'];
    return (
        typeof dossier === 'object' &&
        dossier !== null &&
        (dossier as Record<string, unknown>)['schema'] === 'nexus.dossier.v1'
    );
}

export function SealedReportsPanel({ linkedReportId }: { linkedReportId?: string | null } = {}) {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const queryClient = useQueryClient();
    const confirmAction = useConfirm();
    const { activeClientId, lockedCompanyId, setActiveClientId } = useUIStore();
    const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
    const [showCreateForm, setShowCreateForm] = useState(false);
    const [showCompensateForm, setShowCompensateForm] = useState(false);
    const [verifyResult, setVerifyResult] = useState<{
        report_id: string;
        integrity_valid: boolean;
        stored_hash: string;
    } | null>(null);
    const [banner, setBanner] = useState<string | null>(null);

    const clientsQuery = useQuery({
        queryKey: ['crm', 'clients'],
        queryFn: () => crmApi.listClients(),
    });

    const clients = clientsQuery.data ?? [];
    // UX context filter (not an access control): list and seal reports for the active company only.
    // No silent fallback to clients[0]: without a valid active company nothing is loaded or sealable.
    const activeClient = clients.find(c => c.id === activeClientId) ?? null;
    const contextClientId = activeClient?.id ?? null;

    const reportsQuery = useQuery({
        queryKey: ['reports', 'sealed', contextClientId],
        queryFn: () => sealedReportsApi.list(contextClientId ?? undefined),
        enabled: Boolean(contextClientId),
    });

    const reports = (reportsQuery.data ?? []).filter(r => r.client_id === contextClientId);
    const activeReport =
        reports.find(r => r.id === selectedReportId)
        || (linkedReportId ? reports.find(r => r.id === linkedReportId) : reports[0]) || null;

    const linkedImpact = contextClientId && activeReport
        ? processTrace.forRecord(contextClientId, 'report', activeReport.id)
            .map(({ origin }) => ({
                origin,
                reading: impactReadings.list(origin.companyId, origin.processId, origin.revision)[0],
                evidence: processTrace.forProcess(origin.companyId, origin.processId).filter(link =>
                    link.origin.revision === origin.revision && link.origin.programId === origin.programId
                    && (link.kind === 'decision' || link.kind === 'gate')),
            }))
        : [];

    // Company context changed: drop the report selection and cancel any pending create/compensate form
    // (React "adjust state on change" pattern, no effect needed).
    const [formsClientId, setFormsClientId] = useState<string | null>(contextClientId);
    if (formsClientId !== contextClientId) {
        setFormsClientId(contextClientId);
        setSelectedReportId(null);
        setShowCreateForm(false);
        setShowCompensateForm(false);
        setVerifyResult(null);
        setBanner(null);
    }

    const createMutation = useMutation({
        mutationFn: sealedReportsApi.create,
        onSuccess: created => {
            queryClient.invalidateQueries({ queryKey: ['reports', 'sealed'] });
            setSelectedReportId(created.id);
            setShowCreateForm(false);
            setVerifyResult(null);
            setBanner(`Sealed immutable report created (SHA-256: ${created.snapshot_hash.slice(0, 16)}…).`);
        },
        onError: err => setBanner(err instanceof Error ? err.message : 'Failed to seal report'),
    });

    const compensateMutation = useMutation({
        mutationFn: ({
            reportId,
            body,
        }: {
            reportId: string;
            body: Parameters<typeof sealedReportsApi.compensate>[1];
        }) => sealedReportsApi.compensate(reportId, body),
        onSuccess: created => {
            queryClient.invalidateQueries({ queryKey: ['reports', 'sealed'] });
            setSelectedReportId(created.id);
            setShowCompensateForm(false);
            setVerifyResult(null);
            setBanner(`SOP 04 compensation record sealed (SHA-256: ${created.snapshot_hash.slice(0, 16)}…). Original remains immutable.`);
        },
        onError: err => setBanner(err instanceof Error ? err.message : 'Compensation failed'),
    });

    const verifyMutation = useMutation({
        mutationFn: sealedReportsApi.verify,
        onSuccess: res => {
            setVerifyResult({
                report_id: res.report_id,
                integrity_valid: res.integrity_valid,
                stored_hash: res.stored_hash,
            });
        },
        onError: err => setBanner(err instanceof Error ? err.message : 'Verification failed'),
    });

    const pdfMutation = useMutation({
        mutationFn: (reportId: string) => sealedReportsApi.downloadPdf(reportId),
        onSuccess: () => setBanner('Forensic SHA-256 PDF downloaded via WeasyPrint.'),
        onError: err => setBanner(err instanceof Error ? err.message : 'PDF download failed'),
    });

    const handleCreate = async (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const target = activeClient;
        if (!target) return;
        const fd = new FormData(e.currentTarget);
        const body = {
            client_id: target.id,
            title: String(fd.get('title') || ''),
            report_type: String(fd.get('report_type') || 'program_status'),
            content_markdown: String(fd.get('content_markdown') || ''),
            opi_snapshot: {
                sealed_via: 'nexus-command-ui',
                generated_at: new Date().toISOString(),
            },
        };
        const ok = await confirmAction({
            title: 'Seal Forensic Report Snapshot (SOP 04)?',
            message: `Company: "${target.name}". This locks an immutable append-only SHA-256 document snapshot for review and audit. Sealing this report does not grant pilot sign-off or Go/No-Go release approval.`,
            confirmLabel: '🔐 Confirm & Seal',
        });
        if (!ok) return;
        if (useUIStore.getState().activeClientId !== target.id) {
            setBanner('Company changed before confirming — nothing was sealed. Review the destination company and confirm again.');
            return;
        }
        createMutation.mutate(body);
    };

    const handleCompensate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!activeReport) return;
        const fd = new FormData(e.currentTarget);
        compensateMutation.mutate({
            reportId: activeReport.id,
            body: {
                title: String(fd.get('title') || '').trim() || undefined,
                content_markdown: String(fd.get('content_markdown') || ''),
                adjustment_reason: String(fd.get('adjustment_reason') || ''),
            },
        });
    };

    const companyContext = lockedCompanyId ? null : (
        <div
            className="card glass-panel"
            style={{
                marginBottom: 'var(--space-md)',
                padding: '10px 16px',
                display: 'flex',
                alignItems: 'center',
                gap: '12px',
                flexWrap: 'wrap',
            }}
        >
            <label className="form-label" htmlFor="sealed-reports-company" style={{ margin: 0 }}>
                Company context
            </label>
            <select
                id="sealed-reports-company"
                className="form-select"
                style={{ maxWidth: '320px' }}
                value={contextClientId ?? ''}
                onChange={e => setActiveClientId(e.target.value || null)}
                disabled={clientsQuery.isLoading}
            >
                <option value="" disabled>
                    — Choose company —
                </option>
                {clients.map(c => (
                    <option key={c.id} value={c.id}>
                        {c.name}
                    </option>
                ))}
            </select>
            <span className="text-xs text-muted">Lists, verifies and seals reports of this company only.</span>
        </div>
    );

    if (clientsQuery.isLoading) {
        return <div className="empty-state">Loading companies...</div>;
    }

    if (!contextClientId) {
        return (
            <div>
                {companyContext}
                <div className="empty-state">
                    <div className="empty-state__icon">🏢</div>
                    <div className="empty-state__title">Select a company to view and seal its reports</div>
                    <div className="empty-state__text">
                        Sealed reports are shown in the context of one company at a time.
                    </div>
                </div>
            </div>
        );
    }

    if (reportsQuery.isLoading) {
        return (
            <div>
                {companyContext}
                <div className="empty-state">Loading sealed reports for {activeClient?.name}...</div>
            </div>
        );
    }

    if (reportsQuery.isError) {
        return (
            <div className="empty-state">
                <div className="empty-state__icon">🔌</div>
                <div className="empty-state__title">FastAPI Sealed Reports Offline</div>
                <div className="empty-state__text">
                    Start Docker Compose to seal SHA-256 reports and download WeasyPrint PDFs, or switch to Local Drafts.
                </div>
            </div>
        );
    }

    return (
        <div>
            {companyContext}
            {banner && (
                <div
                    className="card"
                    style={{
                        marginBottom: 'var(--space-md)',
                        padding: '10px 16px',
                        borderColor: 'var(--color-success)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: 'var(--font-size-sm)',
                    }}
                >
                    <span>{banner}</span>
                    <button className="btn btn--secondary btn--sm" onClick={() => setBanner(null)}>
                        ✕
                    </button>
                </div>
            )}

            <div className="exec-reports-layout">
                {/* Left: Sealed Reports Ledger */}
                <div className="card glass-panel exec-reports-ledger">
                    <div className="card__header" style={{ padding: 'var(--space-md)' }}>
                        <button
                            className="btn btn--primary btn--full"
                            onClick={() => {
                                setShowCreateForm(true);
                                setShowCompensateForm(false);
                            }}
                            disabled={!activeClient}
                        >
                            {t('sealed.btn_new')}
                        </button>
                    </div>
                    <div className="list-group">
                        {reports.length === 0 ? (
                            <div style={{ padding: 'var(--space-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                                No sealed reports yet.
                            </div>
                        ) : (
                            reports.map(r => {
                                const isSelected = activeReport?.id === r.id;
                                return (
                                    <button
                                        type="button"
                                        key={r.id}
                                        className="exec-report-entry glass-panel-interactive"
                                        aria-current={isSelected ? 'true' : undefined}
                                        onClick={() => {
                                            setSelectedReportId(r.id);
                                            setShowCreateForm(false);
                                            setShowCompensateForm(false);
                                            setVerifyResult(null);
                                        }}
                                    >
                                        <span className="exec-report-entry__title">{r.title}</span>
                                        <span className="exec-report-entry__meta">
                                            <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleDateString(language)}</time>
                                            <span>{r.previous_report_id ? es ? 'Corrección' : 'Correction'
                                                : isClientDossier(r.opi_snapshot) ? 'Dossier'
                                                : es ? 'Informe' : 'Report'}</span>
                                        </span>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>

                {/* Right: Create, Compensate, or Forensic Preview */}
                <div>
                    {showCreateForm ? (
                        <div className="card glass-panel" style={{ padding: 'var(--space-lg)' }}>
                            <h3 className="card__title" style={{ marginBottom: 'var(--space-md)' }}>
                                🔐 Seal Append-Only Executive Report (SOP 04)
                            </h3>
                            <form onSubmit={e => void handleCreate(e)}>
                                <div className="form-row">
                                    <div className="form-group">
                                        <label className="form-label" htmlFor="sealed-report-destination">
                                            Destination company
                                        </label>
                                        <input
                                            id="sealed-report-destination"
                                            className="form-input"
                                            value={activeClient?.name ?? ''}
                                            readOnly
                                        />
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">Report Type</label>
                                        <select className="form-select" name="report_type" defaultValue="program_status">
                                            <option value="program_status">Program Status</option>
                                            <option value="process_audit">Process & Lean Audit</option>
                                            <option value="roi_summary">Automation ROI Summary</option>
                                            <option value="release_readiness">Release Readiness</option>
                                        </select>
                                    </div>
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Report Title *</label>
                                    <input className="form-input" name="title" required placeholder="e.g. Q1 Process Improvement & ROI Audit" />
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Executive Markdown Content *</label>
                                    <textarea
                                        className="form-textarea"
                                        name="content_markdown"
                                        required
                                        rows={8}
                                        defaultValue={
                                            '# Executive Summary\n\n- **Hours Saved:** 90h/month\n- **OPI-T Status:** Healthy\n- **Personal data:** reversible pseudonymization + data minimisation (local vault)'
                                        }
                                    />
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                    <button type="button" className="btn btn--secondary" onClick={() => setShowCreateForm(false)}>
                                        Cancel
                                    </button>
                                    <button type="submit" className="btn btn--primary" disabled={createMutation.isPending}>
                                        {createMutation.isPending ? 'Sealing SHA-256...' : '🔐 Seal Permanently'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    ) : showCompensateForm && activeReport ? (
                        <div className="card glass-panel" style={{ padding: 'var(--space-lg)' }}>
                            <h3 className="card__title" style={{ marginBottom: 'var(--space-md)' }}>
                                ⚖️ Issue SOP 04 Compensation Record
                            </h3>
                            <p className="text-xs text-muted" style={{ marginBottom: 'var(--space-md)' }}>
                                Sealed report <code>{activeReport.snapshot_hash.slice(0, 16)}…</code> is DB-locked against UPDATE/DELETE. This creates a new append-only superseding record.
                            </p>
                            <form onSubmit={handleCompensate}>
                                <div className="form-group">
                                    <label className="form-label">Mandatory Adjustment Reason *</label>
                                    <input className="form-input" name="adjustment_reason" required minLength={5} placeholder="Explain why this compensation record is required..." />
                                </div>
                                <div className="form-group">
                                    <label className="form-label">New Title (optional)</label>
                                    <input className="form-input" name="title" defaultValue={`[Corrected] ${activeReport.title}`} />
                                </div>
                                <div className="form-group">
                                    <label className="form-label">Updated Markdown Content *</label>
                                    <textarea className="form-textarea" name="content_markdown" required rows={8} defaultValue={activeReport.content_markdown} />
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                    <button type="button" className="btn btn--secondary" onClick={() => setShowCompensateForm(false)}>
                                        Cancel
                                    </button>
                                    <button type="submit" className="btn btn--primary" disabled={compensateMutation.isPending}>
                                        Seal Compensation Record
                                    </button>
                                </div>
                            </form>
                        </div>
                    ) : activeReport ? (
                        <div className="exec-report-reader">
                            <div className="exec-report-reader__actions">
                                <button className="btn btn--secondary btn--sm"
                                    onClick={() => verifyMutation.mutate(activeReport.id)} disabled={verifyMutation.isPending}>
                                    {t('sealed.btn_verify')}
                                </button>
                                <button className="btn btn--secondary btn--sm" onClick={() => setShowCompensateForm(true)}>
                                    {t('sealed.btn_compensate')}
                                </button>
                                <button className="btn btn--primary btn--sm"
                                    onClick={() => pdfMutation.mutate(activeReport.id)} disabled={pdfMutation.isPending}>
                                    {pdfMutation.isPending ? es ? 'Generando PDF…' : 'Rendering PDF…' : t('sealed.btn_pdf')}
                                </button>
                            </div>
                            {verifyResult?.report_id === activeReport.id && (
                                <div role="status" className={'text-sm ' + (verifyResult.integrity_valid ? 'text-success' : 'text-danger')}>
                                    {verifyResult.integrity_valid
                                        ? es ? 'Integridad SHA-256 verificada.' : 'SHA-256 integrity verified.'
                                        : es ? 'El contenido no coincide con el hash guardado.' : 'The content does not match the stored hash.'}
                                </div>
                            )}
                            <ReportDocument
                                title={activeReport.title}
                                label={isClientDossier(activeReport.opi_snapshot)
                                    ? es ? 'Dossier ejecutivo' : 'Executive dossier'
                                    : es ? 'Informe ejecutivo' : 'Executive report'}
                                status={es ? 'Sellado' : 'Sealed'}
                                fields={[
                                    { label: es ? 'Empresa' : 'Company', value: activeClient?.name ?? '' },
                                    { label: es ? 'Sellado el' : 'Sealed on', value: new Date(activeReport.created_at).toLocaleString(language) },
                                    { label: es ? 'Sellado por' : 'Sealed by', value: activeReport.created_by },
                                    ...(!isClientDossier(activeReport.opi_snapshot) && activeReport.report_type_label
                                        ? [{ label: es ? 'Tipo' : 'Type', value: activeReport.report_type_label }]
                                        : []),
                                ]}
                                content={activeReport.content_markdown}
                                adjustment={activeReport.adjustment_reason
                                    ? { label: es ? 'Motivo de corrección' : 'Correction reason', value: activeReport.adjustment_reason }
                                    : undefined}
                            />
                            {linkedImpact.length > 0 && (
                                <section className="card exec-report-reader__details" aria-label={es ? 'Seguimiento del proceso' : 'Process follow-up'}>
                                    <LinkedProcessOrigin kind="report" recordId={activeReport.id} />
                                    {linkedImpact.map(({ origin, reading, evidence }) => (
                                        <p key={origin.processId + ':' + origin.revision} className="text-sm">
                                            <Link to={'/metrics?' + new URLSearchParams({
                                                process: origin.processId, revision: String(origin.revision),
                                                ...(reading && { record: reading.id }),
                                            })}>{es ? 'Seguimiento de resultados' : 'Outcome tracking'} · r{origin.revision}</Link>
                                            {reading && <span> · {es ? 'Real' : 'Actual'} {reading.actual} min · {es ? 'Meta' : 'Target'} {reading.target} min · {es ? 'Desviación' : 'Variance'} {Number((reading.actual - reading.target).toFixed(2))} min · {reading.measuredOn}</span>}
                                            {evidence.map(link => <React.Fragment key={link.id}>
                                                {' · '}<Link to={traceHref(link)}>{link.label}</Link>
                                            </React.Fragment>)}
                                        </p>
                                    ))}
                                </section>
                            )}
                            <details className="card exec-report-reader__details text-sm">
                                <summary>{es ? 'Integridad del documento' : 'Document integrity'}</summary>
                                <p>SHA-256 <code>{activeReport.snapshot_hash}</code></p>
                                {activeReport.pdf_renderer_version && <p>{es ? 'Versión del diseño PDF' : 'PDF layout version'} · {activeReport.pdf_renderer_version}</p>}
                            </details>
                        </div>
                    ) : (
                        <div className="empty-state">Select a sealed report or create a new one.</div>
                    )}
                </div>
            </div>
        </div>
    );
}
