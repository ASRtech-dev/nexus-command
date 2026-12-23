import { useId, useMemo, useRef, useState } from 'react';
import {
    Check,
    ChevronDown,
    CornerDownRight,
    Folder,
    FolderOpen,
    Layers,
    Plus,
    Search,
    X,
} from 'lucide-react';
import { orderProcessesHierarchically } from '../../domain/process/process-lineage';
import {
    getApprovedReplacement,
    getProcessFilterTrack,
    getProcessDepartment,
    getProcessOpiScore,
    getProcessStage,
    getProcessTrack,
    getProcessUsage,
    PROCESS_STAGES,
    type ProcessRecord,
    type ProcessTrack,
} from '../../domain/process/process-stage';
import { useTranslation } from '../../i18n/I18nContext';
import { ProcessStageBadge } from '../shared/components/ProcessStageBadge';
import './studio-process-picker.css';

interface StudioProcessPickerProps {
    processes: ProcessRecord[];
    selectedProcess: ProcessRecord | null;
    status: 'no-company' | 'loading' | 'error' | 'ready';
    emptyLabel?: string;
    emptyMeta?: string;
    onSelect: (id: string) => void;
    onRetry: () => void;
    /** Starts a new As-Is from fresh evidence; the selected process is left as it is. */
    onNewProcess?: () => void;
}

function getProcessAccent(process: ProcessRecord): 'approved' | 'to-be' | 'analysed' | 'as-is' {
    const stage = getProcessStage(process);
    const track = getProcessTrack(process);
    if (stage === 'to_be_approved' || stage === 'automation') return 'approved';
    if (track === 'to_be') return 'to-be';
    if (stage === 'analysed') return 'analysed';
    return 'as-is';
}

