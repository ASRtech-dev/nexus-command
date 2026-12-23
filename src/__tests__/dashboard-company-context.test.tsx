import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { ConfirmDialogProvider } from '../ui/shared/components/ConfirmDialog';
import { useUIStore } from '../domain/ui/ui-store';
import { DashboardPage } from '../ui/shared/pages/DashboardPage';
import { ProcessStudioPage } from '../ui/studio/ProcessStudioPage';
import { SealedReportsPanel } from '../ui/reports/SealedReportsPanel';
import { RoadmapPage } from '../ui/roadmap/RoadmapPage';
import { ProgramService } from '../api/roadmap/program-team-service';
import { ADRService } from '../api/adr/adr-service';
import { ProgramProvider } from '../domain/program/program-context';
import { createAuditInfo, type ID, type Program } from '../domain/shared/types';

// Two fictitious companies; all data synthetic.
const A = { id: 'client-a', name: 'Distribuciones Ejemplo Norte', industry: 'Distribución', country: 'ES', lifecycle_stage: 'active', pii_blocklist: [] };
const B = { id: 'client-b', name: 'Talleres Ejemplo Sur', industry: 'Talleres', country: 'ES', lifecycle_stage: 'discovery', pii_blocklist: [] };

const api = vi.hoisted(() => ({
    listClients: vi.fn(),
    listProcesses: vi.fn(),
    listDocuments: vi.fn(),
    listReports: vi.fn(),
}));

vi.mock('../api/http-client', () => ({
    crmApi: { listClients: api.listClients, listProcesses: api.listProcesses, listProcessEvidence: vi.fn(async () => []) },
    ingestionApi: { listDocuments: api.listDocuments, search: vi.fn() },
    intelligenceApi: { catalog: vi.fn(async () => []), getLatestRun: vi.fn(async () => null) },
    automationApi: {
        listWorkflows: vi.fn(async () => []),
        getCircuitBreakers: vi.fn(async () => ({ overall_status: 'healthy', active_breakers_count: 0, telemetry_events_24h: 0, breakers: [] })),
        previewSow: vi.fn(),
        dispatchSow: vi.fn(),
    },
    privacyApi: { listAuditLogs: vi.fn(async () => []) },
    releasesApi: {},
    sealedReportsApi: { list: api.listReports },
}));

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('../ui/studio/ProcessFlowCanvas', () => ({ ProcessFlowCanvas: () => null }));
vi.mock('../ui/studio/PiiFirewallSandbox', () => ({ PiiFirewallSandbox: () => null }));
vi.mock('recharts', () => {
    const Stub = () => null;
    return { ResponsiveContainer: Stub, BarChart: Stub, Bar: Stub, XAxis: Stub, YAxis: Stub, Tooltip: Stub, CartesianGrid: Stub };
});

function proc(client: { id: string }, name: string) {
    return {
        id: `proc-${client.id}`,
        client_id: client.id,
        program_id: null,
        name,
        department: 'Operaciones',
        description: '',
        status: 'as_is',
        volume_per_month: 100,
        avg_process_time_min: 10,
        avg_wait_time_min: 5,
        error_rate_pct: 2,
        hourly_rate: 40,
        automation_tier: 'none',
        graph_nodes: [],
        graph_edges: [],
        last_analysis: null,
        created_at: '2026-12-01T09:00:00Z',
        updated_at: '2026-12-08T09:00:00Z',
    };
}

function doc(client: { id: string }, filename: string) {
    return { id: `doc-${client.id}`, client_id: client.id, filename, source_type: 'text', status: 'completed', pii_entity_counts: {}, extracted_profile: {}, transcript_redacted: `Transcripción sintética ${client.id}` };
}

function report(client: { id: string }, title: string) {
    return { id: `rep-${client.id}`, client_id: client.id, title, report_type: 'roi_audit', snapshot_hash: 'a'.repeat(64) };
}

