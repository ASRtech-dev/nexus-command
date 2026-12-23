import { useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    AlertTriangle,
    ArrowRight,
    CheckCircle2,
    ChevronDown,
    ClipboardCheck,
    Clock,
    Download,
    History,
    Loader2,
    RefreshCw,
    Rocket,
    XCircle,
} from 'lucide-react';
import { automationApi, type FactoryImplementationStatus } from '../../api/http-client';
import { ReleaseService } from '../../api/releases/release-service';
import { processDocumentsApi } from '../../api/process-documents';
import { useTranslation } from '../../i18n/I18nContext';
import { InfoPopover } from '../shared/components/InfoPopover';
import { GoLiveCard } from './GoLiveCard';
import './implementation-panel.css';

interface ProcessLike {
    id: string;
    name: string;
    status: string;
    graph_revision?: number;
    graph_nodes?: unknown[];
    approved_at?: string | null;
    approved_by?: string | null;
}

export interface ImplementationPanelProps {
    companyId: string;
    process: ProcessLike | null;
    /** Consultants and admins may request drafts; viewers only read the status. */
    canWrite: boolean;
    triggerPending: boolean;
    lastTriggerOutcome?: {
        processId: string;
        forwarded: boolean;
        detail: string;
        requestedAt: string;
    } | null;
    downloadingJson: boolean;
    onPrepareDraft: () => void;
    onDownloadDraftJson: () => void;
    onGoToDesign: () => void;
}

function computeLocalStepSummary(nodes: unknown[] | undefined) {
    const list = Array.isArray(nodes) ? nodes : [];
    let automated = 0;
    let hitl = 0;
    for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const n = raw as Record<string, unknown>;
        const action = String(n.lean_action ?? '').toUpperCase();
        const name = String(n.name ?? '').toLowerCase();
        if (action === 'HUMAN_IN_THE_LOOP' || name.includes('human in the loop') || name.includes('hitl')) {
            hitl += 1;
        } else if (Boolean(n.automated) || action.startsWith('AUTOMATE')) {
            automated += 1;
        }
    }
    return {
        total_steps: list.length,
        automated_steps: automated,
        hitl_steps: hitl,
        manual_steps: Math.max(0, list.length - automated - hitl),
    };
}

