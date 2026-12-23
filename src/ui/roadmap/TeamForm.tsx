// ============================================================
// Module 01 — Team Create/Edit Form (with Initial People Assignment)
// ============================================================

import React, { useState } from 'react';
import { UserPlus, X } from 'lucide-react';
import { useTranslation } from '../../i18n/I18nContext';

export interface TeamMemberDraft {
    name: string;
    role: string;
}

export interface TeamFormData {
    name: string;
    technical_area: string;
    capacity_notes: string;
    initial_members?: TeamMemberDraft[];
}

interface ContactOption {
    id: string;
    full_name: string;
    title?: string;
    stakeholder_role?: string;
}

interface Props {
    onSubmit: (data: TeamFormData) => void;
    onClose: () => void;
    initialData?: Partial<TeamFormData> | null;
    contacts?: ContactOption[];
    defaultUserName?: string;
}

export function TeamForm({ onSubmit, onClose, initialData, contacts = [], defaultUserName }: Props) {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const isEdit = Boolean(initialData);

    const [name, setName] = useState(initialData?.name || '');
    const [technicalArea, setTechnicalArea] = useState(initialData?.technical_area || '');
    const [capacityNotes, setCapacityNotes] = useState(initialData?.capacity_notes || '');
    const [members, setMembers] = useState<TeamMemberDraft[]>([]);
    const [memberName, setMemberName] = useState('');
    const [memberRole, setMemberRole] = useState('');

    const addDraftMember = (mName: string, mRole: string) => {
        const clean = mName.trim();
        if (!clean) return;
        if (members.some(m => m.name.toLowerCase() === clean.toLowerCase())) return;
        setMembers(prev => [...prev, { name: clean, role: mRole.trim() || (es ? 'Miembro del equipo' : 'Team Member') }]);
        setMemberName('');
        setMemberRole('');
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const finalMembers = [...members];
        if (!isEdit && memberName.trim()) {
            const clean = memberName.trim();
            if (!finalMembers.some(m => m.name.toLowerCase() === clean.toLowerCase())) {
                finalMembers.push({
                    name: clean,
                    role: memberRole.trim() || (es ? 'Miembro del equipo' : 'Team Member'),
                });
            }
        }
        onSubmit({
            name,
            technical_area: technicalArea,
            capacity_notes: capacityNotes,
            initial_members: !isEdit && finalMembers.length > 0 ? finalMembers : undefined,
        });
    };

    return (
        <div className="modal-overlay" onClick={onClose}>
            <div className="modal" onClick={e => e.stopPropagation()}>
                <div className="modal__header">
                    <h3 className="modal__title">
                        {isEdit ? t('roadmap.form.team_edit') : t('roadmap.form.team_add')}
                    </h3>
                    <button type="button" className="modal__close" aria-label="Close" onClick={onClose}>
                        <X size={16} aria-hidden="true" />
                    </button>
                </div>
                <form onSubmit={handleSubmit}>
                    <div className="modal__body">
                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.team_name')}</label>
                            <input
                                className="form-input"
                                value={name}
                                onChange={e => setName(e.target.value)}
                                placeholder={es ? 'Ej.: Equipo de Operaciones / Mejora' : t('roadmap.form.team_name_ph')}
                                required
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.tech')}</label>
                            <input
                                className="form-input"
                                value={technicalArea}
                                onChange={e => setTechnicalArea(e.target.value)}
                                placeholder={es ? 'Ej.: Pedidos, ERP, revisión de excepciones' : t('roadmap.form.tech_ph')}
                            />
                        </div>
                        <div className="form-group">
                            <label className="form-label">{t('roadmap.form.cap')}</label>
                            <textarea
                                className="form-textarea"
                                rows={2}
                                value={capacityNotes}
                                onChange={e => setCapacityNotes(e.target.value)}
                                placeholder={t('roadmap.form.cap_ph')}
                            />
                        </div>

                        {!isEdit && (
                            <div className="form-group" style={{ marginBottom: 0 }}>
                                <label className="form-label">
                                    {es ? 'Asignar personas al equipo (opcional)' : 'Assign people to this team (optional)'}
                                </label>
                                {(contacts.length > 0 || defaultUserName) && (
                                    <div className="plan-contact-picks" style={{ marginBottom: 8 }}>
                                        {defaultUserName && (
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                style={{ fontSize: '11px', padding: '2px 8px' }}
                                                onClick={() => addDraftMember(defaultUserName, es ? 'Responsable' : 'Lead')}
                                            >
                                                + {defaultUserName}
                                            </button>
                                        )}
                                        {contacts.slice(0, 6).map(c => (
                                            <button
                                                key={c.id}
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                style={{ fontSize: '11px', padding: '2px 8px' }}
                                                onClick={() => addDraftMember(c.full_name, c.title || c.stakeholder_role || '')}
                                            >
                                                + {c.full_name}
                                            </button>
                                        ))}
                                    </div>
                                )}

                                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <input
                                        className="form-input"
                                        style={{ flex: '1 1 150px', minHeight: 34, fontSize: '12px' }}
                                        value={memberName}
                                        onChange={e => setMemberName(e.target.value)}
                                        placeholder={es ? 'Nombre de la persona…' : 'Person name…'}
                                    />
                                    <input
                                        className="form-input"
                                        style={{ flex: '1 1 130px', minHeight: 34, fontSize: '12px' }}
                                        value={memberRole}
                                        onChange={e => setMemberRole(e.target.value)}
                                        placeholder={es ? 'Rol (ej. Process Owner)' : 'Role (e.g. Process Owner)'}
                                    />
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        disabled={!memberName.trim()}
                                        onClick={() => addDraftMember(memberName, memberRole)}
                                    >
                                        <span className="plan-btn-content">
                                            <UserPlus size={13} aria-hidden="true" />
                                            <span>{es ? 'Añadir' : 'Add'}</span>
                                        </span>
                                    </button>
                                </div>

                                {members.length > 0 && (
                                    <div className="plan-team-card__members" style={{ marginTop: 8 }}>
                                        {members.map(m => (
                                            <span key={m.name} className="plan-member-chip">
                                                <span>{m.name}</span>
                                                <span className="plan-member-chip__role">· {m.role}</span>
                                                <button
                                                    type="button"
                                                    className="plan-member-chip__remove"
                                                    aria-label={`Remove ${m.name}`}
                                                    onClick={() => setMembers(prev => prev.filter(x => x.name !== m.name))}
                                                >
                                                    <X size={12} aria-hidden="true" />
                                                </button>
                                            </span>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                    <div className="modal__footer">
                        <button type="button" className="btn btn--secondary" onClick={onClose}>
                            {t('action.cancel')}
                        </button>
                        <button type="submit" className="btn btn--primary">
                            {isEdit ? t('roadmap.form.prog_save') : t('roadmap.form.team_add')}
                        </button>
                    </div>
                </form>
            </div>
        </div>
    );
}