const PROC_A = proc(A, 'Proceso sintético A');
const PROC_B = proc(B, 'Proceso sintético B');

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => {
        resolve = r;
    });
    return { promise, resolve };
}

function renderWithProviders(ui: React.ReactElement) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter>
                <ConfirmDialogProvider>{ui}</ConfirmDialogProvider>
            </MemoryRouter>
        </QueryClientProvider>
    );
}

const companySection = () => screen.getByRole('region', { name: 'Active company workspace' });
const companySelect = () => screen.getByLabelText('Company context') as HTMLSelectElement;

function expectNoGlobalCompanyQueries() {
    for (const fn of [api.listProcesses, api.listDocuments, api.listReports]) {
        for (const call of fn.mock.calls) expect(call[0]).toBeTruthy();
    }
}

beforeEach(() => {
    useUIStore.setState({ activeClientId: null, activeProcessId: null });
    api.listClients.mockResolvedValue([A, B]);
    api.listProcesses.mockImplementation(async (id: string) => (id === A.id ? [PROC_A] : id === B.id ? [PROC_B] : []));
    api.listDocuments.mockImplementation(async (id: string) =>
        id === A.id ? [doc(A, 'entrevista-a.txt')] : id === B.id ? [doc(B, 'entrevista-b.txt')] : []
    );
    api.listReports.mockImplementation(async (id: string) =>
        id === A.id ? [report(A, 'Informe sellado A')] : id === B.id ? [report(B, 'Informe sellado B')] : []
    );
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    sessionStorage.clear();
});

describe('Dashboard and Roadmaps program scope', () => {
    function program(id: string, name: string): Program {
        return {
            id: id as ID, name, description: '', start_date: '2026-12-01', end_date: '2027-01-01',
            audit: createAuditInfo('test'),
        };
    }

    function renderCompanyPrograms(programs: Program[]) {
        api.listClients.mockResolvedValue([A]);
        vi.spyOn(ProgramService, 'getAll').mockReturnValue(programs);
        renderWithProviders(
            <ProgramProvider>
                <Routes>
                    <Route path="/" element={<DashboardPage />} />
                    <Route path="/roadmap" element={<><Link to="/">Back to Dashboard</Link><RoadmapPage /></>} />
                </Routes>
            </ProgramProvider>
        );
    }

    it('shows a neutral state and opens Roadmaps without creating a program', async () => {
        const create = vi.spyOn(ProgramService, 'create');
        renderCompanyPrograms([]);
        const region = await screen.findByRole('region', { name: 'Governance' });
        expect(within(region).getByText('No delivery program yet.')).toBeTruthy();
        fireEvent.click(within(region).getByRole('link', { name: 'Open Roadmaps' }));
        expect(screen.getByText('No programs created')).toBeTruthy();
        expect(screen.queryByRole('combobox', { name: 'Program' })).toBeNull();
        expect(create).not.toHaveBeenCalled();
    });

    it('opens the sole program directly even with a stale selection', async () => {
        sessionStorage.setItem('nexus_selected_program', 'obsolete');
        const northline = program('northline', 'Northline delivery');
        renderCompanyPrograms([northline]);
        const region = await screen.findByRole('region', { name: 'Governance' });
        expect(within(region).getByText(northline.name)).toBeTruthy();
        expect(within(region).getByText('No open governance alerts for this program.')).toBeTruthy();
        expect(screen.queryByRole('region', { name: 'Active programs portfolio' })).toBeNull();
        fireEvent.click(within(region).getByRole('link', { name: 'Open Roadmaps' }));
        expect(screen.getByRole('heading', { name: /Northline delivery/ })).toBeTruthy();
        expect(screen.queryByRole('combobox', { name: 'Program' })).toBeNull();
    });

    it('asks before choosing among several programs and reuses the explicit selection', async () => {
        const north = program('north', 'North program');
        const south = program('south', 'South program');
        const adrRead = vi.spyOn(ADRService, 'getByProgram').mockReturnValue([]);
        renderCompanyPrograms([north, south]);
        const region = await screen.findByRole('region', { name: 'Governance' });
        expect(within(region).getByText(/Choose a program in Roadmaps/)).toBeTruthy();
        expect(adrRead).not.toHaveBeenCalled();
        fireEvent.click(within(region).getByRole('link', { name: 'Open Roadmaps' }));
        expect(screen.getByText('Choose a program to view its roadmap')).toBeTruthy();
        const select = screen.getByRole('combobox', { name: 'Program' });
        fireEvent.change(select, { target: { value: north.id } });
        expect(screen.getByRole('heading', { name: /North program/ })).toBeTruthy();
        fireEvent.change(select, { target: { value: south.id } });
        expect(screen.getByRole('heading', { name: /South program/ })).toBeTruthy();
        expect(sessionStorage.getItem('nexus_selected_program')).toBe(south.id);
        fireEvent.click(screen.getByRole('link', { name: 'Back to Dashboard' }));
        const selectedRegion = await screen.findByRole('region', { name: 'Governance' });
        expect(within(selectedRegion).getByText(south.name)).toBeTruthy();
        expect(adrRead).toHaveBeenCalledWith(south.id);
        expect(adrRead).not.toHaveBeenCalledWith(north.id);
    });
});

