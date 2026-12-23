import { useState } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    HeaderAlertsCenter,
    SidebarAreaAlertBadge,
} from './SidebarActivity';
import type { AlertsFilterArea } from './use-area-alerts';

const requests = vi.hoisted(() => ({ GET: vi.fn(), PUT: vi.fn(), POST: vi.fn() }));

vi.mock('../../../domain/auth/auth-context', () => ({
    useAuth: () => ({ authMode: 'backend_jwt', company: { id: 'alpha' }, currentUser: { id: 'owner' } }),
}));

vi.mock('../../../i18n/I18nContext', () => ({
    useTranslation: () => ({ language: 'es' }),
}));

vi.mock('../../../api/http-client', () => ({
    apiClient: requests,
}));

function AlertsHarness() {
    const [open, setOpen] = useState(false);
    const [area, setArea] = useState<AlertsFilterArea>('all');
    return (
        <>
            <SidebarAreaAlertBadge
                area="studio"
                sectionLabel="AI Process Studio"
                onOpenAlerts={target => {
                    setArea(target);
                    setOpen(true);
                }}
            />
            <HeaderAlertsCenter
                open={open}
                areaFilter={area}
                onOpenChange={setOpen}
                onAreaFilterChange={setArea}
            />
        </>
    );
}

describe('Alerts badges & HeaderAlertsCenter', () => {
    beforeEach(() => {
        requests.GET.mockReset();
        requests.PUT.mockReset();
        requests.POST.mockReset();
    });

    it('shows inline section badge and opens the daily alerts log where acknowledging keeps overdue analysis', async () => {
        let read = false;
        const todayIso = new Date().toISOString();
        requests.GET.mockImplementation(async (_path: string, opts?: { params?: { query?: { area?: string; unread_only?: boolean } } }) => {
            const area = opts?.params?.query?.area ?? 'studio';
            const unreadOnly = opts?.params?.query?.unread_only ?? true;
            if (area === 'reports') {
                return {
                    response: new Response(),
                    data: { events: [], unread_count: 0, reminders: [], reminder_count: 0, has_more: false },
                };
            }
            const showEvent = !unreadOnly || !read;
            return {
                response: new Response(),
                data: {
                    events: showEvent
                        ? [{
                            id: 'event-1',
                            process_id: null,
                            action: 'ingested',
                            entity_type: 'discovery_document',
                            label: 'intake.txt',
                            actor: 'WF-A1',
                            happened_at: todayIso,
                            read,
                            can_request_analysis: false,
                            analysis_registered: false,
                        }]
                        : [],
                    unread_count: read ? 0 : 1,
                    reminders: [{ process_id: 'p-1', name: 'Intake', due_at: todayIso }],
                    reminder_count: 1,
                    has_more: false,
                },
            };
        });
        requests.PUT.mockImplementation(async () => {
            read = true;
            return { response: new Response(null, { status: 204 }) };
        });

        const client = new QueryClient();
        render(
            <MemoryRouter>
                <QueryClientProvider client={client}>
                    <AlertsHarness />
                </QueryClientProvider>
            </MemoryRouter>,
        );

        const sidebarBadge = await screen.findByRole('button', { name: /2 alertas en AI Process Studio/i });
        fireEvent.click(sidebarBadge);

        expect(await screen.findByText('Evidencia indexada en el RAG')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Intake' }).getAttribute('href')).toBe('/studio?process=p-1');

        // Switch to Pending (unread) tab and acknowledge the event
        fireEvent.click(screen.getByRole('tab', { name: /Pendientes/i }));
        fireEvent.click(await screen.findByRole('button', { name: 'Marcar como leído' }));

        await waitFor(() => expect(screen.queryByText('intake.txt')).toBeNull());
        expect(screen.getByText('Análisis pendiente')).toBeTruthy();
    });
});
