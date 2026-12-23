import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('OPI-T Service Cross-Program Isolation', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('isolates ADRs, Releases, and MetricRecords between programs', async () => {
        const { ProgramService, TeamService } = await import('../../roadmap/program-team-service');
        const { InitiativeService } = await import('../../roadmap/initiative-service');
        const { ADRService } = await import('../../adr/adr-service');
        const { ReleaseService, CriterionService, EvaluationService } = await import('../../releases/release-service');
        const { MetricSourceService, MetricDefinitionService, MetricRecordService } = await import(
            '../../metrics/metrics-service'
        );
        const { calculateOpiTForProgram } = await import('../opiT-service');

        const actor = 'Test Runner';
        const pA = ProgramService.create(
            { name: 'Program A', description: 'Healthy SME', start_date: '2026-01-01', end_date: '2026-12-31' },
            actor
        );
        const pB = ProgramService.create(
            { name: 'Program B', description: 'Troubled SME', start_date: '2026-01-01', end_date: '2026-12-31' },
            actor
        );

        const tA = TeamService.create({ program_id: pA.id, name: 'Team A', technical_area: 'n8n', capacity_notes: '' }, actor);
        InitiativeService.create(
            { title: 'Done A', description: '', team_id: tA.id, program_id: pA.id, start_date: '2026-01-05', end_date: '2026-02-01', status: 'completed', criticality: 'high' },
            actor
        );

        const relA = ReleaseService.create(
            { program_id: pA.id, name: 'Prod A', version: 'v1.0', target_date: '2026-02-01', description: '', is_mandatory: true },
            actor
        );
        const critA = CriterionService.create(
            { release_id: relA.id, name: 'QA Gate', category: 'testing', description: '', required: true },
            actor
        );
        EvaluationService.evaluate({ criterion_id: critA.id, release_id: relA.id, result: 'pass', evidence: 'ok' }, actor);
        ReleaseService.updateStatus(relA.id, 'released', actor);

        const srcApi = MetricSourceService.create({ name: 'API', type: 'api', description: '', connected_system: 'n8n' }, actor);
        const srcManual = MetricSourceService.create({ name: 'Manual', type: 'manual', description: '', connected_system: '' }, actor);
        const adoptDef = MetricDefinitionService.create(
            { name: 'Tech Adoption Rate', category: 'delivery', unit: 'percentage', aggregation_method: 'average', description: '' },
            actor
        );
        MetricRecordService.create({ metric_definition_id: adoptDef.id, program_id: pA.id, team_id: null, source_id: srcApi.id, value: 92 }, actor);

        // Pollute Program B with low adoption (<20% CB-6), manual source, failing mandatory release, and draft ADR
        MetricRecordService.create({ metric_definition_id: adoptDef.id, program_id: pB.id, team_id: null, source_id: srcManual.id, value: 10 }, actor);
        const relB = ReleaseService.create(
            { program_id: pB.id, name: 'Unready B', version: 'v0.1', target_date: '2026-03-01', description: '', is_mandatory: true },
            actor
        );
        CriterionService.create({ release_id: relB.id, name: 'Failing Gate B', category: 'security', description: '', required: true }, actor);
        ADRService.create({ program_id: pB.id, title: 'Draft B', context: '', decision: '', consequences: '', tags: [] }, actor);

        const resA = calculateOpiTForProgram(pA.id);
        const resB = calculateOpiTForProgram(pB.id);

        expect(resA.status).toBe('success');
        expect(resA.totalScore).toBe(100);
        expect(resA.circuitBreakers.some(cb => cb.active)).toBe(false);

        expect(resB.status).toBe('critical');
        expect(resB.circuitBreakers.find(cb => cb.type === 'low_adoption')?.active).toBe(true);
    });
});
