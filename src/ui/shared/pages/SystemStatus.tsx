import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiClient, automationApi, healthApi, privacyApi } from '../../../api/http-client';
import { useTranslation } from '../../../i18n/I18nContext';

async function loadWorkflowsStatus() {
    const { data } = await apiClient.GET('/api/v1/automation/system-status');
    if (!data) throw new Error('Workflow status unavailable');
    return data;
}

export function SystemStatus({ companyId }: { companyId?: string }) {
    const { language } = useTranslation();
    const es = language === 'es';
    const [expanded, setExpanded] = useState(false);
    const [showDetails, setShowDetails] = useState(false);
    const [downloadError, setDownloadError] = useState(false);
    const system = useQuery({
        queryKey: ['automation', 'system-status', companyId],
        queryFn: loadWorkflowsStatus, enabled: expanded, refetchInterval: 30_000, retry: false,
    });
    const health = useQuery({
        queryKey: ['system', 'health'], queryFn: healthApi.getHealth, enabled: expanded, retry: false,
    });
    const workflows = useQuery({
        queryKey: ['automation', 'workflows'], queryFn: automationApi.listWorkflows,
        enabled: expanded && showDetails, retry: false,
    });
    const audit = useQuery({
        queryKey: ['privacy', 'audit-logs', companyId], queryFn: () => privacyApi.listAuditLogs(15),
        enabled: expanded && showDetails, retry: false,
    });
    const deploy = useMutation({ mutationFn: (id: string) => automationApi.deployWorkflow(id) });
    const timestamp = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });

    async function downloadWorkflow(key: string, filename: string) {
        setDownloadError(false);
        try {
            const json = await automationApi.downloadWorkflowJson(key);
            const url = URL.createObjectURL(new Blob([JSON.stringify(json, null, 2)], { type: 'application/json' }));
            const link = document.createElement('a');
            link.href = url;
            link.download = filename;
            link.click();
            URL.revokeObjectURL(url);
        } catch {
            setDownloadError(true);
        }
    }

    return (
        <details className="card glass-panel" style={{ marginBottom: 'var(--space-lg)' }}
            onToggle={event => setExpanded(event.currentTarget.open)}
        >
            <summary><strong>{es ? 'Estado del sistema' : 'System status'}</strong></summary>
            {expanded && (
                <div style={{ marginTop: 'var(--space-md)' }}>
                    {health.data && (
                        <p>
                            API: {health.data.status} · PostgreSQL: {health.data.checks.database.status}
                            {' · '}n8n: {health.data.checks.n8n.status} · {health.data.privacy_mode}
                        </p>
                    )}
                    {system.isPending && <p role="status">{es ? 'Consultando el estado…' : 'Checking status…'}</p>}
                    {(system.isError || health.isError) && (
                        <p role="status">{es ? 'Parte del estado no está disponible.' : 'Some status information is unavailable.'}</p>
                    )}
                    {system.data && (
                        <>
                            <p>
                                {es ? 'Último latido' : 'Last heartbeat'}{' · '}
                                {system.data.last_heartbeat ? timestamp.format(new Date(system.data.last_heartbeat)) : '—'}
                                {' · '}{system.data.circuit_breakers.telemetry_events_24h}{' '}
                                {es ? 'eventos en 24 h' : 'events in 24 h'}
                            </p>
                            <h3 className="card__title">Circuit breakers</h3>
                            <ul>
                                {system.data.circuit_breakers.breakers.map(breaker => (
                                    <li key={String(breaker.id)}>
                                        <strong>{String(breaker.name)}</strong>{' · '}
                                        {breaker.triggered
                                            ? es ? 'Activo' : 'Tripped'
                                            : breaker.severity === 'unmeasured'
                                                ? es ? 'Sin medición' : 'Unmeasured'
                                                : es ? 'Normal' : 'Clear'}
                                        {' · '}{String(breaker.signal)}
                                    </li>
                                ))}
                            </ul>
                            <h3 className="card__title">{es ? 'Últimos errores de workflows' : 'Recent workflow errors'}</h3>
                            {system.data.recent_errors.length ? (
                                <ul>
                                    {system.data.recent_errors.map((event, index) => (
                                        <li key={`${event.workflow}:${event.occurred_at}:${index}`}>
                                            {event.workflow} · <time dateTime={event.occurred_at}>
                                                {timestamp.format(new Date(event.occurred_at))}
                                            </time>
                                        </li>
                                    ))}
                                </ul>
                            ) : <p>{es ? 'Sin errores registrados.' : 'No recorded errors.'}</p>}
                        </>
                    )}
                    <details onToggle={event => setShowDetails(event.currentTarget.open)}>
                        <summary>{es ? 'Definiciones de workflows y auditoría de IA' : 'Workflow definitions and AI audit'}</summary>
                        {workflows.isError || audit.isError || downloadError || deploy.isError
                            ? <p role="status">{es ? 'No se pudo completar la consulta o acción.' : 'The request could not be completed.'}</p>
                            : null}
                        <ul>
                            {workflows.data?.map(workflow => (
                                <li key={workflow.key}>
                                    {workflow.name}{' '}
                                    <button type="button" className="btn btn--secondary btn--sm"
                                        onClick={() => void downloadWorkflow(workflow.key, workflow.filename)}
                                    >
                                        {es ? 'Descargar JSON' : 'Download JSON'}
                                    </button>{' '}
                                    <button type="button" className="btn btn--secondary btn--sm"
                                        onClick={() => deploy.mutate(workflow.key)} disabled={deploy.isPending}
                                    >
                                        {es ? 'Importar borrador' : 'Import draft'}
                                    </button>
                                </li>
                            ))}
                        </ul>
                        {deploy.data && <p role="status">{deploy.data.reason}</p>}
                        {audit.data?.length ? (
                            <div className="table-wrapper">
                                <table className="table">
                                    <caption>{es ? 'Últimas llamadas a IA' : 'Recent AI calls'}</caption>
                                    <thead><tr>
                                        <th>{es ? 'Operación' : 'Operation'}</th>
                                        <th>{es ? 'Estado' : 'Status'}</th>
                                        <th>SHA-256</th>
                                    </tr></thead>
                                    <tbody>
                                        {audit.data.map(log => <tr key={log.id}>
                                            <td>{log.operation}</td>
                                            <td>{log.status}</td>
                                            <td><code>{log.payload_sha256.slice(0, 14)}…</code></td>
                                        </tr>)}
                                    </tbody>
                                </table>
                            </div>
                        ) : null}
                    </details>
                </div>
            )}
        </details>
    );
}
