import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
    ArrowRight,
    CornerDownRight,
    Folder,
    Layers,
    Settings2,
    X,
} from 'lucide-react';
import { orderProcessesHierarchically } from '../../domain/process/process-lineage';
import {
    getProcessDepartment,
    getProcessOpiScore,
    getProcessStage,
    type ProcessRecord,
} from '../../domain/process/process-stage';
import { computeProcessFunnel } from '../../domain/roadmap/program-process-funnel';
import { useUIStore } from '../../domain/ui/ui-store';
import { useTranslation } from '../../i18n/I18nContext';
import { InfoPopover, ProcessStatesHelpPopover } from '../shared/components/InfoPopover';
import { ProcessStageBadge } from '../shared/components/ProcessStageBadge';

interface Props {
    companyId: string | null;
    programDepartment?: string;
    linkedProcesses: ProcessRecord[];
    allCompanyProcesses: ProcessRecord[];
    processesLoading: boolean;
    onManageProcesses: () => void;
    onQuickLinkIds: (ids: string[], deptLabel?: string) => void;
    onRemoveProcess: (processId: string) => void;
}

function nextActionForProcess(proc: ProcessRecord, es: boolean): { label: string; tab: 'discovery' | 'methodologies' | 'generator' | 'automation' } {
    const stage = getProcessStage(proc);
    if (stage === 'catalog' || stage === 'discovery') {
        return { label: es ? 'Abrir Discovery' : 'Open Discovery', tab: 'discovery' };
    }
    if (stage === 'as_is' || stage === 'analyzing') {
        return { label: es ? 'Diagnóstico y ROI' : 'Diagnose & ROI', tab: 'methodologies' };
    }
    if (stage === 'analysed') {
        return { label: es ? 'Diseñar To-Be' : 'Design To-Be', tab: 'generator' };
    }
    if (stage === 'to_be') {
        return { label: es ? 'Revisar y aprobar' : 'Review & approve', tab: 'generator' };
    }
    return { label: es ? 'Implantación' : 'Implementation', tab: 'automation' };
}

