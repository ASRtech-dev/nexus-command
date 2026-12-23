// ============================================================
// Module 01 — Initiative Create/Edit Form
// Ref: module-01, section 4.1
// ============================================================

import React, { useState } from 'react';
import { Team, ID } from '../../domain/shared/types';
import { Initiative, INITIATIVE_STATUSES, CRITICALITY_LEVELS } from '../../domain/roadmap/entities';
import { useTranslation } from '../../i18n/I18nContext';

interface Props {
    teams: Team[];
    initialData?: Initiative | null;
    draft?: Pick<Initiative, 'title' | 'description' | 'end_date'>;
    onSubmit: (data: any) => void;
    onClose: () => void;
}

export function InitiativeForm({ teams, initialData, draft, onSubmit, onClose }: Props) {
    const { t } = useTranslation();
    const [title, setTitle] = useState(initialData?.title || draft?.title || '');
    const [description, setDescription] = useState(initialData?.description || draft?.description || '');
    const [teamId, setTeamId] = useState<string>(initialData?.team_id || '');
    const [startDate, setStartDate] = useState(initialData?.start_date || '');
    const [endDate, setEndDate] = useState(initialData?.end_date || draft?.end_date || '');
    const [status, setStatus] = useState<string>(initialData?.status || 'planned');
    const [criticality, setCriticality] = useState<string>(initialData?.criticality || 'medium');
    const [validationUrl, setValidationUrl] = useState<string>(initialData?.validation_url || '');

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        if (status === 'completed' && !/^https?:\/\/\S+/i.test(validationUrl.trim())) {
            return;
        }
        onSubmit({
            title,
            description,
            team_id: teamId as ID,
            start_date: startDate,
            end_date: endDate,
            status,
            criticality,
            validation_url: validationUrl.trim() || undefined,
        });
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <div className="modal__header">
                    <h3 className="modal__title">{initialData ? t('roadmap.form.init_edit') : t('roadmap.form.init_create')}</h3>
                    <button className="modal__close" onClick={onClose}>×</button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="modal__body">
                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.title')}</label>
                            <input className="form-input" value={title} onChange={e => setTitle(e.target.value)} placeholder={t('roadmap.form.title_ph')} required />
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.desc_opt')}</label>
                            <textarea className="form-textarea" value={description} onChange={e => setDescription(e.target.value)} placeholder={t('roadmap.form.init_desc_ph')} />
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.assign_team')}</label>
                            <select className="form-select" value={teamId} onChange={e => setTeamId(e.target.value)} required>
                                <option value="">{t('roadmap.form.sel_team')}</option>
                                {teams.map(t => (
                                    <option key={t.id} value={t.id}>{t.name}</option>
                                ))}
                            </select>
                            {teams.length === 0 && (
                                <div className="form-error">{t('roadmap.form.no_team_warn')}</div>
                            )}
                        </div>

                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.start')}</label>
                                <input className="form-input" type="date" value={startDate} onChange={e => setStartDate(e.target.value)} required />
                            </div>
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.end')}</label>
                                <input className="form-input" type="date" value={endDate} onChange={e => setEndDate(e.target.value)} required />
                            </div>
                        </div>

                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.status')}</label>
                                <select className="form-select" value={status} onChange={e => setStatus(e.target.value)}>
                                    {INITIATIVE_STATUSES.map(s => (
                                        <option key={s} value={s}>{s.replace('_', ' ')}</option>
                                    ))}
                                </select>
                            </div>
                            <div className="form-group">
                                <label className="form-label">{t('roadmap.form.crit')}</label>
                                <select className="form-select" value={criticality} onChange={e => setCriticality(e.target.value)}>
                                    {CRITICALITY_LEVELS.map(c => (
                                        <option key={c} value={c}>{c}</option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {status === 'completed' && (
                            <div className="form-group">
                                <label className="form-label">Delivery Validation URL (SOP 02 Required) *</label>
                                <input
                                    className="form-input"
                                    type="url"
                                    required
                                    placeholder="https://..."
                                    value={validationUrl}
                                    onChange={e => setValidationUrl(e.target.value)}
                                />
                            </div>
                        )}
                    </div>
                    <div className="modal__footer">
                        <button type="button" className="btn btn--secondary" onClick={onClose}>{t('action.cancel')}</button>
                        <button type="submit" className="btn btn--primary">{initialData ? t('roadmap.form.prog_save') : t('roadmap.form.init_create')}</button>
                    </div>
                </form>
            </div>
        </div>
    );
}
