import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('ADR Service Status Lifecycle', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('transitions through all ADR_STATUSES including rejected without crashing', async () => {
        const { ProgramService } = await import('../../roadmap/program-team-service');
        const { ADRService } = await import('../adr-service');
        const { ADR_STATUSES } = await import('../../../domain/adr/entities');
        const { calculateRiskArchHealth } = await import('../../../domain/opiT/opiT-engine');

        const p = ProgramService.create(
            { name: 'ADR Test', description: '', start_date: '2026-01-01', end_date: '2026-12-31' },
            'Architect'
        );
        let adr = ADRService.create(
            { program_id: p.id, title: 'Adopt FastAPI', context: 'ctx', decision: 'dec', consequences: 'cons', tags: ['backend'] },
            'Architect'
        );

        for (const status of ADR_STATUSES) {
            adr = ADRService.update(adr.id, { status }, 'Architect');
            expect(adr.status).toBe(status);
        }

        // Rejected ADR must not incur brain-fog penalty
        const rejectedAdr = ADRService.update(adr.id, { status: 'rejected' }, 'Architect');
        const futureNow = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        const health = calculateRiskArchHealth({ adrs: [rejectedAdr], now: futureNow });
        expect(health.score).toBe(25);
    });
});