export function ProgramProcessesSection({
    companyId,
    programDepartment,
    linkedProcesses,
    allCompanyProcesses,
    processesLoading,
    onManageProcesses,
    onQuickLinkIds,
    onRemoveProcess,
}: Props) {
    const { language } = useTranslation();
    const es = language === 'es';
    const navigate = useNavigate();
    const { setActiveClientId, setActiveProcessId } = useUIStore();

    const funnel = useMemo(
        () => computeProcessFunnel(linkedProcesses, allCompanyProcesses),
        [linkedProcesses, allCompanyProcesses]
    );

    const orderedLinked = useMemo(
        () => orderProcessesHierarchically(linkedProcesses, allCompanyProcesses),
        [linkedProcesses, allCompanyProcesses]
    );

    const deptQuickGroups = useMemo(() => {
        const map = new Map<string, { label: string; ids: string[] }>();
        for (const p of allCompanyProcesses) {
            const { key, label } = getProcessDepartment(p.department);
            const entry = map.get(key);
            if (entry) entry.ids.push(p.id);
            else map.set(key, { label, ids: [p.id] });
        }
        return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [allCompanyProcesses]);

    const openInStudio = (proc: ProcessRecord, studioTab: 'discovery' | 'methodologies' | 'generator' | 'automation') => {
        if (companyId) setActiveClientId(companyId);
        setActiveProcessId(proc.id);
        navigate('/studio', { state: { studioTab } });
    };

    const pct = (count: number) => (funnel.total > 0 ? Math.round((count / funnel.total) * 100) : 0);

    return (
        <section
            className="card glass-panel plan-section-card plan-section-card--processes"
            aria-label={es ? 'Procesos del programa' : 'Program processes'}
        >
            <div className="plan-section-head">
                <div className="plan-section-head__left">
                    <div className="plan-section-head__title-row">
                        <Layers size={17} color="#7dd3fc" aria-hidden="true" />
                        <h3 className="plan-section-head__title">
                            {es
                                ? `Procesos del programa (${linkedProcesses.length})`
                                : `Processes in this program (${linkedProcesses.length})`}
                        </h3>
                        <InfoPopover
                            label={es ? 'Cómo se conectan programas y procesos' : 'How programs and processes connect'}
                            title={es ? 'Programa = colección de procesos a mejorar' : 'Program = collection of processes to improve'}
                            body={es
                                ? 'Un programa agrupa procesos relacionados (por departamento u objetivo común) para llevarlos desde su diagnóstico As-Is hasta un To-Be aprobado. Cada cambio que hagas en AI Process Studio se refleja aquí en tiempo real.'
                                : 'A program groups related processes (by department or shared goal) so your team can take them from As-Is diagnosis to approved To-Be. Progress updates here in real time from AI Process Studio.'}
                        />
                        <ProcessStatesHelpPopover />
                    </div>
                    <p className="plan-section-head__sub">
                        {es
                            ? 'Avance real de análisis, rediseño To-Be y aprobación de los procesos vinculados a este plan.'
                            : 'Live analysis, To-Be redesign, and approval progress across the processes linked to this plan.'}
                    </p>
                </div>

                <div className="plan-section-head__actions">
                    {linkedProcesses.length > 0 && (
                        <span className="badge badge--primary tabular-nums">
                            {es ? `Madurez ${funnel.readinessPct}%` : `Readiness ${funnel.readinessPct}%`}
                        </span>
                    )}
                    <button type="button" className="btn btn--secondary btn--sm" onClick={onManageProcesses}>
                        <span className="plan-btn-content">
                            <Settings2 size={13} aria-hidden="true" />
                            <span>{es ? 'Gestionar procesos' : 'Manage processes'}</span>
                        </span>
                    </button>
                </div>
            </div>

            {/* 4-Stage Lifecycle Progress Funnel */}
            {linkedProcesses.length > 0 && (
                <div className="plan-funnel" aria-label={es ? 'Progreso del ciclo de mejora' : 'Improvement lifecycle progress'}>
                    <div className="plan-funnel__step">
                        <div className="plan-funnel__step-top">
                            <span>1. {es ? 'Mapeados (As-Is)' : 'Mapped (As-Is)'}</span>
                            <span className="plan-funnel__step-count">{funnel.mapped}/{funnel.total}</span>
                        </div>
                        <div className="plan-funnel__bar">
                            <div className="plan-funnel__fill" style={{ width: `${pct(funnel.mapped)}%`, background: '#38bdf8' }} />
                        </div>
                    </div>
                    <div className="plan-funnel__step">
                        <div className="plan-funnel__step-top">
                            <span>2. {es ? 'Analizados (ROI)' : 'Analysed (ROI)'}</span>
                            <span className="plan-funnel__step-count">{funnel.analysed}/{funnel.total}</span>
                        </div>
                        <div className="plan-funnel__bar">
                            <div className="plan-funnel__fill" style={{ width: `${pct(funnel.analysed)}%`, background: '#818cf8' }} />
                        </div>
                    </div>
                    <div className="plan-funnel__step">
                        <div className="plan-funnel__step-top">
                            <span>3. {es ? 'To-Be diseñado' : 'To-Be designed'}</span>
                            <span className="plan-funnel__step-count">{funnel.toBe}/{funnel.total}</span>
                        </div>
                        <div className="plan-funnel__bar">
                            <div className="plan-funnel__fill" style={{ width: `${pct(funnel.toBe)}%`, background: '#fbbf24' }} />
                        </div>
                    </div>
                    <div className="plan-funnel__step">
                        <div className="plan-funnel__step-top">
                            <span>4. {es ? 'Aprobados' : 'Approved'}</span>
                            <span className="plan-funnel__step-count">{funnel.approved}/{funnel.total}</span>
                        </div>
                        <div className="plan-funnel__bar">
                            <div className="plan-funnel__fill" style={{ width: `${pct(funnel.approved)}%`, background: '#34d399' }} />
                        </div>
                    </div>
                </div>
            )}

            {/* Empty / Quick Department Linking State */}
            {processesLoading ? (
                <div className="text-xs text-muted" role="status">
                    {es ? 'Cargando procesos de la empresa…' : 'Loading company processes…'}
                </div>
            ) : linkedProcesses.length === 0 ? (
                <div className="plan-quick-link">
                    <p className="plan-quick-link__text">
                        {allCompanyProcesses.length > 0
                            ? es
                                ? 'Todavía no has vinculado procesos a este programa. Elige un departamento en 1 clic o selecciona procesos manualmente para seguir su estado de mejora:'
                                : 'No processes are linked to this program yet. Link a department in 1 click or choose processes manually to track their improvement lifecycle:'
                            : es
                              ? 'Esta empresa aún no tiene procesos registrados. Crea el primero desde Discovery en AI Process Studio.'
                              : 'This company has no registered processes yet. Capture your first process in AI Process Studio.'}
                    </p>
                    {deptQuickGroups.length > 0 && (
                        <div className="plan-quick-link__chips">
                            {deptQuickGroups.map(dept => {
                                const matchesProgramDept = Boolean(
                                    programDepartment &&
                                    dept.label.toLowerCase() === programDepartment.trim().toLowerCase()
                                );
                                return (
                                    <button
                                        key={dept.label}
                                        type="button"
                                        className={`btn ${matchesProgramDept ? 'btn--primary' : 'btn--secondary'} btn--sm`}
                                        onClick={() => onQuickLinkIds(dept.ids, dept.label)}
                                    >
                                        <span className="plan-btn-content">
                                            <Folder size={13} color={matchesProgramDept ? 'currentColor' : '#7dd3fc'} aria-hidden="true" />
                                            <span>
                                                {es
                                                    ? `+ Vincular ${dept.label} (${dept.ids.length})`
                                                    : `+ Link ${dept.label} (${dept.ids.length})`}
                                            </span>
                                        </span>
                                    </button>
                                );
                            })}
                            <button type="button" className="btn btn--secondary btn--sm" onClick={onManageProcesses}>
                                {es ? 'Elegir procesos…' : 'Choose processes…'}
                            </button>
                        </div>
                    )}
                </div>
            ) : (
                <div className="plan-process-list">
                    {orderedLinked.map(({ process: proc, isChild, parentName }) => {
                        const stage = getProcessStage(proc);
                        const opi = getProcessOpiScore(proc.last_analysis);
                        const nextStep = nextActionForProcess(proc, es);
                        const rowTone =
                            stage === 'to_be_approved' || stage === 'automation'
                                ? 'plan-process-row--approved'
                                : isChild
                                  ? 'plan-process-row--child'
                                  : 'plan-process-row--as-is';
                        return (
                            <div key={proc.id} className={`plan-process-row ${rowTone}`}>
                                <div className="plan-process-row__left">
                                    {isChild && (
                                        <CornerDownRight
                                            size={14}
                                            color="var(--color-text-muted)"
                                            style={{ marginTop: 2, flexShrink: 0 }}
                                            aria-hidden="true"
                                        />
                                    )}
                                    <div style={{ minWidth: 0 }}>
                                        <div className="plan-process-row__name">{proc.name}</div>
                                        <div className="plan-process-row__meta">
                                            <span>{getProcessDepartment(proc.department).label}</span>
                                            {!isChild && parentName && (
                                                <span>· {es ? 'Base:' : 'From:'} {parentName}</span>
                                            )}
                                            {opi !== null && (
                                                <span className="tabular-nums" style={{ color: '#7dd3fc', fontWeight: 700 }}>
                                                    · OPI-P {Math.round(opi)}/100
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="plan-process-row__right">
                                    <ProcessStageBadge process={proc} />
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        onClick={() => openInStudio(proc, nextStep.tab)}
                                    >
                                        <span className="plan-btn-content">
                                            <span>{nextStep.label}</span>
                                            <ArrowRight size={13} aria-hidden="true" />
                                        </span>
                                    </button>
                                    <button
                                        type="button"
                                        className="header__icon-btn"
                                        style={{ width: 26, height: 26 }}
                                        title={es ? 'Quitar del programa' : 'Remove from program'}
                                        aria-label={`Remove ${proc.name} from program`}
                                        onClick={() => onRemoveProcess(proc.id)}
                                    >
                                        <X size={13} aria-hidden="true" />
                                    </button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </section>
    );
}
