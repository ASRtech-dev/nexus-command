import { Link } from 'react-router-dom';
import { processTrace, traceHref } from '../../api/shared/process-trace';
import { useAuth } from '../../domain/auth/auth-context';
import { ProgramService } from '../../api/roadmap/program-team-service';
import { useTranslation } from '../../i18n/I18nContext';

export function ProcessTracePanel({ companyId, processId, revision, processProgramId, historical = false, published = false }: {
    companyId: string; processId: string; revision: number; processProgramId?: string | null; historical?: boolean; published?: boolean;
}) {
    const { language } = useTranslation();
    const { currentUser } = useAuth();
    const es = language === 'es';
    const records = processTrace.forProcess(companyId, processId)
        .filter(link => (!historical && !published) || link.origin.revision === revision)
        .sort((a, b) => b.origin.revision - a.origin.revision);
    const params = new URLSearchParams({ process: processId, revision: String(revision) });
    const program = ProgramService.getAll().find(entry =>
        (!entry.client_id || entry.client_id === companyId) && (entry.id === processProgramId || entry.process_ids?.includes(processId)));
    const programId = program?.id ?? records.find(record => record.origin.revision === revision)?.origin.programId;
    if (programId) params.set('program', programId);
    const decisionParams = new URLSearchParams(params);
    decisionParams.set('new', '1');
    return (
        <details key={String(published)} open={published || undefined} className="card" style={{ marginBottom: 'var(--space-md)' }}>
            <summary>{published
                ? (es ? `Registros vinculados a r${revision}` : `Records linked to r${revision}`)
                : (es ? 'Trabajo, decisiones y resultados vinculados' : 'Linked work, decisions and results')}</summary>
            <ul>
                {records.map(record => (
                    <li key={record.id}>
                        <Link to={traceHref(record)}>{record.label}</Link>
                        {' · '}{es ? 'Revisión' : 'Revision'} {record.origin.revision}
                    </li>
                ))}
            </ul>
            {!historical && <p>
                {currentUser.role !== 'viewer' && <>
                    <Link to={'/adr?' + decisionParams}>{es ? 'Registrar una decisión' : 'Record a decision'}</Link>
                    {' · '}
                </>}
                <Link to={'/risks?' + params}>{es ? 'Revisar riesgos' : 'Review risks'}</Link>
                {' · '}
                <Link to={'/releases?' + params}>Release Gates</Link>
                {' · '}
                <Link to={'/metrics?' + params}>{es ? 'Medir el impacto' : 'Measure impact'}</Link>
                {' · '}
                <Link to={'/communication?' + params}>{es ? 'Comunicar un hito' : 'Communicate a milestone'}</Link>
            </p>}
        </details>
    );
}
