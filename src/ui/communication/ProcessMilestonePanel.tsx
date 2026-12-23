import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { automationApi, crmApi, releasesApi, sealedReportsApi } from '../../api/http-client';
import { CommEventService, StakeholderGroupService } from '../../api/communication/communication-service';
import { isProgramProcess } from '../../api/shared/program-process';
import { impactReadings } from '../../api/metrics/process-impact';
import { ReleaseService } from '../../api/releases/release-service';
import { followUpHref, processHref, processTrace, traceHref } from '../../api/shared/process-trace';
import { useAuth } from '../../domain/auth/auth-context';
import { useTranslation } from '../../i18n/I18nContext';
import type { Program } from '../../domain/shared/types';

export function ProcessMilestonePanel({ program, refresh }: { program: Program; refresh: (draftId: string) => void }) {
    const [params, setParams] = useSearchParams();
    const { company, currentUser } = useAuth();
    const { language } = useTranslation();
    const es = language === 'es';
    const [feedback, setFeedback] = useState('');
    const enabled = Boolean(company && (!program.client_id || program.client_id === company.id));
    const processes = useQuery({ queryKey: ['crm', 'processes', company?.id],
        queryFn: () => crmApi.listProcesses(company!.id), enabled });
    const options = processes.data?.filter(p => company && isProgramProcess(program, p, company.id)) ?? [];
    const process = options.find(row => row.id === params.get('process'));
    const currentRevision = process?.graph_revision ?? 1;
    const requestedRevision = Number(params.get('revision'));
    const revision = Number.isSafeInteger(requestedRevision) && requestedRevision > 0 ? requestedRevision : currentRevision;
    const historical = revision !== currentRevision;
    const origin = process && company ? { companyId: company.id, programId: program.id, processId: process.id, revision } : null;
    const reports = useQuery({ queryKey: ['reports', 'sealed', company?.id],
        queryFn: () => sealedReportsApi.list(company!.id), enabled: enabled && Boolean(process) });
    const serverGates = useQuery({ queryKey: ['release-gates', company?.id],
        queryFn: () => releasesApi.list({ client_id: company!.id }), enabled: enabled && Boolean(process), retry: false });
    const implementation = useQuery({ queryKey: ['automation', 'factory-status', process?.id],
        queryFn: () => automationApi.getFactoryStatus(process!.id), retry: false,
        enabled: enabled && !historical && process?.status === 'to_be_designed' });
    const canWrite = currentUser.role === 'admin' || currentUser.role === 'consultant';
    if (!company || !enabled) return null;
    const links = origin ? processTrace.forRevision(origin) : [];
    const milestones = links.filter(link => link.kind === 'report'
        && reports.data?.some(report => report.id === link.recordId && report.client_id === company.id))
        .map(link => ({ id: link.id as string, label: link.label, origin: link.origin, url: traceHref(link) }));
    const factory = implementation.data;
    const factoryIsCurrent = origin && !historical && factory?.graph_revision === revision;
    if (origin && factoryIsCurrent && factory.revision_approved) {
        milestones.push({ id: 'approval', label: es ? 'Diseño To-Be aprobado' : 'To-Be design approved',
            origin, url: processHref(origin) });
    }
    if (origin && factoryIsCurrent && factory.latest_status === 'deployed' && factory.latest_revision === revision) {
        milestones.push({ id: 'draft', label: es ? 'Borrador de implantación preparado' : 'Implementation draft prepared',
            origin, url: processHref(origin, 'automation') });
    }
    if (origin) {
        for (const release of ReleaseService.getByProgram(program.id)) {
            const serverGate = serverGates.data?.find(gate => gate.id === release.server_gate_id
                && gate.client_id === origin.companyId && gate.process_id === origin.processId
                && gate.version === 'r' + origin.revision && gate.status === 'released');
            if (serverGate?.go_no_go_result !== 'GO' && serverGate?.go_no_go_result !== 'CONDITIONAL') continue;
            const label = serverGate.go_no_go_result === 'CONDITIONAL'
                ? (es ? 'Salida condicional confirmada' : 'Conditional release confirmed')
                : (es ? 'Salida confirmada' : 'Release confirmed');
            milestones.push({ id: release.id, label: release.name + ' · ' + label, origin,
                url: followUpHref('/releases', origin) + '&record=' + release.id });
        }
        for (const reading of impactReadings.list(origin.companyId, origin.processId, revision)) {
            if (reading.origin.programId !== origin.programId) continue;
            milestones.push({ id: reading.id,
                label: (es ? 'Tiempo real medido' : 'Measured lead time') + ' · ' + reading.actual + ' min · ' + reading.measuredOn,
                origin, url: followUpHref('/metrics', origin) + '&record=' + reading.id });
        }
    }
    const groups = StakeholderGroupService.getByProgram(program.id);
    const requestedMilestone = params.get('milestone');
    const selectedMilestone = requestedMilestone ? milestones.find(item => item.id === requestedMilestone) : milestones[0];

    function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!canWrite || historical) return;
        const data = new FormData(event.currentTarget);
        const milestone = milestones.find(row => row.id === data.get('milestone'));
        const group = groups.find(row => row.id === data.get('audience'));
        if (!milestone || !group || !process) return;
        try {
            const draft = CommEventService.createMilestoneDraft({
                program_id: program.id, stakeholder_group_id: group.id,
                subject: process.name + ' · ' + milestone.label,
                body: [
                    process.name, (es ? 'Revisión ' : 'Revision ') + milestone.origin.revision,
                    milestone.label + ': ' + new URL(milestone.url, window.location.origin).href,
                ].join('\n'),
            }, currentUser.name);
            processTrace.record(milestone.origin, 'communication', draft.id, draft.subject, milestone.url);
            setFeedback(es ? 'Borrador guardado.' : 'Draft saved.');
            refresh(draft.id);
        } catch { setFeedback(es ? 'No se pudo guardar el borrador.' : 'Draft could not be saved.'); }
    }

    return (
        <section className="card" style={{ marginBottom: 'var(--space-lg)' }}>
            <h3 className="card__title">{es ? 'Comunicar un hito de proceso' : 'Communicate a process milestone'}</h3>
            <label>{es ? 'Proceso' : 'Process'}{' '}
                <select className="form-select" value={process?.id ?? ''} onChange={event => {
                    setParams(event.currentTarget.value ? { process: event.currentTarget.value, program: program.id } : { program: program.id });
                    setFeedback('');
                }}>
                    <option value="">{es ? 'Elige un proceso' : 'Choose a process'}</option>
                    {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
            </label>
            {origin && <p><Link to={processHref(origin)}>{es ? 'Abrir proceso' : 'Open process'} · r{revision}</Link>
                {historical && (es ? ' · Histórico' : ' · History')}</p>}
            {params.has('process') && !process && processes.isSuccess && (
                <p role="status">{es ? 'El proceso no pertenece a este programa.' : 'The process is outside this program.'}</p>
            )}
            {historical && milestones.length > 0 && (
                <ul>{milestones.map(milestone => <li key={milestone.id}><Link to={milestone.url}>{milestone.label}</Link></li>)}</ul>
            )}
            {origin && !milestones.length && <p role="status">{es ? 'No hay hitos confirmados para este proceso.' : 'There are no confirmed milestones for this process.'}</p>}
            {origin && requestedMilestone && !selectedMilestone && (
                <p role="status">{es ? 'El hito solicitado aún no está confirmado.' : 'The requested milestone is not confirmed.'}
                    {' · '}<Link to={followUpHref('/communication', origin)}>{es ? 'Ver otros hitos' : 'View other milestones'}</Link>
                </p>
            )}
            {canWrite && !historical && selectedMilestone && groups.length > 0 && (
                <form key={process?.id + '/' + revision} onSubmit={save} className="form-row">
                    <label className="form-group">{es ? 'Hito' : 'Milestone'}
                        <select name="milestone" className="form-select"
                            defaultValue={selectedMilestone.id}>
                            {milestones.map(row => <option key={row.id} value={row.id}>{row.label}</option>)}
                        </select>
                    </label>
                    <label className="form-group">{es ? 'Audiencia' : 'Audience'}
                        <select name="audience" className="form-select">
                            {groups.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                        </select>
                    </label>
                    <button className="btn btn--primary" type="submit">{es ? 'Preparar borrador' : 'Prepare draft'}</button>
                </form>
            )}
            {canWrite && !historical && milestones.length > 0 && groups.length === 0 && <p>{es ? 'Crea primero un grupo de destinatarios para el programa.' : 'Create a program audience group first.'}</p>}
            {feedback && <p role="status">{feedback}</p>}
        </section>
    );
}