export function StudioProcessPicker({
    processes,
    selectedProcess,
    status,
    emptyLabel,
    emptyMeta,
    onSelect,
    onRetry,
    onNewProcess,
}: StudioProcessPickerProps) {
    const { language } = useTranslation();
    const es = language === 'es';
    const dialogRef = useRef<HTMLDialogElement>(null);
    const searchRef = useRef<HTMLInputElement>(null);
    const titleId = useId();
    const dialogId = useId();
    const labelId = useId();
    const nameId = useId();
    const metaId = useId();

    const [search, setSearch] = useState('');
    const [selectedDept, setSelectedDept] = useState<string>('all');
    const [trackFilter, setTrackFilter] = useState<'all' | ProcessTrack>('all');
    const [stageFilter, setStageFilter] = useState<string>('all');

    const departments = useMemo(() => {
        const counts = new Map<string, { key: string; label: string; count: number }>();
        for (const process of processes) {
            const { key, label } = getProcessDepartment(process.department);
            const count = counts.get(key)?.count ?? 0;
            counts.set(key, { key, label, count: count + 1 });
        }
        return [...counts.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [processes]);

    const usageCounts = useMemo(() => {
        const counts = { in_use: 0, replaced: 0, proposal: 0, approved_not_live: 0, undocumented: 0 };
        for (const p of processes) counts[getProcessUsage(p)] += 1;
        return counts;
    }, [processes]);

    const term = search.trim().toLowerCase();
    const groups = useMemo(() => {
        const map = new Map<string, { key: string; label: string; processes: ProcessRecord[] }>();
        for (const process of processes) {
            const { key, label } = getProcessDepartment(process.department);
            const stageKey = getProcessStage(process);
            const stageMeta = PROCESS_STAGES[stageKey];
            const track = getProcessTrack(process);
            if (selectedDept !== 'all' && key !== selectedDept) continue;
            if (trackFilter !== 'all' && getProcessFilterTrack(process) !== trackFilter) continue;
            if (stageFilter !== 'all' && stageKey !== stageFilter) continue;
            if (term && !`${process.name} ${label} ${stageMeta.label} ${stageMeta.labelEs} ${track}`.toLowerCase().includes(term)) {
                continue;
            }
            const group = map.get(key);
            if (group) group.processes.push(process);
            else map.set(key, { key, label, processes: [process] });
        }
        return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [processes, selectedDept, trackFilter, stageFilter, term]);

    const visibleCount = groups.reduce((acc, g) => acc + g.processes.length, 0);
    const activeDeptLabel = selectedDept === 'all'
        ? (es ? 'Todos los procesos' : 'All processes')
        : departments.find(d => d.key === selectedDept)?.label ?? (es ? 'Departamento' : 'Department');

    const open = () => {
        const dialog = dialogRef.current;
        if (!dialog || dialog.open) return;
        setSearch('');
        setSelectedDept('all');
        setTrackFilter('all');
        setStageFilter('all');
        if (dialog.showModal) dialog.showModal();
        else dialog.setAttribute('open', '');
        searchRef.current?.focus();
    };

    const close = () => {
        const dialog = dialogRef.current;
        if (dialog?.close) dialog.close();
        else dialog?.removeAttribute('open');
    };

    const inactiveLabels = {
        'no-company': 'Choose a company first',
        loading: 'Loading processes…',
        error: 'Processes unavailable',
        ready: emptyLabel ?? (processes.length ? 'Choose a process' : 'No processes yet'),
    };
    const showEmptyMeta = !selectedProcess && status === 'ready' && Boolean(emptyMeta);
    const triggerAccent = selectedProcess ? ` studio-process-trigger--${getProcessAccent(selectedProcess)}` : '';

    return (
        <div className="studio-process-picker">
            <button
                type="button"
                className={`studio-process-trigger${triggerAccent}`}
                aria-haspopup="dialog"
                aria-controls={dialogId}
                aria-labelledby={`${labelId} ${nameId}`}
                aria-describedby={selectedProcess || showEmptyMeta ? metaId : undefined}
                disabled={status === 'no-company' || status === 'loading'}
                onClick={open}
            >
                <span id={labelId} className="studio-process-trigger__label">Process</span>
                <span id={nameId} className="studio-process-trigger__name">{selectedProcess?.name ?? inactiveLabels[status]}</span>
                {selectedProcess ? (
                    <span id={metaId} className="studio-process-trigger__meta">
                        {getProcessDepartment(selectedProcess.department).label}
                        <ProcessStageBadge process={selectedProcess} showEvidence replacedBy={getApprovedReplacement(selectedProcess, processes)} replacedByName={processes.find(p => p.id === selectedProcess.replaced_by_id)?.name} />
                    </span>
                ) : showEmptyMeta ? (
                    <span id={metaId} className="studio-process-trigger__meta">
                        {emptyMeta}
                    </span>
                ) : null}
                <ChevronDown className="studio-process-trigger__icon" size={18} aria-hidden="true" />
            </button>

            <dialog
                ref={dialogRef}
                id={dialogId}
                className="studio-process-dialog"
                aria-labelledby={titleId}
                onClick={event => {
                    if (event.target === dialogRef.current) close();
                }}
            >
                {/* Header Bar (matches Dashboard Process Library) */}
                <header className="studio-process-dialog__header">
                    <div className="studio-process-dialog__title-group">
                        <Layers size={18} color="var(--color-accent-primary)" aria-hidden="true" />
                        <h3 id={titleId}>Choose a process</h3>
                        <span className="badge badge--primary tabular-nums">
                            {processes.length} {processes.length === 1 ? 'process' : 'processes'}
                        </span>
                        {processes.length > 0 && (
                            <span className="studio-process-dialog__track-counts tabular-nums">
                                <span className="studio-picker-dot studio-picker-dot--in-use" /> {usageCounts.in_use} in use
                                <span className="studio-picker-dot studio-picker-dot--to-be" /> {usageCounts.proposal + usageCounts.approved_not_live} To-Be not live
                                {usageCounts.replaced > 0 && (
                                    <>
                                        <span className="studio-picker-dot studio-picker-dot--replaced" /> {usageCounts.replaced} replaced
                                    </>
                                )}
                                {usageCounts.undocumented > 0 && (
                                    <>
                                        <span className="studio-picker-dot studio-picker-dot--undocumented" /> {usageCounts.undocumented} not documented
                                    </>
                                )}
                            </span>
                        )}
                    </div>
                    <div className="studio-process-dialog__header-actions">
                        {onNewProcess && (
                            <button
                                type="button"
                                className="btn btn--primary btn--sm studio-process-dialog__new"
                                title="Upload or paste evidence to document another process. The selected one stays as it is."
                                onClick={() => { close(); onNewProcess(); }}
                            >
                                <Plus size={14} aria-hidden="true" />
                                New process from evidence
                            </button>
                        )}
                        <button type="button" className="header__icon-btn" aria-label="Close process selector" onClick={close}>
                            <X size={18} aria-hidden="true" />
                        </button>
                    </div>
                </header>

                {/* Filter Toolbar */}
                <div className="studio-process-dialog__toolbar">
                    <label className="studio-process-dialog__search">
                        <Search size={15} aria-hidden="true" />
                        <input
                            ref={searchRef}
                            type="search"
                            className="form-input"
                            value={search}
                            placeholder={es ? 'Buscar nombre, departamento o estado' : 'Search name, department or stage'}
                            aria-label="Search processes"
                            onChange={event => setSearch(event.target.value)}
                        />
                    </label>

                    <div className="segmented-control" style={{ padding: '2px' }} role="group" aria-label={es ? 'Filtrar por tipo As-Is o To-Be' : 'Filter by As-Is or To-Be'}>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'all' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 9px', fontSize: '11px' }}
                            aria-pressed={trackFilter === 'all'}
                            onClick={() => setTrackFilter('all')}
                        >
                            {es ? 'Todos' : 'All'}
                        </button>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'as_is' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 9px', fontSize: '11px' }}
                            aria-pressed={trackFilter === 'as_is'}
                            onClick={() => setTrackFilter('as_is')}
                        >
                            As-Is
                        </button>
                        <button
                            type="button"
                            className={`segmented-control__btn ${trackFilter === 'to_be' ? 'segmented-control__btn--active' : ''}`}
                            style={{ padding: '4px 9px', fontSize: '11px' }}
                            aria-pressed={trackFilter === 'to_be'}
                            onClick={() => setTrackFilter('to_be')}
                        >
                            To-Be
                        </button>
                    </div>

                    <select
                        className="form-select"
                        aria-label={es ? 'Filtrar por estado' : 'Filter by stage'}
                        value={stageFilter}
                        onChange={e => setStageFilter(e.target.value)}
                        style={{ width: 'auto', minHeight: '34px', fontSize: '12px', padding: '4px 26px 4px 10px' }}
                    >
                        <option value="all">{es ? 'Todos los estados' : 'All stages'}</option>
                        {Object.entries(PROCESS_STAGES).map(([key, stage]) => (
                            <option key={key} value={key}>{es ? stage.labelEs : stage.label}</option>
                        ))}
                    </select>
                </div>

                {/* Dual-Pane Explorer Body */}
                <div className="studio-process-dialog__body">
                    {/* Left Folder Tree */}
                    <nav className="studio-picker-tree" aria-label={es ? 'Carpetas por departamento' : 'Department folders'}>
                        <span className="studio-picker-tree__label">{es ? 'Explorar' : 'Browse'}</span>
                        <button
                            type="button"
                            aria-pressed={selectedDept === 'all'}
                            className={`studio-picker-tree__node ${selectedDept === 'all' ? 'studio-picker-tree__node--active' : ''}`}
                            onClick={() => setSelectedDept('all')}
                        >
                            <span className="studio-picker-tree__title">
                                <Layers size={14} aria-hidden="true" />
                                <span>{es ? 'Todos los procesos' : 'All processes'}</span>
                            </span>
                            <span className="tabular-nums">{processes.length}</span>
                        </button>

                        {departments.length > 0 && (
                            <span className="studio-picker-tree__label">{es ? 'Departamentos' : 'Departments'}</span>
                        )}
                        {departments.map(dept => {
                            const active = selectedDept === dept.key;
                            const Icon = active ? FolderOpen : Folder;
                            return (
                                <button
                                    key={dept.key}
                                    type="button"
                                    aria-pressed={active}
                                    className={`studio-picker-tree__node ${active ? 'studio-picker-tree__node--active' : ''}`}
                                    onClick={() => setSelectedDept(dept.key)}
                                >
                                    <span className="studio-picker-tree__title">
                                        <Icon size={14} aria-hidden="true" />
                                        <span>{dept.label}</span>
                                    </span>
                                    <span className="tabular-nums">{dept.count}</span>
                                </button>
                            );
                        })}
                    </nav>

                    {/* Right Process List Pane */}
                    <div className="studio-picker-pane">
                        <div className="studio-picker-breadcrumb">
                            <strong>{activeDeptLabel}</strong>
                            <span className="text-xs text-muted tabular-nums">
                                {visibleCount} {es ? 'mostrados' : 'shown'}
                            </span>
                        </div>

                        {status === 'error' ? (
                            <p className="studio-process-dialog__message" role="alert">
                                Processes could not be loaded.{' '}
                                <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}>Retry</button>
                            </p>
                        ) : status === 'loading' ? (
                            <p className="studio-process-dialog__message" role="status">Loading processes…</p>
                        ) : groups.length === 0 ? (
                            <p className="studio-process-dialog__message" role="status">
                                {term || trackFilter !== 'all' || stageFilter !== 'all' || selectedDept !== 'all'
                                    ? es ? 'Ningún proceso coincide con los filtros activos.' : 'No processes match the active filters.'
                                    : es ? 'No hay procesos disponibles. Crea uno en Discovery.' : 'No processes are available. Add one through Discovery.'}
                            </p>
                        ) : (
                            <div className="studio-process-dialog__groups">
                                {groups.map(group => (
                                    <section key={group.key}>
                                        <h4>
                                            <Folder size={14} aria-hidden="true" />
                                            {group.label}
                                        </h4>
                                        <ul>
                                            {orderProcessesHierarchically(group.processes, processes).map(({ process, isChild, parentName }) => {
                                                const selected = process.id === selectedProcess?.id;
                                                const accent = getProcessAccent(process);
                                                const opiP = getProcessOpiScore(process.last_analysis);
                                                const isCatalog = getProcessStage(process) === 'catalog';
                                                return (
                                                    <li key={process.id} className={[isChild ? 'studio-process-item--child' : '', getProcessUsage(process) === 'replaced' ? 'studio-process-item--replaced' : ''].filter(Boolean).join(' ') || undefined}>
                                                        <button
                                                            type="button"
                                                            className={`studio-process-option studio-process-option--${accent}`}
                                                            aria-current={selected ? 'true' : undefined}
                                                            onClick={() => { close(); onSelect(process.id); }}
                                                        >
                                                            {isChild && (
                                                                <CornerDownRight
                                                                    size={14}
                                                                    className="studio-process-option__branch-icon"
                                                                    aria-hidden="true"
                                                                />
                                                            )}
                                                            <span className="studio-process-option__main">
                                                                <span className="studio-process-option__name">{process.name}</span>
                                                                <span className="studio-process-option__sub tabular-nums">
                                                                    {!isChild && parentName
                                                                        ? `${es ? 'Base As-Is' : 'From As-Is'}: ${parentName} · `
                                                                        : ''}
                                                                    {opiP !== null ? `OPI-P ${Math.round(opiP)}/100` : (es ? 'Sin OPI-P' : 'No OPI-P')}
                                                                    {!isCatalog && process.volume_per_month > 0
                                                                        ? ` · ${process.volume_per_month.toLocaleString()}/mo`
                                                                        : ''}
                                                                </span>
                                                            </span>
                                                            <ProcessStageBadge process={process} showEvidence replacedBy={getApprovedReplacement(process, processes)} replacedByName={processes.find(p => p.id === process.replaced_by_id)?.name} />
                                                            {selected && <Check size={16} aria-hidden="true" />}
                                                        </button>
                                                    </li>
                                                );
                                            })}
                                        </ul>
                                    </section>
                                ))}
                            </div>
                        )}
                    </div>
                </div>
            </dialog>
        </div>
    );
}
