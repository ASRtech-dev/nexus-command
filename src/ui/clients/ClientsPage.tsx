// ============================================================
// Nexus Command — Consulting CRM: Clients, Contacts & Business Processes
// Powered by PostgreSQL + FastAPI + NetworkX + TanStack Query
// ============================================================

import React, { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { crmApi } from '../../api/http-client';
import { useUIStore } from '../../domain/ui/ui-store';
import { useProgram } from '../../domain/program/program-context';
import { ProgramService } from '../../api/roadmap/program-team-service';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { formatCurrency, offsetIsoDate } from '../../domain/shared/types';
import { useTranslation } from '../../i18n/I18nContext';
import { getProcessDepartment } from '../../domain/process/process-stage';
import { ProcessStageBadge } from '../shared/components/ProcessStageBadge';

type DetailTab = 'processes' | 'contacts' | 'programs';

const STAGE_COLORS: Record<string, string> = {
    lead: '#94a3b8',
    discovery: '#0ea5e9',
    proposal: '#8b5cf6',
    active: '#6366f1',
    retainer: '#10b981',
    churned: '#ef4444',
};

const ROLE_COLORS: Record<string, string> = {
    sponsor: '#10b981',
    champion: '#6366f1',
    technical_owner: '#06b6d4',
    end_user: '#94a3b8',
    blocker: '#ef4444',
};

export function ClientsPage() {
    const navigate = useNavigate();
    const { state } = useLocation();
    const openProcessForm = state?.openProcessForm === true;
    const { t } = useTranslation();
    const { currentUser } = useAuth();
    const confirmAction = useConfirm();
    const { setSelectedProgramId } = useProgram();
    const queryClient = useQueryClient();
    const { activeClientId, lockedCompanyId, setActiveClientId, setActiveProcessId } = useUIStore();
    const [activeTab, setActiveTab] = useState<DetailTab>(lockedCompanyId && !openProcessForm ? 'contacts' : 'processes');
    const [showClientForm, setShowClientForm] = useState(false);
    const [showEditClientForm, setShowEditClientForm] = useState(false);
    const [showContactForm, setShowContactForm] = useState(false);
    const [showProcessForm, setShowProcessForm] = useState(openProcessForm);
    const [showProgramForm, setShowProgramForm] = useState(false);
    const [feedback, setFeedback] = useState<string | null>(null);

    const clientsQuery = useQuery({
        queryKey: ['crm', 'clients'],
        queryFn: () => crmApi.listClients(),
    });

    const clients = clientsQuery.data ?? [];
    const selectedClient = lockedCompanyId
        ? clients.find(client => client.id === lockedCompanyId) ?? null
        : clients.find(client => client.id === activeClientId) ?? clients[0] ?? null;
    const selectedClientId = selectedClient?.id ?? null;

    // Automatically keep SME Client linked to a local Program so Roadmap/Risks/Architecture stay in sync
    useEffect(() => {
        if (!selectedClient) return;
        const { program } = ProgramService.ensureLinkedProgram(selectedClient, currentUser.name);
        setSelectedProgramId(program.id);
    }, [selectedClient?.id, selectedClient?.name, currentUser.name, setSelectedProgramId]);

    const contactsQuery = useQuery({
        queryKey: ['crm', 'contacts', selectedClientId],
        queryFn: () => crmApi.listContacts(selectedClientId!),
        enabled: Boolean(selectedClientId),
    });

    const programsQuery = useQuery({
        queryKey: ['crm', 'programs', selectedClientId],
        queryFn: () => crmApi.listPrograms(selectedClientId!),
        enabled: Boolean(selectedClientId),
    });

    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', selectedClientId],
        queryFn: () => crmApi.listProcesses(selectedClientId!),
        enabled: Boolean(selectedClientId),
    });

    const createClientMutation = useMutation({
        mutationFn: crmApi.createClient,
        onSuccess: created => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'clients'] });
            setActiveClientId(created.id);
            setShowClientForm(false);
            setFeedback(`Client "${created.name}" created in PostgreSQL.`);
        },
        onError: err => setFeedback(err instanceof Error ? err.message : 'Failed to create client'),
    });

    const updateClientMutation = useMutation({
        mutationFn: ({
            id,
            body,
        }: {
            id: string;
            body: Parameters<typeof crmApi.updateClient>[1];
        }) => crmApi.updateClient(id, body),
        onSuccess: updated => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'clients'] });
            setShowEditClientForm(false);
            toast.success(`Updated "${updated.name}" settings & PII blocklist.`);
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to update client'),
    });

    const createContactMutation = useMutation({
        mutationFn: ({
            clientId,
            body,
        }: {
            clientId: string;
            body: Parameters<typeof crmApi.createContact>[1];
        }) => crmApi.createContact(clientId, body),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'contacts', selectedClientId] });
            setShowContactForm(false);
            toast.success('Contact added.');
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to create contact'),
    });

    const deleteContactMutation = useMutation({
        mutationFn: crmApi.deleteContact,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'contacts', selectedClientId] });
            toast.success('Contact removed.');
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to delete contact'),
    });

    const createProcessMutation = useMutation({
        mutationFn: crmApi.createProcess,
        onSuccess: created => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes', selectedClientId] });
            setShowProcessForm(false);
            setFeedback(`Process "${created.name}" added and analyzed with NetworkX.`);
            toast.success(`Process "${created.name}" created.`);
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to create process'),
    });

    const analyzeProcessMutation = useMutation({
        mutationFn: crmApi.analyzeProcess,
        onSuccess: res => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes', selectedClientId] });
            setFeedback(
                `NetworkX Analysis complete: DAG=${res.is_dag ? 'Valid' : 'Cycle Detected'} · Critical Path=${res.critical_path_minutes} min · Lead Time=${res.vsm_summary.lead_time_min} min`
            );
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'NetworkX analysis failed'),
    });

    const createProgramMutation = useMutation({
        mutationFn: crmApi.createProgram,
        onSuccess: created => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'programs', selectedClientId] });
            if (selectedClient) {
                const existingMatch = ProgramService.getAll().find(
                    p =>
                        p.client_id === selectedClient.id &&
                        p.name.trim().toLowerCase() === created.name.trim().toLowerCase()
                );
                const localProg =
                    existingMatch ||
                    ProgramService.create(
                        {
                            client_id: selectedClient.id,
                            name: created.name,
                            description: created.description || `Linked engagement for ${selectedClient.name}`,
                            start_date: created.start_date,
                            end_date: created.end_date,
                        },
                        currentUser.name
                    );
                setSelectedProgramId(localProg.id);
            }
            setShowProgramForm(false);
            toast.success(`Program "${created.name}" created and synced.`);
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to create program'),
    });

    const deleteClientMutation = useMutation({
        mutationFn: crmApi.deleteClient,
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'clients'] });
            setActiveClientId(null);
            toast.success('Client deleted.');
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Cannot delete client'),
    });

    const handleCreateClient = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        const techRaw = String(fd.get('tech_stack') || '');
        const piiRaw = String(fd.get('pii_blocklist') || '');
        createClientMutation.mutate({
            name: String(fd.get('name') || ''),
            industry: String(fd.get('industry') || 'General SME'),
            company_size: String(fd.get('company_size') || '10-50'),
            country: String(fd.get('country') || 'ES'),
            lifecycle_stage: String(fd.get('lifecycle_stage') || 'discovery') as
                | 'lead'
                | 'discovery'
                | 'proposal'
                | 'active'
                | 'retainer'
                | 'churned',
            hourly_rate_baseline: Number(fd.get('hourly_rate_baseline') || 35),
            monthly_retainer: Number(fd.get('monthly_retainer') || 0),
            tech_stack: techRaw
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
            pii_blocklist: piiRaw
                .split(',')
                .map(s => s.trim())
                .filter(Boolean),
            notes: String(fd.get('notes') || ''),
        });
    };

    const handleCreateContact = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!selectedClientId) return;
        const fd = new FormData(e.currentTarget);
        createContactMutation.mutate({
            clientId: selectedClientId,
            body: {
                full_name: String(fd.get('full_name') || ''),
                title: String(fd.get('title') || ''),
                stakeholder_role: String(fd.get('stakeholder_role') || 'champion') as
                    | 'sponsor'
                    | 'champion'
                    | 'technical_owner'
                    | 'end_user'
                    | 'blocker',
                email: String(fd.get('email') || ''),
                phone: String(fd.get('phone') || ''),
                notes: String(fd.get('notes') || ''),
            },
        });
    };

    const handleCreateProcess = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!selectedClientId) return;
        const fd = new FormData(e.currentTarget);
        const pt = Number(fd.get('avg_process_time_min') || 15);
        const wt = Number(fd.get('avg_wait_time_min') || 60);
        const name = String(fd.get('name') || '');
        createProcessMutation.mutate({
            client_id: selectedClientId,
            name,
            department: String(fd.get('department') || 'Operations'),
            description: String(fd.get('description') || ''),
            status: String(fd.get('status') || 'as_is') as
                | 'as_is'
                | 'analyzing'
                | 'to_be_designed'
                | 'automated',
            volume_per_month: Number(fd.get('volume_per_month') || 100),
            avg_process_time_min: pt,
            avg_wait_time_min: wt,
            error_rate_pct: Number(fd.get('error_rate_pct') || 5),
            hourly_rate: selectedClient?.hourly_rate_baseline ?? 35,
            automation_tier: 'unclassified',
            graph_nodes: [
                { id: 'step_1', name: 'Trigger / Intake', type: 'external', role_lane: 'Client', duration_min: Math.max(1, Math.round(pt * 0.2)), wait_min: Math.round(wt * 0.3) },
                { id: 'step_2', name: `${name} Core Execution`, type: 'service', role_lane: String(fd.get('department') || 'Operations'), duration_min: Math.max(1, Math.round(pt * 0.6)), wait_min: Math.round(wt * 0.5), critical: true },
                { id: 'step_3', name: 'Validation & Delivery', type: 'database', role_lane: 'QA / Admin', duration_min: Math.max(1, Math.round(pt * 0.2)), wait_min: Math.round(wt * 0.2) },
            ],
            graph_edges: [
                { source: 'step_1', target: 'step_2', edge_type: 'async_event' },
                { source: 'step_2', target: 'step_3', edge_type: 'sync_call' },
            ],
        });
    };

    return (
        <div className="clients-page">
            <div className="page__header">
                <div>
                    <h2 className="page__title">{lockedCompanyId ? t('clients.profile_title') : t('clients.title')}</h2>
                    <p className="page__subtitle">
                        {t(lockedCompanyId ? 'clients.profile_subtitle' : 'clients.subtitle')}
                    </p>
                </div>
                {!lockedCompanyId && <button
                    className="btn btn--primary btn--sm"
                    onClick={() => setShowClientForm(prev => !prev)}
                >
                    {showClientForm ? '✕ Cancel' : t('clients.new_client')}
                </button>}
            </div>

            {feedback && (
                <div
                    className="card"
                    style={{
                        marginBottom: 'var(--space-md)',
                        padding: '10px 16px',
                        borderColor: 'var(--color-accent-primary)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: 'var(--font-size-sm)',
                    }}
                >
                    <span>{feedback}</span>
                    <button
                        className="btn btn--secondary btn--sm"
                        onClick={() => setFeedback(null)}
                    >
                        ✕
                    </button>
                </div>
            )}

            {showClientForm && (
                <div className="card" style={{ marginBottom: 'var(--space-lg)', padding: 'var(--space-lg)' }}>
                    <h3 className="card__title" style={{ marginBottom: 'var(--space-md)' }}>
                        New SME Client Account
                    </h3>
                    <form onSubmit={handleCreateClient}>
                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">Company Name *</label>
                                <input className="form-input" name="name" required placeholder="e.g. Industrias Norte PyME" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Industry</label>
                                <input className="form-input" name="industry" defaultValue="Services & Operations" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Stage</label>
                                <select className="form-select" name="lifecycle_stage" defaultValue="discovery">
                                    <option value="lead">Lead</option>
                                    <option value="discovery">Discovery</option>
                                    <option value="proposal">Proposal</option>
                                    <option value="active">Active</option>
                                    <option value="retainer">Retainer</option>
                                    <option value="churned">Churned</option>
                                </select>
                            </div>
                        </div>
                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">Country</label>
                                <input className="form-input" name="country" defaultValue="ES" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Size</label>
                                <input className="form-input" name="company_size" defaultValue="15-50" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Baseline Hourly Rate (€/$)</label>
                                <input className="form-input" name="hourly_rate_baseline" type="number" step="0.5" defaultValue="35" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">Monthly Retainer (€/$)</label>
                                <input className="form-input" name="monthly_retainer" type="number" step="50" defaultValue="1500" />
                            </div>
                        </div>
                        <div className="form-row">
                            <div className="form-group">
                                <label className="form-label">Tech Stack (comma-separated)</label>
                                <input className="form-input" name="tech_stack" placeholder="ERP, Excel, WhatsApp, n8n" />
                            </div>
                            <div className="form-group">
                                <label className="form-label">PII Blocklist Terms (redacted before AI)</label>
                                <input className="form-input" name="pii_blocklist" placeholder="Company Legal Name, Project Codename" />
                            </div>
                        </div>
                        <div className="form-group">
                            <label className="form-label">Consulting Notes</label>
                            <textarea className="form-textarea" name="notes" rows={2} />
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                            <button type="button" className="btn btn--secondary" onClick={() => setShowClientForm(false)}>
                                Cancel
                            </button>
                            <button type="submit" className="btn btn--primary" disabled={createClientMutation.isPending}>
                                {createClientMutation.isPending ? 'Saving...' : 'Create Client'}
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {clientsQuery.isLoading ? (
                <div className="empty-state">Loading SME clients from FastAPI + PostgreSQL...</div>
            ) : clientsQuery.isError ? (
                <div className="empty-state">
                    <div className="empty-state__icon">🔌</div>
                    <div className="empty-state__title">FastAPI Backend Unreachable</div>
                    <div className="empty-state__text">
                        Start Docker Compose (<code>docker compose up -d</code>) so Vite proxies <code>/api</code> to FastAPI on port 8000.
                    </div>
                </div>
            ) : (
                <div style={{ display: 'grid', gridTemplateColumns: lockedCompanyId ? 'minmax(0, 1fr)' : '320px minmax(0, 1fr)', gap: 'var(--space-lg)', alignItems: 'start' }}>
                    {/* Left: SME Client List */}
                    {!lockedCompanyId && <div className="card glass-panel" style={{ padding: 'var(--space-md)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-md)' }}>
                            <strong style={{ fontSize: 'var(--font-size-sm)' }}>SME Accounts ({clients.length})</strong>
                            <span className="badge badge--informs">PostgreSQL</span>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
                            {clients.map(c => {
                                const isSelected = c.id === selectedClientId;
                                const stageColor = STAGE_COLORS[c.lifecycle_stage] || '#6366f1';
                                return (
                                    <div
                                        key={c.id}
                                        onClick={() => setActiveClientId(c.id)}
                                        style={{
                                            padding: '12px',
                                            borderRadius: 'var(--radius-md)',
                                            cursor: 'pointer',
                                            background: isSelected ? 'rgba(99, 102, 241, 0.14)' : 'var(--color-bg-tertiary)',
                                            border: `1px solid ${isSelected ? 'var(--color-accent-primary)' : 'var(--color-border)'}`,
                                        }}
                                    >
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                            <strong style={{ fontSize: '14px' }}>{c.name}</strong>
                                            <span
                                                style={{
                                                    fontSize: '10px',
                                                    fontWeight: 700,
                                                    textTransform: 'uppercase',
                                                    padding: '2px 7px',
                                                    borderRadius: '999px',
                                                    background: `${stageColor}20`,
                                                    color: stageColor,
                                                }}
                                            >
                                                {c.lifecycle_stage}
                                            </span>
                                        </div>
                                        <div className="text-xs text-muted" style={{ marginTop: '4px' }}>
                                            {c.industry} · {c.country} · {c.company_size} emp
                                        </div>
                                        <div className="text-xs" style={{ marginTop: '6px', color: 'var(--color-text-secondary)' }}>
                                            Rate: <strong>{formatCurrency(c.hourly_rate_baseline, c.country)}/h</strong> · Retainer:{' '}
                                            <strong>{formatCurrency(c.monthly_retainer, c.country)}/mo</strong>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    </div>}

                    {/* Right: Client Detail + Tabs */}
                    {selectedClient ? (
                        <div className="card glass-panel" style={{ padding: 'var(--space-lg)' }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '8px', marginBottom: 'var(--space-md)' }}>
                                <div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                        <h3 style={{ margin: 0, fontSize: '1.35rem' }}>{selectedClient.name}</h3>
                                        <button
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            style={{ padding: '2px 8px', fontSize: '11px' }}
                                            onClick={() => setShowEditClientForm(prev => !prev)}
                                        >
                                            {showEditClientForm ? '✕' : '✏️ Edit'}
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            style={{ color: 'var(--color-danger)', padding: '2px 8px', fontSize: '11px' }}
                                            onClick={async () => {
                                                const ok = await confirmAction({
                                                    title: `Delete ${selectedClient.name}?`,
                                                    message: 'Clients with sealed SHA-256 reports are protected by SOP 04 legal retention.',
                                                    confirmLabel: 'Delete Client',
                                                    destructive: true,
                                                });
                                                if (ok) deleteClientMutation.mutate(selectedClient.id);
                                            }}
                                        >
                                            🗑️
                                        </button>
                                    </div>
                                    <p className="text-muted text-sm" style={{ marginTop: '4px' }}>
                                        {selectedClient.notes || selectedClient.industry}
                                    </p>
                                </div>
                                <div className="segmented-control">
                                    {([
                                        ['processes', `⚙️ Processes (${processesQuery.data?.length ?? 0})`],
                                        ['contacts', `👥 Contacts (${contactsQuery.data?.length ?? 0})`],
                                        ['programs', `🗺️ Programs & PII`],
                                    ] as [DetailTab, string][]).map(([id, label]) => (
                                        <button
                                            key={id}
                                            className={`segmented-control__btn ${activeTab === id ? 'segmented-control__btn--active' : ''}`}
                                            onClick={() => setActiveTab(id)}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {showEditClientForm && (
                                <form
                                    key={selectedClient.id}
                                    onSubmit={e => {
                                        e.preventDefault();
                                        const fd = new FormData(e.currentTarget);
                                        updateClientMutation.mutate({
                                            id: selectedClient.id,
                                            body: {
                                                name: String(fd.get('name') || selectedClient.name).trim(),
                                                industry: String(fd.get('industry') || selectedClient.industry).trim(),
                                                lifecycle_stage: String(fd.get('lifecycle_stage') || selectedClient.lifecycle_stage) as 'lead' | 'discovery' | 'proposal' | 'active' | 'retainer' | 'churned',
                                                hourly_rate_baseline: Number(fd.get('hourly_rate_baseline') || selectedClient.hourly_rate_baseline),
                                                monthly_retainer: Number(fd.get('monthly_retainer') || selectedClient.monthly_retainer),
                                                tech_stack: String(fd.get('tech_stack') || '').split(',').map(s => s.trim()).filter(Boolean),
                                                pii_blocklist: String(fd.get('pii_blocklist') || '').split(',').map(s => s.trim()).filter(Boolean),
                                            },
                                        });
                                    }}
                                    style={{
                                        padding: 'var(--space-md)',
                                        marginBottom: 'var(--space-md)',
                                        background: 'var(--color-bg-tertiary)',
                                        borderRadius: 'var(--radius-md)',
                                        border: '1px solid var(--color-border)',
                                    }}
                                >
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label className="form-label">Company Name</label>
                                            <input className="form-input" name="name" defaultValue={selectedClient.name} required />
                                        </div>
                                        <div className="form-group">
                                            <label className="form-label">Industry</label>
                                            <input className="form-input" name="industry" defaultValue={selectedClient.industry} />
                                        </div>
                                        <div className="form-group">
                                            <label className="form-label">Lifecycle Stage</label>
                                            <select className="form-select" name="lifecycle_stage" defaultValue={selectedClient.lifecycle_stage}>
                                                <option value="lead">Lead</option>
                                                <option value="discovery">Discovery</option>
                                                <option value="proposal">Proposal</option>
                                                <option value="active">Active</option>
                                                <option value="retainer">Retainer</option>
                                                <option value="churned">Churned</option>
                                            </select>
                                        </div>
                                    </div>
                                    <div className="form-row">
                                        <div className="form-group">
                                            <label className="form-label">Hourly Rate Baseline</label>
                                            <input className="form-input" type="number" step="0.5" name="hourly_rate_baseline" defaultValue={selectedClient.hourly_rate_baseline} />
                                        </div>
                                        <div className="form-group">
                                            <label className="form-label">Monthly Retainer</label>
                                            <input className="form-input" type="number" step="50" name="monthly_retainer" defaultValue={selectedClient.monthly_retainer} />
                                        </div>
                                        <div className="form-group">
                                            <label className="form-label">Tech Stack (comma-separated)</label>
                                            <input className="form-input" name="tech_stack" defaultValue={(selectedClient.tech_stack ?? []).join(', ')} />
                                        </div>
                                    </div>
                                    <div className="form-group">
                                        <label className="form-label">PII Blocklist Terms (redacted before AI)</label>
                                        <input className="form-input" name="pii_blocklist" defaultValue={(selectedClient.pii_blocklist ?? []).join(', ')} />
                                    </div>
                                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => setShowEditClientForm(false)}>
                                            Cancel
                                        </button>
                                        <button type="submit" className="btn btn--primary btn--sm" disabled={updateClientMutation.isPending}>
                                            💾 Save Client Changes
                                        </button>
                                    </div>
                                </form>
                            )}

                            {/* TAB 1: BUSINESS PROCESSES + NETWORKX */}
                            {activeTab === 'processes' && (
                                <div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-md)' }}>
                                        <span className="text-sm text-muted">
                                            Deterministic server-side NetworkX graph analysis (DAG, Critical Path, Blast Radius, VSM)
                                        </span>
                                        <button
                                            className="btn btn--primary btn--sm"
                                            onClick={() => setShowProcessForm(prev => !prev)}
                                        >
                                            {showProcessForm ? '✕ Cancel' : '＋ Add Business Process'}
                                        </button>
                                    </div>

                                    {showProcessForm && (
                                        <form
                                            onSubmit={handleCreateProcess}
                                            style={{
                                                padding: 'var(--space-md)',
                                                background: 'var(--color-bg-tertiary)',
                                                borderRadius: 'var(--radius-md)',
                                                marginBottom: 'var(--space-md)',
                                            }}
                                        >
                                            <div className="form-row">
                                                <div className="form-group">
                                                    <label className="form-label">Process Name *</label>
                                                    <input className="form-input" name="name" required placeholder="e.g. Monthly Invoice Reconciliation" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Department</label>
                                                    <input className="form-input" name="department" defaultValue="Operations" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Status</label>
                                                    <select className="form-select" name="status" defaultValue="as_is">
                                                        <option value="as_is">As-Is</option>
                                                        <option value="analyzing">Analyzing</option>
                                                        <option value="to_be_designed">To-Be Designed</option>
                                                        <option value="automated">Automated</option>
                                                    </select>
                                                </div>
                                            </div>
                                            <div className="form-row">
                                                <div className="form-group">
                                                    <label className="form-label">Monthly Volume</label>
                                                    <input className="form-input" name="volume_per_month" type="number" defaultValue="200" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Avg Touch Time (min)</label>
                                                    <input className="form-input" name="avg_process_time_min" type="number" step="0.5" defaultValue="20" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Avg Wait Time (min)</label>
                                                    <input className="form-input" name="avg_wait_time_min" type="number" step="1" defaultValue="90" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Error Rate (%)</label>
                                                    <input className="form-input" name="error_rate_pct" type="number" step="0.5" defaultValue="8" />
                                                </div>
                                            </div>
                                            <div className="form-group">
                                                <label className="form-label">Description</label>
                                                <input className="form-input" name="description" placeholder="Current bottlenecks and manual handoffs..." />
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
                                                <button type="submit" className="btn btn--primary btn--sm" disabled={createProcessMutation.isPending}>
                                                    Save & Analyze
                                                </button>
                                            </div>
                                        </form>
                                    )}

                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-md)' }}>
                                        {(processesQuery.data ?? []).map(proc => {
                                            const analysis = proc.last_analysis as {
                                                is_dag?: boolean;
                                                node_count?: number;
                                                edge_count?: number;
                                                handoff_count?: number;
                                                critical_path_minutes?: number;
                                                critical_path_nodes?: string[];
                                                spof_nodes?: Array<{ id: string; name: string; blast_radius_count: number }>;
                                                vsm_summary?: {
                                                    lead_time_min: number;
                                                    value_add_ratio_pct: number;
                                                    estimated_monthly_hours: number;
                                                    estimated_annual_labor_cost: number;
                                                };
                                            } | null;

                                            return (
                                                <div
                                                    key={proc.id}
                                                    style={{
                                                        padding: 'var(--space-md)',
                                                        background: 'var(--color-bg-tertiary)',
                                                        borderRadius: 'var(--radius-md)',
                                                        border: '1px solid var(--color-border)',
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
                                                        <div>
                                                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                                                <strong style={{ fontSize: '15px' }}>{proc.name}</strong>
                                                                <ProcessStageBadge process={proc} />
                                                                <span className="badge badge--neutral">{getProcessDepartment(proc.department).label}</span>
                                                            </div>
                                                            <p className="text-xs text-muted" style={{ margin: '4px 0 0 0' }}>
                                                                {proc.description} · Vol: {proc.volume_per_month}/mo · Error: {proc.error_rate_pct}% · Tier: <strong>{proc.automation_tier}</strong>
                                                            </p>
                                                        </div>
                                                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                                                            <button
                                                                className="btn btn--secondary btn--sm"
                                                                onClick={() => analyzeProcessMutation.mutate(proc.id)}
                                                                disabled={analyzeProcessMutation.isPending}
                                                            >
                                                                🔬 Run NetworkX
                                                            </button>
                                                            <button
                                                                className="btn btn--primary btn--sm"
                                                                onClick={() => {
                                                                    setActiveClientId(selectedClient.id);
                                                                    setActiveProcessId(proc.id);
                                                                    navigate('/studio');
                                                                }}
                                                            >
                                                                {t('clients.btn_open_studio')}
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {analysis && analysis.vsm_summary && (
                                                        <div
                                                            style={{
                                                                display: 'grid',
                                                                gridTemplateColumns: 'repeat(5, 1fr)',
                                                                gap: '8px',
                                                                marginTop: '12px',
                                                                paddingTop: '12px',
                                                                borderTop: '1px solid var(--color-border)',
                                                            }}
                                                        >
                                                            <div>
                                                                <div className="text-xs text-muted">Topology</div>
                                                                <strong style={{ color: analysis.is_dag ? '#10b981' : '#ef4444' }}>
                                                                    {analysis.is_dag ? '✓ Valid DAG' : '⚠ Cycle'} ({analysis.node_count}n/{analysis.edge_count}e)
                                                                </strong>
                                                            </div>
                                                            <div>
                                                                <div className="text-xs text-muted">Critical Path</div>
                                                                <strong>{analysis.critical_path_minutes} min</strong>
                                                            </div>
                                                            <div>
                                                                <div className="text-xs text-muted">VSM Value-Add</div>
                                                                <strong>{analysis.vsm_summary.value_add_ratio_pct}%</strong>
                                                                <span className="text-xs text-muted"> (LT {analysis.vsm_summary.lead_time_min}m)</span>
                                                            </div>
                                                            <div>
                                                                <div className="text-xs text-muted">Handoffs / SPOFs</div>
                                                                <strong>
                                                                    {analysis.handoff_count} handoffs · {analysis.spof_nodes?.length ?? 0} SPOFs
                                                                </strong>
                                                            </div>
                                                            <div>
                                                                <div className="text-xs text-muted">Annual Labor Cost</div>
                                                                <strong style={{ color: '#f59e0b' }}>
                                                                    {formatCurrency(analysis.vsm_summary.estimated_annual_labor_cost, selectedClient.country)} / yr
                                                                </strong>
                                                            </div>
                                                        </div>
                                                    )}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* TAB 2: CONTACTS */}
                            {activeTab === 'contacts' && (
                                <div>
                                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 'var(--space-md)' }}>
                                        <span className="text-sm text-muted">Structured stakeholder roles for this SME client</span>
                                        <button className="btn btn--primary btn--sm" onClick={() => setShowContactForm(prev => !prev)}>
                                            {showContactForm ? '✕ Cancel' : '＋ Add Contact'}
                                        </button>
                                    </div>

                                    {showContactForm && (
                                        <form
                                            onSubmit={handleCreateContact}
                                            style={{
                                                padding: 'var(--space-md)',
                                                background: 'var(--color-bg-tertiary)',
                                                borderRadius: 'var(--radius-md)',
                                                marginBottom: 'var(--space-md)',
                                            }}
                                        >
                                            <div className="form-row">
                                                <div className="form-group">
                                                    <label className="form-label">Full Name *</label>
                                                    <input className="form-input" name="full_name" required />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Title</label>
                                                    <input className="form-input" name="title" placeholder="Operations Director" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Role</label>
                                                    <select className="form-select" name="stakeholder_role" defaultValue="champion">
                                                        <option value="sponsor">Sponsor</option>
                                                        <option value="champion">Champion</option>
                                                        <option value="technical_owner">Technical Owner</option>
                                                        <option value="end_user">End User</option>
                                                        <option value="blocker">Blocker</option>
                                                    </select>
                                                </div>
                                            </div>
                                            <div className="form-row">
                                                <div className="form-group">
                                                    <label className="form-label">Email</label>
                                                    <input className="form-input" name="email" type="email" />
                                                </div>
                                                <div className="form-group">
                                                    <label className="form-label">Phone / WhatsApp</label>
                                                    <input className="form-input" name="phone" />
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                                <button type="submit" className="btn btn--primary btn--sm">Save Contact</button>
                                            </div>
                                        </form>
                                    )}

                                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 'var(--space-md)' }}>
                                        {(contactsQuery.data ?? []).map(contact => {
                                            const roleColor = ROLE_COLORS[contact.stakeholder_role] || '#6366f1';
                                            return (
                                                <div
                                                    key={contact.id}
                                                    style={{
                                                        padding: '14px',
                                                        background: 'var(--color-bg-tertiary)',
                                                        borderRadius: 'var(--radius-md)',
                                                        border: '1px solid var(--color-border)',
                                                    }}
                                                >
                                                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                        <strong>{contact.full_name}</strong>
                                                        <button
                                                            className="btn btn--sm"
                                                            style={{ color: 'var(--color-danger)', background: 'none', border: 'none' }}
                                                            onClick={() => deleteContactMutation.mutate(contact.id)}
                                                            title="Delete contact"
                                                        >
                                                            ✕
                                                        </button>
                                                    </div>
                                                    <div className="text-xs text-muted">{contact.title}</div>
                                                    <div style={{ marginTop: '6px' }}>
                                                        <span
                                                            style={{
                                                                fontSize: '10px',
                                                                fontWeight: 700,
                                                                textTransform: 'uppercase',
                                                                padding: '2px 7px',
                                                                borderRadius: '999px',
                                                                background: `${roleColor}20`,
                                                                color: roleColor,
                                                            }}
                                                        >
                                                            {contact.stakeholder_role.replace('_', ' ')}
                                                        </span>
                                                    </div>
                                                    {contact.email && <div className="text-xs" style={{ marginTop: '8px' }}>✉️ {contact.email}</div>}
                                                    {contact.phone && <div className="text-xs">📞 {contact.phone}</div>}
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {/* TAB 3: PROGRAMS & PII GUARD */}
                            {activeTab === 'programs' && (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-lg)' }}>
                                    <div>
                                        <h4 style={{ marginBottom: '8px' }}>🛡️ Client PII Blocklist (Protected before AI API)</h4>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                            {selectedClient.pii_blocklist.map(term => (
                                                <span key={term} className="badge badge--blocks">🔒 {term}</span>
                                            ))}
                                        </div>
                                    </div>
                                    <div>
                                        <h4 style={{ marginBottom: '8px' }}>🧰 Current Tech Stack</h4>
                                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                                            {selectedClient.tech_stack.map(tool => (
                                                <span key={tool} className="badge badge--informs">{tool}</span>
                                            ))}
                                        </div>
                                    </div>
                                    <div>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                                            <h4 style={{ margin: 0 }}>🗺️ Linked Transformation Programs ({programsQuery.data?.length ?? 0})</h4>
                                            <div style={{ display: 'flex', gap: '6px' }}>
                                                <button
                                                    type="button"
                                                    className="btn btn--secondary btn--sm"
                                                    onClick={() => navigate('/roadmap')}
                                                >
                                                    🗺️ Open Roadmap →
                                                </button>
                                                <button
                                                    type="button"
                                                    className="btn btn--primary btn--sm"
                                                    onClick={() => setShowProgramForm(!showProgramForm)}
                                                >
                                                    {showProgramForm ? '✕ Cancel' : '＋ New Program'}
                                                </button>
                                            </div>
                                        </div>

                                        {showProgramForm && (
                                            <form
                                                onSubmit={e => {
                                                    e.preventDefault();
                                                    const fd = new FormData(e.currentTarget);
                                                    createProgramMutation.mutate({
                                                        client_id: selectedClient.id,
                                                        name: String(fd.get('name') || ''),
                                                        description: `Process & Automation program for ${selectedClient.name}`,
                                                        start_date: String(fd.get('start_date') || ''),
                                                        end_date: String(fd.get('end_date') || ''),
                                                        status: 'active',
                                                    });
                                                }}
                                                style={{
                                                    padding: '12px',
                                                    marginBottom: '10px',
                                                    background: 'var(--color-bg-tertiary)',
                                                    borderRadius: 'var(--radius-md)',
                                                    border: '1px solid var(--color-border)',
                                                }}
                                            >
                                                <div className="form-row">
                                                    <div className="form-group">
                                                        <label className="form-label">Program Name *</label>
                                                        <input className="form-input" name="name" required defaultValue={`${selectedClient.name} — Automation Phase 1`} />
                                                    </div>
                                                    <div className="form-group">
                                                        <label className="form-label">Start Date *</label>
                                                        <input className="form-input" type="date" name="start_date" required defaultValue={offsetIsoDate(0)} />
                                                    </div>
                                                    <div className="form-group">
                                                        <label className="form-label">End Date *</label>
                                                        <input className="form-input" type="date" name="end_date" required defaultValue={offsetIsoDate(150)} />
                                                    </div>
                                                </div>
                                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                                    <button type="submit" className="btn btn--primary btn--sm" disabled={createProgramMutation.isPending}>
                                                        Create Program
                                                    </button>
                                                </div>
                                            </form>
                                        )}

                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                            {(programsQuery.data ?? []).map(prog => (
                                                <div
                                                    key={prog.id}
                                                    style={{
                                                        padding: '12px',
                                                        background: 'var(--color-bg-tertiary)',
                                                        borderRadius: 'var(--radius-md)',
                                                        border: '1px solid var(--color-border)',
                                                        display: 'flex',
                                                        justifyContent: 'space-between',
                                                        alignItems: 'center',
                                                        gap: '8px',
                                                    }}
                                                >
                                                    <div>
                                                        <strong>{prog.name}</strong>
                                                        <div className="text-xs text-muted">
                                                            {prog.start_date} → {prog.end_date} · Status: <strong>{prog.status}</strong>
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        onClick={() => navigate('/roadmap')}
                                                    >
                                                        🗺️ Gantt →
                                                    </button>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    ) : (
                        <div className="empty-state">Select or create an SME client to inspect processes and contacts.</div>
                    )}
                </div>
            )}
        </div>
    );
}
