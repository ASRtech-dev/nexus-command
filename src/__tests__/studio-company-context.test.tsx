import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ConfirmDialogProvider } from '../ui/shared/components/ConfirmDialog';
import { useUIStore } from '../domain/ui/ui-store';
import { ProcessStudioPage } from '../ui/studio/ProcessStudioPage';
import { SealedReportsPanel } from '../ui/reports/SealedReportsPanel';

// Two fictitious companies; all data synthetic.
const A = { id: 'client-a', name: 'Distribuciones Ejemplo Norte', industry: 'Distribución', country: 'ES', pii_blocklist: [] };
const B = { id: 'client-b', name: 'Talleres Ejemplo Sur', industry: 'Talleres', country: 'ES', pii_blocklist: [] };

const api = vi.hoisted(() => ({
    listClients: vi.fn(),
    listProcesses: vi.fn(),
    listGraphRevisions: vi.fn(),
    createProcess: vi.fn(),
    listDocuments: vi.fn(),
    search: vi.fn(),
    upload: vi.fn(),
    getLatestRun: vi.fn(),
    previewSow: vi.fn(),
    dispatchSow: vi.fn(),
    listReports: vi.fn(),
    listProcessEvidence: vi.fn(),
    linkProcessEvidence: vi.fn(),
}));

vi.mock('../api/http-client', () => ({
    crmApi: { listClients: api.listClients, listProcesses: api.listProcesses, createProcess: api.createProcess,
        listProcessEvidence: api.listProcessEvidence, linkProcessEvidence: api.linkProcessEvidence,
        listGraphRevisions: api.listGraphRevisions },
    ingestionApi: { listDocuments: api.listDocuments, search: api.search, upload: api.upload },
    intelligenceApi: { catalog: vi.fn(async () => []), getLatestRun: api.getLatestRun },
    automationApi: {
        listWorkflows: vi.fn(async () => []),
        getCircuitBreakers: vi.fn(async () => ({ overall_status: 'ok', telemetry_events_24h: 0, breakers: [] })),
        previewSow: api.previewSow,
        dispatchSow: api.dispatchSow,
    },
    privacyApi: { listAuditLogs: vi.fn(async () => []) },
    releasesApi: {},
    sealedReportsApi: { list: api.listReports },
}));

const toastSuccess = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({
    toast: { success: toastSuccess, error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../domain/auth/auth-context', () => ({
    useAuth: () => ({ currentUser: { name: 'Test admin', role: 'admin' }, authMode: 'backend_jwt', company: null }),
}));

// jsdom lacks HTMLDialogElement.showModal/close: minimal native-like polyfill so the SOW review gate
// behaves as in the browser (close() clears `open` and fires `close`).
beforeAll(() => {
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & Record<string, unknown>;
    if (typeof proto.showModal !== 'function') {
        proto.showModal = function (this: HTMLDialogElement) {
            this.setAttribute('open', '');
        };
    }
    if (typeof proto.close !== 'function') {
        proto.close = function (this: HTMLDialogElement, returnValue?: string) {
            if (!this.hasAttribute('open')) return;
            if (returnValue !== undefined) this.returnValue = returnValue;
            this.removeAttribute('open');
            this.dispatchEvent(new Event('close'));
        };
    }
});

// Heavy visual children are out of scope here (Swimlanes/LR-TB have their own tests).
vi.mock('../ui/studio/ProcessFlowCanvas', () => ({
    ProcessFlowCanvas: ({ rawNodes }: { rawNodes: { name?: string }[] }) =>
        <output data-testid="flow-map">{rawNodes.map(node => node.name).join(', ')}</output>,
}));
vi.mock('../ui/studio/PiiFirewallSandbox', () => ({ PiiFirewallSandbox: () => null }));
vi.mock('recharts', () => {
    const Stub = () => null;
    return { ResponsiveContainer: Stub, BarChart: Stub, Bar: Stub, XAxis: Stub, YAxis: Stub, Tooltip: Stub, CartesianGrid: Stub };
});

function proc(client: { id: string }, name: string) {
    return {
        id: `proc-${client.id}`,
        client_id: client.id,
        name,
        department: 'Operaciones',
        status: 'as_is',
        volume_per_month: 100,
        graph_nodes: [],
        graph_edges: [],
        last_analysis: null,
    };
}

