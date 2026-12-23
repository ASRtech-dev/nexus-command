// ============================================================
// Module 01 — API: Program & Team Services
// Ref: module-01, section 7 — Expose CRUD endpoints for all entities
// ============================================================

import { Store } from '../shared/store';
import { Program, Team, TeamMember, ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateDateRange } from '../../domain/shared/validation';
import { NotFoundError } from '../../domain/shared/errors';

// === Program Store ===
const programStore = new Store<Program>('programs');

export const ProgramService = {
    getAll(): Program[] {
        return programStore.getAll();
    },

    getById(id: ID): Program {
        const program = programStore.getById(id);
        if (!program) throw new NotFoundError('Program', id);
        return program;
    },

    create(
        data: {
            name: string;
            description: string;
            start_date: string;
            end_date: string;
            client_id?: string;
            department?: string;
            owner_name?: string;
            process_ids?: string[];
        },
        actor: string
    ): Program {
        validateRequired(data.name, 'name');
        validateDateRange(data.start_date, data.end_date, 'Program');

        const uniqueProcessIds = data.process_ids
            ? Array.from(new Set(data.process_ids.filter(Boolean)))
            : undefined;

        const program: Program = {
            id: generateId(),
            client_id: data.client_id,
            name: data.name.trim(),
            description: data.description?.trim() || '',
            department: data.department?.trim() || undefined,
            owner_name: data.owner_name?.trim() || undefined,
            process_ids: uniqueProcessIds,
            start_date: data.start_date,
            end_date: data.end_date,
            audit: createAuditInfo(actor),
        };
        return programStore.create(program);
    },

    ensureLinkedProgram(
        client: { id: string; name: string; industry?: string; notes?: string | null },
        actor: string,
        preferredProgramId?: string | null,
    ): { program: Program; defaultTeam: Team } {
        const all = programStore.getAll();
        const normalizeName = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
        const clientNorm = normalizeName(client.name);
        // Prefer exact client_id link; only fall back to unlinked legacy/seeded programs matching exact client segment
        let prog =
            all.find(p => p.id === preferredProgramId && p.client_id === client.id) ||
            all.find(p => p.client_id === client.id) ||
            all.find(p => {
                if (p.client_id) return false;
                const pNorm = normalizeName(p.name);
                if (pNorm === clientNorm) return true;
                const segments = pNorm.split(/\s+[—–-]\s+/);
                return segments.some(seg => seg === clientNorm);
            });

        if (prog && !prog.client_id) {
            prog = programStore.update(prog.id, prev => ({ ...prev, client_id: client.id }));
        }
        if (!prog) {
            const today = new Date();
            const start = today.toISOString().slice(0, 10);
            const end = new Date(today.getTime() + 180 * 86_400_000).toISOString().slice(0, 10);
            prog = this.create(
                {
                    client_id: client.id,
                    name: `${client.name} — Automation & Lean`,
                    description: client.notes || `Process improvement & automation program (${client.industry || 'SME'}).`,
                    start_date: start,
                    end_date: end,
                },
                actor
            );
        }

        const existingTeams = TeamService.getByProgram(prog.id);
        const defaultTeam =
            existingTeams[0] ||
            TeamService.create(
                {
                    name: 'Automation & Lean Squad',
                    program_id: prog.id,
                    technical_area: 'n8n, FastAPI & Operations',
                    capacity_notes: 'Core SME delivery squad',
                },
                actor
            );

        return { program: prog, defaultTeam };
    },

    update(
        id: ID,
        data: Partial<{
            name: string;
            description: string;
            start_date: string;
            end_date: string;
            client_id: string;
            department: string;
            owner_name: string;
            process_ids: string[];
        }>,
        actor: string
    ): Program {
        const existing = this.getById(id);
        const name = data.name?.trim() || existing.name;
        const startDate = data.start_date || existing.start_date;
        const endDate = data.end_date || existing.end_date;
        validateDateRange(startDate, endDate, 'Program');

        const nextProcessIds =
            data.process_ids !== undefined
                ? Array.from(new Set(data.process_ids.filter(Boolean)))
                : existing.process_ids;

        return programStore.update(id, (prev) => ({
            ...prev,
            client_id: data.client_id ?? prev.client_id,
            name,
            description: data.description?.trim() ?? prev.description,
            department: data.department !== undefined ? (data.department.trim() || undefined) : prev.department,
            owner_name: data.owner_name !== undefined ? (data.owner_name.trim() || undefined) : prev.owner_name,
            process_ids: nextProcessIds,
            start_date: startDate,
            end_date: endDate,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    setProcesses(id: ID, processIds: string[], actor: string): Program {
        return this.update(id, { process_ids: processIds }, actor);
    },

    delete(id: ID): boolean {
        return programStore.delete(id);
    },
};

// === Team Store ===
const teamStore = new Store<Team>('teams');

export const TeamService = {
    getAll(): Team[] {
        return teamStore.getAll();
    },

    getByProgram(programId: ID): Team[] {
        return teamStore.filter(t => t.program_id === programId);
    },

    getById(id: ID): Team {
        const team = teamStore.getById(id);
        if (!team) throw new NotFoundError('Team', id);
        return team;
    },

    create(data: { name: string; program_id: ID; technical_area: string; capacity_notes: string }, actor: string): Team {
        validateRequired(data.name, 'name');
        validateRequired(data.program_id, 'program_id');

        const team: Team = {
            id: generateId(),
            name: data.name.trim(),
            program_id: data.program_id,
            technical_area: data.technical_area?.trim() || '',
            capacity_notes: data.capacity_notes?.trim() || '',
            audit: createAuditInfo(actor),
        };
        return teamStore.create(team);
    },

    update(id: ID, data: Partial<{ name: string; technical_area: string; capacity_notes: string }>, actor: string): Team {
        this.getById(id); // validates existence
        return teamStore.update(id, (prev) => ({
            ...prev,
            name: data.name?.trim() || prev.name,
            technical_area: data.technical_area?.trim() ?? prev.technical_area,
            capacity_notes: data.capacity_notes?.trim() ?? prev.capacity_notes,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete(id: ID): boolean {
        return teamStore.delete(id);
    },
};

// === Team Member Store ===
const teamMemberStore = new Store<TeamMember>('team-members');

export const TeamMemberService = {
    getAll(): TeamMember[] {
        return teamMemberStore.getAll();
    },

    getByTeam(teamId: ID): TeamMember[] {
        return teamMemberStore.filter(tm => tm.team_id === teamId);
    },

    getByProgram(programId: ID): TeamMember[] {
        const programTeams = TeamService.getByProgram(programId).map(t => t.id);
        return teamMemberStore.filter(tm => programTeams.includes(tm.team_id));
    },

    getById(id: ID): TeamMember {
        const member = teamMemberStore.getById(id);
        if (!member) throw new NotFoundError('TeamMember', id);
        return member;
    },

    create(data: { name: string; team_id: ID; role: string }, actor: string): TeamMember {
        validateRequired(data.name, 'name');
        validateRequired(data.team_id, 'team_id');
        TeamService.getById(data.team_id); // valid team check

        const member: TeamMember = {
            id: generateId(),
            name: data.name.trim(),
            team_id: data.team_id,
            role: data.role?.trim() || 'Team Member',
            audit: createAuditInfo(actor),
        };
        return teamMemberStore.create(member);
    },

    delete(id: ID): boolean {
        return teamMemberStore.delete(id);
    },

    deleteByTeam(teamId: ID): void {
        for (const member of this.getByTeam(teamId)) {
            teamMemberStore.delete(member.id);
        }
    },
};
