import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../../../i18n/I18nContext';
import { useFollowUpProgram } from './useFollowUpProgram';

export function ProgramFollowUp({ children }: { children: ReactNode }) {
    const { language } = useTranslation();
    const es = language === 'es';
    const { pathname } = useLocation();
    const { program, programs, params, selectProgram } = useFollowUpProgram();
    const scope = new URLSearchParams();
    if (program) scope.set('program', program.id);
    const process = params.get('process');
    if (program && process) {
        scope.set('process', process);
        const revision = params.get('revision');
        if (revision) scope.set('revision', revision);
    }
    const views = [
        { path: '/risks', label: es ? 'Riesgos' : 'Risks' },
        { path: '/releases', label: 'Release Gates' },
        { path: '/metrics', label: es ? 'Métricas' : 'Metrics' },
        { path: '/communication', label: es ? 'Comunicación' : 'Communication' },
    ];

    return (
        <>
            <section className="card program-follow-up" aria-label={es ? 'Seguimiento del programa' : 'Program follow-up'}>
                <div className="toolbar">
                    <label className="form-group">
                        {es ? 'Programa' : 'Program'}
                        <select className="form-select" value={program?.id ?? ''} onChange={event => selectProgram(event.target.value)}>
                            <option value="">{es ? 'Elige un programa' : 'Choose a program'}</option>
                            {programs.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                        </select>
                    </label>
                    <Link to={program ? '/roadmap?' + new URLSearchParams({ program: program.id }) : '/roadmap'}>
                        {es ? 'Plan de mejora' : 'Improvement Plan'}
                    </Link>
                </div>
                {program && process && (
                    <p className="text-sm follow-up-scope">
                        {scope.has('revision') ? (es ? 'Revisión r' : 'Revision r') + scope.get('revision')
                            : (es ? 'Proceso seleccionado' : 'Selected process')}
                        {' · '}
                        <Link to={pathname + '?' + new URLSearchParams({ program: program.id })}>
                            {es ? 'Ver programa completo' : 'View full program'}
                        </Link>
                    </p>
                )}
                <nav className="segmented-control" aria-label={es ? 'Vistas de seguimiento' : 'Follow-up views'}>
                    {views.map(view => {
                        const active = pathname === view.path || pathname.startsWith(view.path + '/');
                        return (
                            <Link key={view.path} className={'segmented-control__btn' + (active ? ' segmented-control__btn--active' : '')}
                                to={view.path + (scope.size ? '?' + scope : '')} aria-current={active ? 'page' : undefined}>
                                {view.label}
                            </Link>
                        );
                    })}
                </nav>
            </section>
            {program
                ? <div key={program.id}>{children}</div>
                : <p className="card" role="status">{programs.length
                    ? (es ? 'Elige el programa que quieres consultar.' : 'Choose the program you want to review.')
                    : (es ? 'Crea un programa en Plan de mejora.' : 'Create a program in Improvement Plan.')}</p>}
        </>
    );
}
