import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessDocuments } from '../ProcessDocuments';

const docApi = vi.hoisted(() => ({
    comparison: vi.fn(),
    generateComparison: vi.fn(),
    sop: vi.fn(),
    generateSop: vi.fn(),
    editSop: vi.fn(),
    approveSop: vi.fn(),
    fetchSopPdf: vi.fn(),
    downloadSopPdf: vi.fn(),
}));

vi.mock('../../../api/process-documents', () => ({
    processDocumentsApi: docApi,
}));

vi.mock('../../../i18n/I18nContext', () => ({
    useTranslation: () => ({ language: 'es' }),
}));

vi.mock('../../shared/components/ConfirmDialog', () => ({
    useConfirm: () => vi.fn().mockResolvedValue(true),
}));

const SAMPLE_SOP = {
    document_number: 'SOP-1234',
    versions: [
        {
            version: 2,
            markdown: [
                '## Purpose and scope',
                'Standardize order intake across customer service.',
                '',
                '## Roles and prerequisites',
                'Customer service analyst and ERP access.',
                '',
                '## Procedure',
                '1. Validate purchase order fields. 2. Register order in ERP.',
                '',
                '## Controls and exceptions',
                'Escalate missing tax IDs to finance.',
                '',
                '## Records and references',
                'ERP order log and audit trail.',
            ].join('\n'),
            process_name: 'Customer Order Intake',
            department: 'Operations',
            process_revision: 3,
            date: '2026-12-09T01:00:00Z',
            author: 'Demo Admin',
            change_note: 'Approved updates',
            approved_at: '2026-12-09T01:05:00Z',
            approved_by: 'Elena',
            stale: false,
        },
        {
            version: 1,
            markdown: '## Purpose and scope\nInitial draft.',
            process_name: 'Customer Order Intake',
            department: 'Operations',
            process_revision: 1,
            date: '2026-12-08T10:00:00Z',
            author: 'Demo Admin',
            change_note: 'Gemini draft',
            approved_at: null,
            approved_by: null,
            stale: true,
        },
    ],
};

describe('ProcessDocuments collapsible inline SOP sheet', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        docApi.sop.mockResolvedValue(SAMPLE_SOP);
        docApi.downloadSopPdf.mockResolvedValue('SOP-customer-order-intake-v2.pdf');
    });

    it('renders SOP as a collapsible section with inline controlled document sheet and direct PDF download', async () => {
        const client = new QueryClient();
        render(
            <QueryClientProvider client={client}>
                <ProcessDocuments
                    processId="proc-1"
                    companyId="comp-1"
                    revision={3}
                    canWrite={true}
                    linkedToBe={false}
                />
            </QueryClientProvider>,
        );

        // Starts collapsed with no separate Open viewer / PDF preview buttons
        const downloadBtn = await screen.findByRole('button', { name: /Descargar PDF/i });
        expect(screen.queryByRole('button', { name: /Open viewer|Ver documento/i })).toBeNull();
        expect(screen.queryByRole('button', { name: /PDF preview|Vista PDF/i })).toBeNull();
        expect(screen.queryByText('ISO 9001:2015 §7.5 · EPA QA/G-6')).toBeNull();

        // Direct download works from the header
        fireEvent.click(downloadBtn);
        await waitFor(() => expect(docApi.downloadSopPdf).toHaveBeenCalledWith('proc-1', 2));

        // Expand collapsible SOP to show inline A4 controlled document sheet directly on the blue canvas
        fireEvent.click(screen.getByRole('button', { name: /Standard operating procedure \(SOP\)/i }));
        expect(await screen.findByText('ISO 9001:2015 §7.5 · EPA QA/G-6')).toBeTruthy();
        expect(screen.getByText('Control de versiones e historial de cambios')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Edit SOP' })).toBeTruthy();
    });
});