function doc(client: { id: string }, filename: string) {
    return {
        id: `doc-${client.id}`,
        client_id: client.id,
        filename,
        source_type: 'text',
        pii_entity_counts: {},
        extracted_profile: {},
        transcript_redacted: `Transcripción sintética ${client.id}`,
    };
}

const PROC_A = proc(A, 'Proceso sintético A');
const PROC_B = proc(B, 'Proceso sintético B');

const LATEST_RUN = {
    opi_p: { score: 61, status: 'watch', quadrants: { q1_flow_efficiency: 50, q2_quality_capability: 60, q3_bottleneck_health: 70, q4_telemetry_automation: 64 } },
    methodologies: {
        sigma_copq: { sigma_level: 3.1, dpmo: 54000 },
        pfmea: { max_rpn: 80, failure_modes: [] },
        bpr: { bpr_required: false },
        toc: { primary_bottleneck: { name: 'Aprobación' } },
    },
    methodologies_executed: [],
    automation_recommendations: {
        summary: {
            total_monthly_hours_saved: 10,
            total_annual_hard_savings: 12000,
            npv_3yr: 20000,
            total_implementation_cost: 4000,
            blended_payback_months: 4,
            blended_year1_roi_pct: 200,
            quick_wins_count: 1,
            recommended_dominant_tier: 'AUTOMATE_DETERMINISTIC',
        },
        step_recommendations: [],
    },
};

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => {
        resolve = r;
    });
    return { promise, resolve };
}

function renderWithProviders(
    ui: React.ReactElement,
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    // Studio opens on the overview; these tests exercise the Evidence screen.
    route: string | { pathname: string; search?: string; state?: unknown } = { pathname: '/studio', state: { studioTab: 'discovery' } },
) {
    return render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter initialEntries={[route]}>
                <ConfirmDialogProvider>{ui}</ConfirmDialogProvider>
            </MemoryRouter>
        </QueryClientProvider>
    );
}

const companySelect = () => screen.getAllByRole('combobox')[0] as HTMLSelectElement;
const pasteNotes = () => screen.getByPlaceholderText(/Recibimos 250 facturas/) as HTMLTextAreaElement;
const ragInput = () => screen.getByPlaceholderText(/Search client bottlenecks/) as HTMLInputElement;

