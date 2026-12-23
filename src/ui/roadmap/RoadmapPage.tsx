// ============================================================
// Improvement Plan — Programs, Linked Processes, Teams & Timeline
// Information hierarchy: Hero KPIs -> Conflicts (if any) ->
// Program Processes Synergy -> Timeline (Gantt) ->
// Progressive disclosure bar (Teams & People | Dependencies)
// ============================================================

import React, { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
    AlertTriangle,
    ArrowRight,
    Calendar,
    CheckCircle2,
    ChevronDown,
    Eye,
    FlaskConical,
    FolderKanban,
    GitBranch,
    Pencil,
    Plus,
    Sliders,
    Sparkles,
    Trash2,
    User,
    Users,
} from 'lucide-react';
import { toast } from 'sonner';
import { crmApi } from '../../api/http-client';
import { ADRService } from '../../api/adr/adr-service';
import { ArchEdgeService, ArchNodeService } from '../../api/architecture/architecture-service';
import { ReleaseService } from '../../api/releases/release-service';
import { RiskService } from '../../api/risks/risk-service';
import { DependencyService } from '../../api/roadmap/dependency-service';
import { InitiativeService } from '../../api/roadmap/initiative-service';
import { ProgramService, TeamMemberService, TeamService } from '../../api/roadmap/program-team-service';
import { useAuth } from '../../domain/auth/auth-context';
import { ALL_PROGRAMS, resolveActiveProgram, useProgram } from '../../domain/program/program-context';
import { detectConflicts } from '../../domain/roadmap/conflict-detector';
import { generateVerifiedResolutionPlans, type VerifiedResolutionPlan } from '../../domain/roadmap/conflict-solver';
import type { DependencyType } from '../../domain/roadmap/entities';
import { computeProcessFunnel } from '../../domain/roadmap/program-process-funnel';
import { runScenario, ScenarioAdjustment } from '../../domain/roadmap/scenario-engine';
import { ID, Team, TeamMember } from '../../domain/shared/types';
import { validateDateRange } from '../../domain/shared/validation';
import { useUIStore } from '../../domain/ui/ui-store';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { InfoPopover } from '../shared/components/InfoPopover';
import { ConflictPanel } from './ConflictPanel';
import { DependencyForm } from './DependencyForm';
import { GanttChart } from './GanttChart';
import { ProgramForm, type ProgramFormData } from './ProgramForm';
import { ProgramProcessesSection } from './ProgramProcessesSection';
import { ProgramTeamsPanel } from './ProgramTeamsPanel';
import { TeamForm, type TeamFormData } from './TeamForm';
import './improvement-plan.css';

type ModalType = 'program' | 'team' | 'dependency' | null;
type DrawerTab = 'teams' | 'dependencies' | null;