export function ImplementationPanel({
    companyId,
    process,
    canWrite,
    triggerPending,
    lastTriggerOutcome,
    downloadingJson,
    onPrepareDraft,
    onDownloadDraftJson,
    onGoToDesign,
}: ImplementationPanelProps) {
    const { language } = useTranslation();
    const es = language === 'es';
    const navigate = useNavigate();
    // Poll a pending draft at most 8 times after each request, counted from the query's own
    // update counter so the interval callback stays free of React state updates.
    const pollBaseRef = useRef(0);

    const isToBe = process?.status === 'to_be_designed';
    const revision = process?.graph_revision ?? 1;

    const queryClient = useQueryClient();
    const statusKey = ['automation', 'factory-status', process?.id];
    const statusQuery = useQuery<FactoryImplementationStatus>({
        queryKey: statusKey,
        queryFn: () => automationApi.getFactoryStatus(process!.id),
        enabled: Boolean(process?.id && typeof automationApi.getFactoryStatus === 'function'),
        retry: false,
        refetchInterval: query =>
            query.state.data?.latest_status === 'pending'
            && query.state.dataUpdateCount - pollBaseRef.current < 8
                ? 2500
                : false,
    });

    const sopQuery = useQuery({
        queryKey: ['process-sop', companyId, process?.id, revision],
        queryFn: () => processDocumentsApi.sop(process!.id),
        enabled: Boolean(companyId && process?.id),
        retry: false,
    });

    const data = statusQuery.data;
    const stepSummary = useMemo(
        () => data?.step_summary ?? computeLocalStepSummary(process?.graph_nodes),
        [data?.step_summary, process?.graph_nodes]
    );

    const latestSop = sopQuery.data?.versions?.[0];
    const sopApproved = Boolean(latestSop && latestSop.approved_at && !latestSop.stale);
    const revisionApproved = data ? data.revision_approved : Boolean(process?.approved_at);
    const approvedBy = data?.approved_by ?? process?.approved_by ?? null;
    const blockingGates = data?.blocking_gates ?? [];
    const linkedGate = blockingGates.length
        ? ReleaseService.getAll().find(release => release.server_gate_id === blockingGates[0].id)
        : undefined;
    const gateRoute = linkedGate
        ? '/releases?' + new URLSearchParams({ record: linkedGate.id, program: linkedGate.program_id })
        : '/releases';

    const scopedTrigger =
        lastTriggerOutcome && process && lastTriggerOutcome.processId === process.id
            ? lastTriggerOutcome
            : null;

    // Derive effective display status (backend truth first, graceful fallback to local trigger outcome)
    const effectiveStatus: FactoryImplementationStatus['latest_status'] = data
        ? data.latest_status
        : scopedTrigger
          ? scopedTrigger.forwarded
              ? 'pending'
              : 'queued_offline'
          : 'idle';

    const dateFmt = useMemo(
        () => new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' }),
        [language]
    );

    const statusBoxClass =
        effectiveStatus === 'deployed'
            ? 'impl-result-box--deployed'
            : effectiveStatus === 'blocked_no_go'
              ? 'impl-result-box--blocked'
              : effectiveStatus === 'not_deployed' || effectiveStatus === 'queued_offline'
                ? 'impl-result-box--warn'
                : effectiveStatus === 'pending'
                  ? 'impl-result-box--pending'
                  : '';

    const handleTriggerClick = () => {
        pollBaseRef.current = queryClient.getQueryState(statusKey)?.dataUpdateCount ?? 0;
        onPrepareDraft();
    };

    const historyActionLabel = (action: string) => {
        if (action === 'n8n_draft_deployed') return es ? 'Borrador creado (inactivo)' : 'Draft deployed (inactive)';
        if (action === 'deployment_blocked_no_go') return es ? 'Bloqueado por Release Gate (NO_GO)' : 'Blocked by Release Gate (NO_GO)';
        if (action === 'n8n_draft_not_deployed') return es ? 'No desplegado' : 'Not deployed';
        if (action === 'triggered_wf_e1') return es ? 'Solicitud enviada a automatización' : 'Draft requested';
        if (action === 'wf_e1_queued') return es ? 'Registrado (automatización no disponible)' : 'Queued (automation unavailable)';
        return action;
    };

    return (
        <div className="impl-layout">
            {/* Primary 2-Column Flow: Step 1 (Pre-flight Readiness) -> Step 2 (Prepare & Inspect Draft) */}
            <div className="impl-steps-grid">
                {/* STEP 1 OF 2: Pre-flight Readiness Checklist */}
                <section
                    className="card glass-panel discovery-step-card discovery-step-card--step1"
                    aria-label={es ? 'Paso 1: Comprobación previa' : 'Step 1: Pre-flight readiness'}
                >
                    <header className="discovery-step__header">
                        <div className="discovery-step__heading-group">
                            <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">1</span>
                            <div className="discovery-step__title-wrap">
                                <span className="discovery-step__eyebrow discovery-step__eyebrow--1">
                                    {es ? 'Paso 1 de 3' : 'Step 1 of 3'}
                                </span>
                                <h3 className="discovery-step__title">
                                    <ClipboardCheck size={18} color="#7dd3fc" aria-hidden="true" />
                                    <span>{es ? 'Comprobación previa' : 'Pre-flight readiness'}</span>
                                </h3>
                            </div>
                        </div>
                    </header>

                    <p className="discovery-step__guide discovery-step__guide--1">
                        {es ? (
                            <>
                                <strong>Qué compruebas aquí:</strong> confirma que tienes seleccionado un <strong>To-Be</strong> válido, que su revisión y SOP están listos y que ninguna puerta obligatoria <strong>Go/No-Go</strong> bloquea la implantación.
                            </>
                        ) : (
                            <>
                                <strong>What you check here:</strong> verify that a valid <strong>To-Be</strong> is selected, its revision and SOP are ready, and no mandatory <strong>Go/No-Go</strong> Release Gate is blocking rollout.
                            </>
                        )}
                    </p>

                    <div className="impl-checklist">
                        {/* Check 1: To-Be selected */}
                        <div className={`impl-check-row ${isToBe ? 'impl-check-row--ok' : 'impl-check-row--block'}`}>
                            <div className="impl-check-row__left">
                                <span className="impl-check-row__icon" aria-hidden="true">
                                    {isToBe
                                        ? <CheckCircle2 size={16} color="#34d399" />
                                        : <XCircle size={16} color="#f87171" />}
                                </span>
                                <div>
                                    <div className="impl-check-row__title">
                                        {es ? 'Diseño To-Be guardado' : 'Saved To-Be design'}
                                    </div>
                                    <div className="impl-check-row__meta">
                                        {isToBe && process
                                            ? `${process.name} · ${es ? 'Revisión' : 'Rev.'} ${revision} (${stepSummary.total_steps} ${es ? 'pasos' : 'steps'})`
                                            : es
                                              ? 'El proceso actual es As-Is. Selecciona o crea un To-Be en la pestaña 3.'
                                              : 'Active process is As-Is. Select or generate a To-Be in Tab 3 first.'}
                                    </div>
                                </div>
                            </div>
                            {!isToBe && (
                                <button type="button" className="btn btn--secondary btn--sm" onClick={onGoToDesign}>
                                    {es ? 'Ir a 3. To-Be' : 'Go to 3. To-Be'}
                                </button>
                            )}
                        </div>

                        {/* Check 2: Human approval of To-Be revision */}
                        <div className={`impl-check-row ${revisionApproved ? 'impl-check-row--ok' : 'impl-check-row--warn'}`}>
                            <div className="impl-check-row__left">
                                <span className="impl-check-row__icon" aria-hidden="true">
                                    {revisionApproved
                                        ? <CheckCircle2 size={16} color="#34d399" />
                                        : <AlertTriangle size={16} color="#fbbf24" />}
                                </span>
                                <div>
                                    <div className="impl-check-row__title">
                                        {es ? 'Aprobación humana de la revisión To-Be' : 'Human approval of To-Be revision'}
                                    </div>
                                    <div className="impl-check-row__meta">
                                        {revisionApproved
                                            ? `${es ? 'Aprobado por' : 'Approved by'} ${approvedBy ?? '—'}`
                                            : es
                                              ? 'Recomendado: aprueba la revisión en 3. Diseño To-Be antes de pasar a producción.'
                                              : 'Recommended: approve this revision in the Target design stage before rollout.'}
                                    </div>
                                </div>
                            </div>
                            <InfoPopover
                                align="end"
                                label={es ? 'Ayuda sobre aprobación de revisión' : 'Help for revision approval'}
                                title={es ? 'Aprobación del mapa To-Be' : 'To-Be map approval'}
                                body={es
                                    ? 'Puedes preparar un borrador desactivado para pruebas técnicas aunque la revisión esté en borrador, pero aprobarla primero garantiza trazabilidad ISO 9001.'
                                    : 'You can prepare an inactive draft for technical testing beforehand, though approving the To-Be revision first ensures ISO 9001 traceability.'}
                            />
                        </div>

                        {/* Check 3: Controlled SOP */}
                        <div className={`impl-check-row ${sopApproved ? 'impl-check-row--ok' : 'impl-check-row--warn'}`}>
                            <div className="impl-check-row__left">
                                <span className="impl-check-row__icon" aria-hidden="true">
                                    {sopApproved
                                        ? <CheckCircle2 size={16} color="#34d399" />
                                        : <AlertTriangle size={16} color="#fbbf24" />}
                                </span>
                                <div>
                                    <div className="impl-check-row__title">
                                        {es ? 'SOP operativo (ISO 9001)' : 'Operational SOP (ISO 9001)'}
                                    </div>
                                    <div className="impl-check-row__meta">
                                        {sopApproved && latestSop
                                            ? `${es ? 'SOP aprobado' : 'Approved SOP'} · v${latestSop.version}.0`
                                            : latestSop
                                              ? `${es ? 'SOP en borrador o desactualizado' : 'SOP in draft or outdated'} · v${latestSop.version}.0`
                                              : es
                                                ? 'Sin SOP generado aún (puedes redactarlo en 3. Diseño To-Be).'
                                                : 'No SOP drafted yet (available in the Target design & SOP stage).'}
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Check 4: Mandatory Go/No-Go Release Gates */}
                        <div className={`impl-check-row ${data && blockingGates.length === 0 ? 'impl-check-row--ok' : 'impl-check-row--block'}`}>
                            <div className="impl-check-row__left">
                                <span className="impl-check-row__icon" aria-hidden="true">
                                    {data && blockingGates.length === 0
                                        ? <CheckCircle2 size={16} color="#34d399" />
                                        : <XCircle size={16} color="#f87171" />}
                                </span>
                                <div>
                                    <div className="impl-check-row__title">
                                        {es ? 'Puertas Go/No-Go (Release Gates)' : 'Go/No-Go Release Gates'}
                                    </div>
                                    <div className="impl-check-row__meta">
                                        {!data
                                            ? es ? 'Estado del servidor sin confirmar.' : 'Server status unconfirmed.'
                                            : blockingGates.length === 0
                                            ? es
                                              ? 'Sin bloqueos obligatorios en estado NO_GO.'
                                              : 'No mandatory gates currently in NO_GO.'
                                            : `${es ? 'Bloqueado por:' : 'Blocked by:'} ${blockingGates.map(g => g.name).join(', ')}`}
                                    </div>
                                </div>
                            </div>
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                onClick={() => navigate(gateRoute)}
                            >
                                {es ? 'Releases →' : 'Releases →'}
                            </button>
                        </div>
                    </div>

                    {/* Step breakdown pills */}
                    {isToBe && (
                        <div className="impl-step-summary">
                            <span className="badge badge--neutral tabular-nums">
                                {stepSummary.total_steps} {es ? 'pasos totales' : 'total steps'}
                            </span>
                            <span className="badge badge--informs tabular-nums">
                                {stepSummary.automated_steps} {es ? 'automatizados' : 'automated'}
                            </span>
                            <span className="badge badge--warning tabular-nums">
                                {stepSummary.hitl_steps} HITL
                            </span>
                            <span className="badge badge--neutral tabular-nums">
                                {stepSummary.manual_steps} {es ? 'manuales' : 'manual'}
                            </span>
                        </div>
                    )}
                </section>

                {/* STEP 2 OF 2: Prepare Draft & Live Deployment Status */}
                <section
                    className="card glass-panel discovery-step-card discovery-step-card--step2"
                    aria-label={es ? 'Paso 2: Preparar y verificar borrador' : 'Step 2: Prepare & verify draft'}
                >
                    <header className="discovery-step__header">
                        <div className="discovery-step__heading-group">
                            <span className="discovery-step__number-pill discovery-step__number-pill--2" aria-hidden="true">2</span>
                            <div className="discovery-step__title-wrap">
                                <span className="discovery-step__eyebrow discovery-step__eyebrow--2">
                                    {es ? 'Paso 2 de 3' : 'Step 2 of 3'}
                                </span>
                                <h3 className="discovery-step__title">
                                    <Rocket size={18} color="#6ee7b7" aria-hidden="true" />
                                    <span>{es ? 'Preparar y comprobar borrador' : 'Prepare & verify automation draft'}</span>
                                </h3>
                            </div>
                        </div>

                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={statusQuery.isFetching || !process}
                            title={es ? 'Actualizar estado real del borrador' : 'Refresh real draft status'}
                            onClick={() => void statusQuery.refetch()}
                        >
                            <span className="meth-btn-content">
                                <RefreshCw size={13} className={statusQuery.isFetching ? 'spin' : undefined} aria-hidden="true" />
                                <span>{es ? 'Actualizar' : 'Refresh'}</span>
                            </span>
                        </button>
                    </header>

                    <p className="discovery-step__guide discovery-step__guide--2">
                        {es ? (
                            <>
                                <strong>Qué ocurre al pulsar Preparar borrador:</strong> Nexus valida el grafo y las puertas Go/No-Go, compila tu <strong>To-Be (Rev. {revision})</strong> a un flujo desactivado (<code>active: false</code>) y muestra abajo el resultado real (ID creado, bloqueo o motivo).
                            </>
                        ) : (
                            <>
                                <strong>What happens when you click Prepare draft:</strong> Nexus validates the graph and Go/No-Go gates, compiles your <strong>To-Be (Rev. {revision})</strong> into an inactive workflow (<code>active: false</code>), and displays the real outcome below.
                            </>
                        )}
                    </p>

                    <button
                        type="button"
                        className="btn btn--primary btn--full"
                        disabled={!canWrite || !isToBe || triggerPending}
                        title={canWrite ? undefined : es ? 'Requiere rol de consultor o administrador' : 'Requires a consultant or admin role'}
                        onClick={handleTriggerClick}
                    >
                        <span className="meth-btn-content">
                            {triggerPending
                                ? <Loader2 size={15} className="spin" aria-hidden="true" />
                                : <Rocket size={15} aria-hidden="true" />}
                            <span>
                                {triggerPending
                                    ? es ? 'Enviando solicitud…' : 'Preparing draft…'
                                    : es ? 'Preparar borrador' : 'Prepare draft'}
                            </span>
                        </span>
                    </button>

                    {/* Real Outcome Card (replaces the old empty space!) */}
                    <div className={`impl-result-box ${statusBoxClass}`} role="status">
                        <div className="impl-result-box__head">
                            <span className="impl-result-box__status">
                                {effectiveStatus === 'deployed' && <CheckCircle2 size={16} color="#34d399" aria-hidden="true" />}
                                {effectiveStatus === 'pending' && <Loader2 size={16} color="#7dd3fc" className="spin" aria-hidden="true" />}
                                {effectiveStatus === 'blocked_no_go' && <XCircle size={16} color="#f87171" aria-hidden="true" />}
                                {(effectiveStatus === 'not_deployed' || effectiveStatus === 'queued_offline') && (
                                    <AlertTriangle size={16} color="#fbbf24" aria-hidden="true" />
                                )}
                                {effectiveStatus === 'idle' && <Clock size={16} color="#94a3b8" aria-hidden="true" />}

                                <span>
                                    {effectiveStatus === 'deployed'
                                        ? es ? 'Borrador creado (desactivado)' : 'Automation draft created (inactive)'
                                        : effectiveStatus === 'pending'
                                          ? es ? 'Solicitud recibida · Procesando borrador…' : 'Draft request received · Processing…'
                                          : effectiveStatus === 'blocked_no_go'
                                            ? es ? 'Bloqueado por Release Gate (NO_GO)' : 'Blocked by Release Gate (NO_GO)'
                                            : effectiveStatus === 'not_deployed'
                                              ? es ? 'Borrador no desplegado' : 'Draft was not deployed'
                                              : effectiveStatus === 'queued_offline'
                                                ? es ? 'Automatización no disponible' : 'Automation engine unavailable'
                                                : es ? 'Sin borrador generado todavía' : 'No draft prepared yet'}
                                </span>
                            </span>

                            {effectiveStatus === 'deployed' && (
                                <span className="badge badge--success" style={{ fontSize: '10px' }}>
                                    active: false
                                </span>
                            )}
                        </div>

                        <p className="impl-result-box__desc">
                            {effectiveStatus === 'deployed' ? (
                                es
                                    ? 'El borrador del flujo se ha guardado desactivado para revisión técnica. No se ejecutará en producción hasta que un responsable lo revise y apruebe las puertas Go/No-Go.'
                                    : 'The workflow draft has been saved in inactive mode for technical review. Nothing runs in production until reviewed and cleared through Go/No-Go.'
                            ) : effectiveStatus === 'pending' ? (
                                es
                                    ? 'La automatización recibió la petición y está compilando el borrador y comprobando las puertas Go/No-Go. El resultado se actualizará aquí automáticamente (o pulsa Actualizar).'
                                    : 'The automation engine accepted the request and is compiling the draft and verifying Go/No-Go gates. This panel refreshes automatically (or click Refresh).'
                            ) : effectiveStatus === 'blocked_no_go' ? (
                                data?.latest_reason ??
                                (es
                                    ? 'Una o más puertas obligatorias están en NO_GO. Resuelve los requisitos pendientes en Release Gates y vuelve a intentarlo.'
                                    : 'One or more mandatory gates are in NO_GO. Resolve the open items in Release Gates and try again.')
                            ) : effectiveStatus === 'not_deployed' || effectiveStatus === 'queued_offline' ? (
                                data?.latest_reason ??
                                scopedTrigger?.detail ??
                                (es
                                    ? 'No se pudo publicar el borrador automáticamente. Puedes descargar el archivo JSON del borrador abajo o avisar al administrador.'
                                    : 'Could not publish the draft automatically. You can still download the draft JSON below or contact your administrator.')
                            ) : es ? (
                                'Cuando pulses Preparar borrador arriba, aquí verás el estado real de compilación, el ID del borrador generado o cualquier bloqueo detectado.'
                            ) : (
                                'Once you click Prepare draft above, this panel shows the real compilation outcome, created draft ID, or any gate block.'
                            )}
                        </p>

                        {(data?.latest_workflow_id || data?.latest_revision || data?.latest_at) && (
                            <div className="impl-result-box__meta">
                                {data.latest_workflow_id && (
                                    <span>
                                        {es ? 'ID borrador:' : 'Draft ID:'}{' '}
                                        <span className="impl-result-box__mono">{data.latest_workflow_id}</span>
                                    </span>
                                )}
                                {data.latest_revision !== null && (
                                    <span>
                                        {es ? 'Revisión:' : 'Revision:'} Rev. {data.latest_revision}
                                    </span>
                                )}
                                {data.latest_actor && (
                                    <span>
                                        {es ? 'Solicitado por:' : 'By:'} {data.latest_actor}
                                    </span>
                                )}
                                {data.latest_at && <span>{dateFmt.format(new Date(data.latest_at))}</span>}
                            </div>
                        )}
                    </div>

                    <div className="impl-actions-row">
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={!canWrite || !isToBe || downloadingJson}
                            title={canWrite ? undefined : es ? 'Requiere rol de consultor o administrador' : 'Requires a consultant or admin role'}
                            onClick={onDownloadDraftJson}
                        >
                            <span className="meth-btn-content">
                                {downloadingJson
                                    ? <Loader2 size={13} className="spin" aria-hidden="true" />
                                    : <Download size={13} aria-hidden="true" />}
                                <span>{es ? 'Descargar JSON del borrador' : 'Download Draft JSON'}</span>
                            </span>
                        </button>
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            onClick={() => navigate('/releases')}
                        >
                            <span className="meth-btn-content">
                                <span>{es ? 'Abrir Release Gates (Go/No-Go)' : 'Open Release Gates (Go/No-Go)'}</span>
                                <ArrowRight size={13} aria-hidden="true" />
                            </span>
                        </button>
                    </div>
                </section>
            </div>
            {process && isToBe && <GoLiveCard processId={process.id} processName={process.name} revision={revision} />}

            {/* Audit History of Draft Requests for this Process */}
            {data && data.history.length > 0 && (
                <details className="card glass-panel impl-history-card">
                    <summary className="impl-history-card__summary">
                        <span className="meth-btn-content">
                            <History size={15} color="#c7d2fe" aria-hidden="true" />
                            <span>
                                {es
                                    ? `Historial de solicitudes de borrador (${data.history.length})`
                                    : `Draft request history (${data.history.length})`}
                            </span>
                        </span>
                        <ChevronDown size={15} aria-hidden="true" />
                    </summary>
                    <ul className="impl-history-list">
                        {data.history.map((item, idx) => (
                            <li key={`${item.created_at}-${idx}`} className="impl-history-item">
                                <div className="impl-history-item__left">
                                    <span
                                        className={`badge ${
                                            item.status === 'deployed'
                                                ? 'badge--success'
                                                : item.status === 'blocked_no_go'
                                                  ? 'badge--danger'
                                                  : item.status === 'not_deployed' || item.status === 'queued_offline'
                                                    ? 'badge--warning'
                                                    : 'badge--informs'
                                        }`}
                                        style={{ fontSize: '10px' }}
                                    >
                                        {historyActionLabel(item.action)}
                                    </span>
                                    {item.graph_revision !== null && (
                                        <span className="text-xs text-muted">Rev. {item.graph_revision}</span>
                                    )}
                                    {item.workflow_id && (
                                        <span className="impl-result-box__mono text-xs">#{item.workflow_id}</span>
                                    )}
                                    {item.reason && <span className="text-xs text-muted">{item.reason}</span>}
                                </div>
                                <div className="impl-history-item__right">
                                    {item.actor} · {dateFmt.format(new Date(item.created_at))}
                                </div>
                            </li>
                        ))}
                    </ul>
                </details>
            )}
        </div>
    );
}
