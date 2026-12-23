// ============================================================
// Module 06 — Release Readiness Page (Premium UI Overhaul)
// ============================================================

import React, { useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { syncServerGate } from '../../api/releases/server-gate-sync';
import { briefingHref, followUpHref, processHref, processTrace, traceHref } from '../../api/shared/process-trace';
import type { ReleaseStatus } from '../../domain/releases/entities';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { useFollowUpProgram } from '../shared/components/useFollowUpProgram';
import { useTranslation } from '../../i18n/I18nContext';
import { isProgramProcess } from '../../api/shared/program-process';
import { MitigationService } from '../../api/risks/risk-service';
import { ID } from '../../domain/shared/types';
import { ReleaseService, CriterionService, EvaluationService } from '../../api/releases/release-service';
import { crmApi, intelligenceApi, releasesApi } from '../../api/http-client';
import { calculateGoNoGo, RELEASE_STATUSES, CRITERION_CATEGORIES, EVALUATION_RESULTS } from '../../domain/releases/entities';

interface PreReleaseAuditState {
    releaseId: ID;
    gate_name: string;
    computed_verdict: 'GO' | 'CONDITIONAL' | 'NO_GO';
    can_auto_approve: boolean;
    verification_mode: string;
    blocking_criteria: string[];
    conditional_criteria: string[];
    evidence: Array<{ check: string; status: 'pass' | 'fail' | 'warn'; detail: string }>;
    remediation_summary: string;
}
import { enforceGoNoGo } from '../../domain/execution/execution-rules';

const GO_COLORS: Record<string, string> = { GO: '#10b981', NO_GO: '#ef4444', CONDITIONAL: '#f59e0b' };
const STATUS_ICONS: Record<string, string> = { planning: '📋', in_progress: '⏳', ready: '🚀', released: '🎉', cancelled: '🛑' };
const EVAL_ICONS: Record<string, string> = { pass: '✅', fail: '❌', partial: '⚠️', not_evaluated: '⚪' };
const STAGE_COLORS: Record<string, string> = { planning: '#64748b', in_progress: '#3b82f6', ready: '#10b981', released: '#8b5cf6', cancelled: '#ef4444' };

export function ReleasesPage() {
    const { company, currentUser, authMode } = useAuth();
    const es = useTranslation().language === 'es';
    const canWrite = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const { program, programs, params } = useFollowUpProgram();
    const companyId = program?.client_id ?? company?.id;
    const queryClient = useQueryClient();
    const [syncPendingId, setSyncPendingId] = useState<string | null>(null);
    const [criteriaEvidence, setCriteriaEvidence] = useState<Record<string, string>>({});
    const [syncFailure, setSyncFailure] = useState<string | null>(null);
    const confirmAction = useConfirm();
    const actor = currentUser.name;
    const [, setRefreshKey] = useState(0);
    const [releaseFormMode, setReleaseFormMode] = useState<'create' | 'edit' | null>(null);
    const [showCriterionForm, setShowCriterionForm] = useState(false);
    const [editCriterionId, setEditCriterionId] = useState<ID | null>(null);
    const [selectedReleaseId, setSelectedReleaseId] = useState<ID | null>(() => params.get('record') as ID | null);
    const [auditLoading, setAuditLoading] = useState(false);
    const [auditResult, setAuditResult] = useState<PreReleaseAuditState | null>(null);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);
    const processId = params.get('process');
    const revision = Number(params.get('revision'));
    const record = params.get('record');
    const showServer = params.get('view') === 'server';
    const processes = useQuery({ queryKey: ['crm', 'processes', companyId],
        queryFn: () => crmApi.listProcesses(companyId!), enabled: Boolean(companyId && showServer) });
    const releases = program ? ReleaseService.getByProgram(program.id) : [];
    const scopeReleases = processId ? releases.filter(release =>
        release.origin?.processId === processId && release.origin.companyId === companyId
        && (!revision || release.origin.revision === revision)) : releases;
    const release = releaseFormMode === 'create' || showServer ? undefined
        : selectedReleaseId ? scopeReleases.find(item => item.id === selectedReleaseId)
        : scopeReleases.find(item => item.status !== 'released' && item.status !== 'cancelled')
            ?? scopeReleases[0];
    const criteria = release ? CriterionService.getByRelease(release.id) : [];
    const evaluations = release ? EvaluationService.getByRelease(release.id) : [];
    const goNoGo = criteria.length > 0 ? calculateGoNoGo(criteria, evaluations) : null;

    // --- Handlers: Releases ---
    const handleSaveRelease = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canWrite || (processId && !release)) return;
        try {
            const data = {
                name: fd.get('name') as string,
                version: release?.origin || release?.server_gate_id ? release.version : fd.get('version') as string,
                target_date: fd.get('target_date') as string,
                description: fd.get('description') as string,
                is_mandatory: fd.get('is_mandatory') === 'on',
            };
            if (releaseFormMode === 'create') {
                const r = ReleaseService.create({ ...data, program_id: program.id }, actor);
                setSelectedReleaseId(r.id);
            } else if (release && releaseFormMode === 'edit') {
                ReleaseService.update(release.id, data, actor);
                if (release.server_gate_id) setSyncFailure(release.id);
            }
            setReleaseFormMode(null); toast.success('Release saved.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleDeleteRelease = async () => {
        if (!release || !canWrite) return;
        if (release.server_gate_id) {
            toast.error('Linked release gates must be kept for traceability. Cancel the release to close it.');
            return;
        }
        const confirmed = await confirmAction({
            title: `Delete ${release.name}?`,
            message: 'This will also permanently delete all associated readiness criteria.',
            confirmLabel: 'Delete Release',
            destructive: true,
        });
        if (!confirmed) return;
        ReleaseService.delete(release.id);
        setSelectedReleaseId(null);
        setReleaseFormMode(null);
        toast.success('Release deleted.');
        refresh();
    };

    const serverGates = useQuery({
        queryKey: ['release-gates', companyId],
        enabled: authMode === 'backend_jwt' && Boolean(companyId),
        queryFn: () => releasesApi.list({ client_id: companyId! }),
        retry: false,
    });
    const serverGate = serverGates.data?.find(row => row.id === release?.server_gate_id && row.client_id === companyId
        && row.process_id === (release?.origin?.processId ?? null)
        && (!release?.origin || row.version === 'r' + release.origin.revision));
    const serverStatusGates = showServer && program && companyId ? (serverGates.data ?? []).filter(row =>
        row.client_id === companyId && (row.process_id === null || (processId && row.process_id === processId
            ? (!revision || row.version === 'r' + revision)
            : !processId && processes.data?.some(item => item.id === row.process_id && isProgramProcess(program, item, companyId)))))
        : [];
    const gateIsCurrent = serverGate && release && serverGate.is_mandatory === release.is_mandatory
        && criteria.length === serverGate.criteria.length
        && criteria.every(criterion => {
            const confirmed = serverGate.criteria.find(item => item.id === criterion.id);
            const evaluation = evaluations.find(item => item.criterion_id === criterion.id);
            return confirmed?.name === criterion.name && confirmed.description === criterion.description
                && confirmed.category === criterion.category && confirmed.required === criterion.required
                && confirmed.result === (evaluation?.result ?? 'not_evaluated')
                && confirmed.evidence === (evaluation?.evidence ?? '');
        });
    const origin = release?.origin;
    const revisionRecords = origin ? processTrace.forRevision(origin) : [];
    const relatedRisks = revisionRecords.filter(link => link.kind === 'risk');
    const relatedDecisions = revisionRecords.filter(link => link.kind === 'decision');

    async function sync(target: NonNullable<typeof release>, status?: ReleaseStatus) {
        if (!companyId || !canWrite || syncPendingId) return false;
        setSyncPendingId(target.id);
        setSyncFailure(null);
        try {
            await syncServerGate(companyId, target, { status });
            await queryClient.invalidateQueries({ queryKey: ['release-gates', companyId] });
            await queryClient.invalidateQueries({ queryKey: ['automation', 'factory-status'] });
            refresh();
            return true;
        } catch {
            setSyncFailure(target.id);
            toast.error('The server did not confirm the gate. Retry before advancing.');
            return false;
        } finally { setSyncPendingId(null); }
    }

    const handleUpdateReleaseStatus = async (status: ReleaseStatus) => {
        if (!release || !canWrite || syncPendingId || release.status === status) return;
        try {
            if (status === 'released' && (!goNoGo || !enforceGoNoGo(goNoGo.result).deploymentAllowed)) {
                toast.error('Evaluate all mandatory readiness criteria before releasing.');
                return;
            }
            if (status === 'released' && !await confirmAction({
                title: es ? 'Confirmar salida' : 'Confirm release',
                message: es ? `Registrar la salida de «${release.name}» · ${release.version}.`
                    : `Record the release of “${release.name}” · ${release.version}.`,
                confirmLabel: es ? 'Registrar salida' : 'Record release',
            })) return;
            if (authMode === 'backend_jwt' && !(await sync(release, status))) return;
            ReleaseService.updateStatus(release.id, status, actor);
            toast.success('Release status updated to ' + status.toUpperCase() + '.');
            refresh();
        } catch (err) { toast.error(err instanceof Error ? err.message : 'Failed to update release.'); }
    };

    // --- Handlers: Criteria ---
    const handleSaveCriterion = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!release) return;
        try {
            const data = {
                name: fd.get('name') as string,
                category: fd.get('category') as string,
                description: fd.get('description') as string,
                required: fd.get('required') === 'on',
            };
            if (editCriterionId) {
                CriterionService.update(editCriterionId, data, actor);
                setEditCriterionId(null);
            } else {
                CriterionService.create({ release_id: release.id, ...data }, actor);
                setShowCriterionForm(false);
            }
            if (release.server_gate_id) setSyncFailure(release.id);
            toast.success('Readiness criterion saved.');
            refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleDeleteCriterion = async (id: ID) => {
        const confirmed = await confirmAction({
            title: 'Delete Readiness Criterion?',
            message: 'Remove this readiness gate criterion from the release?',
            confirmLabel: 'Delete',
            destructive: true,
        });
        if (!confirmed) return;
        try {
            CriterionService.delete(id);
            if (release?.server_gate_id) setSyncFailure(release.id);
            toast.success('Criterion deleted.');
            refresh();
        } catch (err: any) {
            toast.error(err?.message || 'Cannot delete criterion.');
        }
    };

    const handleEvaluate = async (criterionId: ID, result: string) => {
        if (!release || syncPendingId) return;
        try {
            EvaluationService.evaluate({
                criterion_id: criterionId, release_id: release.id,
                result, evidence: (criteriaEvidence[criterionId] ?? evaluations.find(item => item.criterion_id === criterionId)?.evidence ?? '').trim(),
            }, actor);
            if (authMode === 'backend_jwt') await sync(release);
            refresh();
        } catch (err: any) {
            toast.error(err?.message || 'Cannot modify evaluation.');
        }
    };

    const handleRunPreReleaseAudit = async () => {
        if (!release) return;
        setAuditLoading(true);
        const evalByCrit = new Map(evaluations.map(ev => [ev.criterion_id, ev]));
        const payloadCriteria = criteria.map(c => ({
            name: c.name,
            category: c.category,
            required: c.required,
            result: evalByCrit.get(c.id)?.result ?? 'not_evaluated',
            evidence: evalByCrit.get(c.id)?.evidence ?? '',
        }));
        try {
            const res = await intelligenceApi.runPreReleaseAudit({
                gate_name: release.name,
                criteria: payloadCriteria,
                use_llm: true,
            });
            setAuditResult({ releaseId: release.id, ...res });
            toast.success(`Pre-Release Evidence Audit complete: ${res.computed_verdict}`);
        } catch {
            // Deterministic read-only fallback when backend is offline
            const blocking = payloadCriteria
                .filter(c => c.required && (c.result === 'fail' || c.result === 'not_evaluated'))
                .map(c => `${c.name} (${c.result})`);
            const conditional = payloadCriteria
                .filter(c => !c.required && (c.result === 'fail' || c.result === 'partial'))
                .map(c => `${c.name} (${c.result})`);
            const verdict: 'GO' | 'CONDITIONAL' | 'NO_GO' =
                payloadCriteria.length === 0 || blocking.length > 0
                    ? 'NO_GO'
                    : conditional.length > 0
                    ? 'CONDITIONAL'
                    : 'GO';
            setAuditResult({
                releaseId: release.id,
                gate_name: release.name,
                computed_verdict: verdict,
                can_auto_approve: false,
                verification_mode: 'deterministic_offline_evidence',
                blocking_criteria: blocking,
                conditional_criteria: conditional,
                evidence: [
                    {
                        check: 'Local Release Gate Checklist',
                        status: verdict === 'GO' ? 'pass' : 'fail',
                        detail: `${payloadCriteria.length} criterion/criteria checked (${blocking.length} blocking).`,
                    },
                    {
                        check: 'PostgreSQL Live Telemetry & PII Audit',
                        status: 'warn',
                        detail: 'Connect authenticated backend session to query 7d Zero-PII & 7 Circuit Breakers.',
                    },
                ],
                remediation_summary:
                    verdict === 'GO'
                        ? `All mandatory criteria in "${release.name}" passed local verification. Human sign-off required to promote.`
                        : `Release "${release.name}" is ${verdict}. Resolve ${blocking.length} mandatory blocker(s) before human sign-off.`,
            });
            toast.info('Backend unavailable — ran local deterministic Pre-Release audit.');
        } finally {
            setAuditLoading(false);
        }
    };

    return (
        <div className="releases-page" style={{ paddingBottom: '100px' }}>
            {/* Header and Program Selector */}
            <div className="page__header" style={{ marginBottom: 'var(--space-md)' }}>
                <div>
                    <h2 className="page__title">Release Pipeline</h2>
                    {authMode === 'backend_jwt' && release && (
                        <div role="status" className="text-sm">
                            {syncPendingId === release.id ? 'Synchronizing server decision…'
                                : syncFailure === release.id ? 'Server has not confirmed the latest evaluation.'
                                : serverGates.isError ? 'Server decision unavailable.'
                                : serverGates.isFetching ? 'Checking server decision…'
                                : serverGate && !gateIsCurrent ? 'Server Go/No-Go · ' + serverGate.go_no_go_result + ' · Local criteria pending sync.'
                                : serverGate ? 'Server Go/No-Go · ' + serverGate.go_no_go_result
                                : 'Server gate not linked.'}
                            {release.origin && <> · <Link to={processHref(release.origin, 'automation')}>
                                To-Be revision {release.origin.revision}</Link></>}
                            <button type="button" className="btn btn--secondary btn--sm"
                                disabled={!canWrite || Boolean(syncPendingId)} onClick={() => void sync(release)}>
                                Synchronize gate
                            </button>
                        </div>
                    )}
                    {release && criteria.length > 0 && (
                        <p className="text-sm">{criteria.filter(criterion => criterion.required
                            && evaluations.find(item => item.criterion_id === criterion.id)?.result !== 'pass').length}
                            {' '}{es ? 'requisitos obligatorios pendientes en la evaluación local' : 'mandatory requirements pending in the local evaluation'}
                        </p>
                    )}
                    {serverGate && (
                        <p className="text-sm">
                            {es ? 'Estado confirmado por el servidor' : 'Server-confirmed stage'} · {serverGate.status}
                            {origin && <> · <Link to={briefingHref(origin, serverGate.id)}>
                                {es ? 'Briefing ejecutivo de este gate' : 'Executive briefing for this gate'}
                            </Link></>}
                            {origin && serverGate.status === 'released' && serverGate.go_no_go_result !== 'NO_GO' && (
                                <> · <Link to={followUpHref('/communication', origin) + '&milestone=' + release!.id}>
                                    {es ? 'Preparar comunicado de salida' : 'Draft release update'}
                                </Link> · <Link to={followUpHref('/metrics', origin)}>
                                    {es ? 'Medir resultado' : 'Measure outcome'}
                                </Link></>
                            )}
                        </p>
                    )}
                    {relatedRisks.length > 0 && <div className="text-sm">
                        Related risks and mitigation evidence{' · '}
                        {relatedRisks.map((risk, index) => <React.Fragment key={risk.id}>
                            {index > 0 && ' · '}<Link to={traceHref(risk)}>{risk.label}</Link>
                            {' (' + MitigationService.getByRisk(risk.recordId as ID).filter(item => item.status !== 'completed').length
                                + (es ? ' mitigaciones pendientes)' : ' open mitigations)')}
                        </React.Fragment>)}
                    </div>}
                    {relatedDecisions.length > 0 && <div className="text-sm">
                        Decisions for this revision{' · '}
                        {relatedDecisions.map((decision, index) => <React.Fragment key={decision.id}>
                            {index > 0 && ' · '}<Link to={traceHref(decision)}>{decision.label}</Link>
                        </React.Fragment>)}
                    </div>}
                    <p className="page__subtitle">Ensure launch readiness using automated go/no-go scoring rules.</p>
                </div>
            </div>

            {programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">🚀</div>
                    <div className="empty-state__title">No programs yet</div>
                    <div className="empty-state__text">Create a program to start managing releases.</div>
                </div>
            ) : (
                <>
                    {showServer ? (
                        <section className="card">
                            <h3>{es ? 'Veredictos del servidor' : 'Server gate decisions'}</h3>
                            {serverGates.isError
                                ? <p role="status">{es ? 'El servidor no respondió.' : 'The server did not respond.'}</p>
                                : serverGates.isFetching || processes.isFetching
                                    ? <p role="status">{es ? 'Consultando el servidor…' : 'Checking the server…'}</p>
                                : serverStatusGates.length > 0
                                    ? <ul>{serverStatusGates.map(gate => (
                                        <li key={gate.id}>{gate.name} · {gate.version} · {gate.go_no_go_result} · {gate.status}</li>
                                    ))}</ul>
                                    : <p>{es ? 'No hay gates del servidor en este alcance.' : 'No server gates in this scope.'}</p>}
                            <Link to={'/releases?program=' + program?.id}>{es ? 'Volver a los gates del programa' : 'Back to program gates'}</Link>
                        </section>
                    ) : <>
                        <div className="toolbar follow-up-actions">
                            {scopeReleases.length > 0 && <label className="form-group">
                                Gate
                                <select className="form-select" value={release?.id ?? ''} onChange={event => {
                                    setSelectedReleaseId(event.target.value as ID);
                                    setReleaseFormMode(null);
                                }}>
                                    <option value="" disabled>{es ? 'Elige un gate' : 'Choose a gate'}</option>
                                    {scopeReleases.map(item => <option key={item.id} value={item.id}>{item.name} · {item.version}</option>)}
                                </select>
                            </label>}
                            {canWrite && !processId && <button className="btn btn--primary btn--sm" type="button"
                                onClick={() => setReleaseFormMode('create')}>{es ? 'Nuevo gate' : 'New gate'}</button>}
                            {processId && <Link to={'/releases?program=' + program?.id}>{es ? 'Ver gates del programa' : 'View program gates'}</Link>}
                        </div>
                        {!release && !releaseFormMode && <p role="status">{record
                            ? (es ? 'El gate vinculado no está disponible en este alcance.' : 'The linked gate is unavailable in this scope.')
                            : (es ? 'No hay gates para este alcance.' : 'There are no gates in this scope.')}</p>}
                        {scopeReleases.length > 0 && <details className="card">
                            <summary>{es ? 'Tablero e historial de gates' : 'Gate board and history'}</summary>
                            <div className="gate-board">
                                {RELEASE_STATUSES.map(status => (
                                    <section key={status}>
                                        <h4>{STATUS_ICONS[status]} {status.replace('_', ' ')}</h4>
                                        {scopeReleases.filter(item => item.status === status).map(item => (
                                            <button type="button" className="btn btn--secondary btn--sm" key={item.id}
                                                aria-pressed={release?.id === item.id} onClick={() => {
                                                    setSelectedReleaseId(item.id);
                                                    setReleaseFormMode(null);
                                                }}>{item.name} · {item.version}</button>
                                        ))}
                                    </section>
                                ))}
                            </div>
                        </details>}
                    </>}

                    {/* RELEASE FORMS (Create or Edit) */}
                    {releaseFormMode && (
                        <div className="card mb-lg" style={{ animation: 'slideUp 0.3s cubic-bezier(0.16, 1, 0.3, 1)', border: `1px solid ${releaseFormMode === 'create' ? 'var(--color-primary)' : 'var(--color-border)'}`, boxShadow: '0 20px 40px -10px rgba(0,0,0,0.3)', position: 'relative', overflow: 'hidden' }}>
                            <div style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '4px', background: 'var(--color-primary)' }} />
                            <div className="card__header" style={{ borderBottom: '1px solid var(--color-border)', background: 'var(--color-bg-secondary)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-md) var(--space-xl)' }}>
                                <h3 className="card__title" style={{ fontSize: '1.25rem' }}>
                                    {releaseFormMode === 'create' ? '✨ Create New Release' : '✏️ Edit Release Data'}
                                </h3>
                                {releaseFormMode === 'edit' && (
                                    <button type="button" className="btn btn--danger btn--sm" onClick={handleDeleteRelease}>🗑️ Delete Release</button>
                                )}
                            </div>
                            <form onSubmit={handleSaveRelease} style={{ padding: 'var(--space-xl)' }}>
                                <div className="form-row">
                                    <div className="form-group"><label className="form-label">Release Name *</label><input className="form-input" name="name" defaultValue={release?.name} required placeholder="e.g. Platform v3.0 Launch" autoFocus /></div>
                                    <div className="form-group"><label className="form-label">Version Target *</label><input className="form-input" name="version" defaultValue={release?.version} readOnly={Boolean(release?.origin || release?.server_gate_id)} required placeholder="e.g. 3.0.0" /></div>
                                    <div className="form-group"><label className="form-label">Expected Date *</label><input className="form-input" name="target_date" type="date" defaultValue={release?.target_date ? release.target_date.split('T')[0] : ''} required /></div>
                                </div>
                                <div className="form-group" style={{ marginTop: 'var(--space-md)' }}><label className="form-label">Description / Goals</label><textarea className="form-textarea" name="description" defaultValue={release?.description} placeholder="What are the key themes and objectives for this launch sequence?" rows={3} /></div>

                                <div className="form-group" style={{ marginTop: 'var(--space-md)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                    <input type="checkbox" id="is_mandatory" name="is_mandatory" defaultChecked={release?.is_mandatory || false} style={{ width: '16px', height: '16px', accentColor: 'var(--color-primary)' }} />
                                    <label htmlFor="is_mandatory" style={{ margin: 0, fontWeight: 600, color: 'var(--color-text-primary)' }}>Mandatory Pipeline (blocks Program Success status if not released)</label>
                                </div>

                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-md)', marginTop: 'var(--space-xl)' }}>
                                    <button type="button" className="btn btn--secondary" onClick={() => setReleaseFormMode(null)}>Discard</button>
                                    <button type="submit" className="btn btn--primary" style={{ paddingLeft: '32px', paddingRight: '32px', minWidth: '150px' }}>{releaseFormMode === 'create' ? 'Create' : 'Save Changes'}</button>
                                </div>
                            </form>
                        </div>
                    )}

                    {/* MAIN DASHBOARD */}
                    {release && !releaseFormMode && (
                        <div style={{ animation: 'fadeIn 0.3s ease' }}>
                            {/* Premium Status Module */}
                            <div style={{
                                position: 'relative', overflow: 'hidden', borderRadius: 'var(--radius-xl)',
                                border: `1px solid ${STAGE_COLORS[release.status]}40`, marginBottom: 'var(--space-xl)',
                                background: 'linear-gradient(180deg, var(--color-bg-secondary) 0%, var(--color-bg-primary) 100%)',
                                boxShadow: `0 12px 40px -12px ${STAGE_COLORS[release.status]}30, inset 0 1px 0 rgba(255,255,255,0.05)`
                            }}>
                                <div style={{ position: 'relative', zIndex: 1, padding: 'var(--space-2xl)', display: 'flex', gap: 'var(--space-2xl)', flexWrap: 'wrap' }}>

                                    {/* Left Info Pane */}
                                    <div style={{ flex: '1 1 350px', display: 'flex', flexDirection: 'column' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                            <div>
                                                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', padding: '6px 16px', background: `linear-gradient(90deg, ${STAGE_COLORS[release.status]}20, transparent)`, color: STAGE_COLORS[release.status], borderRadius: 'var(--radius-md)', fontSize: '12px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.15em', marginBottom: '24px', borderLeft: `3px solid ${STAGE_COLORS[release.status]}` }}>
                                                    <span style={{ fontSize: '14px' }}>{STATUS_ICONS[release.status]}</span>
                                                    Milestone: {release.status.replace('_', ' ')}
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)', marginBottom: '10px', flexWrap: 'wrap' }}>
                                                    <h3 style={{ fontSize: '1.6rem', fontWeight: 800, margin: 0, color: 'var(--color-text-primary)', letterSpacing: '-0.02em', lineHeight: 1.2 }}>{release.name}</h3>
                                                    <span className="badge" style={{ background: 'var(--color-bg-tertiary)', color: 'var(--color-text-secondary)', border: '1px solid var(--color-border)', fontSize: '12px', fontWeight: 700, padding: '3px 9px', borderRadius: '8px' }}>{/^[vr]/.test(release.version) ? release.version : `v${release.version}`}</span>
                                                </div>
                                                <div style={{ color: 'var(--color-text-secondary)', fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 500 }}>
                                                    <span style={{ opacity: 0.7 }}>📅</span> Target Date: <span style={{ color: 'var(--color-text-primary)' }}>{release.target_date ? new Date(release.target_date).toLocaleDateString(undefined, { weekday: 'short', year: 'numeric', month: 'long', day: 'numeric' }) : 'Unscheduled'}</span>
                                                </div>
                                            </div>
                                            <button disabled={!canWrite} onClick={() => setReleaseFormMode('edit')} className="btn btn--secondary btn--sm">✏️ Config</button>
                                        </div>

                                        {release.description && (
                                            <div style={{ marginTop: 'var(--space-xl)', padding: 'var(--space-lg)', background: 'rgba(0,0,0,0.2)', borderRadius: 'var(--radius-md)', borderLeft: '2px solid var(--color-primary)', color: 'var(--color-text-secondary)', lineHeight: 1.7, fontSize: '0.95rem' }}>
                                                {release.description}
                                            </div>
                                        )}

                                        <div style={{ marginTop: 'auto', paddingTop: 'var(--space-2xl)', display: 'flex', alignItems: 'center', gap: 'var(--space-md)' }}>
                                            <label style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--color-text-muted)' }}>{es ? 'Estado de salida' : 'Release stage'}</label>
                                            <div style={{ position: 'relative', display: 'inline-block' }}>
                                                <select
                                                    className="form-select"
                                                    style={{ width: 'auto', background: 'var(--color-bg-primary)', border: `1px solid ${STAGE_COLORS[release.status]}`, color: 'var(--color-text-primary)', fontWeight: 700, padding: '10px 40px 10px 16px', borderRadius: 'var(--radius-md)', cursor: 'pointer', appearance: 'none', boxShadow: `0 4px 10px ${STAGE_COLORS[release.status]}20`, transition: 'all 0.2s' }}
                                                    value={release.status} disabled={!canWrite || Boolean(syncPendingId)}
                                                        onChange={e => void handleUpdateReleaseStatus(e.target.value as ReleaseStatus)}
                                                >
                                                    {RELEASE_STATUSES.map(s => <option key={s} value={s} style={{ background: 'var(--color-bg-primary)', color: 'var(--color-text-primary)' }}>{STATUS_ICONS[s]} {s.replace('_', ' ')}</option>)}
                                                </select>
                                                <div style={{ position: 'absolute', right: '16px', top: '50%', transform: 'translateY(-50%)', pointerEvents: 'none', fontSize: '10px', color: 'var(--color-text-primary)', opacity: 0.7 }}>▼</div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Right Pane Go/No-Go Gauge */}
                                    <div style={{
                                        flex: '1 1 350px', background: 'rgba(0,0,0,0.3)', borderRadius: 'var(--radius-lg)',
                                        border: '1px solid rgba(255,255,255,0.05)', padding: 'var(--space-2xl)',
                                        display: 'flex', flexDirection: 'column', justifyContent: 'center', position: 'relative', overflow: 'hidden',
                                        boxShadow: 'inset 0 4px 20px rgba(0,0,0,0.2)'
                                    }}>
                                        {/* Radial soft background coloring */}
                                        {goNoGo && <div style={{ position: 'absolute', top: 0, left: '50%', transform: 'translate(-50%, -30%)', width: '200%', height: '250px', background: `radial-gradient(ellipse, ${GO_COLORS[goNoGo.result]}15 0%, transparent 60%)`, pointerEvents: 'none' }} />}

                                        {goNoGo ? (
                                            <div style={{ position: 'relative', zIndex: 1 }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 'var(--space-md)' }}>
                                                    <div>
                                                        <div style={{ fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--color-text-muted)', marginBottom: '4px' }}>{es ? 'Evaluación local' : 'Local estimate'}</div>
                                                        <div style={{ fontSize: '2.5rem', fontWeight: 900, color: GO_COLORS[goNoGo.result], display: 'flex', alignItems: 'center', gap: '10px', lineHeight: 1 }}>
                                                            <span>{goNoGo.result === 'GO' ? '🚀' : goNoGo.result === 'NO_GO' ? '🛑' : '⚠️'}</span>
                                                            {goNoGo.result.replace('_', ' ')}
                                                        </div>
                                                    </div>
                                                    <div style={{ textAlign: 'right' }}>
                                                        <div style={{ fontSize: '3rem', fontWeight: 900, color: 'var(--color-text-primary)', lineHeight: 0.9 }}>{goNoGo.passRate}<span style={{ fontSize: '1.5rem', color: 'var(--color-text-muted)', fontWeight: 700 }}>%</span></div>
                                                    </div>
                                                </div>

                                                <div style={{ height: '8px', background: 'var(--color-bg-tertiary)', borderRadius: '4px', overflow: 'hidden', marginBottom: 'var(--space-md)', border: '1px solid var(--color-border)' }}>
                                                    <div style={{
                                                        height: '100%', width: `${goNoGo.passRate}%`,
                                                        background: GO_COLORS[goNoGo.result],
                                                        borderRadius: '4px',
                                                        boxShadow: `0 0 10px ${GO_COLORS[goNoGo.result]}80`,
                                                        transition: 'width 1.2s cubic-bezier(0.2, 1, 0.4, 1)'
                                                    }} />
                                                </div>

                                                <div style={{ fontSize: '14px', color: 'var(--color-text-secondary)', lineHeight: 1.5, background: 'var(--color-bg-primary)', padding: '16px', borderRadius: 'var(--radius-md)', borderLeft: `4px solid ${GO_COLORS[goNoGo.result]}`, marginTop: '16px' }}>
                                                    {goNoGo.explanation.split('\n').map((line, i) => <React.Fragment key={i}>{line}{i !== goNoGo.explanation.split('\n').length - 1 && <br />}</React.Fragment>)}
                                                </div>
                                            </div>
                                        ) : (
                                            <div style={{ textAlign: 'center', color: 'var(--color-text-muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%' }}>
                                                <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: 'rgba(255,255,255,0.05)', display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '16px', fontSize: '24px' }}>📊</div>
                                                <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--color-text-primary)' }}>Awaiting signals</div>
                                                <div style={{ fontSize: '13px', marginTop: '4px' }}>Fill out the checklist below.</div>
                                            </div>
                                        )}
                                    </div>
                                </div>
                            </div>

                            {/* Phase 2B: Read-Only Pre-Release Go/No-Go Evidence Auditor */}
                            <details
                                className="card glass-panel"
                                style={{
                                    padding: 'var(--space-md) var(--space-lg)',
                                    marginBottom: 'var(--space-xl)',
                                    borderColor: 'rgba(56, 189, 248, 0.35)',
                                }}
                            >
                                <summary>{es ? 'Auditar evidencia de salida' : 'Audit release evidence'}</summary>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                                    <div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <strong style={{ fontSize: 14 }}>🔍 Pre-Release Go/No-Go Evidence Auditor</strong>
                                            <span className="badge badge--neutral">
                                                🔒 Read-Only Auditor — Cannot Auto-Approve
                                            </span>
                                        </div>
                                        <div className="text-xs text-muted" style={{ marginTop: 2 }}>
                                            Collects real PostgreSQL Zero-PII 7d logs, 7 Circuit Breakers, and heartbeat telemetry to explain blockers.
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        disabled={auditLoading}
                                        onClick={handleRunPreReleaseAudit}
                                    >
                                        {auditLoading ? 'Auditing Telemetry...' : '🔍 Audit Release Evidence'}
                                    </button>
                                </div>

                                {auditResult && auditResult.releaseId === release.id && (
                                    <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                            <span
                                                className="badge"
                                                style={{
                                                    background: `${GO_COLORS[auditResult.computed_verdict]}25`,
                                                    color: GO_COLORS[auditResult.computed_verdict],
                                                    border: `1px solid ${GO_COLORS[auditResult.computed_verdict]}55`,
                                                    fontWeight: 800,
                                                }}
                                            >
                                                Verdict: {auditResult.computed_verdict.replace('_', ' ')}
                                            </span>
                                            <span className={`badge ${auditResult.verification_mode === 'gemini_evidence_grounded' ? 'badge--success' : 'badge--neutral'}`}>
                                                {auditResult.verification_mode === 'gemini_evidence_grounded'
                                                    ? '✨ Borrador IA Verificado (Evidencia Real)'
                                                    : '📐 Cálculo Determinista'}
                                            </span>
                                        </div>

                                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 8 }}>
                                            {auditResult.evidence.map((ev, idx) => (
                                                <div
                                                    key={idx}
                                                    style={{
                                                        padding: 10,
                                                        borderRadius: 8,
                                                        background: 'var(--color-bg-tertiary)',
                                                        border: `1px solid ${
                                                            ev.status === 'pass'
                                                                ? 'rgba(16, 185, 129, 0.35)'
                                                                : ev.status === 'fail'
                                                                ? 'rgba(239, 68, 68, 0.45)'
                                                                : 'rgba(245, 158, 11, 0.35)'
                                                        }`,
                                                    }}
                                                >
                                                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>
                                                        {ev.status === 'pass' ? '✅ ' : ev.status === 'fail' ? '❌ ' : '⚠️ '}
                                                        {ev.check}
                                                    </div>
                                                    <div className="text-xs text-muted">{ev.detail}</div>
                                                </div>
                                            ))}
                                        </div>

                                        <div
                                            style={{
                                                padding: 12,
                                                borderRadius: 8,
                                                background: 'rgba(15, 23, 42, 0.45)',
                                                fontSize: 12,
                                                whiteSpace: 'pre-wrap',
                                                color: 'var(--color-text-secondary)',
                                            }}
                                        >
                                            {auditResult.remediation_summary}
                                        </div>
                                    </div>
                                )}
                            </details>

                            {/* Criteria List component */}
                            <div className="card" style={{ border: 'none', background: 'transparent', padding: 0, boxShadow: 'none' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginBottom: 'var(--space-lg)', padding: '0 4px' }}>
                                    <div>
                                        <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>Gate Requirements</h3>
                                        <div style={{ fontSize: '13px', color: 'var(--color-text-muted)', marginTop: '4px' }}>Criteria that must be met to clear this pipeline stage.</div>
                                    </div>
                                    <button className="btn btn--secondary btn--sm" style={{ background: 'var(--color-bg-primary)', border: '1px solid var(--color-border)', fontWeight: 700 }} onClick={() => { setEditCriterionId(null); setShowCriterionForm(true); }}>＋ Add Requirement</button>
                                </div>

                                {showCriterionForm && !editCriterionId && (
                                    <form onSubmit={handleSaveCriterion} style={{ padding: 'var(--space-xl)', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-primary)', marginBottom: 'var(--space-md)', boxShadow: '0 8px 30px rgba(0,0,0,0.1)' }}>
                                        <div className="form-row">
                                            <div className="form-group"><label className="form-label">Title *</label><input className="form-input" name="name" required placeholder="Security Sign-off" autoFocus /></div>
                                            <div className="form-group"><label className="form-label">Category</label><select className="form-select" name="category">{CRITERION_CATEGORIES.map(c => <option key={c} value={c}>{c}</option>)}</select></div>
                                        </div>
                                        <div className="form-group"><label className="form-label">Evidence / Success Definition</label><input className="form-input" name="description" placeholder="Link to passed pen-test report..." /></div>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)', marginTop: 'var(--space-lg)' }}>
                                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                                <input type="checkbox" name="required" defaultChecked style={{ accentColor: 'var(--color-primary)', width: '16px', height: '16px' }} />
                                                <span style={{ fontWeight: 600, fontSize: '13px' }}>Strict Requirement (No-Go if failed)</span>
                                            </label>
                                            <div style={{ flex: 1 }} />
                                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setShowCriterionForm(false)}>Discard</button>
                                            <button type="submit" className="btn btn--primary btn--sm">Save Form</button>
                                        </div>
                                    </form>
                                )}

                                {criteria.length === 0 ? (
                                    <div style={{ padding: '60px 20px', textAlign: 'center', background: 'rgba(255,255,255,0.02)', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-lg)' }}>
                                        <div style={{ fontSize: '2rem', marginBottom: '12px', opacity: 0.5 }}>📋</div>
                                        <div style={{ color: 'var(--color-text-primary)', fontWeight: 600, fontSize: '15px' }}>No requirements configured</div>
                                        <div style={{ color: 'var(--color-text-muted)', fontSize: '13px', marginTop: '4px' }}>Add criteria to start evaluating release readiness.</div>
                                    </div>
                                ) : (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                        {criteria.map(c => {
                                            const ev = evaluations.find(e => e.criterion_id === c.id);
                                            const result = ev?.result || 'not_evaluated';
                                            const isEditing = editCriterionId === c.id;

                                            if (isEditing) {
                                                return (
                                                    <form key={`edit-${c.id}`} onSubmit={handleSaveCriterion} style={{ padding: 'var(--space-xl)', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-lg)', border: '1px solid var(--color-primary)', boxShadow: '0 8px 30px rgba(0,0,0,0.1)' }}>
                                                        <div className="form-row">
                                                            <div className="form-group"><label className="form-label">Title *</label><input className="form-input" name="name" defaultValue={c.name} required autoFocus /></div>
                                                            <div className="form-group"><label className="form-label">Category</label><select className="form-select" name="category" defaultValue={c.category}>{CRITERION_CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}</select></div>
                                                        </div>
                                                        <div className="form-group"><label className="form-label">Evidence / Success Definition</label><input className="form-input" name="description" defaultValue={c.description} /></div>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)', marginTop: 'var(--space-lg)' }}>
                                                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}>
                                                                <input type="checkbox" name="required" defaultChecked={c.required} style={{ accentColor: 'var(--color-primary)', width: '16px', height: '16px' }} />
                                                                <span style={{ fontWeight: 600, fontSize: '13px' }}>Strict Requirement (No-Go if failed)</span>
                                                            </label>
                                                            <div style={{ flex: 1 }} />
                                                            <button type="button" className="btn btn--sm" style={{ color: 'var(--color-danger)', border: '1px dashed var(--color-danger)', background: 'transparent' }} onClick={() => handleDeleteCriterion(c.id)}>🗑️ Remove</button>
                                                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setEditCriterionId(null)}>Cancel</button>
                                                            <button type="submit" className="btn btn--primary btn--sm">Update</button>
                                                        </div>
                                                    </form>
                                                )
                                            }

                                            return (
                                                <div key={c.id} style={{
                                                    display: 'flex', alignItems: 'center', gap: 'var(--space-lg)',
                                                    padding: 'var(--space-lg) var(--space-xl)', borderRadius: 'var(--radius-lg)',
                                                    background: result === 'fail' ? 'rgba(239, 68, 68, 0.06)' : result === 'pass' ? 'rgba(16, 185, 129, 0.06)' : 'var(--color-bg-primary)',
                                                    border: `1px solid ${result === 'fail' ? 'rgba(239, 68, 68, 0.25)' : result === 'pass' ? 'rgba(16, 185, 129, 0.25)' : 'var(--color-border)'}`,
                                                    boxShadow: 'var(--shadow-sm)',
                                                    transition: 'border-color var(--transition-fast)'
                                                }}>

                                                    <div style={{
                                                        width: '36px', height: '36px', borderRadius: '50%',
                                                        background: result === 'fail' ? 'rgba(239, 68, 68, 0.1)' : result === 'pass' ? 'rgba(16, 185, 129, 0.1)' : 'var(--color-bg-secondary)',
                                                        border: `1px solid ${result === 'fail' ? 'rgba(239, 68, 68, 0.3)' : result === 'pass' ? 'rgba(16, 185, 129, 0.3)' : 'var(--color-border)'}`,
                                                        display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '14px'
                                                    }}>
                                                        {EVAL_ICONS[result]}
                                                    </div>

                                                    <div style={{ flex: 1 }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px', flexWrap: 'wrap' }}>
                                                            <span style={{ fontWeight: 700, color: 'var(--color-text-primary)', fontSize: '15px' }}>{c.name}</span>
                                                            <span className="badge" style={{ background: 'var(--color-bg-secondary)', border: '1px solid var(--color-border)', fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{c.category}</span>
                                                            {c.required && <span className="badge" style={{ color: '#f87171', border: '1px solid rgba(248,113,113,0.45)', fontSize: '10px', background: 'transparent', fontWeight: 800 }}>MANDATORY</span>}
                                                            <button type="button" onClick={() => setEditCriterionId(c.id)} className="btn btn--secondary btn--sm" style={{ marginLeft: 'auto', padding: '2px 8px', fontSize: '11px' }}>Edit Config</button>
                                                        </div>
                                                        <div style={{ fontSize: '12px', color: 'var(--color-text-secondary)' }}>
                                                            {c.description || <span style={{ fontStyle: 'italic', opacity: 0.5 }}>No evidence defined</span>}
                                                        </div>
                                                    </div>

                                                    <input className="form-input" aria-label={'Evidence for ' + c.name}
                                                        placeholder="Evidence or reference"
                                                        value={criteriaEvidence[c.id] ?? ev?.evidence ?? ''}
                                                        onChange={event => setCriteriaEvidence(prev => ({ ...prev, [c.id]: event.target.value }))} />
                                                    <div role="group" aria-label={`Evaluate ${c.name}`} style={{ display: 'flex', background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', padding: '2px' }}>
                                                        {EVALUATION_RESULTS.filter(r => r !== 'not_evaluated').map(r => {
                                                            const isActive = result === r;
                                                            return (
                                                                <button
                                                                    type="button" key={r} aria-pressed={isActive} onClick={() => handleEvaluate(c.id, r)}
                                                                    style={{
                                                                        border: 'none', background: isActive ? (r === 'pass' ? '#047857' : r === 'fail' ? '#b91c1c' : '#b45309') : 'transparent',
                                                                        color: isActive ? '#e9edf2' : 'var(--color-text-secondary)', padding: '6px 14px', fontSize: '11px', fontWeight: isActive ? 800 : 600,
                                                                        cursor: 'pointer', borderRadius: '4px', textTransform: 'uppercase', letterSpacing: '0.05em', transition: 'background-color var(--transition-fast), color var(--transition-fast)'
                                                                    }}
                                                                >
                                                                    {r}
                                                                </button>
                                                            );
                                                        })}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