export function RoadmapPage() {
    const { currentUser, company } = useAuth();
    const { activeClientId } = useUIStore();
    const confirmAction = useConfirm();
    const { t, language } = useTranslation();
    const es = language === 'es';
    const actor = currentUser.name;

    // Local state
    const [_refreshKey, setRefreshKey] = useState(0);
    const [activeModal, setActiveModal] = useState<ModalType>(null);
    const [editingProgram, setEditingProgram] = useState<Partial<ProgramFormData> & { id?: ID } | null>(null);
    const [editingTeam, setEditingTeam] = useState<Team | null>(null);
    const [openDrawer, setOpenDrawer] = useState<DrawerTab>(null);

    const { selectedProgramId, setSelectedProgramId: selectProgram } = useProgram();
    const [contextParams, setContextParams] = useSearchParams();
    const setSelectedProgramId = (id: ID | typeof ALL_PROGRAMS) => {
        selectProgram(id);
        if (contextParams.has('program')) setContextParams({}, { replace: true });
    };

    const [scenarioMode, setScenarioMode] = useState(false);
    const [scenarioAdjustments, setScenarioAdjustments] = useState<ScenarioAdjustment[]>([]);
    const [resolutionPlans, setResolutionPlans] = useState<VerifiedResolutionPlan[] | null>(null);

    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);

    // LocalStorage program / team / initiative / dependency data
    const programs = ProgramService.getAll();
    const allTeams = TeamService.getAll();
    const allInitiatives = InitiativeService.getAll();
    const allDependencies = DependencyService.getAll();

    const selectedProgram =
        programs.find(p => p.id === contextParams.get('program')) ??
        resolveActiveProgram(programs, selectedProgramId);

    const effectiveCompanyId = selectedProgram?.client_id ?? company?.id ?? activeClientId ?? null;

    // Live company processes & contacts from PostgreSQL API
    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', effectiveCompanyId],
        queryFn: () => crmApi.listProcesses(effectiveCompanyId!),
        enabled: Boolean(effectiveCompanyId && typeof crmApi.listProcesses === 'function'),
        retry: 0,
    });

    const contactsQuery = useQuery({
        queryKey: ['crm', 'contacts', effectiveCompanyId],
        queryFn: () => crmApi.listContacts(effectiveCompanyId!),
        enabled: Boolean(effectiveCompanyId && typeof crmApi.listContacts === 'function'),
        retry: 0,
    });

    const companyProcesses = (processesQuery.data ?? []).filter(
        p => !effectiveCompanyId || p.client_id === effectiveCompanyId
    );
    const contacts = contactsQuery.data ?? [];

    const linkedProcessIdSet = new Set(selectedProgram?.process_ids ?? []);
    const linkedProcesses =
        linkedProcessIdSet.size > 0
            ? companyProcesses.filter(p => linkedProcessIdSet.has(p.id))
            : [];

    const processFunnel = computeProcessFunnel(linkedProcesses, companyProcesses);

    const teams = selectedProgram ? allTeams.filter(team => team.program_id === selectedProgram.id) : [];
    const membersByTeam: Record<string, TeamMember[]> = {};
    for (const team of teams) {
        membersByTeam[team.id] = TeamMemberService.getByTeam(team.id);
    }
    const totalPeople = Object.values(membersByTeam).reduce((acc, list) => acc + list.length, 0);

    const initiatives = selectedProgram
        ? allInitiatives.filter(i => i.program_id === selectedProgram.id)
        : [];
    const dependencies = selectedProgram
        ? allDependencies.filter(d => {
              const initIds = new Set(initiatives.map(i => i.id));
              return initIds.has(d.source_initiative_id) || initIds.has(d.target_initiative_id);
          })
        : [];

    const conflicts = selectedProgram
        ? scenarioMode && scenarioAdjustments.length > 0
            ? runScenario(initiatives, dependencies, [selectedProgram], scenarioAdjustments).conflicts
            : detectConflicts(initiatives, dependencies, [selectedProgram])
        : [];

    const completedCount = initiatives.filter(i => i.status === 'completed').length;
    const inProgressCount = initiatives.filter(i => i.status === 'in_progress').length;
    const progressPct = initiatives.length > 0 ? Math.round((completedCount / initiatives.length) * 100) : 0;

    // --- Program Handlers ---
    const handleCreateProgram = (data: ProgramFormData) => {
        try {
            const p = ProgramService.create(
                {
                    name: data.name,
                    description: data.description,
                    department: data.department,
                    owner_name: data.owner_name,
                    process_ids: data.process_ids,
                    start_date: data.start_date,
                    end_date: data.end_date,
                    client_id: effectiveCompanyId ?? undefined,
                },
                actor
            );
            if (data.create_default_team) {
                const teamName = data.department
                    ? `${data.department} Improvement Team`
                    : `${p.name} Core Team`;
                const team = TeamService.create(
                    {
                        name: teamName,
                        program_id: p.id,
                        technical_area: data.department || 'Process Improvement & Operations',
                        capacity_notes: '',
                    },
                    actor
                );
                const leadName = data.owner_name?.trim() || actor;
                if (leadName) {
                    TeamMemberService.create(
                        { name: leadName, team_id: team.id, role: es ? 'Responsable del programa' : 'Program Lead' },
                        actor
                    );
                }
            }
            setSelectedProgramId(p.id);
            setActiveModal(null);
            setEditingProgram(null);
            toast.success(es ? 'Programa creado.' : 'Program created.');
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not create program');
        }
    };

    const handleEditProgram = (data: ProgramFormData) => {
        try {
            if (!editingProgram?.id) return;
            ProgramService.update(
                editingProgram.id,
                {
                    name: data.name,
                    description: data.description,
                    department: data.department,
                    owner_name: data.owner_name,
                    process_ids: data.process_ids,
                    start_date: data.start_date,
                    end_date: data.end_date,
                    client_id: effectiveCompanyId ?? undefined,
                },
                actor
            );
            setActiveModal(null);
            setEditingProgram(null);
            toast.success(es ? 'Programa actualizado.' : 'Program updated.');
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not update program');
        }
    };

    const handleDeleteProgram = async (id: ID) => {
        if (ReleaseService.getByProgram(id).some(release => release.server_gate_id)) {
            toast.error('The program contains a server-linked release gate.');
            return;
        }
        const confirmed = await confirmAction({
            title: 'Delete Program?',
            message: t('roadmap.prog_delete_confirm'),
            confirmLabel: 'Delete Program',
            destructive: true,
        });
        if (!confirmed) return;
        const progInits = allInitiatives.filter(i => i.program_id === id);
        progInits.forEach(i => {
            DependencyService.deleteByInitiative(i.id);
            InitiativeService.delete(i.id);
        });
        allTeams
            .filter(team => team.program_id === id)
            .forEach(team => {
                TeamMemberService.deleteByTeam(team.id);
                TeamService.delete(team.id);
            });
        RiskService.getByProgram(id).forEach(r => RiskService.delete(r.id));
        ArchEdgeService.getByProgram(id).forEach(e => ArchEdgeService.delete(e.id));
        ArchNodeService.getByProgram(id).forEach(n => ArchNodeService.delete(n.id, actor));
        ADRService.getByProgram(id).forEach(a => ADRService.delete(a.id));
        ReleaseService.getByProgram(id).forEach(rel => ReleaseService.delete(rel.id));
        ProgramService.delete(id);
        setSelectedProgramId(ALL_PROGRAMS);
        setOpenDrawer(null);
        setScenarioMode(false);
        setScenarioAdjustments([]);
        setResolutionPlans(null);
        toast.success(es ? 'Programa eliminado.' : 'Program deleted.');
        refresh();
    };

    // --- Quick Process Synergy Handlers ---
    const handleQuickLinkProcesses = (ids: string[], deptLabel?: string) => {
        if (!selectedProgram) return;
        const merged = Array.from(new Set([...(selectedProgram.process_ids ?? []), ...ids]));
        ProgramService.update(
            selectedProgram.id,
            {
                process_ids: merged,
                department: selectedProgram.department || deptLabel,
            },
            actor
        );
        toast.success(
            es
                ? `${ids.length} proceso(s) vinculados al programa.`
                : `Linked ${ids.length} process(es) to this program.`
        );
        refresh();
    };

    const handleRemoveProcessFromProgram = (processId: string) => {
        if (!selectedProgram) return;
        const next = (selectedProgram.process_ids ?? []).filter(id => id !== processId);
        ProgramService.setProcesses(selectedProgram.id, next, actor);
        toast.success(es ? 'Proceso desvinculado del programa.' : 'Removed process from program.');
        refresh();
    };

    // --- Team & Member Handlers ---
    const handleCreateTeam = (data: TeamFormData) => {
        try {
            if (!selectedProgram) return;
            const created = TeamService.create(
                {
                    name: data.name,
                    program_id: selectedProgram.id,
                    technical_area: data.technical_area,
                    capacity_notes: data.capacity_notes,
                },
                actor
            );
            for (const member of data.initial_members ?? []) {
                TeamMemberService.create({ name: member.name, team_id: created.id, role: member.role }, actor);
            }
            setActiveModal(null);
            setEditingTeam(null);
            setOpenDrawer('teams');
            toast.success(es ? 'Equipo añadido.' : 'Team added.');
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not create team');
        }
    };

    const handleEditTeam = (data: TeamFormData) => {
        try {
            if (!editingTeam) return;
            TeamService.update(
                editingTeam.id,
                {
                    name: data.name,
                    technical_area: data.technical_area,
                    capacity_notes: data.capacity_notes,
                },
                actor
            );
            setActiveModal(null);
            setEditingTeam(null);
            toast.success(es ? 'Equipo actualizado.' : 'Team updated.');
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not update team');
        }
    };

    const handleDeleteTeam = async (id: ID) => {
        const teamInits = initiatives.filter(i => i.team_id === id);
        const msg =
            teamInits.length > 0
                ? `This team has ${teamInits.length} initiative(s). Delete team anyway? (Initiatives will keep their team reference.)`
                : t('roadmap.team_delete_confirm');
        const confirmed = await confirmAction({
            title: 'Delete Team?',
            message: msg,
            confirmLabel: 'Delete Team',
            destructive: true,
        });
        if (!confirmed) return;
        TeamMemberService.deleteByTeam(id);
        TeamService.delete(id);
        toast.success(es ? 'Equipo eliminado.' : 'Team deleted.');
        refresh();
    };

    const handleAddMember = (teamId: ID, name: string, role: string) => {
        try {
            const cleanName = name.trim();
            const existing = TeamMemberService.getByTeam(teamId);
            if (existing.some(m => m.name.trim().toLowerCase() === cleanName.toLowerCase())) {
                toast.info(es ? `${cleanName} ya está asignado a este equipo.` : `${cleanName} is already assigned to this team.`);
                return;
            }
            TeamMemberService.create({ name: cleanName, team_id: teamId, role }, actor);
            toast.success(es ? `${cleanName} asignado al equipo.` : `Assigned ${cleanName} to team.`);
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not assign member');
        }
    };

    const handleRemoveMember = (memberId: ID) => {
        TeamMemberService.delete(memberId);
        toast.success(es ? 'Persona retirada del equipo.' : 'Removed person from team.');
        refresh();
    };

    // --- Dependency Handlers ---
    const handleCreateDependency = (data: {
        source_initiative_id: ID;
        target_initiative_id: ID;
        dependency_type: string;
        notes: string;
    }) => {
        try {
            DependencyService.create(
                {
                    source_initiative_id: data.source_initiative_id,
                    target_initiative_id: data.target_initiative_id,
                    dependency_type: data.dependency_type as DependencyType,
                    notes: data.notes,
                },
                actor
            );
            setActiveModal(null);
            setOpenDrawer('dependencies');
            toast.success(es ? 'Dependencia creada.' : 'Dependency created.');
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Could not create dependency');
        }
    };

    const handleDeleteDependency = (id: ID) => {
        DependencyService.delete(id);
        refresh();
    };

    // --- What-If Scenario & Deterministic Conflict Solver ---
    const handleScenarioAdjust = (adj: ScenarioAdjustment) => {
        setScenarioAdjustments(prev => {
            const existing = prev.findIndex(a => a.initiative_id === adj.initiative_id);
            if (existing >= 0) {
                const next = [...prev];
                next[existing] = adj;
                return next;
            }
            return [...prev, adj];
        });
    };

    const exitScenarioMode = () => {
        setScenarioMode(false);
        setScenarioAdjustments([]);
    };

    const handleApplyScenario = () => {
        if (scenarioAdjustments.length === 0) {
            toast.info('No What-If adjustments to apply yet.');
            return;
        }
        try {
            const activeIds = new Set(initiatives.map(i => i.id));
            const scopedAdjustments = scenarioAdjustments.filter(a => activeIds.has(a.initiative_id));
            if (scopedAdjustments.length === 0) {
                toast.info('No What-If adjustments match the active program.');
                exitScenarioMode();
                return;
            }
            for (const adj of scopedAdjustments) {
                validateDateRange(adj.new_start_date, adj.new_end_date, 'What-If Initiative');
            }
            for (const adj of scopedAdjustments) {
                InitiativeService.update(
                    adj.initiative_id,
                    { start_date: adj.new_start_date, end_date: adj.new_end_date },
                    actor
                );
            }
            toast.success(`Applied ${scopedAdjustments.length} What-If schedule adjustment(s).`);
            exitScenarioMode();
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Failed to apply scenario');
        }
    };

    const handleComputeResolutionPlans = () => {
        if (!selectedProgram) return;
        const plans = generateVerifiedResolutionPlans(
            initiatives,
            dependencies,
            [selectedProgram],
            selectedProgram
        );
        setResolutionPlans(plans);
        if (plans.length === 0) {
            toast.info('No automatic date shift could reduce the remaining conflicts.');
        } else {
            toast.success(`Generated ${plans.length} verified resolution plan(s).`);
        }
    };

    const handleApplyVerifiedPlan = (plan: VerifiedResolutionPlan) => {
        try {
            for (const adj of plan.adjustments) {
                validateDateRange(adj.new_start_date, adj.new_end_date, 'Verified Plan Initiative');
            }
            for (const adj of plan.adjustments) {
                InitiativeService.update(
                    adj.initiative_id,
                    { start_date: adj.new_start_date, end_date: adj.new_end_date },
                    actor
                );
            }
            toast.success(
                `Applied "${plan.strategyName}" (${plan.conflictsBefore} → ${plan.conflictsAfter} conflicts).`
            );
            setScenarioMode(false);
            setScenarioAdjustments([]);
            setResolutionPlans(null);
            refresh();
        } catch (e: unknown) {
            toast.error(e instanceof Error ? e.message : 'Failed to apply verified schedule');
        }
    };

    const toggleDrawer = (tab: 'teams' | 'dependencies') =>
        setOpenDrawer(prev => (prev === tab ? null : tab));

    return (
        <div className="plan-page">
            {/* ==================== PAGE HEADER ==================== */}
            <header className="plan-header">
                <div className="plan-header__title-wrap">
                    <div className="plan-header__title-row">
                        <h2 className="page__title" style={{ margin: 0 }}>
                            {es ? 'Plan de Mejora' : 'Improvement Plan'}
                        </h2>
                        <InfoPopover
                            wide
                            label={es ? 'Cómo funciona el Plan de Mejora' : 'How Improvement Plan works'}
                            title={es ? 'Estructura del Plan de Mejora' : 'How Improvement Plan is organized'}
                            body={es
                                ? 'Cada programa agrupa un conjunto de procesos relacionados (por departamento u objetivo) para analizarlos, mejorarlos y aprobarlos:'
                                : 'Each program groups a collection of related processes (by department or shared goal) so your team can analyse, improve, and approve them:'}
                            items={[
                                { label: es ? '1. Procesos del programa' : '1. Program processes', description: es ? 'Muestra el avance real de cada proceso desde As-Is hasta To-Be aprobado.' : 'Tracks each linked process live from As-Is to approved To-Be.' },
                                { label: es ? '2. Cronograma (Gantt)' : '2. Execution timeline', description: es ? 'Coordina fechas, hitos y simulaciones What-If de las tareas del plan.' : 'Coordinates dates, milestones, and What-If schedule shifts.' },
                                { label: es ? '3. Equipos, personas y dependencias' : '3. Teams, people & dependencies', description: es ? 'Desplegables al pie para asignar responsables y gestionar bloqueos sin recargar la vista.' : 'Collapsed at the bottom so owners and blockers stay one click away without visual clutter.' },
                            ]}
                        />
                    </div>
                    <p className="page__subtitle" style={{ margin: 0 }}>
                        {es
                            ? 'Agrupa procesos relacionados en un programa, asigna equipos y responsables, y controla el avance hasta su aprobación.'
                            : 'Group related processes into a program, assign teams and owners, and track improvement progress through approval.'}
                    </p>
                </div>

                <div className="plan-header__actions">
                    {programs.length > 1 && (
                        <select
                            className="form-select"
                            aria-label="Program"
                            style={{ width: 'auto', minWidth: '220px' }}
                            value={selectedProgram?.id ?? ''}
                            onChange={e => {
                                setScenarioMode(false);
                                setScenarioAdjustments([]);
                                setResolutionPlans(null);
                                setOpenDrawer(null);
                                setSelectedProgramId(e.target.value as ID);
                                refresh();
                            }}
                        >
                            {!selectedProgram && <option value="" disabled>Choose a program</option>}
                            {programs.map(p => (
                                <option key={p.id} value={p.id}>{p.name}</option>
                            ))}
                        </select>
                    )}

                    <button
                        type="button"
                        className="btn btn--primary btn--sm"
                        onClick={() => {
                            setEditingProgram(null);
                            setActiveModal('program');
                        }}
                    >
                        <span className="plan-btn-content">
                            <Plus size={14} aria-hidden="true" />
                            <span>{es ? 'Nuevo programa' : 'New program'}</span>
                        </span>
                    </button>
                </div>
            </header>

            {selectedProgram ? (
                <>
                    {/* ==================== LEVEL 1: PROGRAM COMMAND HERO ==================== */}
                    <section className="card glass-panel plan-hero" aria-label={es ? 'Resumen del programa' : 'Program overview'}>
                        <div className="plan-hero__top">
                            <div className="plan-hero__identity">
                                <div className="plan-hero__title-row">
                                    <FolderKanban size={19} color="#7dd3fc" aria-hidden="true" />
                                    <h3 className="plan-hero__title">{selectedProgram.name}</h3>
                                    {selectedProgram.department && (
                                        <span className="badge badge--informs" style={{ fontSize: '11px' }}>
                                            {selectedProgram.department}
                                        </span>
                                    )}
                                </div>
                                {selectedProgram.description && (
                                    <p className="plan-hero__desc">{selectedProgram.description}</p>
                                )}
                                <div className="plan-hero__meta">
                                    <span className="plan-hero__meta-item">
                                        <Calendar size={13} aria-hidden="true" />
                                        <span>
                                            <strong>{selectedProgram.start_date}</strong> → <strong>{selectedProgram.end_date}</strong>
                                        </span>
                                    </span>
                                    {selectedProgram.owner_name && (
                                        <span className="plan-hero__meta-item">
                                            <User size={13} aria-hidden="true" />
                                            <span>
                                                {es ? 'Responsable:' : 'Owner:'} <strong>{selectedProgram.owner_name}</strong>
                                            </span>
                                        </span>
                                    )}
                                </div>
                            </div>

                            <div className="plan-hero__controls">
                                <button
                                    type="button"
                                    className="btn btn--secondary btn--sm"
                                    onClick={() => {
                                        setEditingProgram(selectedProgram);
                                        setActiveModal('program');
                                    }}
                                >
                                    <span className="plan-btn-content">
                                        <Pencil size={13} aria-hidden="true" />
                                        <span>{t('action.edit')}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    className="btn btn--danger btn--sm"
                                    onClick={() => void handleDeleteProgram(selectedProgram.id)}
                                >
                                    <span className="plan-btn-content">
                                        <Trash2 size={13} aria-hidden="true" />
                                        <span>{t('action.delete')}</span>
                                    </span>
                                </button>
                            </div>
                        </div>

                        {/* 4 Key Metrics Strip */}
                        <div className="plan-kpi-grid">
                            <div className="plan-kpi plan-kpi--sky">
                                <div className="plan-kpi__head">
                                    <span>{es ? 'Procesos en alcance' : 'Processes in scope'}</span>
                                    <InfoPopover
                                        label={es ? 'Qué mide Procesos en alcance' : 'About Processes in scope'}
                                        title={es ? 'Procesos del programa' : 'Processes in program'}
                                        body={es
                                            ? 'Número de procesos de la empresa agrupados en este programa y cuántos cuentan ya con un diseño To-Be aprobado.'
                                            : 'Company processes grouped into this program and how many have reached an approved To-Be design.'}
                                    />
                                </div>
                                <div className="plan-kpi__value">{linkedProcesses.length}</div>
                                <div className="plan-kpi__sub">
                                    {linkedProcesses.length > 0
                                        ? `${processFunnel.toBe} To-Be · ${processFunnel.approved} ${es ? 'aprobados' : 'approved'}`
                                        : es ? 'Sin procesos vinculados' : 'No processes linked yet'}
                                </div>
                            </div>

                            <div className="plan-kpi plan-kpi--emerald">
                                <div className="plan-kpi__head">
                                    <span>{es ? 'Avance del trabajo' : 'Work progress'}</span>
                                    <InfoPopover
                                        label={es ? 'Qué mide Avance del trabajo' : 'About Work progress'}
                                        title={es ? 'Progreso de iniciativas' : 'Initiative completion'}
                                        body={es
                                            ? 'Porcentaje de iniciativas completadas dentro del programa. Puedes gestionar o añadir tareas en la pestaña Trabajo (Work).'
                                            : 'Percentage of completed initiatives in this program. Manage or add work items from the Work tab above.'}
                                    />
                                </div>
                                <div className="plan-kpi__value">{progressPct}%</div>
                                <div className="plan-kpi__sub">
                                    {completedCount}/{initiatives.length} {es ? 'completadas' : 'completed'}
                                    {inProgressCount > 0 ? ` · ${inProgressCount} ${es ? 'en curso' : 'active'}` : ''}
                                </div>
                            </div>

                            <div className="plan-kpi plan-kpi--indigo">
                                <div className="plan-kpi__head">
                                    <span>{es ? 'Equipos y personas' : 'Teams & people'}</span>
                                    <InfoPopover
                                        label={es ? 'Qué mide Equipos y personas' : 'About Teams & people'}
                                        title={es ? 'Capacidad asignada' : 'Assigned capacity'}
                                        body={es
                                            ? 'Equipos creados en el programa y personas asignadas. Abre el panel Equipos y personas al pie para gestionar miembros.'
                                            : 'Teams created in this program and assigned people. Expand Teams & people below to assign owners or add staff.'}
                                    />
                                </div>
                                <div className="plan-kpi__value">
                                    {teams.length} <span style={{ fontSize: '0.88rem', color: 'var(--color-text-secondary)', fontWeight: 600 }}>· {totalPeople} {es ? 'pers.' : 'ppl'}</span>
                                </div>
                                <div className="plan-kpi__sub">
                                    {dependencies.length} {es ? 'dependencias activas' : 'tracked dependencies'}
                                </div>
                            </div>

                            <div className={`plan-kpi ${conflicts.length > 0 ? 'plan-kpi--danger' : 'plan-kpi--emerald'}`}>
                                <div className="plan-kpi__head">
                                    <span>{es ? 'Salud del calendario' : 'Schedule health'}</span>
                                    <InfoPopover
                                        align="end"
                                        label={es ? 'Qué mide Salud del calendario' : 'About Schedule health'}
                                        title={es ? 'Conflictos de planificación' : 'Schedule conflicts'}
                                        body={es
                                            ? 'Detecta solapamientos en un mismo equipo, tareas fuera del rango del programa o dependencias bloqueantes incumplidas.'
                                            : 'Detects same-team overlaps, initiatives extending past program dates, or broken blocking dependencies.'}
                                    />
                                </div>
                                <div
                                    className="plan-kpi__value"
                                    style={{ color: conflicts.length > 0 ? '#f87171' : '#34d399' }}
                                >
                                    {conflicts.length === 0
                                        ? es ? 'Sin conflictos' : 'On track'
                                        : `${conflicts.length} ${conflicts.length > 1 ? t('roadmap.lbl_conflicts') : t('roadmap.lbl_conflict')}`}
                                </div>
                                <div className="plan-kpi__sub">
                                    {conflicts.length === 0
                                        ? es ? 'Fechas y dependencias alineadas' : 'Dates and dependencies aligned'
                                        : es ? 'Revisa la alerta de conflictos abajo' : 'Review conflict alert below'}
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* ==================== LEVEL 2: CONFLICTS & SOLVER (CONDITIONAL) ==================== */}
                    {conflicts.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                            <ConflictPanel conflicts={conflicts} initiatives={initiatives} />
                            <section className="card glass-panel plan-solver-card">
                                <div className="plan-section-head">
                                    <div className="plan-section-head__left">
                                        <div className="plan-section-head__title-row">
                                            <Sparkles size={15} color="#c7d2fe" aria-hidden="true" />
                                            <strong style={{ fontSize: '0.86rem' }}>
                                                {es ? 'Asistente determinista de resolución de conflictos' : 'Deterministic schedule conflict solver'}
                                            </strong>
                                            <InfoPopover
                                                label={es ? 'Cómo funciona el solucionador de conflictos' : 'How the conflict solver works'}
                                                title={es ? 'Planes de ajuste verificados' : 'Verified schedule adjustments'}
                                                body={es
                                                    ? 'Prueba automáticamente desplazamientos de fechas y descarta cualquier propuesta que no reduzca matemáticamente los conflictos. Nada se guarda hasta que pulses Aplicar.'
                                                    : 'Tests date shifts deterministically and discards any candidate that does not mathematically reduce conflicts. Nothing is saved until you click Apply.'}
                                            />
                                        </div>
                                        <p className="plan-section-head__sub">
                                            {es
                                                ? 'Genera propuestas verificadas para resolver solapamientos y bloqueos antes de guardar.'
                                                : 'Generate verified date-shift options to resolve overlaps and broken dependencies before saving.'}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        className="btn btn--primary btn--sm"
                                        onClick={handleComputeResolutionPlans}
                                    >
                                        <span className="plan-btn-content">
                                            <Sliders size={13} aria-hidden="true" />
                                            <span>{es ? 'Generar planes verificados' : 'Generate verified plans'}</span>
                                        </span>
                                    </button>
                                </div>

                                {resolutionPlans && (
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                                        {resolutionPlans.length === 0 ? (
                                            <div className="text-xs text-muted">
                                                No automatic shift reduced conflicts further (check program boundary dates or manual dependencies).
                                            </div>
                                        ) : (
                                            resolutionPlans.map(plan => (
                                                <div key={plan.id} className="plan-solver-plan">
                                                    <div style={{ flex: '1 1 260px' }}>
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 3 }}>
                                                            <strong style={{ fontSize: '0.84rem' }}>{plan.strategyName}</strong>
                                                            <span className="badge badge--success">
                                                                {plan.conflictsBefore} → {plan.conflictsAfter} conflicts
                                                            </span>
                                                            <span className="badge badge--neutral">
                                                                {plan.adjustments.length} date shift(s)
                                                            </span>
                                                        </div>
                                                        <div className="text-xs text-muted">{plan.description}</div>
                                                    </div>
                                                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                                        <button
                                                            type="button"
                                                            className="btn btn--secondary btn--sm"
                                                            onClick={() => {
                                                                setScenarioMode(true);
                                                                setScenarioAdjustments(plan.adjustments);
                                                                toast.info(`Loaded "${plan.strategyName}" into What-If sandbox.`);
                                                            }}
                                                        >
                                                            <span className="plan-btn-content">
                                                                <Eye size={13} aria-hidden="true" />
                                                                <span>{es ? 'Probar en What-If' : 'Preview in What-If'}</span>
                                                            </span>
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className="btn btn--primary btn--sm"
                                                            onClick={() => handleApplyVerifiedPlan(plan)}
                                                        >
                                                            <span className="plan-btn-content">
                                                                <CheckCircle2 size={13} aria-hidden="true" />
                                                                <span>{es ? 'Aplicar calendario' : 'Apply verified schedule'}</span>
                                                            </span>
                                                        </button>
                                                    </div>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}
                            </section>
                        </div>
                    )}

                    {/* ==================== LEVEL 3: PROGRAM PROCESSES SYNERGY (PRIMARY FOCUS) ==================== */}
                    {selectedProgram && (
                        <div className="toolbar">
                            <Link className="btn btn--secondary btn--sm"
                                to={'/architecture?' + new URLSearchParams({ program: selectedProgram.id, view: 'systems' })}>
                                {es ? 'Mapa de sistemas del programa' : 'Program systems map'}
                            </Link>
                            <Link className="btn btn--secondary btn--sm"
                                to={'/risks?' + new URLSearchParams({ program: selectedProgram.id })}>
                                {es ? 'Seguimiento del programa' : 'Program follow-up'}
                            </Link>
                        </div>
                    )}
                    <ProgramProcessesSection
                        companyId={effectiveCompanyId}
                        programDepartment={selectedProgram.department}
                        linkedProcesses={linkedProcesses}
                        allCompanyProcesses={companyProcesses}
                        processesLoading={processesQuery.isLoading}
                        onManageProcesses={() => {
                            setEditingProgram(selectedProgram);
                            setActiveModal('program');
                        }}
                        onQuickLinkIds={handleQuickLinkProcesses}
                        onRemoveProcess={handleRemoveProcessFromProgram}
                    />

                    {/* ==================== LEVEL 4: EXECUTION TIMELINE (GANTT) ==================== */}
                    <section
                        className="card glass-panel plan-section-card plan-section-card--timeline"
                        aria-label={es ? 'Cronograma de ejecución' : 'Execution timeline'}
                    >
                        <div className="plan-section-head">
                            <div className="plan-section-head__left">
                                <div className="plan-section-head__title-row">
                                    <Calendar size={17} color="#6ee7b7" aria-hidden="true" />
                                    <h3 className="plan-section-head__title">
                                        {es ? 'Cronograma de ejecución' : 'Execution timeline'}
                                    </h3>
                                    <InfoPopover
                                        label={es ? 'Cómo usar el cronograma y What-If' : 'How to use timeline and What-If'}
                                        title={es ? 'Cronograma y simulación What-If' : 'Timeline & What-If sandbox'}
                                        body={es
                                            ? 'Visualiza las iniciativas del programa por equipo. Activa el modo What-If para probar cambios de fechas sin guardarlos hasta que pulses Aplicar.'
                                            : 'Visualizes program initiatives across teams. Enable What-If mode to test date changes in memory without saving until you click Apply.'}
                                    />
                                </div>
                                <p className="plan-section-head__sub">
                                    {es
                                        ? 'Secuencia temporal de tareas, responsables y bloqueos para ejecutar las mejoras.'
                                        : 'Time sequence of initiatives, teams, and dependencies driving the improvement rollout.'}
                                </p>
                            </div>

                            <div className="plan-section-head__actions">
                                {!scenarioMode ? (
                                    <>
                                        {initiatives.length > 0 && (
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                onClick={() => setScenarioMode(true)}
                                            >
                                                <span className="plan-btn-content">
                                                    <FlaskConical size={13} aria-hidden="true" />
                                                    <span>What-If</span>
                                                </span>
                                            </button>
                                        )}
                                        {initiatives.length >= 2 && (
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                onClick={() => setActiveModal('dependency')}
                                            >
                                                <span className="plan-btn-content">
                                                    <GitBranch size={13} aria-hidden="true" />
                                                    <span>{es ? '+ Dependencia' : '+ Dependency'}</span>
                                                </span>
                                            </button>
                                        )}
                                        <Link to="/initiatives" className="btn btn--secondary btn--sm">
                                            <span className="plan-btn-content">
                                                <span>{es ? 'Ver lista de trabajo' : 'Open Work list'}</span>
                                                <ArrowRight size={13} aria-hidden="true" />
                                            </span>
                                        </Link>
                                    </>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            className="btn btn--primary btn--sm"
                                            onClick={handleApplyScenario}
                                            disabled={scenarioAdjustments.length === 0}
                                        >
                                            <span className="plan-btn-content">
                                                <CheckCircle2 size={13} aria-hidden="true" />
                                                <span>Apply What-If ({scenarioAdjustments.length})</span>
                                            </span>
                                        </button>
                                        <button
                                            type="button"
                                            className="btn btn--danger btn--sm"
                                            onClick={exitScenarioMode}
                                        >
                                            {es ? 'Salir de What-If' : 'Exit What-If'}
                                        </button>
                                    </>
                                )}
                            </div>
                        </div>

                        {scenarioMode && (
                            <div className="plan-scenario-bar" role="status">
                                <span className="plan-btn-content">
                                    <AlertTriangle size={14} color="#fbbf24" aria-hidden="true" />
                                    <span>
                                        {es
                                            ? 'Modo simulación What-If activo — los cambios de fechas no se guardan hasta pulsar Aplicar.'
                                            : 'What-If simulation active — date adjustments are not saved until you click Apply.'}
                                    </span>
                                </span>
                            </div>
                        )}

                        {initiatives.length > 0 ? (
                            <GanttChart
                                program={selectedProgram}
                                initiatives={
                                    scenarioMode && scenarioAdjustments.length > 0
                                        ? runScenario(initiatives, dependencies, [selectedProgram], scenarioAdjustments).adjustedInitiatives
                                        : initiatives
                                }
                                dependencies={dependencies}
                                teams={teams}
                                conflicts={conflicts}
                                scenarioMode={scenarioMode}
                                onScenarioAdjust={handleScenarioAdjust}
                            />
                        ) : (
                            <div className="empty-state" style={{ padding: 'var(--space-lg)' }}>
                                <div className="empty-state__title">{t('roadmap.empty_init_title')}</div>
                                <div className="empty-state__text">
                                    {teams.length === 0
                                        ? t('roadmap.empty_init_desc_noteams')
                                        : es
                                          ? 'Añade iniciativas desde la pestaña Trabajo (Work) o envía Quick Wins desde AI Process Studio.'
                                          : 'Add work items from the Work tab above, or send Quick Wins directly from AI Process Studio.'}
                                </div>
                                {teams.length === 0 ? (
                                    <button
                                        type="button"
                                        className="btn btn--primary btn--sm"
                                        onClick={() => {
                                            setEditingTeam(null);
                                            setActiveModal('team');
                                        }}
                                    >
                                        {t('roadmap.empty_init_btn_team')}
                                    </button>
                                ) : (
                                    <Link to="/initiatives" className="btn btn--primary btn--sm">
                                        <span className="plan-btn-content">
                                            <span>{es ? 'Ir a Trabajo (Work)' : 'Go to Work tab'}</span>
                                            <ArrowRight size={13} aria-hidden="true" />
                                        </span>
                                    </Link>
                                )}
                            </div>
                        )}
                    </section>

                    {/* ==================== LEVEL 5: BOTTOM 2-TAB PROGRESSIVE DISCLOSURE BAR ==================== */}
                    <section
                        className="plan-tools"
                        aria-label={es ? 'Equipos, personas y dependencias' : 'Teams, people and dependencies'}
                    >
                        <div className="plan-tools__bar">
                            {/* Tab 1: Teams & People */}
                            <div className={`plan-tool-tab ${openDrawer === 'teams' ? 'plan-tool-tab--active' : ''}`}>
                                <div className="plan-tool-tab__left">
                                    <button
                                        type="button"
                                        className="plan-tool-tab__toggle"
                                        aria-expanded={openDrawer === 'teams'}
                                        onClick={() => toggleDrawer('teams')}
                                    >
                                        <span className="plan-tool-tab__icon plan-tool-tab__icon--sky" aria-hidden="true">
                                            <Users size={15} />
                                        </span>
                                        <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                            <span className="plan-tool-tab__title">
                                                {es ? 'Equipos y personas' : 'Teams & People'}
                                            </span>
                                            <span className="plan-tool-tab__meta">
                                                {teams.length} {es ? 'equipos' : 'teams'} · {totalPeople} {es ? 'personas' : 'people'}
                                            </span>
                                        </span>
                                    </button>
                                    <InfoPopover
                                        label={es ? 'Ayuda sobre Equipos y personas' : 'Help for Teams & People'}
                                        title={es ? 'Gestión de equipos y responsables' : 'Teams & owner assignment'}
                                        body={es
                                            ? 'Crea equipos para este programa y asigna empleados o contactos reales de la empresa con su rol. Oculto por defecto para mantener limpia la vista del plan.'
                                            : 'Create delivery teams for this program and assign employees or company contacts with roles. Collapsed by default to keep the plan view uncluttered.'}
                                    />
                                </div>
                                <button
                                    type="button"
                                    className={`plan-tool-tab__chevron ${openDrawer === 'teams' ? 'plan-tool-tab__chevron--open' : ''}`}
                                    aria-label={openDrawer === 'teams' ? 'Collapse Teams & People' : 'Expand Teams & People'}
                                    aria-expanded={openDrawer === 'teams'}
                                    onClick={() => toggleDrawer('teams')}
                                >
                                    <ChevronDown size={14} aria-hidden="true" />
                                </button>
                            </div>

                            {/* Tab 2: Dependencies */}
                            <div className={`plan-tool-tab ${openDrawer === 'dependencies' ? 'plan-tool-tab--active' : ''}`}>
                                <div className="plan-tool-tab__left">
                                    <button
                                        type="button"
                                        className="plan-tool-tab__toggle"
                                        aria-expanded={openDrawer === 'dependencies'}
                                        onClick={() => toggleDrawer('dependencies')}
                                    >
                                        <span className="plan-tool-tab__icon plan-tool-tab__icon--indigo" aria-hidden="true">
                                            <GitBranch size={15} />
                                        </span>
                                        <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                            <span className="plan-tool-tab__title">
                                                {es ? 'Dependencias' : 'Dependencies'}
                                            </span>
                                            <span className="plan-tool-tab__meta">
                                                {dependencies.length} {es ? 'vínculos' : 'links'}
                                            </span>
                                        </span>
                                    </button>
                                    <InfoPopover
                                        align="end"
                                        label={es ? 'Ayuda sobre Dependencias' : 'Help for Dependencies'}
                                        title={es ? 'Relaciones entre iniciativas' : 'Initiative dependencies'}
                                        body={es
                                            ? 'Define qué tarea bloquea (blocks) o informa (informs) a otra. Si se viola una fecha de bloqueo, aparece automáticamente una alerta de conflicto arriba.'
                                            : 'Define which initiative blocks or informs another. Violated blocking dates automatically surface a schedule conflict alert above.'}
                                    />
                                </div>
                                <button
                                    type="button"
                                    className={`plan-tool-tab__chevron ${openDrawer === 'dependencies' ? 'plan-tool-tab__chevron--open' : ''}`}
                                    aria-label={openDrawer === 'dependencies' ? 'Collapse Dependencies' : 'Expand Dependencies'}
                                    aria-expanded={openDrawer === 'dependencies'}
                                    onClick={() => toggleDrawer('dependencies')}
                                >
                                    <ChevronDown size={14} aria-hidden="true" />
                                </button>
                            </div>
                        </div>

                        {openDrawer === 'teams' && (
                            <ProgramTeamsPanel
                                teams={teams}
                                membersByTeam={membersByTeam}
                                initiatives={initiatives}
                                contacts={contacts}
                                currentUserName={actor}
                                onAddTeam={() => {
                                    setEditingTeam(null);
                                    setActiveModal('team');
                                }}
                                onEditTeam={team => {
                                    setEditingTeam(team);
                                    setActiveModal('team');
                                }}
                                onDeleteTeam={id => void handleDeleteTeam(id)}
                                onAddMember={handleAddMember}
                                onRemoveMember={handleRemoveMember}
                            />
                        )}

                        {openDrawer === 'dependencies' && (
                            <div className="plan-tool-panel">
                                <div className="plan-section-head">
                                    <div className="plan-section-head__left">
                                        <div className="plan-section-head__title-row">
                                            <GitBranch size={16} color="#c7d2fe" aria-hidden="true" />
                                            <strong style={{ fontSize: '0.9rem' }}>
                                                {es ? 'Dependencias entre iniciativas' : 'Initiative dependencies'}
                                            </strong>
                                        </div>
                                        <p className="plan-section-head__sub">
                                            {es
                                                ? 'Controla el orden obligatorio entre tareas del cronograma.'
                                                : 'Manage required sequencing and handoffs between timeline initiatives.'}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        disabled={initiatives.length < 2}
                                        onClick={() => setActiveModal('dependency')}
                                    >
                                        <span className="plan-btn-content">
                                            <Plus size={13} aria-hidden="true" />
                                            <span>{es ? 'Añadir dependencia' : 'Add dependency'}</span>
                                        </span>
                                    </button>
                                </div>

                                {dependencies.length === 0 ? (
                                    <div className="text-sm text-muted" style={{ padding: '8px 0' }}>
                                        {es
                                            ? 'No hay dependencias registradas todavía.'
                                            : 'No dependencies recorded yet.'}
                                    </div>
                                ) : (
                                    <div className="table-container">
                                        <table>
                                            <thead>
                                                <tr>
                                                    <th>{t('roadmap.th_source')}</th>
                                                    <th>{t('roadmap.th_target')}</th>
                                                    <th>{t('roadmap.th_type')}</th>
                                                    <th>{t('roadmap.th_notes')}</th>
                                                    <th>{t('roadmap.th_actions')}</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {dependencies.map(dep => {
                                                    const source = initiatives.find(i => i.id === dep.source_initiative_id);
                                                    const target = initiatives.find(i => i.id === dep.target_initiative_id);
                                                    return (
                                                        <tr key={dep.id}>
                                                            <td style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                                                                {source?.title || t('roadmap.lbl_unknown')}
                                                            </td>
                                                            <td style={{ color: 'var(--color-text-primary)', fontWeight: 600 }}>
                                                                {target?.title || t('roadmap.lbl_unknown')}
                                                            </td>
                                                            <td>
                                                                <span className={`badge badge--${dep.dependency_type}`}>
                                                                    {dep.dependency_type}
                                                                </span>
                                                            </td>
                                                            <td>{dep.notes || '—'}</td>
                                                            <td>
                                                                {!scenarioMode && (
                                                                    <button
                                                                        type="button"
                                                                        className="btn btn--danger btn--sm"
                                                                        onClick={() => handleDeleteDependency(dep.id)}
                                                                    >
                                                                        {t('action.delete')}
                                                                    </button>
                                                                )}
                                                            </td>
                                                        </tr>
                                                    );
                                                })}
                                            </tbody>
                                        </table>
                                    </div>
                                )}
                            </div>
                        )}
                    </section>
                </>
            ) : (
                <div className="empty-state">
                    <div className="empty-state__title">
                        {programs.length > 1
                            ? 'Choose a program to view its roadmap'
                            : t('roadmap.empty_prog_title')}
                    </div>
                    {programs.length <= 1 && (
                        <>
                            <div className="empty-state__text">{t('roadmap.empty_prog_desc')}</div>
                            <button
                                type="button"
                                className="btn btn--primary"
                                onClick={() => {
                                    setEditingProgram(null);
                                    setActiveModal('program');
                                }}
                            >
                                {t('roadmap.empty_prog_btn')}
                            </button>
                        </>
                    )}
                </div>
            )}

            {/* ==================== MODALS ==================== */}
            {activeModal === 'program' && (
                <ProgramForm
                    initialData={editingProgram}
                    availableProcesses={companyProcesses}
                    contacts={contacts}
                    defaultOwner={actor}
                    onSubmit={editingProgram ? handleEditProgram : handleCreateProgram}
                    onClose={() => {
                        setActiveModal(null);
                        setEditingProgram(null);
                    }}
                />
            )}

            {activeModal === 'team' && (
                <TeamForm
                    initialData={editingTeam}
                    contacts={contacts}
                    defaultUserName={actor}
                    onSubmit={editingTeam ? handleEditTeam : handleCreateTeam}
                    onClose={() => {
                        setActiveModal(null);
                        setEditingTeam(null);
                    }}
                />
            )}

            {activeModal === 'dependency' && selectedProgram && (
                <DependencyForm
                    initiatives={initiatives}
                    onSubmit={handleCreateDependency}
                    onClose={() => setActiveModal(null)}
                />
            )}
        </div>
    );
}
