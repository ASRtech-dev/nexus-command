import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ProcessStudioPage } from '../ProcessStudioPage';
import { automationApi, crmApi, ingestionApi, intelligenceApi } from '../../../api/http-client';
import { useUIStore } from '../../../domain/ui/ui-store';

function renderStudio() {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={qc}>
            <MemoryRouter>
                <ProcessStudioPage />
            </MemoryRouter>
        </QueryClientProvider>
    );
}

describe('ProcessStudioPage (Phase 3 AI Studio, 17 Methodologies & n8n Hub)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        // Studio no longer falls back to the first company: the active company is chosen explicitly.
        useUIStore.setState({ activeClientId: 'c-1', activeProcessId: null });
        vi.spyOn(crmApi, 'listClients').mockResolvedValue([
            {
                id: 'c-1',
                name: 'TransNorte Logística PyME',
                industry: 'Logistics',
                company_size: '50-100',
                country: 'ES',
                lifecycle_stage: 'retainer',
                hourly_rate_baseline: 32,
                monthly_retainer: 2400,
                tech_stack: ['ERP', 'n8n'],
                pii_blocklist: ['TransNorte'],
                notes: '',
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            },
        ]);
        vi.spyOn(crmApi, 'listProcesses').mockResolvedValue([
            {
                id: 'p-1',
                client_id: 'c-1',
                program_id: null,
                name: 'Despacho Automático de Flota',
                department: 'Logistics',
                description: 'Test process',
                status: 'as_is',
                volume_per_month: 300,
                avg_process_time_min: 15,
                avg_wait_time_min: 60,
                error_rate_pct: 5,
                hourly_rate: 32,
                automation_tier: 'unclassified',
                graph_nodes: [],
                graph_edges: [],
                last_analysis: null,
                source_process_id: null,
                graph_revision: 1,
                evidence_count: 0,
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
            },
        ]);
        vi.spyOn(ingestionApi, 'listDocuments').mockResolvedValue([]);
        vi.spyOn(intelligenceApi, 'catalog').mockResolvedValue([
            {
                slug: 'vsm',
                name: 'Value Stream Mapping (VSM)',
                family: 'Lean & Lean Six Sigma',
                cycle: 'DMAIC',
                nexus_mapping: 'Module 02',
                description: 'VSM',
            },
        ]);
        vi.spyOn(automationApi, 'listWorkflows').mockResolvedValue([
            {
                key: 'WF-A1',
                filename: 'WF-A1_multimodal_discovery_inbox.json',
                name: 'WF-A1 — Multimodal Discovery Inbox',
                role: 'Discovery Inbox',
                node_count: 4,
                active: false,
            },
        ]);
        vi.spyOn(automationApi, 'getCircuitBreakers').mockResolvedValue({
            evaluated_at: new Date().toISOString(),
            active_breakers_count: 1,
            overall_status: 'degraded',
            telemetry_events_24h: 0,
            breakers: [
                {
                    id: 'blind_flight',
                    name: 'CB-4 Blind Flight',
                    triggered: true,
                    severity: 'warning',
                    signal: 'No telemetry yet',
                },
            ],
        });
    });

    afterEach(() => {
        cleanup();
        useUIStore.setState({ activeClientId: null, activeProcessId: null });
    });

    it('shows implementation controls without workflow diagnostics in Studio', async () => {
        useUIStore.setState({ activeClientId: 'c-1', activeProcessId: 'p-1' });
        renderStudio();
        expect(await screen.findByText(/AI Process Studio/i)).toBeTruthy();

        // The overview lists the steps too: use the journey station (the first match).
        fireEvent.click((await screen.findAllByRole('button', { name: /Rollout/ }))[0]);
        await waitFor(() => {
            expect(screen.getByRole('button', { name: /prepare draft/i })).toBeTruthy();
            expect(screen.queryByText(/CB-4 Blind Flight/i)).toBeNull();
            expect(screen.queryByText(/Connected Local n8n Workflows/i)).toBeNull();
        });
    });
});
