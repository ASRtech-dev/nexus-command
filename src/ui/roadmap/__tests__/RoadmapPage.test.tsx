import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmDialogProvider } from '../../shared/components/ConfirmDialog';
import { ProgramProvider } from '../../../domain/program/program-context';
import { useUIStore } from '../../../domain/ui/ui-store';
import { ProgramService, TeamMemberService, TeamService } from '../../../api/roadmap/program-team-service';
import { computeProcessFunnel } from '../../../domain/roadmap/program-process-funnel';
import type { ProcessRecord } from '../../../domain/process/process-stage';
import { RoadmapPage } from '../RoadmapPage';

const COMPANY_ID = 'client-northline';

function makeProcess(overrides: Partial<ProcessRecord> & Pick<ProcessRecord, 'id' | 'name' | 'department' | 'status'>): ProcessRecord {
    return {
        client_id: COMPANY_ID,
        program_id: null,
        source_process_id: null,
        description: '',
        volume_per_month: 100,
        avg_process_time_min: 15,
        avg_wait_time_min: 10,
        error_rate_pct: 2,
        hourly_rate: 65,
        automation_tier: 'none',
        graph_nodes: [{ id: 'n1' }],
        graph_edges: [],
        graph_revision: 1,
        evidence_count: 0,
        approved_at: null,
        approved_by: null,
        last_analysis: null,
        created_at: '2026-12-01T09:00:00Z',
        updated_at: '2026-12-08T09:00:00Z',
        ...overrides,
    };
}

const PROC_AS_IS = makeProcess({
    id: 'proc-as-is-1',
    name: 'Customer Order Intake & Entry',
    department: 'Operations',
    status: 'as_is',
    last_analysis: { opi_p: { score: 62 } },
});

const PROC_TO_BE = makeProcess({
    id: 'proc-to-be-1',
    source_process_id: 'proc-as-is-1',
    name: 'Customer Order Intake & Entry (To-Be Optimized)',
    department: 'Operations',
    status: 'to_be_designed',
    approved_at: '2026-12-08T10:00:00Z',
    last_analysis: { opi_p: { score: 88 } },
});

const PROC_FINANCE = makeProcess({
    id: 'proc-fin-1',
    name: 'Supplier Invoice Matching',
    department: 'Finance',
    status: 'as_is',
    last_analysis: null,
});

const CONTACTS = [
    { id: 'c1', full_name: 'Maya Chen', title: 'Operations Manager', stakeholder_role: 'Process Owner' },
    { id: 'c2', full_name: 'Alex Reed', title: 'Order Desk Lead', stakeholder_role: 'SME' },
];

vi.mock('../../../api/http-client', () => ({
    crmApi: {
        listProcesses: vi.fn(async () => [PROC_AS_IS, PROC_TO_BE, PROC_FINANCE]),
        listContacts: vi.fn(async () => CONTACTS),
    },
}));

