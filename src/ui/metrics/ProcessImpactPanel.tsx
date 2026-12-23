import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import { crmApi, intelligenceApi } from '../../api/http-client';
import { isProgramProcess } from '../../api/shared/program-process';
import type { Program } from '../../domain/shared/types';
import { impactReadings } from '../../api/metrics/process-impact';
import { followUpHref, processHref, processTrace } from '../../api/shared/process-trace';
import { useAuth } from '../../domain/auth/auth-context';
import { useTranslation } from '../../i18n/I18nContext';

export function ProcessImpactPanel({ program }: { program: Program }) {
    const { company, currentUser } = useAuth();
    const { language } = useTranslation();
    const es = language === 'es';
    const [params, setParams] = useSearchParams();
    const [, setRefresh] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const processes = useQuery({
        queryKey: ['crm', 'processes', company?.id],
        queryFn: () => crmApi.listProcesses(company!.id),
        enabled: Boolean(company),
    });
    const options = processes.data?.filter(row => company && row.status === 'to_be_designed' && isProgramProcess(program, row, company.id)) ?? [];
    const process = options.find(row => row.id === params.get('process'));
    const revision = process?.graph_revision ?? 1;
    const historicalRevision = Number(params.get('revision'));
    const historical = Number.isSafeInteger(historicalRevision) && historicalRevision > 0 && historicalRevision !== revision;
    const displayedRevision = historical ? historicalRevision : revision;
    const comparison = useQuery({
        queryKey: ['process-impact-baseline', company?.id, process?.id, revision],
        queryFn: () => intelligenceApi.baselineComparison(process!.id),
        enabled: Boolean(process && !historical),
        retry: false,
    });
    const baseline = comparison.data;
    const canRecord = currentUser.role === 'admin' || currentUser.role === 'consultant';
    if (!company) return null;
    const origin = process ? { companyId: company.id, programId: program.id, processId: process.id, revision: displayedRevision } : null;
    const rows = process ? impactReadings.list(company.id, process.id, displayedRevision)
        .filter(row => row.origin.programId === program.id) : [];
    const linkedReading = rows.find(row => row.id === params.get('record'));
    const visibleRows = linkedReading ? [linkedReading, ...rows.filter(row => row !== linkedReading)] : rows;

    function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!company || !process || !baseline || baseline.to_be_graph_revision !== revision || historical || !canRecord) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        try {
            const origin = { companyId: company.id, programId: program.id, processId: process.id, revision };
            const reading = impactReadings.record({
                origin, baseline: baseline.as_is.lead_time_min, projection: baseline.to_be.lead_time_min,
                target: Number(data.get('target')), actual: Number(data.get('actual')),
                measuredOn: String(data.get('measuredOn')), evidence: String(data.get('evidence')).trim(),
                recordedBy: currentUser.name,
            });
            processTrace.record(origin, 'impact', reading.id, es ? 'Medición de tiempo real' : 'Measured lead time');
            form.reset();
            setRefresh(value => value + 1);
            setError(null);
        } catch { setError(es ? 'No se pudo guardar la medición.' : 'The measurement could not be saved.'); }
    }

    return (
        <section className="card" style={{ marginBottom: 'var(--space-lg)' }}>
            <h3 className="card__title">{es ? 'Impacto del proceso · tiempo total' : 'Process impact · lead time'}</h3>
            <label>{es ? 'Diseño To-Be' : 'To-Be design'}{' '}
                <select className="form-select" value={process?.id ?? ''} onChange={event => {
                    const id = event.currentTarget.value;
                    setParams(id ? { program: program.id, process: id } : { program: program.id });
                    setError(null);
                }}>
                    <option value="">{es ? 'Elige un proceso' : 'Choose a process'}</option>
                    {options.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
            </label>
            {processes.isError && <p role="status">{es ? 'No se pudieron cargar los procesos.' : 'Could not load processes.'}</p>}
            {params.has('process') && !process && processes.isSuccess && (
                <p role="status">{es ? 'El proceso no pertenece al programa seleccionado.' : 'The process is outside the selected program.'}</p>
            )}
            {origin && <p>
                <Link to={processHref(origin)}>{es ? 'Abrir diseño' : 'Open design'} · r{displayedRevision}</Link>
                {historical && (es ? ' · Histórico' : ' · History')}
                {rows.length > 0 && <> · <Link to={followUpHref('/communication', origin)}>
                    {es ? 'Comunicar un resultado' : 'Communicate an outcome'}
                </Link></>}
            </p>}
            {baseline && !historical && <p>
                {es ? 'Base As-Is' : 'As-Is baseline'} {baseline.as_is.lead_time_min} min
                {' · '}{es ? 'Proyección To-Be' : 'To-Be projection'} {baseline.to_be.lead_time_min} min
            </p>}
            {comparison.isError && <p role="status">{es ? 'El diseño no tiene una línea base comparable disponible.' : 'A comparable baseline is unavailable.'}</p>}
            {process && baseline && !historical && canRecord && (
                <form key={process.id + ':' + revision} onSubmit={save} className="form-row">
                    <label className="form-group">{es ? 'Objetivo (min)' : 'Target (min)'}
                        <input className="form-input" name="target" type="number" step="any" min="0" required />
                    </label>
                    <label className="form-group">{es ? 'Medición real (min)' : 'Actual (min)'}
                        <input className="form-input" name="actual" type="number" step="any" min="0" required />
                    </label>
                    <label className="form-group">{es ? 'Fecha de medición' : 'Measurement date'}
                        <input className="form-input" name="measuredOn" type="date" required />
                    </label>
                    <label className="form-group">{es ? 'Fuente o método' : 'Source or method'}
                        <input className="form-input" name="evidence" required maxLength={240} />
                    </label>
                    <button className="btn btn--primary" type="submit">{es ? 'Registrar medición' : 'Record measurement'}</button>
                </form>
            )}
            {error && <p role="alert">{error}</p>}
            {rows.length > 0 && <div className="table-wrapper">
                <table className="table"><thead><tr>
                    {(es ? ['Fecha', 'Base', 'Proyección', 'Objetivo', 'Real', 'Desviación del objetivo', 'Fuente']
                        : ['Date', 'Baseline', 'Projection', 'Target', 'Actual', 'Variance to target', 'Source'])
                        .map(label => <th key={label}>{label}</th>)}
                </tr></thead><tbody>
                    {visibleRows.map(row => <tr key={row.id} id={row.id} aria-current={row.id === params.get('record') ? 'true' : undefined}>
                        <td>{row.measuredOn}</td><td>{row.baseline} min</td><td>{row.projection} min</td>
                        <td>{row.target} min</td><td>{row.actual} min</td>
                        <td>{Number((row.actual - row.target).toFixed(2))} min</td><td>{row.evidence}</td>
                    </tr>)}
                </tbody></table>
            </div>}
        </section>
    );
}
