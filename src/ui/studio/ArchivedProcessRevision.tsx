import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { crmApi } from '../../api/http-client';
import { reconstructVersions } from '../../domain/process/graph-change-log';
import { normalizeGraph } from '../../domain/process/to-be-graph';
import { useTranslation } from '../../i18n/I18nContext';
import { ProcessFlowCanvas } from './ProcessFlowCanvas';
import { ProcessTracePanel } from './ProcessTracePanel';

export function ArchivedProcessRevision({ companyId, process, revision }: {
    companyId: string;
    process: Awaited<ReturnType<typeof crmApi.listProcesses>>[number];
    revision: number;
}) {
    const { language } = useTranslation();
    const es = language === 'es';
    const currentRevision = process.graph_revision ?? 1;
    const revisions = useQuery({
        queryKey: ['process-graph-revisions', companyId, process.id, currentRevision],
        queryFn: () => crmApi.listGraphRevisions(process.id),
        enabled: process.status === 'to_be_designed' && revision < currentRevision,
        retry: false,
    });
    const historical = reconstructVersions(
        normalizeGraph(process.graph_nodes, process.graph_edges), currentRevision, revisions.data ?? [],
    ).find(version => version.revision === revision);
    const currentHref = '/studio?' + new URLSearchParams({ process: process.id, revision: String(currentRevision) });

    return (
        <section className="page">
            <header className="page__header">
                <h1 className="page__title">{process.name} · r{revision}</h1>
                <Link className="btn btn--secondary" to={currentHref}>
                    {es ? 'Abrir revisión vigente' : 'Open current revision'} · r{currentRevision}
                </Link>
            </header>
            {revisions.isFetching && !historical ? (
                <p role="status">{es ? 'Cargando revisión…' : 'Loading revision…'}</p>
            ) : historical ? (
                <>
                    <p role="status">{es ? 'Revisión histórica · solo lectura' : 'Historical revision · read-only'}</p>
                    <ProcessFlowCanvas processName={process.name} status={process.status} groupFlowViews
                        rawNodes={historical.graph.nodes} rawEdges={historical.graph.edges} />
                </>
            ) : (
                <p role="status">{es ? 'No se pudo recuperar el mapa de esta revisión.' : 'The map for this revision could not be recovered.'}</p>
            )}
            <ProcessTracePanel companyId={companyId} processId={process.id} revision={revision} historical />
        </section>
    );
}