describe('Dashboard company-first home', () => {
    it('while companies load it shows a loading state, not the zero-company entry', async () => {
        api.listClients.mockReturnValue(new Promise(() => {}));
        renderWithProviders(<DashboardPage />);

        expect(await screen.findByText('Loading companies…')).toBeTruthy();
        expect(screen.queryByText('Add your first company')).toBeNull();
        expect(screen.queryByText('Companies unavailable')).toBeNull();
        expect(screen.queryByText(/SME Accounts/)).toBeNull();
        expect(api.listProcesses).not.toHaveBeenCalled();
    });

    it('an API error is shown as an error with retry, distinct from zero companies', async () => {
        api.listClients.mockRejectedValue(new Error('HTTP 503'));
        renderWithProviders(<DashboardPage />);

        expect(await screen.findByText('Companies unavailable')).toBeTruthy();
        expect(screen.getByText(/not an empty portfolio/)).toBeTruthy();
        expect(screen.queryByText('Add your first company')).toBeNull();

        api.listClients.mockResolvedValue([]);
        fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
        expect(await screen.findByText('Add your first company')).toBeTruthy();
        expect(api.listClients).toHaveBeenCalledTimes(2);
    });

    it('with zero companies it offers to add the first one and loads nothing company-scoped', async () => {
        api.listClients.mockResolvedValue([]);
        renderWithProviders(<DashboardPage />);

        expect(await screen.findByText('Add your first company')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Add first company' })).toBeTruthy();
        expect(screen.queryByText(/SME Accounts/)).toBeNull();
        expect(screen.queryByRole('region', { name: 'Enterprise Workspace Explorer' })).toBeNull();
        expect(api.listProcesses).not.toHaveBeenCalled();
        expect(useUIStore.getState().activeClientId).toBeNull();
    });

    it('with one company it opens its space directly and publishes it to the shared context', async () => {
        api.listClients.mockResolvedValue([A]);
        renderWithProviders(<DashboardPage />);

        await waitFor(() => expect(useUIStore.getState().activeClientId).toBe(A.id));
        expect(await screen.findByRole('heading', { name: A.name })).toBeTruthy();
        expect(screen.queryByLabelText('Company context')).toBeNull(); // no selector for a single company
        expect((await screen.findAllByText(PROC_A.name)).length).toBeGreaterThan(0);
        expect(api.listProcesses).toHaveBeenCalledWith(A.id);
        expectNoGlobalCompanyQueries();
    });

    it('shows one Discovery action for a catalog with no evidence', async () => {
        api.listClients.mockResolvedValue([A]);
        api.listProcesses.mockResolvedValue([{ ...PROC_A, volume_per_month: 0, avg_process_time_min: 0 }]);
        api.listDocuments.mockResolvedValue([]);
        api.listReports.mockResolvedValue([]);
        renderWithProviders(<DashboardPage />);

        expect(await within(companySection()).findByRole('button', { name: 'Start Discovery' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: /Turn evidence into a process map/ })).toBeNull();
        expect(screen.queryByRole('button', { name: /Resume .* in Studio/ })).toBeNull();
    });

    it('offers to map a process as soon as ingest reports completed evidence', async () => {
        api.listClients.mockResolvedValue([A]);
        api.listProcesses.mockResolvedValue([]);
        api.listReports.mockResolvedValue([]);
        renderWithProviders(<DashboardPage />);

        expect(await within(companySection()).findByRole('button', { name: 'Create the As-Is map' })).toBeTruthy();
    });

    it('offers the next process that needs methodology analysis and opens that process in Studio', async () => {
        api.listClients.mockResolvedValue([A]);
        api.listReports.mockResolvedValue([]);
        const graphOnly = { ...PROC_A, graph_nodes: [{ id: 'task' }], last_analysis: { vsm_summary: { lead_time_min: 30 } } };
        const analysed = { ...proc(A, 'Proceso analizado A'), id: 'proc-a-2', last_analysis: { opi_p: 61 } };
        api.listProcesses.mockResolvedValue([graphOnly, analysed]);
        renderWithProviders(
            <Routes>
                <Route path="/" element={<DashboardPage />} />
                <Route path="/studio" element={<ProcessStudioPage />} />
            </Routes>
        );
        const analyze = await screen.findByRole('button', { name: `Analyze ${graphOnly.name}` });
        expect(within(companySection()).getByText('Mapped')).toBeTruthy();
        const library = within(screen.getByRole('region', { name: 'Enterprise Workspace Explorer' }));
        fireEvent.change(library.getByRole('combobox', { name: 'Filter processes by stage' }), { target: { value: 'as_is' } });
        expect(library.getByRole('button', { name: `Open ${graphOnly.name} in Studio` })).toBeTruthy();
        expect(library.queryByRole('button', { name: `Open ${analysed.name} in Studio` })).toBeNull();
        fireEvent.click(analyze);

        expect(useUIStore.getState().activeProcessId).toBe(graphOnly.id);
        expect(await screen.findByRole('button', { name: /Run 17 Methodologies/i })).toBeTruthy();
    });

    it('treats a sealed report as company-level evidence and keeps the review action truthful', async () => {
        api.listClients.mockResolvedValue([A]);
        api.listProcesses.mockResolvedValue([{ ...PROC_A, last_analysis: { opi_p: 61 } }]);
        renderWithProviders(<DashboardPage />);

        expect(await screen.findByRole('button', { name: `Review ${PROC_A.name}` })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Latest sealed report' })).toBeTruthy();
        expect(screen.queryByText(/Nothing pending|This workspace has no sealed reports/)).toBeNull();
        expect(within(screen.getByText('Analysed', { selector: 'dt' }).parentElement!).getByText('1')).toBeTruthy();
    });

    it('retries the failed workspace query before suggesting a next step', async () => {
        api.listClients.mockResolvedValue([A]);
        api.listReports.mockRejectedValue(new Error('Reports unavailable'));
        renderWithProviders(<DashboardPage />);

        const retry = await screen.findByRole('button', { name: 'Retry loading' });
        expect(screen.queryByRole('button', { name: 'Continue Discovery' })).toBeNull();
        api.listReports.mockResolvedValue([]);
        fireEvent.click(retry);
        expect(await screen.findByRole('button', { name: 'Continue Discovery' })).toBeTruthy();
        expect(api.listReports).toHaveBeenLastCalledWith(A.id);
    });

    it('with several companies and none valid it asks to choose and loads nothing company-scoped', async () => {
        useUIStore.setState({ activeClientId: 'client-unknown' });
        renderWithProviders(<DashboardPage />);

        expect(await screen.findByText('Choose a company')).toBeTruthy();
        expect(companySelect().value).toBe('');
        expect(screen.queryByRole('region', { name: 'Enterprise Workspace Explorer' })).toBeNull();
        expect(api.listProcesses).not.toHaveBeenCalled();
        expect(api.listDocuments).not.toHaveBeenCalled();
        expect(api.listReports).not.toHaveBeenCalled();
    });

    it('switching A→B never shows A processes, documents or reports while B loads', async () => {
        useUIStore.setState({ activeClientId: A.id });
        renderWithProviders(<DashboardPage />);

        expect((await screen.findAllByText(PROC_A.name)).length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('button', { name: /Knowledge Base/ }));
        expect(await screen.findByText('entrevista-a.txt')).toBeTruthy();
        expect(await screen.findByText('Informe sellado A')).toBeTruthy();

        const procsB = deferred<unknown[]>();
        const docsB = deferred<unknown[]>();
        const repsB = deferred<unknown[]>();
        api.listProcesses.mockImplementation((id: string) => (id === B.id ? procsB.promise : Promise.resolve([PROC_A])));
        api.listDocuments.mockImplementation((id: string) => (id === B.id ? docsB.promise : Promise.resolve([])));
        api.listReports.mockImplementation((id: string) => (id === B.id ? repsB.promise : Promise.resolve([])));

        fireEvent.change(companySelect(), { target: { value: B.id } });

        // While B is pending: shared context is B and nothing of A is rendered.
        expect(useUIStore.getState().activeClientId).toBe(B.id);
        expect(within(companySection()).getByRole('heading', { name: B.name })).toBeTruthy();
        expect(screen.queryByText(PROC_A.name)).toBeNull();
        expect(screen.queryByText('entrevista-a.txt')).toBeNull();
        expect(screen.queryByText('Informe sellado A')).toBeNull();
        expect(screen.getByText(/Loading Talleres Ejemplo Sur processes/)).toBeTruthy();

        await act(async () => {
            procsB.resolve([PROC_B]);
            docsB.resolve([doc(B, 'entrevista-b.txt')]);
            repsB.resolve([report(B, 'Informe sellado B')]);
            await Promise.all([procsB.promise, docsB.promise, repsB.promise]);
        });

        expect((await screen.findAllByText(PROC_B.name)).length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('button', { name: /Knowledge Base/ }));
        expect(await screen.findByText('entrevista-b.txt')).toBeTruthy();
        expect(screen.getByText('Informe sellado B')).toBeTruthy();
        expect(screen.queryByText(PROC_A.name)).toBeNull();
        expectNoGlobalCompanyQueries();
    });

    it('a company chosen on the Dashboard is the one Studio and Reports open with', async () => {
        renderWithProviders(<DashboardPage />);
        await screen.findByText('Choose a company');

        fireEvent.change(companySelect(), { target: { value: B.id } });
        expect(useUIStore.getState().activeClientId).toBe(B.id);

        fireEvent.click(await screen.findByRole('button', { name: `Resume ${PROC_B.name} in Studio` }));
        expect(useUIStore.getState().activeClientId).toBe(B.id);
        expect(useUIStore.getState().activeProcessId).toBe(PROC_B.id);

        cleanup();
        renderWithProviders(<ProcessStudioPage />);
        await waitFor(() => expect(companySelect().value).toBe(B.id));
        await waitFor(() => expect(api.listProcesses).toHaveBeenLastCalledWith(B.id));

        cleanup();
        renderWithProviders(<SealedReportsPanel />);
        await waitFor(() => expect(api.listReports).toHaveBeenLastCalledWith(B.id));
        expect(api.listReports).not.toHaveBeenCalledWith(A.id);
        expect(api.listProcesses).not.toHaveBeenCalledWith(A.id);
    });
});
