// ============================================================
// Module 01 — Dependency Creation Form
// ============================================================

import React, { useState } from 'react';
import { ID } from '../../domain/shared/types';
import { Initiative, DEPENDENCY_TYPES } from '../../domain/roadmap/entities';
import { useTranslation } from '../../i18n/I18nContext';

interface Props {
    initiatives: Initiative[];
    onSubmit: (data: { source_initiative_id: ID; target_initiative_id: ID; dependency_type: string; notes: string }) => void;
    onClose: () => void;
}

export function DependencyForm({ initiatives, onSubmit, onClose }: Props) {
    const { t } = useTranslation();
    const [sourceId, setSourceId] = useState('');
    const [targetId, setTargetId] = useState('');
    const [depType, setDepType] = useState('blocks');
    const [notes, setNotes] = useState('');

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        onSubmit({
            source_initiative_id: sourceId as ID,
            target_initiative_id: targetId as ID,
            dependency_type: depType,
            notes,
        });
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <div className="modal__header">
                    <h3 className="modal__title">{t('roadmap.form.dep_add')}</h3>
                    <button className="modal__close" onClick={onClose}>×</button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="modal__body">
                        <div className="alert alert--info" style={{ marginBottom: 'var(--space-base)' }}>
                            {t('roadmap.form.dep_alert_1')}<strong>Source</strong>{t('roadmap.form.dep_alert_2')}<strong>Target</strong>{t('roadmap.form.dep_alert_3')}
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.dep_source')}</label>
                            <select className="form-select" value={sourceId} onChange={e => setSourceId(e.target.value)} required>
                                <option value="">{t('roadmap.form.sel_source')}</option>
                                {initiatives.map(i => (
                                    <option key={i.id} value={i.id}>{i.title}</option>
                                ))}
                            </select>
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.dep_target')}</label>
                            <select className="form-select" value={targetId} onChange={e => setTargetId(e.target.value)} required>
                                <option value="">{t('roadmap.form.sel_target')}</option>
                                {initiatives.filter(i => i.id !== sourceId).map(i => (
                                    <option key={i.id} value={i.id}>{i.title}</option>
                                ))}
                            </select>
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.dep_type')}</label>
                            <select className="form-select" value={depType} onChange={e => setDepType(e.target.value)}>
                                {DEPENDENCY_TYPES.map(t => (
                                    <option key={t} value={t}>{t}</option>
                                ))}
                            </select>
                        </div>

                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.notes')}</label>
                            <textarea className="form-textarea" value={notes} onChange={e => setNotes(e.target.value)} placeholder={t('roadmap.form.dep_notes_ph')} />
                        </div>
                    </div>
                    <div className="modal__footer">
                        <button type="button" className="btn btn--secondary" onClick={onClose}>{t('action.cancel')}</button>
                        <button type="submit" className="btn btn--primary">{t('roadmap.form.dep_add')}</button>
                    </div>
                </form>
            </div>
        </div>
    );
}
