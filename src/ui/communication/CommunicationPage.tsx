// ============================================================
// Module 07 — Communication Page
// ============================================================

import React, { useState, useCallback } from 'react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useFollowUpProgram } from '../shared/components/useFollowUpProgram';
import { ID } from '../../domain/shared/types';
import { StakeholderGroupService, CommTemplateService, CommEventService } from '../../api/communication/communication-service';
import { calculateOpiTForProgram } from '../../api/opiT/opiT-service';
import { AUDIENCE_TYPES, TEMPLATE_TYPES } from '../../domain/communication/entities';
import { useTranslation } from '../../i18n/I18nContext';
import { processTrace } from '../../api/shared/process-trace';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { ProcessMilestonePanel } from './ProcessMilestonePanel';
import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';

type Tab = 'events' | 'templates' | 'groups';

export function CommunicationPage() {
    const { t, language } = useTranslation();
    const { program, programs, params: contextParams } = useFollowUpProgram();
    const confirmAction = useConfirm();
    const { company, currentUser } = useAuth();
    const es = language === 'es';
    const canWrite = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const actor = currentUser.name;
    const [, setRefreshKey] = useState(0);
    const [openDraft, setOpenDraft] = useState<string>();
    const [activeTab, setActiveTab] = useState<Tab>('events');
    const [showTemplateForm, setShowTemplateForm] = useState(false);
    const [showGroupForm, setShowGroupForm] = useState(false);
    const [showGenerateForm, setShowGenerateForm] = useState(false);
    const refresh = useCallback((draftId?: string) => {
        if (draftId) setOpenDraft(draftId);
        setRefreshKey(k => k + 1);
    }, []);
    const templates = program ? CommTemplateService.getByProgram(program.id) : [];
    const groups = program ? StakeholderGroupService.getByProgram(program.id) : [];
    const events = program ? CommEventService.getByProgram(program.id) : [];
    const requestedProcess = contextParams.get('process');
    const requestedRevision = Number(contextParams.get('revision'));
    const scopedEvents = requestedProcess && company
        ? events.filter(event => processTrace.forRecord(company.id, 'communication', event.id).some(link =>
            link.origin.processId === requestedProcess && link.origin.programId === program?.id &&
            (!requestedRevision || link.origin.revision === requestedRevision)))
        : events;
    const linkedEvent = scopedEvents.find(event => event.id === (contextParams.get('record') ?? openDraft));
    const visibleEvents = linkedEvent ? [linkedEvent, ...scopedEvents.filter(event => event !== linkedEvent)] : scopedEvents;

    // --- Actions ---

    const handleCreateTemplate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canWrite) return;
        try {
            CommTemplateService.create({
                name: fd.get('name') as string, type: fd.get('type') as string,
                audience_type: fd.get('audience_type') as string,
                subject_template: fd.get('subject_template') as string,
                body_template: fd.get('body_template') as string, program_id: program.id,
            }, actor);
            setShowTemplateForm(false); toast.success('Communication template saved.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleCreateGroup = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canWrite) return;
        try {
            StakeholderGroupService.create({
                name: fd.get('name') as string, audience_type: fd.get('audience_type') as string,
                members: (fd.get('members') as string || '').split(',').map(m => m.trim()).filter(Boolean),
                program_id: program.id,
            }, actor);
            setShowGroupForm(false); toast.success('Stakeholder group created.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleGenerate = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program || !canWrite) return;
        try {
            const liveOpi = calculateOpiTForProgram(program.id);
            const activeBreakers = liveOpi.circuitBreakers.filter(cb => cb.active);
            CommEventService.generate({
                template_id: fd.get('template_id') as ID,
                stakeholder_group_id: fd.get('stakeholder_group_id') as ID,
                variables: {
                    program_name: program.name,
                    program: program.name,
                    date: new Date().toLocaleDateString(),
                    status: `${liveOpi.statusLabel} (OPI-T ${liveOpi.totalScore}/100)`,
                    OPI_score: String(liveOpi.totalScore),
                    detail:
                        activeBreakers.length > 0
                            ? activeBreakers.map(b => `${b.type}: ${b.reason}`).join('; ')
                            : 'No active Circuit Breakers.',
                    author: actor,
                },
                program_id: program.id,
            }, actor);
            setShowGenerateForm(false); toast.success('Communication draft generated.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    return (
        <div className="communication-page">
            <div className="page__header">
                <div>
                    <h2 className="page__title">{t('comm.title')}</h2>
                    <p className="page__subtitle">{t('comm.subtitle')}</p>
                </div>
            </div>


            {programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">📨</div>
                    <div className="empty-state__title">{t('comm.empty_prog_title')}</div>
                    <div className="empty-state__text">{t('comm.empty_prog_desc')}</div>
                </div>
            ) : (
                <>
                    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 'var(--space-md)' }}>
                        <div className="segmented-control">
                            {([
                                { id: 'events', label: t('comm.tab_events'), icon: '📨' },
                                { id: 'templates', label: t('comm.tab_templates'), icon: '📄' },
                                { id: 'groups', label: t('comm.tab_groups'), icon: '👥' },
                            ] as { id: Tab; label: string; icon: string }[]).map(tab => (
                                <button
                                    key={tab.id}
                                    className={`segmented-control__btn ${activeTab === tab.id ? 'segmented-control__btn--active' : ''}`}
                                    onClick={() => setActiveTab(tab.id)}
                                >
                                    <span style={{ marginRight: '6px' }}>{tab.icon}</span>
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {program && activeTab === 'events' && (
                        <ProcessMilestonePanel program={program} refresh={refresh} />
                    )}

                    {/* --- EVENTS TAB --- */}
                    {activeTab === 'events' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 className="card__title">{t('comm.events_title')}</h3>
                                <button
                                    className="btn btn--primary btn--sm"
                                    onClick={() => setShowGenerateForm(!showGenerateForm)}
                                    disabled={!canWrite || Boolean(requestedProcess) || templates.length === 0 || groups.length === 0}
                                    title={templates.length === 0 || groups.length === 0 ? t('comm.btn_generate_disabled') : t('comm.btn_generate_enabled')}
                                >
                                    {t('comm.btn_generate')}
                                </button>
                            </div>

                            {showGenerateForm && (
                                <div style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)', animation: 'fadeIn 0.2s' }}>
                                    <form onSubmit={handleGenerate}>
                                        <div className="form-row">
                                            <div className="form-group"><label className="form-label">{t('comm.gen_template')}</label>
                                                <select className="form-select" name="template_id" required autoFocus><option value="">{t('comm.gen_sel_template')}</option>{templates.map(tpl => <option key={tpl.id} value={tpl.id}>{tpl.name}</option>)}</select>
                                            </div>
                                            <div className="form-group"><label className="form-label">{t('comm.gen_audience')}</label>
                                                <select className="form-select" name="stakeholder_group_id" required><option value="">{t('comm.gen_sel_audience')}</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
                                            </div>
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)', marginTop: 'var(--space-md)' }}>
                                            <button type="button" className="btn btn--secondary" onClick={() => setShowGenerateForm(false)}>{t('action.cancel')}</button>
                                            <button type="submit" className="btn btn--primary">{t('comm.btn_gen_draft')}</button>
                                        </div>
                                    </form>
                                </div>
                            )}

                            {visibleEvents.length === 0 ? (
                                <div className="empty-state" style={{ padding: 'var(--space-2xl) 0', border: 'none' }}>
                                    <div style={{ fontSize: '2rem', marginBottom: 'var(--space-sm)' }}>📭</div>
                                    <div className="text-muted">{t('comm.empty_events')}</div>
                                </div>
                            ) : (
                                <div className="list-group">
                                    {visibleEvents.map(ev => (
                                        <div key={ev.id} id={ev.id} aria-current={ev === linkedEvent ? 'true' : undefined} className="list-group__item glass-panel-interactive animate-slide-up" style={{
                                            display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)',
                                            borderLeft: ev.status === 'sent' ? '3px solid var(--color-success)' : '3px solid var(--color-warning)',
                                            padding: 'var(--space-lg)'
                                        }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                                <div>
                                                    <h4 style={{ fontSize: '15px', fontWeight: 600, color: 'var(--color-text-primary)', marginBottom: '4px' }}>{ev.subject}</h4>
                                                    <LinkedProcessOrigin kind="communication" recordId={ev.id} />
                                                    <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', display: 'flex', gap: '8px', alignItems: 'center' }}>
                                                        <span>{t('comm.lbl_to')} {groups.find(group => group.id === ev.stakeholder_group_id)?.name ?? (es ? 'Audiencia archivada' : 'Archived audience')}</span>
                                                        <span>•</span>
                                                        <span>{new Date(ev.audit.created_at).toLocaleString()}</span>
                                                        <span>•</span>
                                                        <span>{t('comm.lbl_by')} {ev.sent_by}</span>
                                                    </div>
                                                </div>
                                                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                                                    <span className={`badge ${ev.status === 'sent' ? 'badge--success' : 'badge--warning'}`} style={{ textTransform: 'uppercase' }}>
                                                        {ev.status}
                                                    </span>
                                                    {canWrite && ev.status === 'draft' && (
                                                        <button
                                                            className="btn btn--primary btn--sm"
                                                            style={{ fontSize: '11px', padding: '4px 10px', height: 'auto' }}
                                                            onClick={async () => {
                                                                const es = language === 'es';
                                                                if (await confirmAction({
                                                                    title: es ? 'Registrar envío externo' : 'Record external send',
                                                                    message: es ? 'Confirma que ya enviaste este mensaje por otro canal.'
                                                                        : 'Confirm you already sent this message through another channel.',
                                                                    confirmLabel: es ? 'Registrar envío' : 'Record send',
                                                                })) {
                                                                    CommEventService.markSent(ev.id, actor);
                                                                    refresh();
                                                                }
                                                            }}
                                                        >
                                                            {language === 'es' ? 'Registrar envío externo' : 'Record external send'}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>

                                            <details open={ev === linkedEvent || undefined} style={{
                                                background: 'var(--color-bg-tertiary)',
                                                padding: 'var(--space-md)',
                                                borderRadius: 'var(--radius-sm)',
                                                fontSize: '13px',
                                                lineHeight: '1.5',
                                                fontFamily: 'monospace',
                                                color: 'var(--color-text-secondary)',
                                                marginTop: 'var(--space-xs)'
                                            }}>
                                                <summary>{es ? 'Leer mensaje' : 'Read message'}</summary>
                                                <div style={{ whiteSpace: 'pre-wrap' }}>{ev.body}</div>
                                            </details>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* --- TEMPLATES TAB --- */}
                    {activeTab === 'templates' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 className="card__title">{t('comm.tpl_title')}</h3>
                                <button className="btn btn--primary btn--sm" onClick={() => setShowTemplateForm(!showTemplateForm)}>{t('comm.btn_new_tpl')}</button>
                            </div>

                            {showTemplateForm && (
                                <div style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)' }}>
                                    <form onSubmit={handleCreateTemplate}>
                                        <div className="form-row">
                                            <div className="form-group"><label className="form-label">{t('comm.tpl_name')}</label><input className="form-input" name="name" required placeholder={t('comm.tpl_name_ph')} autoFocus /></div>
                                            <div className="form-group"><label className="form-label">{t('comm.tpl_type')}</label><select className="form-select" name="type">{TEMPLATE_TYPES.map(typeOpt => <option key={typeOpt} value={typeOpt}>{typeOpt}</option>)}</select></div>
                                            <div className="form-group"><label className="form-label">{t('comm.tpl_audience')}</label><select className="form-select" name="audience_type">{AUDIENCE_TYPES.map(audOpt => <option key={audOpt} value={audOpt}>{audOpt}</option>)}</select></div>
                                        </div>
                                        <div className="form-group"><label className="form-label">{t('comm.tpl_subj')}</label><input className="form-input" name="subject_template" placeholder={t('comm.tpl_subj_ph')} /></div>
                                        <div className="form-group"><label className="form-label">{t('comm.tpl_body')}</label><textarea className="form-textarea" name="body_template" rows={4} placeholder={t('comm.tpl_body_ph')} /></div>

                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)', marginTop: 'var(--space-md)' }}>
                                            <button type="button" className="btn btn--secondary" onClick={() => setShowTemplateForm(false)}>{t('action.cancel')}</button>
                                            <button type="submit" className="btn btn--primary">{t('comm.btn_create_tpl')}</button>
                                        </div>
                                    </form>
                                </div>
                            )}

                            <div style={{ padding: 'var(--space-md)' }}>
                                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 'var(--space-md)' }}>
                                    {templates.map(tpl => (
                                        <div key={tpl.id} style={{
                                            border: '1px solid var(--color-border)',
                                            borderRadius: 'var(--radius-md)',
                                            padding: 'var(--space-lg)',
                                            background: 'var(--color-bg-primary)',
                                            display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)',
                                            boxShadow: 'var(--shadow-sm)',
                                            height: '100%'
                                        }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                                                <h4 style={{ fontWeight: 600, color: 'var(--color-primary)', fontSize: '15px' }}>{tpl.name}</h4>
                                                <span className="badge badge--neutral" style={{ fontSize: '10px' }}>{tpl.type}</span>
                                            </div>

                                            <div style={{ fontSize: '12px', color: 'var(--color-text-muted)' }}>
                                                {t('comm.lbl_audience')} <span style={{ color: 'var(--color-text-primary)' }}>{tpl.audience_type}</span>
                                            </div>

                                            <div style={{
                                                marginTop: 'var(--space-xs)',
                                                padding: 'var(--space-sm)',
                                                background: 'var(--color-bg-tertiary)',
                                                borderRadius: 'var(--radius-sm)',
                                                fontSize: '11px',
                                                fontFamily: 'monospace',
                                                color: 'var(--color-text-secondary)',
                                                flex: 1,
                                                overflow: 'hidden'
                                            }}>
                                                <div style={{ fontWeight: 700, marginBottom: '2px' }}>{tpl.subject_template || t('comm.lbl_no_subj')}</div>
                                                <div style={{ opacity: 0.8 }}>{tpl.body_template ? tpl.body_template.substring(0, 100) + (tpl.body_template.length > 100 ? '...' : '') : t('comm.lbl_no_body')}</div>
                                            </div>
                                        </div>
                                    ))}
                                    {templates.length === 0 && (
                                        <div style={{ gridColumn: '1 / -1', padding: 'var(--space-xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                                            {t('comm.empty_tpl')}
                                        </div>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}

                    {/* --- GROUPS TAB --- */}
                    {activeTab === 'groups' && (
                        <div className="card glass-panel animate-fade-in">
                            <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <h3 className="card__title">{t('comm.grp_title')}</h3>
                                <button className="btn btn--primary btn--sm" onClick={() => setShowGroupForm(!showGroupForm)}>{t('comm.btn_new_grp')}</button>
                            </div>

                            {showGroupForm && (
                                <div style={{ padding: 'var(--space-lg)', background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)' }}>
                                    <form onSubmit={handleCreateGroup}>
                                        <div className="form-row">
                                            <div className="form-group"><label className="form-label">{t('comm.grp_name')}</label><input className="form-input" name="name" required placeholder={t('comm.grp_name_ph')} autoFocus /></div>
                                            <div className="form-group"><label className="form-label">{t('comm.grp_aud_type')}</label><select className="form-select" name="audience_type">{AUDIENCE_TYPES.map(a => <option key={a} value={a}>{a}</option>)}</select></div>
                                        </div>
                                        <div className="form-group"><label className="form-label">{t('comm.grp_members')}</label><input className="form-input" name="members" placeholder={t('comm.grp_members_ph')} /></div>

                                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)', marginTop: 'var(--space-md)' }}>
                                            <button type="button" className="btn btn--secondary" onClick={() => setShowGroupForm(false)}>{t('action.cancel')}</button>
                                            <button type="submit" className="btn btn--primary">{t('comm.btn_create_grp')}</button>
                                        </div>
                                    </form>
                                </div>
                            )}

                            <div className="list-group">
                                {groups.map(g => (
                                    <div key={g.id} className="list-group__item" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: 'var(--space-lg)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-md)' }}>
                                            <div style={{
                                                width: '40px', height: '40px', borderRadius: '50%',
                                                background: 'var(--color-accent-primary)', color: '#fff',
                                                display: 'flex', alignItems: 'center', justifyContent: 'center',
                                                fontSize: '18px'
                                            }}>
                                                👥
                                            </div>
                                            <div>
                                                <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--color-text-primary)' }}>{g.name}</div>
                                                <div style={{ width: 'fit-content' }}>
                                                    <span className="badge badge--neutral" style={{ fontSize: '10px', marginTop: '4px' }}>{g.audience_type}</span>
                                                </div>
                                            </div>
                                        </div>

                                        <div style={{ textAlign: 'right' }}>
                                            <div style={{ fontSize: '1.2rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>{g.members.length}</div>
                                            <div style={{ fontSize: '11px', color: 'var(--color-text-muted)', textTransform: 'uppercase' }}>{t('comm.lbl_members')}</div>
                                        </div>
                                    </div>
                                ))}
                                {groups.length === 0 && (
                                    <div style={{ padding: 'var(--space-2xl)', textAlign: 'center', color: 'var(--color-text-muted)' }}>
                                        {t('comm.empty_grp')}
                                    </div>
                                )}
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
