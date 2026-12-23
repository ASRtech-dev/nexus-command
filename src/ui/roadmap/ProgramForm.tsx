// ============================================================
// Module 01 — Program Create/Edit Form (Process-Linked Programs)
// ============================================================

import React, { useMemo, useState } from 'react';
import { CornerDownRight, Folder, Layers, Search, X } from 'lucide-react';
import { orderProcessesHierarchically } from '../../domain/process/process-lineage';
import { getProcessDepartment, type ProcessRecord } from '../../domain/process/process-stage';
import { offsetIsoDate } from '../../domain/shared/types';
import { useTranslation } from '../../i18n/I18nContext';
import { ProcessStageBadge } from '../shared/components/ProcessStageBadge';

export interface ProgramFormData {
    name: string;
    description: string;
    department?: string;
    owner_name?: string;
    process_ids?: string[];
    start_date: string;
    end_date: string;
    create_default_team?: boolean;
}

interface ContactOption {
    id: string;
    full_name: string;
    title?: string;
}

interface Props {
    onSubmit: (data: ProgramFormData) => void;
    onClose: () => void;
    initialData?: Partial<ProgramFormData> | null;
    availableProcesses?: ProcessRecord[];
    contacts?: ContactOption[];
    defaultOwner?: string;
}

export function ProgramForm({
    onSubmit,
    onClose,
    initialData,
    availableProcesses = [],
    contacts = [],
    defaultOwner = '',
}: Props) {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const isEdit = Boolean(initialData);

    const [name, setName] = useState(initialData?.name || '');
    const [description, setDescription] = useState(initialData?.description || '');
    const [department, setDepartment] = useState(initialData?.department || '');
    const [ownerName, setOwnerName] = useState(initialData?.owner_name || (!isEdit ? defaultOwner : ''));
    const [startDate, setStartDate] = useState(initialData?.start_date || offsetIsoDate(0));
    const [endDate, setEndDate] = useState(initialData?.end_date || offsetIsoDate(90));
    const [selectedIds, setSelectedIds] = useState<string[]>(initialData?.process_ids ?? []);
    const [processQuery, setProcessQuery] = useState('');
    const [createDefaultTeam, setCreateDefaultTeam] = useState(!isEdit);

    const departments = useMemo(() => {
        const map = new Map<string, { label: string; ids: string[] }>();
        for (const proc of availableProcesses) {
            const { key, label } = getProcessDepartment(proc.department);
            const entry = map.get(key);
            if (entry) entry.ids.push(proc.id);
            else map.set(key, { label, ids: [proc.id] });
        }
        return [...map.values()].sort((a, b) => a.label.localeCompare(b.label));
    }, [availableProcesses]);

    const orderedProcesses = useMemo(() => {
        const q = processQuery.trim().toLowerCase();
        const filtered = q
            ? availableProcesses.filter(p =>
                  `${p.name} ${getProcessDepartment(p.department).label} ${p.status}`.toLowerCase().includes(q)
              )
            : availableProcesses;
        return orderProcessesHierarchically(filtered, availableProcesses);
    }, [availableProcesses, processQuery]);

    const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

    const toggleProcess = (id: string) => {
        setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
    };

    const selectDepartmentProcesses = (deptLabel: string, ids: string[]) => {
        setSelectedIds(prev => Array.from(new Set([...prev, ...ids])));
        if (!department) setDepartment(deptLabel);
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        onSubmit({
            name,
            description,
            department: department.trim() || undefined,
            owner_name: ownerName.trim() || undefined,
            process_ids: selectedIds,
            start_date: startDate,
            end_date: endDate,
            create_default_team: !isEdit && createDefaultTeam,
        });
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal plan-modal--wide" onClick={e => e.stopPropagation()}>
                <div className="modal__header">
                    <h3 className="modal__title">
                        {isEdit ? t('roadmap.form.prog_edit') : t('roadmap.form.prog_create')}
                    </h3>
                    <button type="button" className="modal__close" aria-label="Close" onClick={onClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="modal__body">
                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.prog_name')}</label>
                            <input
                                className="form-input"
                                value={name}
                                onChange={e => setName(e.target.value)}
                                placeholder={es ? 'Ej.: Plan de mejora de Operaciones Q2' : t('roadmap.form.prog_name_ph')}
                                required
                            />
                        </div>

                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">
                                    {es ? 'Departamento / Ámbito' : 'Department / Focus area'}
                                </label>
                                <input
                                    className="form-input"
                                    list="program-dept-suggestions"
                                    value={department}
                                    onChange={e => setDepartment(e.target.value)}
                                    placeholder={es ? 'Ej.: Operations o Transversal' : 'e.g. Operations or Cross-functional'}
                                />
                                <datalist id="program-dept-suggestions">
                                    {departments.map(d => (
                                        <option key={d.label} value={d.label} />
                                    ))}
                                    <option value={es ? 'Transversal' : 'Cross-functional'} />
                                </datalist>
                            </div>
                            <div className="form-group">
                                <label className="form-label">
                                    {es ? 'Responsable del programa' : 'Program owner / sponsor'}
                                </label>
                                <input
                                    className="form-input"
                                    list="program-owner-suggestions"
                                    value={ownerName}
                                    onChange={e => setOwnerName(e.target.value)}
                                    placeholder={es ? 'Ej.: Maya Chen' : 'e.g. Maya Chen'}
                                />
                                <datalist id="program-owner-suggestions">
                                    {defaultOwner && <option value={defaultOwner} />}
                                    {contacts.map(c => (
                                        <option key={c.id} value={c.full_name} />
                                    ))}
                                </datalist>
                            </div>
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.desc')}</label>
                            <textarea
                                className="form-textarea"
                                rows={2}
                                value={description}
                                onChange={e => setDescription(e.target.value)}
                                placeholder={
                                    es
                                        ? 'Qué procesos queremos analizar, mejorar y aprobar con este plan...'
                                        : t('roadmap.form.prog_desc_ph')
                                }
                                required
                            />
                        </div>

                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.start')}</label>
                                <input
                                    className="form-input"
                                    type="date"
                                    value={startDate}
                                    onChange={e => setStartDate(e.target.value)}
                                    required
                                />
                            </div>
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.end')}</label>
                                <input
                                    className="form-input"
                                    type="date"
                                    value={endDate}
                                    onChange={e => setEndDate(e.target.value)}
                                    required
                                />
                            </div>
                        </div>

                        {/* Process Collection Selector (Synergy with real company processes) */}
                        {availableProcesses.length > 0 && (
                            <div className="form-group" style={{ marginBottom: isEdit ? 0 : undefined }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 8 }}>
                                    <label className="form-label" style={{ margin: 0, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                                        <Layers size={14} color="#7dd3fc" aria-hidden="true" />
                                        <span>
                                            {es
                                                ? `Procesos incluidos en este programa (${selectedIds.length})`
                                                : `Processes included in this program (${selectedIds.length})`}
                                        </span>
                                    </label>
                                    {selectedIds.length > 0 && (
                                        <button
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            style={{ fontSize: '11px', padding: '2px 8px' }}
                                            onClick={() => setSelectedIds([])}
                                        >
                                            {es ? 'Limpiar selección' : 'Clear'}
                                        </button>
                                    )}
                                </div>

                                <div className="plan-picker-box">
                                    {departments.length > 0 && (
                                        <div className="plan-picker-depts">
                                            {departments.map(dept => (
                                                <button
                                                    key={dept.label}
                                                    type="button"
                                                    className="btn btn--secondary btn--sm"
                                                    style={{ fontSize: '11px', padding: '3px 8px' }}
                                                    onClick={() => selectDepartmentProcesses(dept.label, dept.ids)}
                                                >
                                                    <span className="plan-btn-content">
                                                        <Folder size={12} aria-hidden="true" />
                                                        <span>+ {dept.label} ({dept.ids.length})</span>
                                                    </span>
                                                </button>
                                            ))}
                                        </div>
                                    )}

                                    <div style={{ position: 'relative' }}>
                                        <Search
                                            size={13}
                                            aria-hidden="true"
                                            style={{ position: 'absolute', left: 9, top: '50%', transform: 'translateY(-50%)', color: 'var(--color-text-muted)' }}
                                        />
                                        <input
                                            type="search"
                                            className="form-input"
                                            style={{ paddingLeft: 28, minHeight: 32, fontSize: '12px' }}
                                            value={processQuery}
                                            onChange={e => setProcessQuery(e.target.value)}
                                            placeholder={es ? 'Filtrar procesos por nombre o departamento…' : 'Filter processes by name or department…'}
                                        />
                                    </div>

                                    <div className="plan-picker-list">
                                        {orderedProcesses.map(({ process: proc, isChild }) => {
                                            const checked = selectedSet.has(proc.id);
                                            return (
                                                <label
                                                    key={proc.id}
                                                    className={`plan-picker-item ${checked ? 'plan-picker-item--selected' : ''}`}
                                                >
                                                    <span className={`plan-picker-item__left ${isChild ? 'plan-picker-item__left--child' : ''}`}>
                                                        <input
                                                            type="checkbox"
                                                            checked={checked}
                                                            onChange={() => toggleProcess(proc.id)}
                                                        />
                                                        {isChild && <CornerDownRight size={12} color="var(--color-text-muted)" aria-hidden="true" />}
                                                        <span style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                                                            {proc.name}
                                                        </span>
                                                        <span className="text-xs text-muted">
                                                            · {getProcessDepartment(proc.department).label}
                                                        </span>
                                                    </span>
                                                    <ProcessStageBadge process={proc} />
                                                </label>
                                            );
                                        })}
                                    </div>
                                </div>
                            </div>
                        )}

                        {!isEdit && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '12px', color: 'var(--color-text-secondary)', cursor: 'pointer', marginTop: 8 }}>
                                <input
                                    type="checkbox"
                                    checked={createDefaultTeam}
                                    onChange={e => setCreateDefaultTeam(e.target.checked)}
                                />
                                <span>
                                    {es
                                        ? 'Crear automáticamente un equipo inicial para este programa (listo para asignar personas y tareas)'
                                        : 'Automatically create an initial delivery team for this program (ready to assign people & work)'}
                                </span>
                            </label>
                        )}
                    </div>
                    <div className="modal__footer">
                        <button type="button" className="btn btn--secondary" onClick={onClose}>
                            {t('action.cancel')}
                        </button>
                        <button type="submit" className="btn btn--primary">
                            {isEdit ? t('roadmap.form.prog_save') : t('roadmap.form.prog_create_btn')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