beforeEach(() => {
    useUIStore.setState({ activeClientId: null, activeProcessId: null });
    api.listClients.mockResolvedValue([A, B]);
    api.listProcessEvidence.mockResolvedValue([]);
    api.linkProcessEvidence.mockResolvedValue(undefined);
    api.listProcesses.mockImplementation(async (id: string) => (id === A.id ? [PROC_A] : id === B.id ? [PROC_B] : []));
    api.listDocuments.mockImplementation(async (id: string) =>
        id === A.id ? [doc(A, 'entrevista-a.txt')] : id === B.id ? [doc(B, 'entrevista-b.txt')] : []
    );
    api.getLatestRun.mockResolvedValue(LATEST_RUN);
    api.listReports.mockResolvedValue([]);
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

describe('Process Studio company context', () => {
    it('opens the exact saved graph from an older revision link', async () => {
        useUIStore.setState({ activeClientId: A.id });
        api.listProcesses.mockResolvedValue([{
            ...PROC_A, status: 'to_be_designed', graph_revision: 4,
            graph_nodes: [{ id: 'step', name: 'Current ERP step' }],
        }]);
        api.listGraphRevisions.mockResolvedValue([{
            revision: 3, previous_graph: { nodes: [{ id: 'step', name: 'Historical manual entry' }], edges: [] },
        }]);
        renderWithProviders(<ProcessStudioPage />, undefined, '/studio?process=' + PROC_A.id + '&revision=2&tab=automation');

        expect(await screen.findByText('Historical manual entry')).toBeTruthy();
        expect(screen.queryByText('Current ERP step')).toBeNull();
        expect(screen.getByRole('link', { name: /Open current revision/ }).getAttribute('href')).toBe(
            '/studio?process=' + PROC_A.id + '&revision=4',
        );
        expect(api.listGraphRevisions).toHaveBeenCalledWith(PROC_A.id);
    });

    it('links a document to the active process and refreshes the evidence summary', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        api.linkProcessEvidence.mockImplementationOnce(async () => {
            api.listProcessEvidence.mockResolvedValue([{ document_id: `doc-${A.id}`, filename: 'entrevista-a.txt', source_type: 'text' }]);
        });
        renderWithProviders(<ProcessStudioPage />);
        const linkButton = await screen.findByRole<HTMLButtonElement>('button', { name: `Link to ${PROC_A.name}` });
        await waitFor(() => expect(linkButton.disabled).toBe(false));
        fireEvent.click(linkButton);
        await screen.findByText(`Linked to ${PROC_A.name}`);
        expect(api.linkProcessEvidence).toHaveBeenCalledWith(PROC_A.id, `doc-${A.id}`);
    });
    it('shows the source As-Is evidence on a To-Be as read-only inherited documentation', async () => {
        const toBe = { ...PROC_A, id: 'to-be-a', name: 'Proceso sintético A (To-Be)', status: 'to_be_designed',
            source_process_id: PROC_A.id };
        const asIsEvidence = { document_id: `doc-${A.id}`, filename: 'entrevista-a.txt', source_type: 'text' };
        useUIStore.setState({ activeClientId: A.id, activeProcessId: toBe.id });
        api.listProcesses.mockResolvedValue([PROC_A, toBe]);
        api.listProcessEvidence.mockImplementation(async (id: string) => (id === PROC_A.id ? [asIsEvidence] : []));
        renderWithProviders(<ProcessStudioPage />);

        const inherited = within(await screen.findByRole('group', { name: 'Documentation inherited from the As-Is' }));
        expect(inherited.getByText(`Inherited from As-Is · ${PROC_A.name} (1)`)).toBeTruthy();
        expect(inherited.getByText('entrevista-a.txt')).toBeTruthy();
        expect(inherited.getByText(`From As-Is: ${PROC_A.name}`)).toBeTruthy();
        // Read-only here: no link action and not offered again in the "link another file" drawer
        expect(screen.queryByRole('button', { name: `Link to ${toBe.name}` })).toBeNull();
        expect(api.listProcessEvidence).toHaveBeenCalledWith(PROC_A.id);
        expect(api.linkProcessEvidence).not.toHaveBeenCalled();
    });

    it('groups the current company’s processes by department and searches by stage', async () => {
        const toBe = { ...PROC_A, id: 'to-be-a', name: 'Invoice intake proposal', department: 'Finance',
            status: 'to_be_designed', graph_nodes: [{ id: 'task' }] };
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        api.listProcesses.mockResolvedValue([PROC_A, toBe, PROC_B]);
        renderWithProviders(<ProcessStudioPage />);

        fireEvent.click(await screen.findByRole('button', { name: /Process Proceso sintético A/ }));
        const picker = within(screen.getByRole('dialog', { name: 'Choose a process' }));
        expect(picker.getByRole('heading', { name: 'Finance' })).toBeTruthy();
        expect(picker.getByRole('heading', { name: 'Operaciones' })).toBeTruthy();
        expect(picker.queryByText(PROC_B.name)).toBeNull();
        fireEvent.change(picker.getByRole('searchbox'), { target: { value: 'To-Be' } });
        expect(picker.queryByText(PROC_A.name)).toBeNull();
        expect(useUIStore.getState().activeProcessId).toBe(PROC_A.id);
        fireEvent.click(picker.getByRole('button', { name: /Invoice intake proposal.*In design/ }));
        expect(useUIStore.getState().activeProcessId).toBe(toBe.id);
        expect(screen.queryByRole('dialog', { name: 'Choose a process' })).toBeNull();
        const selected = within(screen.getByRole('button', { name: 'Process Invoice intake proposal' }));
        expect(selected.getByText('In design')).toBeTruthy();
    });

    it.each([
        ['no active company', null],
        ['an unknown company id', 'client-unknown'],
    ])('with %s asks to choose a company and loads nothing company-scoped', async (_label, activeId) => {
        useUIStore.setState({ activeClientId: activeId });
        renderWithProviders(<ProcessStudioPage />);
        await screen.findByRole('option', { name: /Talleres Ejemplo Sur/ });

        // A must not be shown as if it were selected, and nothing company-scoped is loaded.
        expect(companySelect().value).toBe('');
        expect(api.listProcesses).not.toHaveBeenCalled();
        expect(api.listDocuments).not.toHaveBeenCalled();
        expect(screen.queryByText(/Ingest, Redact PII/)).toBeNull();
        expect(screen.getByText(/Select a company to work on its processes and documents/)).toBeTruthy();
    });

    it('choosing B in Studio sets the shared context that Reports then uses', async () => {
        renderWithProviders(<ProcessStudioPage />);
        await screen.findByRole('option', { name: /Talleres Ejemplo Sur/ });

        fireEvent.change(companySelect(), { target: { value: B.id } });

        expect(useUIStore.getState().activeClientId).toBe(B.id);
        await waitFor(() => expect(api.listDocuments).toHaveBeenCalledWith(B.id));
        expect(api.listProcesses).toHaveBeenCalledWith(B.id);
        expect(api.listProcesses).not.toHaveBeenCalledWith(A.id);
        expect(api.listDocuments).not.toHaveBeenCalledWith(A.id);

        cleanup();
        renderWithProviders(<SealedReportsPanel />);
        await waitFor(() => expect(api.listReports).toHaveBeenCalledWith(B.id));
        expect(api.listReports).not.toHaveBeenCalledWith(A.id);
    });

    it('switching A→B from another screen clears drafts and ignores a late A result', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        renderWithProviders(<ProcessStudioPage />);
        await screen.findByText(/entrevista-a.txt/);

        fireEvent.change(pasteNotes(), { target: { value: 'Borrador de notas A' } });
        const lateSearch = deferred<unknown>();
        api.search.mockReturnValueOnce(lateSearch.promise);
        fireEvent.click(screen.getByRole('button', { name: /Open RAG Search in the toolbox/ }));
        fireEvent.change(ragInput(), { target: { value: 'cuello de botella' } });
        fireEvent.click(screen.getByRole('button', { name: 'Search' }));
        await waitFor(() => expect(api.search).toHaveBeenCalledWith('cuello de botella', A.id, 5));

        // Company changes outside Studio (e.g. Workspace Explorer / Clients page).
        act(() => useUIStore.getState().setActiveClientId(B.id));
        await act(async () => {
            lateSearch.resolve({
                hits: [{ chunk_id: 'c-a', filename: 'entrevista-a.txt', citation: '[A#1]', similarity: 0.9, content: 'Fragmento privado de A' }],
            });
            await lateSearch.promise;
        });

        await waitFor(() => expect(api.listDocuments).toHaveBeenCalledWith(B.id));
        expect(screen.queryByText(/entrevista-a.txt/)).toBeNull();
        expect(screen.queryByText('Fragmento privado de A')).toBeNull();
        expect(pasteNotes().value).toBe('');
        fireEvent.click(screen.getByRole('button', { name: /Open RAG Search in the toolbox/ }));
        expect(ragInput().value).toBe('');
        expect(useUIStore.getState().activeProcessId).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: /Process New process from evidence/ }));
        const picker = within(screen.getByRole('dialog', { name: 'Choose a process' }));
        expect(picker.getByRole('button', { name: /Proceso sintético B/ })).toBeTruthy();
        expect(picker.queryByRole('button', { name: /Proceso sintético A/ })).toBeNull();
    });

    it('switching A→B from the Studio selector clears drafts too', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        renderWithProviders(<ProcessStudioPage />);
        await screen.findByText(/entrevista-a.txt/);

        fireEvent.change(pasteNotes(), { target: { value: 'Borrador de notas A' } });
        fireEvent.change(companySelect(), { target: { value: B.id } });

        await waitFor(() => expect(api.listDocuments).toHaveBeenCalledWith(B.id));
        expect(screen.queryByText(/entrevista-a.txt/)).toBeNull();
        expect(useUIStore.getState().activeClientId).toBe(B.id);
        expect(pasteNotes().value).toBe('');
    });

    it('a late SOW preview for A never opens the review dialog once B is active', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        renderWithProviders(<ProcessStudioPage />, undefined, { pathname: '/studio', search: '?commercial=1', state: { studioTab: 'discovery' } });
        await screen.findByText(/entrevista-a.txt/);

        fireEvent.click(await screen.findByRole('button', { name: /Diagnosis/ }));
        const draftButton = await screen.findByRole('button', { name: /Draft & Review Commercial SOW/ });
        const lateSow = deferred<unknown>();
        api.previewSow.mockReturnValueOnce(lateSow.promise);
        fireEvent.click(draftButton);
        await waitFor(() => expect(api.previewSow).toHaveBeenCalled());

        act(() => useUIStore.getState().setActiveClientId(B.id));
        await act(async () => {
            lateSow.resolve({
                process_id: PROC_A.id,
                title: 'SOW sintético A',
                content_markdown: '# Cuerpo del SOW de A',
                llm_narrative_used: false,
                llm_rejected: false,
                rejection_reasons: [],
                detail: 'deterministic',
            });
            await lateSow.promise;
        });

        expect(screen.queryByText('SOW sintético A')).toBeNull();
        expect(screen.queryByText(/Review Document Before Sealing \(SOP 04\)/)).toBeNull();
    });

    it('an open SOW draft of A is discarded (not sealed) when the company changes', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id });
        api.previewSow.mockResolvedValueOnce({
            process_id: PROC_A.id,
            title: 'SOW sintético A',
            content_markdown: '# Cuerpo del SOW de A',
            llm_narrative_used: false,
            llm_rejected: false,
            rejection_reasons: [],
            detail: 'deterministic',
        });
        const { container } = renderWithProviders(<ProcessStudioPage />, undefined, { pathname: '/studio', search: '?commercial=1', state: { studioTab: 'discovery' } });
        await screen.findByText(/entrevista-a.txt/);

        fireEvent.click(await screen.findByRole('button', { name: /Diagnosis/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Draft & Review Commercial SOW/ }));
        expect(await screen.findByText('SOW sintético A')).toBeTruthy();

        act(() => useUIStore.getState().setActiveClientId(B.id));

        await waitFor(() => expect(screen.queryByText('SOW sintético A')).toBeNull());
        const dialog = container.ownerDocument.querySelector('dialog.nexus-sow-dialog') as HTMLDialogElement;
        expect(dialog.open).toBe(false);
    });

    it("a late seal of A refreshes reports but leaves B's open SOW draft and dialog intact", async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: PROC_A.id, reportsMode: 'local' });
        const sowPreview = (p: { id: string }, title: string) => ({
            process_id: p.id,
            title,
            content_markdown: `# Cuerpo de ${title}`,
            llm_narrative_used: false,
            llm_rejected: false,
            rejection_reasons: [],
            detail: 'deterministic',
        });
        api.previewSow
            .mockResolvedValueOnce(sowPreview(PROC_A, 'SOW sintético A'))
            .mockResolvedValueOnce(sowPreview(PROC_B, 'SOW sintético B'));
        const lateSeal = deferred<unknown>();
        api.dispatchSow.mockReturnValueOnce(lateSeal.promise);
        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
        const { container } = renderWithProviders(<ProcessStudioPage />, queryClient, { pathname: '/studio', search: '?commercial=1', state: { studioTab: 'discovery' } });
        await screen.findByText(/entrevista-a.txt/);

        // A: open the SOW review gate and approve; the seal stays in flight.
        fireEvent.click(await screen.findByRole('button', { name: /Diagnosis/ }));
        fireEvent.click(await screen.findByRole('button', { name: /Draft & Review Commercial SOW/ }));
        expect(await screen.findByText('SOW sintético A')).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: /Confirm Review & Seal SHA-256/ }));
        await waitFor(() => expect(api.dispatchSow).toHaveBeenCalledWith(expect.objectContaining({ process_id: PROC_A.id })));

        // Switch to B and open B's own SOW draft.
        act(() => useUIStore.getState().setActiveClientId(B.id));
        await waitFor(() => expect(api.getLatestRun).toHaveBeenCalledWith(PROC_B.id));
        expect(screen.queryByText('SOW sintético A')).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: /Draft & Review Commercial SOW/ }));
        expect(await screen.findByText('SOW sintético B')).toBeTruthy();
        const dialog = container.ownerDocument.querySelector('dialog.nexus-sow-dialog') as HTMLDialogElement;
        expect(dialog.open).toBe(true);
        invalidateSpy.mockClear();

        // A's seal finishes late.
        await act(async () => {
            lateSeal.resolve({ detail: 'SOW de A sellado', report_id: 'rep-a' });
            await lateSeal.promise;
        });

        await waitFor(() => expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['reports', 'sealed'] }));
        await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith('SOW de A sellado'));
        expect(screen.getByText('SOW sintético B')).toBeTruthy();
        expect(dialog.open).toBe(true);
        expect(useUIStore.getState().reportsMode).toBe('local');
        expect(useUIStore.getState().activeClientId).toBe(B.id);
    });

    it('ingests several selected files one after another for a new process', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: null });
        api.upload.mockImplementation(async ({ file }: { file: File }) => ({
            ...doc(A, file.name), id: `doc-${file.name}`, chunks_indexed: 1,
        }));
        const { container } = renderWithProviders(<ProcessStudioPage />);
        await screen.findByText(/Evidence for the new process \(0\)/);

        const input = container.querySelector('input[type="file"]') as HTMLInputElement;
        expect(input.multiple).toBe(true);
        const files = [new File(['a'], 'entrevista-1.txt'), new File(['b'], 'correo-2.eml')];
        fireEvent.change(input, { target: { files } });
        fireEvent.click(await screen.findByRole('button', { name: /Ingest & index 2 files/ }));

        await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(2));
        expect(api.upload.mock.calls.map(c => c[0].file.name)).toEqual(['entrevista-1.txt', 'correo-2.eml']);
        expect(await screen.findByText(/Ingested 2 of 2 files/)).toBeTruthy();
    });

    it('keeps Discovery unselected when no process is active and lets the user edit the As-Is name', async () => {
        useUIStore.setState({ activeClientId: A.id, activeProcessId: null });
        api.listDocuments.mockResolvedValue([
            {
                ...doc(A, 'customer-order-intake.txt'),
                extracted_profile: {
                    as_is_process_candidate: {
                        name: '[LOCATION_1] Order Intake',
                        department: 'Sales & Customer Service',
                        volume_per_month: 200,
                        avg_process_time_min: 15,
                        avg_wait_time_min: 30,
                        error_rate_pct: 4,
                        hourly_rate: 65,
                        graph_nodes: [],
                        graph_edges: [],
                    },
                },
            },
        ]);
        api.createProcess.mockResolvedValueOnce({ ...PROC_A, id: 'proc-created', name: 'Customer Order Intake & Entry' });

        renderWithProviders(<ProcessStudioPage />);
        expect(await screen.findByText(/No process selected/i)).toBeTruthy();
        expect(await screen.findByRole('button', { name: /Process New process from evidence/ })).toBeTruthy();
        expect(screen.queryByRole('button', { name: `Link to ${PROC_A.name}` })).toBeNull();
        // Files already indexed for the company are not listed while creating a new process.
        expect(await screen.findByText(/Evidence for the new process \(0\)/)).toBeTruthy();
        expect(screen.queryByText(/customer-order-intake.txt/)).toBeNull();

        api.upload.mockResolvedValueOnce({ ...doc(A, 'customer-order-intake.txt'), chunks_indexed: 1, pii_entity_counts: {} });
        fireEvent.change(pasteNotes(), { target: { value: 'Notas del proceso de pedidos' } });
        fireEvent.click(screen.getByRole('button', { name: /Ingest & index documentation/ }));
        await waitFor(() => expect(api.upload).toHaveBeenCalledTimes(1));

        const nameInput = (await screen.findByLabelText('As-Is process name')) as HTMLInputElement;
        expect(nameInput.value).toBe('[LOCATION_1] Order Intake');
        fireEvent.change(nameInput, { target: { value: 'Customer Order Intake & Entry' } });
        fireEvent.click(screen.getByRole('button', { name: /Create As-Is Process from Evidence/ }));

        await waitFor(() => expect(api.createProcess).toHaveBeenCalledTimes(1));
        expect(api.createProcess.mock.calls[0][0]).toMatchObject({
            client_id: A.id,
            source_document_id: `doc-${A.id}`,
            name: 'Customer Order Intake & Entry',
        });
    });
});
