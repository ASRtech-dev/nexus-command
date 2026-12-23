import { useState } from 'react';
import { Pencil, Trash2, UserPlus, Users, X } from 'lucide-react';
import { ID, Team, TeamMember } from '../../domain/shared/types';
import { Initiative } from '../../domain/roadmap/entities';
import { useTranslation } from '../../i18n/I18nContext';
import { InfoPopover } from '../shared/components/InfoPopover';

interface ContactOption {
    id: string;
    full_name: string;
    title?: string;
    stakeholder_role?: string;
}

interface Props {
    teams: Team[];
    membersByTeam: Record<string, TeamMember[]>;
    initiatives: Initiative[];
    contacts: ContactOption[];
    currentUserName: string;
    onAddTeam: () => void;
    onEditTeam: (team: Team) => void;
    onDeleteTeam: (teamId: ID) => void;
    onAddMember: (teamId: ID, name: string, role: string) => void;
    onRemoveMember: (memberId: ID) => void;
}

function initialsOf(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return '?';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function ProgramTeamsPanel({
    teams,
    membersByTeam,
    initiatives,
    contacts,
    currentUserName,
    onAddTeam,
    onEditTeam,
    onDeleteTeam,
    onAddMember,
    onRemoveMember,
}: Props) {
    const { t, language } = useTranslation();
    const es = language === 'es';
    const [openMemberFormFor, setOpenMemberFormFor] = useState<string | null>(null);
    const [draftName, setDraftName] = useState('');
    const [draftRole, setDraftRole] = useState('');

    const submitMember = (teamId: ID) => {
        if (!draftName.trim()) return;
        onAddMember(teamId, draftName.trim(), draftRole.trim() || (es ? 'Miembro del equipo' : 'Team Member'));
        setDraftName('');
        setDraftRole('');
        setOpenMemberFormFor(null);
    };

    return (
        <div className="plan-tool-panel">
            <div className="plan-section-head">
                <div className="plan-section-head__left">
                    <div className="plan-section-head__title-row">
                        <Users size={16} color="#7dd3fc" aria-hidden="true" />
                        <strong style={{ fontSize: '0.9rem' }}>
                            {es ? 'Equipos y personas asignadas' : 'Teams & assigned people'}
                        </strong>
                    </div>
                    <p className="plan-section-head__sub">
                        {es
                            ? 'Organiza quién ejecuta cada bloque de mejora y asigna empleados o responsables desde los contactos de la empresa.'
                            : 'Organize who delivers each improvement stream and assign employees or owners from your company directory.'}
                    </p>
                </div>
                <button type="button" className="btn btn--secondary btn--sm" onClick={onAddTeam}>
                    <span className="plan-btn-content">
                        <Users size={13} aria-hidden="true" />
                        <span>{es ? 'Añadir equipo' : 'Add team'}</span>
                    </span>
                </button>
            </div>

            {teams.length === 0 ? (
                <div className="text-sm text-muted" style={{ padding: '12px 0' }}>
                    {t('roadmap.empty_teams')}
                </div>
            ) : (
                <div className="plan-teams-grid">
                    {teams.map(team => {
                        const members = membersByTeam[team.id] ?? [];
                        const teamInits = initiatives.filter(i => i.team_id === team.id);
                        const activeInits = teamInits.filter(i => i.status === 'in_progress').length;
                        const addingHere = openMemberFormFor === team.id;
                        const memberNamesLower = new Set(members.map(m => m.name.toLowerCase()));
                        const suggestedContacts = contacts.filter(c => !memberNamesLower.has(c.full_name.toLowerCase()));

                        return (
                            <article key={team.id} className="plan-team-card">
                                <div className="plan-team-card__head">
                                    <div style={{ minWidth: 0 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                            <span className="plan-team-card__name">{team.name}</span>
                                            {team.capacity_notes && (
                                                <InfoPopover
                                                    label={es ? `Notas de capacidad de ${team.name}` : `Capacity notes for ${team.name}`}
                                                    title={es ? 'Capacidad del equipo' : 'Team capacity'}
                                                    body={team.capacity_notes}
                                                />
                                            )}
                                        </div>
                                        <div className="plan-team-card__area">
                                            {team.technical_area || (es ? 'Sin área definida' : 'No area specified')} ·{' '}
                                            <span className="tabular-nums">
                                                {teamInits.length} {es ? 'tareas' : 'items'}
                                                {activeInits > 0 ? ` (${activeInits} ${es ? 'activas' : 'active'})` : ''}
                                            </span>
                                        </div>
                                    </div>

                                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                                        <button
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            style={{ padding: '3px 7px' }}
                                            title={es ? 'Asignar persona' : 'Assign person'}
                                            aria-label={`Assign person to ${team.name}`}
                                            onClick={() => {
                                                setOpenMemberFormFor(addingHere ? null : team.id);
                                                setDraftName('');
                                                setDraftRole('');
                                            }}
                                        >
                                            <UserPlus size={13} aria-hidden="true" />
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            style={{ padding: '3px 7px' }}
                                            title={t('action.edit')}
                                            aria-label={`Edit ${team.name}`}
                                            onClick={() => onEditTeam(team)}
                                        >
                                            <Pencil size={13} aria-hidden="true" />
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--danger btn--sm"
                                            style={{ padding: '3px 7px' }}
                                            title={t('action.delete')}
                                            aria-label={`Delete ${team.name}`}
                                            onClick={() => onDeleteTeam(team.id)}
                                        >
                                            <Trash2 size={13} aria-hidden="true" />
                                        </button>
                                    </div>
                                </div>

                                <div className="plan-team-card__members">
                                    {members.length === 0 ? (
                                        <span className="text-xs text-muted">
                                            {es ? 'Sin personas asignadas todavía.' : 'No people assigned yet.'}
                                        </span>
                                    ) : (
                                        members.map(member => (
                                            <span key={member.id} className="plan-member-chip">
                                                <span className="plan-member-chip__avatar" aria-hidden="true">
                                                    {initialsOf(member.name)}
                                                </span>
                                                <span>{member.name}</span>
                                                {member.role && (
                                                    <span className="plan-member-chip__role">· {member.role}</span>
                                                )}
                                                <button
                                                    type="button"
                                                    className="plan-member-chip__remove"
                                                    aria-label={`Remove ${member.name} from ${team.name}`}
                                                    onClick={() => onRemoveMember(member.id)}
                                                >
                                                    <X size={12} aria-hidden="true" />
                                                </button>
                                            </span>
                                        ))
                                    )}
                                </div>

                                {addingHere && (
                                    <form
                                        className="plan-member-form"
                                        onSubmit={e => {
                                            e.preventDefault();
                                            submitMember(team.id);
                                        }}
                                    >
                                        {(suggestedContacts.length > 0 || !memberNamesLower.has(currentUserName.toLowerCase())) && (
                                            <div className="plan-contact-picks">
                                                {!memberNamesLower.has(currentUserName.toLowerCase()) && (
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        style={{ fontSize: '11px', padding: '2px 7px' }}
                                                        onClick={() => {
                                                            onAddMember(team.id, currentUserName, es ? 'Responsable' : 'Lead');
                                                            setOpenMemberFormFor(null);
                                                        }}
                                                    >
                                                        + {currentUserName}
                                                    </button>
                                                )}
                                                {suggestedContacts.slice(0, 5).map(contact => (
                                                    <button
                                                        key={contact.id}
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        style={{ fontSize: '11px', padding: '2px 7px' }}
                                                        onClick={() => {
                                                            onAddMember(
                                                                team.id,
                                                                contact.full_name,
                                                                contact.title || contact.stakeholder_role || (es ? 'Colaborador' : 'Contributor')
                                                            );
                                                            setOpenMemberFormFor(null);
                                                        }}
                                                    >
                                                        + {contact.full_name}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                        <input
                                            className="form-input"
                                            value={draftName}
                                            onChange={e => setDraftName(e.target.value)}
                                            placeholder={es ? 'Nombre completo…' : 'Full name…'}
                                            aria-label={es ? 'Nombre del miembro' : 'Member name'}
                                        />
                                        <input
                                            className="form-input"
                                            value={draftRole}
                                            onChange={e => setDraftRole(e.target.value)}
                                            placeholder={es ? 'Rol (ej. Process Owner)' : 'Role (e.g. Process Owner)'}
                                            aria-label={es ? 'Rol del miembro' : 'Member role'}
                                        />
                                        <button
                                            type="submit"
                                            className="btn btn--primary btn--sm"
                                            disabled={!draftName.trim()}
                                        >
                                            {es ? 'Asignar' : 'Assign'}
                                        </button>
                                    </form>
                                )}
                            </article>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
