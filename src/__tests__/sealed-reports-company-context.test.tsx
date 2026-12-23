import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConfirmDialogProvider } from '../ui/shared/components/ConfirmDialog';
import { useUIStore } from '../domain/ui/ui-store';
import { SealedReportsPanel } from '../ui/reports/SealedReportsPanel';

// Two fictitious companies; all data synthetic.
const A = { id: 'client-a', name: 'Distribuciones Ejemplo Norte' };
const B = { id: 'client-b', name: 'Talleres Ejemplo Sur' };

const api = vi.hoisted(() => ({
    listClients: vi.fn(),
    list: vi.fn(),
    create: vi.fn(),
    verify: vi.fn(),
    compensate: vi.fn(),
    downloadPdf: vi.fn(),
}));

vi.mock('../api/http-client', () => ({
    crmApi: { listClients: api.listClients },
    sealedReportsApi: {
        list: api.list,
        create: api.create,
        verify: api.verify,
        compensate: api.compensate,
        downloadPdf: api.downloadPdf,
    },
}));

function report(client: { id: string; name: string }, title: string) {
    const id = `rep-${client.id}`;
    return {
        id,
        report_id: id,
        client_id: client.id,
        program_id: null,
        title,
        report_type: 'executive_summary',
        content_markdown: `# ${title}\n\nClient: ${client.name}`,
        opi_snapshot: {},
        snapshot_hash: `${client.id}-hash`.padEnd(64, '0'),
        previous_report_id: null,
        adjustment_reason: null,
        created_by: 'Consultora Demo (sintética)',
        created_at: '2026-12-08T12:00:00Z',
    };
}

const REPORT_A = report(A, 'Informe sintético A');
const REPORT_B = report(B, 'Informe sintético B');
const TITLE_A = /Informe sintético A/;
const TITLE_B = /Informe sintético B/;

function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>(r => {
        resolve = r;
    });
    return { promise, resolve };
}

function renderPanel() {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
        <QueryClientProvider client={queryClient}>
            <ConfirmDialogProvider>
                <SealedReportsPanel />
            </ConfirmDialogProvider>
        </QueryClientProvider>
    );
}

async function openCreateFormAndSubmit() {
    fireEvent.click(await screen.findByRole('button', { name: /Seal New Report|sealed\.btn_new/ }));
    fireEvent.change(screen.getByPlaceholderText('e.g. Q1 Process Improvement & ROI Audit'), {
        target: { value: 'Auditoría sintética' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Seal Permanently/ }));
}