vi.mock('sonner', () => ({
    toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function renderRoadmap() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter>
                <ProgramProvider>
                    <ConfirmDialogProvider>
                        <RoadmapPage />
                    </ConfirmDialogProvider>
                </ProgramProvider>
            </MemoryRouter>
        </QueryClientProvider>
    );
}

beforeEach(() => {
    for (const m of TeamMemberService.getAll()) TeamMemberService.delete(m.id);
    for (const t of TeamService.getAll()) TeamService.delete(t.id);
    for (const p of ProgramService.getAll()) ProgramService.delete(p.id);
    localStorage.clear();
    sessionStorage.clear();
    useUIStore.setState({ activeClientId: COMPANY_ID, activeProcessId: null });
});

afterEach(() => {
    cleanup();
});

describe('computeProcessFunnel', () => {
    it('groups As-Is and its approved To-Be child into a single 100% ready stream', () => {
        const funnel = computeProcessFunnel([PROC_AS_IS, PROC_TO_BE], [PROC_AS_IS, PROC_TO_BE, PROC_FINANCE]);
        expect(funnel.total).toBe(1);
        expect(funnel.mapped).toBe(1);
        expect(funnel.analysed).toBe(1);
        expect(funnel.toBe).toBe(1);
        expect(funnel.approved).toBe(1);
        expect(funnel.readinessPct).toBe(100);
    });

    it('tracks mixed streams accurately (1 approved stream + 1 As-Is stream)', () => {
        const funnel = computeProcessFunnel(
            [PROC_AS_IS, PROC_TO_BE, PROC_FINANCE],
            [PROC_AS_IS, PROC_TO_BE, PROC_FINANCE]
        );
        expect(funnel.total).toBe(2);
        expect(funnel.mapped).toBe(2);
        expect(funnel.analysed).toBe(1);
        expect(funnel.toBe).toBe(1);
        expect(funnel.approved).toBe(1);
        // (2*0.25 + 1*0.25 + 1*0.25 + 1*0.25) / 2 = 1.25 / 2 = 62.5% -> 63%
        expect(funnel.readinessPct).toBe(63);
    });
});

describe('RoadmapPage (Improvement Plan)', () => {
    it('supports 1-click department process linking and renders hierarchical As-Is -> To-Be synergy', async () => {
        ProgramService.create(
            {
                name: 'Operations Efficiency Plan',
                description: 'Streamline core operations workflows',
                department: 'Operations',
                owner_name: 'Maya Chen',
                start_date: '2026-12-01',
                end_date: '2027-03-01',
                client_id: COMPANY_ID,
            },
            'Admin'
        );

        renderRoadmap();

        expect(screen.getByRole('heading', { name: 'Operations Efficiency Plan' })).toBeTruthy();
        // Quick-link chip for Operations (2 processes) appears when 0 processes are linked
        const quickLinkBtn = await screen.findByRole('button', { name: /\+ Link Operations \(2\)/i });
        fireEvent.click(quickLinkBtn);

        await waitFor(() => {
            expect(screen.getByText('Customer Order Intake & Entry')).toBeTruthy();
            expect(screen.getByText('Customer Order Intake & Entry (To-Be Optimized)')).toBeTruthy();
        });
        expect(screen.getByText(/Readiness 100%/i)).toBeTruthy();
    });

    it('keeps Teams & People collapsed by default and allows viewing & assigning team members when expanded', async () => {
        const prog = ProgramService.create(
            {
                name: 'Order Intake Pilot',
                description: 'Pilot plan',
                department: 'Operations',
                start_date: '2026-12-01',
                end_date: '2027-03-01',
                client_id: COMPANY_ID,
            },
            'Admin'
        );
        const team = TeamService.create(
            {
                name: 'Order Desk Squad',
                program_id: prog.id,
                technical_area: 'Order entry & ERP',
                capacity_notes: '2 reviewers during pilot',
            },
            'Admin'
        );
        TeamMemberService.create({ name: 'Maya Chen', team_id: team.id, role: 'Process Owner' }, 'Admin');

        renderRoadmap();

        // Collapsed by default: team card content is not visible until expanded
        expect(screen.queryByText('Order Desk Squad')).toBeNull();
        expect(screen.getByText(/1 teams · 1 people/i)).toBeTruthy();

        // Expand Teams & People drawer
        fireEvent.click(screen.getByRole('button', { name: 'Expand Teams & People' }));

        expect(screen.getByText('Order Desk Squad')).toBeTruthy();
        expect(screen.getByText('Maya Chen')).toBeTruthy();

        // Assign Alex Reed via 1-click company contact suggestion
        fireEvent.click(screen.getByRole('button', { name: /Assign person to Order Desk Squad/i }));
        const alexBtn = await screen.findByRole('button', { name: '+ Alex Reed' });
        fireEvent.click(alexBtn);

        await waitFor(() => {
            expect(screen.getByText('Alex Reed')).toBeTruthy();
        });
        expect(TeamMemberService.getByTeam(team.id)).toHaveLength(2);
    });

    it('creates a new program with linked processes and an auto-created initial team with owner', async () => {
        renderRoadmap();

        fireEvent.click(screen.getByRole('button', { name: /New program/i }));

        // Wait for company processes query to populate the modal picker
        const finChip = await screen.findByRole('button', { name: /\+ Finance \(1\)/i });

        const textInputs = document.querySelectorAll('.modal input[required]');
        fireEvent.change(textInputs[0], { target: { value: 'Finance Automation Q1' } });

        const descInput = document.querySelector('.modal textarea[required]') as HTMLTextAreaElement;
        fireEvent.change(descInput, { target: { value: 'Improve supplier invoice matching.' } });

        fireEvent.click(finChip);
        fireEvent.click(screen.getByRole('button', { name: /Create Program/i }));

        await waitFor(() => {
            expect(screen.getByRole('heading', { name: 'Finance Automation Q1' })).toBeTruthy();
        });

        const programs = ProgramService.getAll();
        expect(programs).toHaveLength(1);
        expect(programs[0].process_ids).toEqual(['proc-fin-1']);
        expect(programs[0].department).toBe('Finance');

        const teams = TeamService.getByProgram(programs[0].id);
        expect(teams).toHaveLength(1);
        expect(TeamMemberService.getByTeam(teams[0].id)).toHaveLength(1);
    });
});
