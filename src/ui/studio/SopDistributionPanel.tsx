// ============================================================
// Controlled SOP Distribution & Team Adoption Panel (WF-K1 -> CB-6)
// Lives inside Studio Tab 3 SOP Accordion when SOP is Approved & current.
// Operational employees confirm via /sop-ack/:token without needing a Nexus login.
// ============================================================

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, Mail, Plus, Send, Users } from 'lucide-react';
import { toast } from 'sonner';
import { crmApi } from '../../api/http-client';
import { ProgramService, TeamMemberService, TeamService } from '../../api/roadmap/program-team-service';
import { sopDistributionApi, type SopRecipientInput } from '../../api/sop-distribution';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { InfoPopover } from '../shared/components/InfoPopover';

const MAILPIT_URL = 'http://localhost:8025';

interface Props {
    processId: string;
    companyId: string;
    sopVersion: number;
    processName: string;
    canWrite: boolean;
}

export function SopDistributionPanel({
    processId,
    companyId,
    sopVersion,
    processName,
    canWrite,
}: Props) {
    const { language } = useTranslation();
    const es = language === 'es';
    const confirmAction = useConfirm();
    const queryClient = useQueryClient();

    const [selectedEmails, setSelectedEmails] = useState<string[]>([]);
    const [customRecipients, setCustomRecipients] = useState<SopRecipientInput[]>([]);
    const [draftName, setDraftName] = useState('');
    const [draftEmail, setDraftEmail] = useState('');
    const [draftRole, setDraftRole] = useState('');
    const [note, setNote] = useState('');

    const distKey = ['sop-distributions', companyId, processId];
    const distributionsQuery = useQuery({
        queryKey: distKey,
        queryFn: () => sopDistributionApi.list(processId),
        retry: false,
    });

    const contactsQuery = useQuery({
        queryKey: ['crm', 'contacts', companyId],
        queryFn: () => crmApi.listContacts(companyId),
        enabled: Boolean(companyId && typeof crmApi.listContacts === 'function'),
        retry: false,
    });

    // Cross-module synergy: highlight company contacts who belong to Improvement Plan teams linked to this process
    const programTeamMemberNames = useMemo(() => {
        const names = new Set<string>();
        const linkedPrograms = ProgramService.getAll().filter(p => (p.process_ids ?? []).includes(processId));
        for (const prog of linkedPrograms) {
            for (const team of TeamService.getByProgram(prog.id)) {
                for (const m of TeamMemberService.getByTeam(team.id)) {
                    names.add(m.name.trim().toLowerCase());
                }
            }
        }
        return names;
    }, [processId]);

    const companyContacts = useMemo(
        () => (contactsQuery.data ?? []).filter(c => Boolean(c.email?.trim())),
        [contactsQuery.data]
    );

    const distributeMutation = useMutation({
        mutationFn: (recipients: SopRecipientInput[]) =>
            sopDistributionApi.distribute(processId, {
                sop_version: sopVersion,
                recipients,
                note: note.trim(),
            }),
        onSuccess: data => {
            queryClient.setQueryData(distKey, data);
            setSelectedEmails([]);
            setCustomRecipients([]);
            setNote('');
            toast.success(
                es
                    ? `SOP v${sopVersion}.0 enviado a ${data.total_sent} destinatario(s). Telemetría CB-6 actualizada.`
                    : `Distributed SOP v${sopVersion}.0. CB-6 adoption telemetry updated.`
            );
        },
        onError: err => {
            toast.error(err instanceof Error ? err.message : 'SOP distribution failed');
        },
    });

    const toggleContactEmail = (email: string) => {
        const clean = email.trim().toLowerCase();
        setSelectedEmails(prev => (prev.includes(clean) ? prev.filter(x => x !== clean) : [...prev, clean]));
    };

    const handleAddCustom = () => {
        const cleanEmail = draftEmail.trim().toLowerCase();
        if (!draftName.trim() || !cleanEmail.includes('@')) return;
        if (!customRecipients.some(r => r.email === cleanEmail)) {
            setCustomRecipients(prev => [
                ...prev,
                { name: draftName.trim(), email: cleanEmail, role: draftRole.trim() || 'Operations' },
            ]);
        }
        setDraftName('');
        setDraftEmail('');
        setDraftRole('');
    };

    const buildRecipients = (): SopRecipientInput[] => {
        const map = new Map<string, SopRecipientInput>();
        for (const c of companyContacts) {
            const clean = c.email.trim().toLowerCase();
            if (selectedEmails.includes(clean)) {
                map.set(clean, {
                    contact_id: c.id,
                    name: c.full_name,
                    email: clean,
                    role: c.title || c.stakeholder_role || '',
                });
            }
        }
        for (const custom of customRecipients) {
            map.set(custom.email, custom);
        }
        return [...map.values()];
    };

    const selectedRecipients = buildRecipients();
    const summary = distributionsQuery.data;

    const handleDistribute = async () => {
        if (selectedRecipients.length === 0) return;
        const ok = await confirmAction({
            title: es ? 'Distribuir SOP aprobado (WF-K1)' : 'Distribute approved SOP (WF-K1)',
            message: es
                ? `Se enviará el PDF controlado del SOP v${sopVersion}.0 (${processName}) a ${selectedRecipients.length} persona(s) con enlace único de acuse de lectura. Esto actualizará el Circuit Breaker CB-6 (Adopción).`
                : `Send controlled SOP v${sopVersion}.0 PDF (${processName}) to ${selectedRecipients.length} recipient(s) with personal read-acknowledgment links. This updates Circuit Breaker CB-6 (Adoption).`,
            confirmLabel: es ? 'Enviar SOP' : 'Send SOP',
            destructive: false,
        });
        if (!ok) return;
        distributeMutation.mutate(selectedRecipients);
    };

    const statusBadge = (st: string) => {
        if (st === 'acknowledged') return { cls: 'badge--success', label: es ? 'Lectura declarada' : 'Declared read' };
        if (st === 'delivered') return { cls: 'badge--informs', label: es ? 'Entregado (SMTP)' : 'Delivered (SMTP)' };
        if (st === 'dispatched') return { cls: 'badge--informs', label: es ? 'Aceptado por n8n' : 'Accepted by n8n' };
        if (st === 'pending_dispatch') return { cls: 'badge--neutral', label: es ? 'Registrado, pendiente de n8n' : 'Recorded, awaiting n8n' };
        if (st === 'blocked') return { cls: 'badge--warning', label: es ? 'Dominio bloqueado' : 'Domain blocked' };
        if (st === 'delivery_failed') return { cls: 'badge--danger', label: es ? 'Error SMTP' : 'SMTP failed' };
        return { cls: 'badge--neutral', label: es ? 'En cola local' : 'Queued local' };
    };

    return (
        <div className="sop-dist-box" aria-label={es ? 'Distribución del SOP y adopción' : 'SOP rollout and adoption'}>
            <div className="sop-dist-box__head">
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Users size={15} color="#34d399" aria-hidden="true" />
                    <strong style={{ fontSize: '0.88rem', color: 'var(--color-text-primary)' }}>
                        {es ? 'Distribución al equipo y adopción (WF-K1 → CB-6)' : 'Team rollout & read-receipt adoption (WF-K1 → CB-6)'}
                    </strong>
                    <InfoPopover
                        wide
                        label={es ? 'Cómo funciona la distribución del SOP' : 'How SOP distribution works'}
                        title={es ? 'Sin cuenta de Nexus · Acuse de lectura real' : 'No Nexus login needed · Live CB-6 adoption'}
                        body={es
                            ? 'Solo los equipos de mejora usan Nexus Command. WF-K1 envía el PDF oficial por correo a los empleados operativos con un enlace personal de un solo uso (/sop-ack/...) para confirmar que lo han leído y alimentar el Circuit Breaker CB-6.'
                            : 'Only improvement teams log into Nexus Command. WF-K1 emails the approved SOP PDF to operational staff with a personal single-use confirmation link (/sop-ack/...) that feeds Circuit Breaker CB-6 (Adoption).'}
                    />
                </div>
                <a
                    href={MAILPIT_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn--secondary btn--sm"
                    style={{ fontSize: '11px' }}
                >
                    <Mail size={12} aria-hidden="true" />
                    <span>{es ? 'Abrir buzón local' : 'Open local mailbox'}</span>
                    <ExternalLink size={11} aria-hidden="true" />
                </a>
            </div>

            {summary && summary.eligible_count > 0 && (
                <div className="sop-dist-meter">
                    <div className="sop-dist-meter__top">
                        <span>
                            {es ? 'Lectura declarada (CB-6):' : 'Declared reading (CB-6):'}{' '}
                            <strong>
                                {summary.acknowledged_count}/{summary.eligible_count}
                            </strong>
                        </span>
                        <strong className="tabular-nums" style={{ color: '#34d399' }}>
                            {summary.adoption_pct ?? 0}%
                        </strong>
                    </div>
                    <div className="sop-dist-meter__track">
                        <div
                            className="sop-dist-meter__fill"
                            style={{ width: `${Math.min(100, summary.adoption_pct ?? 0)}%` }}
                        />
                    </div>
                </div>
            )}

            {canWrite && (
                <div className="sop-dist-form">
                    {companyContacts.length > 0 && (
                        <div className="sop-dist-chips">
                            {companyContacts.map(c => {
                                const clean = c.email.trim().toLowerCase();
                                const active = selectedEmails.includes(clean);
                                const onProgramTeam = programTeamMemberNames.has(c.full_name.trim().toLowerCase());
                                return (
                                    <button
                                        key={c.id}
                                        type="button"
                                        className={`btn ${active ? 'btn--primary' : 'btn--secondary'} btn--sm`}
                                        style={{ fontSize: '11px', padding: '3px 8px' }}
                                        onClick={() => toggleContactEmail(clean)}
                                    >
                                        <span>
                                            {active ? '✓ ' : '+ '}
                                            {c.full_name}
                                            {onProgramTeam ? (es ? ' · Equipo plan' : ' · Plan team') : ''}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    <div className="sop-dist-custom-row">
                        <input
                            className="form-input"
                            value={draftName}
                            onChange={e => setDraftName(e.target.value)}
                            placeholder={es ? 'Otro empleado (nombre)…' : 'Add employee name…'}
                            aria-label={es ? 'Nombre del destinatario' : 'Recipient name'}
                        />
                        <input
                            className="form-input"
                            type="email"
                            value={draftEmail}
                            onChange={e => setDraftEmail(e.target.value)}
                            placeholder="employee@company.example"
                            aria-label={es ? 'Email del destinatario' : 'Recipient email'}
                        />
                        <input
                            className="form-input"
                            value={draftRole}
                            onChange={e => setDraftRole(e.target.value)}
                            placeholder={es ? 'Rol (opcional)' : 'Role (optional)'}
                            aria-label={es ? 'Rol del destinatario' : 'Recipient role'}
                        />
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={!draftName.trim() || !draftEmail.includes('@')}
                            onClick={handleAddCustom}
                        >
                            <Plus size={12} aria-hidden="true" />
                            <span>{es ? 'Añadir' : 'Add'}</span>
                        </button>
                    </div>

                    {customRecipients.length > 0 && (
                        <div className="sop-dist-chips">
                            {customRecipients.map(r => (
                                <span key={r.email} className="badge badge--informs" style={{ fontSize: '11px' }}>
                                    {r.name} ({r.email})
                                </span>
                            ))}
                        </div>
                    )}

                    <div className="sop-dist-send-row">
                        <input
                            className="form-input"
                            style={{ flex: '1 1 240px', minHeight: 32, fontSize: '12px' }}
                            value={note}
                            onChange={e => setNote(e.target.value)}
                            placeholder={
                                es
                                    ? 'Nota opcional para el equipo (ej.: entra en vigor el próximo lunes)…'
                                    : 'Optional rollout note (e.g. effective next Monday)…'
                            }
                        />
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={selectedRecipients.length === 0 || distributeMutation.isPending}
                            onClick={() => void handleDistribute()}
                        >
                            <Send size={13} aria-hidden="true" />
                            <span>
                                {distributeMutation.isPending
                                    ? es ? 'Enviando…' : 'Sending…'
                                    : es
                                      ? `Distribuir SOP PDF (${selectedRecipients.length})`
                                      : `Distribute SOP PDF (${selectedRecipients.length})`}
                            </span>
                        </button>
                    </div>
                </div>
            )}

            {summary && summary.distributions.length > 0 && (
                <div className="sop-dist-list">
                    {summary.distributions.slice(0, 8).map(item => {
                        const badge = statusBadge(item.status);
                        return (
                            <div key={item.id} className="sop-dist-row">
                                <div style={{ minWidth: 0 }}>
                                    <div style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
                                        {item.recipient_name}{' '}
                                        <span className="text-xs text-muted">({item.recipient_email})</span>
                                    </div>
                                    <div className="text-xs text-muted">
                                        v{item.sop_version}.0
                                        {item.acknowledged_at
                                            ? ` · ${es ? 'Lectura declarada por' : 'Reading declared by'} ${item.acknowledged_by_name} (${new Date(item.acknowledged_at).toLocaleDateString()})`
                                            : ` · ${item.delivery_detail}`}
                                    </div>
                                </div>
                                <span className={`badge ${badge.cls}`} style={{ fontSize: '11px' }}>
                                    {item.status === 'acknowledged' && <CheckCircle2 size={11} aria-hidden="true" style={{ marginRight: 3 }} />}
                                    {badge.label}
                                </span>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