describe('Sealed reports follow the active company context', () => {
    beforeEach(() => {
        api.listClients.mockResolvedValue([A, B]);
        api.list.mockImplementation((clientId?: string) =>
            Promise.resolve(clientId === A.id ? [REPORT_A] : clientId === B.id ? [REPORT_B] : [REPORT_A, REPORT_B])
        );
        api.create.mockImplementation((body: { client_id: string }) =>
            Promise.resolve(report(body.client_id === A.id ? A : B, 'Auditoría sintética'))
        );
        api.verify.mockResolvedValue({ report_id: REPORT_B.id, integrity_valid: true, stored_hash: REPORT_B.snapshot_hash });
        api.downloadPdf.mockResolvedValue(undefined);
        useUIStore.setState({ activeClientId: null, activeProcessId: null });
    });
    afterEach(() => {
        cleanup();
    });

    it('shows a single document title with accessible integrity details', async () => {
        useUIStore.setState({ activeClientId: A.id });
        renderPanel();

        const document = await screen.findByRole('article');
        expect(document.querySelectorAll('h1')).toHaveLength(1);
        expect(document.querySelector('h1')?.textContent).toBe(REPORT_A.title);
        expect(screen.getByRole('button', { name: TITLE_A }).getAttribute('aria-current')).toBe('true');
        const integrity = screen.getByText('Document integrity').closest('details');
        expect(integrity?.open).toBe(false);
        fireEvent.click(screen.getByText('Document integrity'));
        expect(integrity?.open).toBe(true);
        expect(integrity?.querySelector('code')?.textContent).toBe(REPORT_A.snapshot_hash);
    });

    it('without a valid active company asks for one, never loads the global list and blocks sealing', async () => {
        for (const active of [null, 'client-unknown']) {
            useUIStore.setState({ activeClientId: active });
            renderPanel();
            expect(await screen.findByText(/Select a company/i)).toBeTruthy();
            expect(api.list).not.toHaveBeenCalled();
            expect(screen.queryAllByText(TITLE_A)).toHaveLength(0);
            expect(screen.queryAllByText(TITLE_B)).toHaveLength(0);
            const sealBtn = screen.queryByRole('button', { name: /Seal New Report|sealed\.btn_new/ });
            expect(sealBtn === null || (sealBtn as HTMLButtonElement).disabled).toBe(true);
            expect(useUIStore.getState().activeClientId).toBe(active); // never auto-picks clients[0]
            cleanup();
        }
    });

    it('lists only the active company and switches B → A without showing stale reports while loading', async () => {
        useUIStore.setState({ activeClientId: B.id });
        const pendingA = deferred<(typeof REPORT_A)[]>();
        api.list.mockImplementation((clientId?: string) =>
            clientId === A.id ? pendingA.promise : Promise.resolve(clientId === B.id ? [REPORT_B] : [REPORT_A, REPORT_B])
        );
        renderPanel();

        expect((await screen.findAllByText(TITLE_B)).length).toBeGreaterThan(0);
        expect(api.list).toHaveBeenCalledWith(B.id);
        expect(api.list).not.toHaveBeenCalledWith();
        expect(screen.queryAllByText(TITLE_A)).toHaveLength(0);

        // Verify + PDF stay bound to the active company's report.
        fireEvent.click(screen.getByRole('button', { name: /Verify SHA-256|sealed\.btn_verify/ }));
        fireEvent.click(screen.getByRole('button', { name: /Export PDF|sealed\.btn_pdf/ }));
        await waitFor(() => expect(api.verify).toHaveBeenCalled());
        expect(api.verify.mock.calls[0][0]).toBe(REPORT_B.id);
        await waitFor(() => expect(api.downloadPdf).toHaveBeenCalledWith(REPORT_B.id));

        act(() => useUIStore.getState().setActiveClientId(A.id));
        await waitFor(() => expect(api.list).toHaveBeenCalledWith(A.id));
        expect(screen.queryAllByText(TITLE_B)).toHaveLength(0); // nothing from B while A is loading

        await act(async () => pendingA.resolve([REPORT_A]));
        expect((await screen.findAllByText(TITLE_A)).length).toBeGreaterThan(0);
        // Detail header (and rendered markdown) now show company A's report.
        expect(screen.getAllByRole('heading', { level: 1, name: REPORT_A.title }).length).toBeGreaterThan(0);
        expect(screen.queryAllByText(TITLE_B)).toHaveLength(0);
    });

    it('shows the destination company, confirms it and seals with that client_id (not clients[0])', async () => {
        useUIStore.setState({ activeClientId: B.id });
        renderPanel();
        await screen.findAllByText(TITLE_B);

        fireEvent.click(await screen.findByRole('button', { name: /Seal New Report|sealed\.btn_new/ }));
        expect((screen.getByLabelText('Destination company') as HTMLInputElement).value).toBe(B.name);
        fireEvent.change(screen.getByPlaceholderText('e.g. Q1 Process Improvement & ROI Audit'), {
            target: { value: 'Auditoría sintética' },
        });
        fireEvent.click(screen.getByRole('button', { name: /Seal Permanently/ }));

        const confirmBtn = await screen.findByRole('button', { name: /Confirm & Seal/ });
        expect(document.querySelector('dialog')?.textContent).toContain(B.name);
        fireEvent.click(confirmBtn);

        await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
        expect(api.create.mock.calls[0][0]).toMatchObject({ client_id: B.id });
    });

    it('cancels the pending seal when the company changes before confirming', async () => {
        useUIStore.setState({ activeClientId: A.id });
        renderPanel();
        await screen.findAllByText(TITLE_A);

        await openCreateFormAndSubmit();
        const confirmBtn = await screen.findByRole('button', { name: /Confirm & Seal/ });

        act(() => useUIStore.getState().setActiveClientId(B.id));
        fireEvent.click(confirmBtn);

        expect(await screen.findByText(/company changed/i)).toBeTruthy();
        expect(api.create).not.toHaveBeenCalled();
    });

    it('labels structured dossier reports and shows the PDF renderer version', async () => {
        useUIStore.setState({ activeClientId: A.id });
        api.list.mockResolvedValue([
            {
                ...REPORT_A,
                opi_snapshot: { dossier: { schema: 'nexus.dossier.v1' } },
                report_type_label: 'Executive Process & ROI Dossier',
                pdf_renderer_version: 'nexus-pdf-renderer 2.0.0',
            },
        ]);
        renderPanel();
        expect(await screen.findByRole('article', { name: 'Executive dossier' })).toBeTruthy();
        fireEvent.click(screen.getByText('Document integrity'));
        expect(screen.getByText(/nexus-pdf-renderer 2\.0\.0/)).toBeTruthy();
    });

    it('shows the report type label for non-dossier reports', async () => {
        useUIStore.setState({ activeClientId: A.id });
        api.list.mockResolvedValue([
            { ...REPORT_A, report_type: 'roi_summary', report_type_label: 'Commercial Proposal & SOW' },
        ]);
        renderPanel();
        expect(await screen.findByText('Commercial Proposal & SOW')).toBeTruthy();
        expect(screen.queryByRole('article', { name: 'Executive dossier' })).toBeNull();
    });
});
