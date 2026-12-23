import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { ProgramFollowUp } from '../ProgramFollowUp';
import { ProcessMilestonePanel } from '../../../communication/ProcessMilestonePanel';
import { processTrace } from '../../../../api/shared/process-trace';
import { setCompanyStorageScope } from '../../../../api/shared/company-storage';
import { ReleaseService } from '../../../../api/releases/release-service';
import { StakeholderGroupService } from '../../../../api/communication/communication-service';
import { createAuditInfo, type ID, type Program } from '../../../../domain/shared/types';

const company = { id: 'demo-company', name: 'Northline' };
const program: Program = {
    id: 'pilot-a' as ID, name: 'Northline pilot', client_id: company.id, process_ids: ['to-be'],
    start_date: '2026-12-01', end_date: '2026-12-31', description: '', audit: createAuditInfo('demo'),
};
const otherProgram = { ...program, id: 'pilot-b' as ID, name: 'Other pilot', process_ids: [] };
const origin = { companyId: company.id, programId: program.id, processId: 'to-be', revision: 3 };
const fixtures = vi.hoisted(() => ({ reports: vi.fn(), gates: vi.fn() }));

vi.mock('../../../../domain/auth/auth-context', () => ({
    useAuth: () => ({ company, currentUser: { name: 'Operator', role: 'consultant' } }),
}));
vi.mock('../../../../api/roadmap/program-team-service', () => ({
    ProgramService: { getAll: () => [program, otherProgram] },
}));
vi.mock('../../../../api/http-client', () => ({
    crmApi: { listProcesses: async () => [{ id: 'to-be', name: 'Order intake', client_id: company.id,
        status: 'to_be_designed', graph_revision: 3 }] },
    automationApi: { getFactoryStatus: async () => ({ graph_revision: 3, revision_approved: true }) },
    releasesApi: { list: fixtures.gates },
    sealedReportsApi: { list: fixtures.reports },
}));

function showAt(path: string, page: React.ReactNode) {
    return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>
    </QueryClientProvider>);
}

beforeEach(() => {
    setCompanyStorageScope(company.id);
    fixtures.gates.mockResolvedValue([]);
    fixtures.reports.mockResolvedValue([]);
});

afterEach(() => {
    cleanup();
    localStorage.clear();
    setCompanyStorageScope(null);
});

describe('program follow-up', () => {
    it('does not open the first program implicitly and preserves only shared context across sections', () => {
        showAt('/releases?process=to-be&revision=3&record=unrelated', <ProgramFollowUp><h2>Gate workspace</h2></ProgramFollowUp>);
        expect(screen.queryByRole('heading', { name: 'Gate workspace' })).toBeNull();
        fireEvent.change(screen.getByRole('combobox', { name: 'Program' }), { target: { value: program.id } });
        expect(screen.getByRole('heading', { name: 'Gate workspace' })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Metrics' }).getAttribute('href')).toBe('/metrics?program=pilot-a');
        cleanup();

        showAt('/releases?program=pilot-a&process=to-be&revision=3&record=gate-x&view=server',
            <ProgramFollowUp><h2>Gate workspace</h2></ProgramFollowUp>);
        expect(screen.getByRole('link', { name: 'Metrics' }).getAttribute('href')).toBe('/metrics?program=pilot-a&process=to-be&revision=3');
        expect(screen.getByRole('link', { name: 'View full program' }).getAttribute('href')).toBe('/releases?program=pilot-a');
    });

    it('offers only release evidence confirmed by the server for the selected revision', async () => {
        const saveRelease = (name: string, serverId: string) => {
            const row = ReleaseService.create({ name, version: 'r3', program_id: program.id,
                target_date: '2026-12-20', description: '', origin }, 'demo');
            ReleaseService.bindServerGate(row.id, serverId);
        };
        saveRelease('Allowed conditional', 'conditional');
        saveRelease('Ready only', 'ready');
        saveRelease('Outdated release', 'old');
        const gate = { client_id: company.id, process_id: 'to-be', version: 'r3', status: 'released', go_no_go_result: 'GO' };
        fixtures.gates.mockResolvedValue([
            { ...gate, id: 'conditional', go_no_go_result: 'CONDITIONAL' },
            { ...gate, id: 'ready', status: 'ready' },
            { ...gate, id: 'old', version: 'r2' },
        ]);
        StakeholderGroupService.create({ name: 'Operators', audience_type: 'engineering',
            members: [], program_id: program.id }, 'demo');

        showAt('/communication?program=pilot-a&process=to-be&revision=3',
            <ProcessMilestonePanel program={program} refresh={vi.fn()} />);
        expect(await screen.findByRole('option', { name: /Allowed conditional.*Conditional release confirmed/ })).toBeTruthy();
        expect(screen.queryByRole('option', { name: /Ready only|Outdated release/ })).toBeNull();
    });

    it('keeps historical milestone evidence on the exact program and revision', async () => {
        processTrace.record({ ...origin, revision: 2 }, 'report', 'old-report', 'Sealed r2');
        processTrace.record(origin, 'report', 'new-report', 'Sealed r3');
        processTrace.record({ ...origin, revision: 2, programId: otherProgram.id }, 'report', 'other-report', 'Other program r2');
        fixtures.reports.mockResolvedValue(['old-report', 'new-report', 'other-report'].map(id => ({
            id, client_id: company.id,
        })));
        showAt('/communication?program=pilot-a&process=to-be&revision=2',
            <ProcessMilestonePanel program={program} refresh={vi.fn()} />);

        const history = await screen.findByRole('list');
        expect(within(history).getByRole('link', { name: 'Sealed r2' }).getAttribute('href')).toContain('revision=2');
        expect(within(history).queryByRole('link', { name: /Sealed r3|Other program|approved/ })).toBeNull();
        expect(screen.queryByRole('button', { name: 'Prepare draft' })).toBeNull();
    });
});
