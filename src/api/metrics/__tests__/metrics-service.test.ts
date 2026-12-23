import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('Metrics Service Read-Only Evaluation & Alert Deduplication', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('never leaks new HealthAlerts during repeated evaluateProgram() calls', async () => {
        const { ProgramService } = await import('../../roadmap/program-team-service');
        const {
            MetricSourceService,
            MetricDefinitionService,
            MetricRecordService,
            HealthRuleService,
            HealthAlertService,
            HealthEvaluationService,
        } = await import('../metrics-service');

        const actor = 'QA';
        const p = ProgramService.create(
            { name: 'PyME Test', description: '', start_date: '2026-01-01', end_date: '2026-12-31' },
            actor
        );
        const src = MetricSourceService.create({ name: 'n8n', type: 'api', description: '', connected_system: 'n8n' }, actor);
        const def = MetricDefinitionService.create(
            { name: 'Errors', category: 'quality', unit: 'count', aggregation_method: 'sum', description: '' },
            actor
        );
        HealthRuleService.create(
            { metric_definition_id: def.id, threshold_type: 'max', threshold_value: 2, severity: 'critical', description: 'Too many errors' },
            actor
        );
        MetricRecordService.create({ metric_definition_id: def.id, program_id: p.id, team_id: null, source_id: src.id, value: 10 }, actor);

        const initialAlerts = HealthAlertService.getByProgram(p.id).length;
        expect(initialAlerts).toBe(1);

        // Simulate 20 React renders calling evaluateProgram
        for (let i = 0; i < 20; i++) {
            const evals = HealthEvaluationService.evaluateProgram(p.id);
            expect(evals[0].status).toBe('critical');
        }

        // Alert count must remain strictly constant
        expect(HealthAlertService.getByProgram(p.id).length).toBe(initialAlerts);
    });
});
