import { describe, it, expect, beforeEach, vi } from 'vitest';
import { calculateGoNoGo } from '../domain/releases/entities';
import { detectTrend, evaluateHealth, aggregateRecords } from '../domain/metrics/health-engine';
import { renderTemplate } from '../domain/communication/entities';
import { detectConflicts } from '../domain/roadmap/conflict-detector';
import { getDownstreamInitiatives } from '../domain/roadmap/dependency-graph';
import { calculateDCS, calculateOpiT, calculateRiskArchHealth, DCS_UNCONFIGURED_CAP } from '../domain/opiT/opiT-engine';
import type { MetricDefinition } from '../domain/metrics/entities';
import type { Initiative, Dependency } from '../domain/roadmap/entities';
import type { Program, ID } from '../domain/shared/types';
import type { ADR } from '../domain/adr/entities';

const NOW_ISO = new Date().toISOString();
const AUDIT = { created_by: 'QA', created_at: NOW_ISO, updated_by: 'QA', updated_at: NOW_ISO };

describe('Red-Team Audit Regression Suite (Waves 1-4)', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('calculateGoNoGo handles 0 criteria and optional-only criteria truthfully', () => {
        const empty = calculateGoNoGo([], []);
        expect(empty.result).toBe('NO_GO');
        expect(empty.explanation).toContain('No readiness criteria');

        const optCrit = [
            { id: 'c1' as ID, release_id: 'r1' as ID, name: 'Optional Docs', category: 'documentation' as const, description: '', required: false, audit: AUDIT },
        ];
        const optPass = [
            { id: 'e1' as ID, criterion_id: 'c1' as ID, release_id: 'r1' as ID, result: 'pass' as const, evidence: 'ok', evaluated_by: 'QA', evaluated_at: NOW_ISO },
        ];
        const condRes = calculateGoNoGo(optCrit, optPass);
        expect(condRes.result).toBe('CONDITIONAL');
        expect(condRes.passRate).toBe(100);
    });

    it('enforces ReleaseService Go/No-Go gate and post-release immutability', async () => {
        const { ProgramService } = await import('../api/roadmap/program-team-service');
        const { ReleaseService, CriterionService, EvaluationService } = await import('../api/releases/release-service');
        const actor = 'QA';
        const p = ProgramService.create({ name: 'RelProg', description: '', start_date: '2026-01-01', end_date: '2026-12-31' }, actor);
        const rel = ReleaseService.create({ name: 'v1', version: '1.0.0', program_id: p.id, target_date: '2026-06-01', description: '', is_mandatory: true }, actor);

        // Cannot release with 0 criteria
        expect(() => ReleaseService.updateStatus(rel.id, 'released', actor)).toThrow(/Go\/No-Go/);

        const crit = CriterionService.create({ release_id: rel.id, name: 'Sec Audit', category: 'security', description: '', required: true }, actor);
        EvaluationService.evaluate({ criterion_id: crit.id, release_id: rel.id, result: 'fail', evidence: 'failed' }, actor);
        expect(() => ReleaseService.updateStatus(rel.id, 'released', actor)).toThrow(/NO_GO/);

        EvaluationService.evaluate({ criterion_id: crit.id, release_id: rel.id, result: 'pass', evidence: 'ok' }, actor);
        ReleaseService.updateStatus(rel.id, 'released', actor);

        // Post-release immutability: cannot add/edit/delete criteria or overwrite evaluations
        expect(() =>
            CriterionService.create({ release_id: rel.id, name: 'Late', category: 'testing', description: '', required: true }, actor)
        ).toThrow(/immutable/i);
        expect(() =>
            EvaluationService.evaluate({ criterion_id: crit.id, release_id: rel.id, result: 'fail', evidence: 'tamper' }, actor)
        ).toThrow(/immutable/i);
    });

    it('enforces SOP 02 state transitions, sequential blocking & delivery validation URL in InitiativeService', async () => {
        const { ProgramService, TeamService } = await import('../api/roadmap/program-team-service');
        const { InitiativeService } = await import('../api/roadmap/initiative-service');
        const { DependencyService } = await import('../api/roadmap/dependency-service');
        const actor = 'QA';

        const p = ProgramService.create({ name: 'SOP02Prog', description: '', start_date: '2026-01-01', end_date: '2026-12-31' }, actor);
        const t = TeamService.create({ name: 'Squad', program_id: p.id, technical_area: 'n8n', capacity_notes: '' }, actor);
        const i1 = InitiativeService.create({ title: 'Pred', description: '', team_id: t.id, program_id: p.id, start_date: '2026-01-01', end_date: '2026-02-01', status: 'planned', criticality: 'high' }, actor);
        const i2 = InitiativeService.create({ title: 'Succ', description: '', team_id: t.id, program_id: p.id, start_date: '2026-02-05', end_date: '2026-03-01', status: 'planned', criticality: 'high' }, actor);
        DependencyService.create({ source_initiative_id: i1.id, target_initiative_id: i2.id, dependency_type: 'blocks', notes: '' }, actor);

        // Invalid jump: planned -> completed blocked
        expect(() => InitiativeService.update(i1.id, { status: 'completed', validation_url: 'https://demo.local/1' }, actor)).toThrow(/SOP 02/);
        // Sequential blocking: i2 cannot start while i1 is not delivered
        expect(() => InitiativeService.update(i2.id, { status: 'in_progress' }, actor)).toThrow(/sequentially blocked/i);

        // Valid progression on i1 requires delivery URL
        InitiativeService.update(i1.id, { status: 'in_progress' }, actor);
        expect(() => InitiativeService.update(i1.id, { status: 'completed' }, actor)).toThrow(/SOP VIOLATION/);
        const delivered = InitiativeService.update(i1.id, { status: 'completed', validation_url: 'https://demo.local/pr/1' }, actor);
        expect(delivered.validation_url).toBe('https://demo.local/pr/1');

        // Delivered is terminal
        expect(() => InitiativeService.update(i1.id, { status: 'in_progress' }, actor)).toThrow(/SOP 02/);

        // Now i2 is unblocked
        const started = InitiativeService.update(i2.id, { status: 'in_progress' }, actor);
        expect(started.status).toBe('in_progress');
    });

    it('detectTrend marks rising error counts as degrading and rejects non-finite records', async () => {
        const errorDef: MetricDefinition = {
            id: 'm1' as ID,
            name: 'Production Errors (P0)',
            category: 'quality',
            unit: 'count',
            aggregation_method: 'sum',
            description: '',
            audit: AUDIT,
        };
        expect(detectTrend(errorDef, 10, 1).trend).toBe('degrading');
        expect(detectTrend(errorDef, 1, 10).trend).toBe('improving');
        expect(evaluateHealth(errorDef, Number.NaN, []).status).toBe('critical');
        expect(aggregateRecords([], 'average')).toBe(0);

        const { ProgramService } = await import('../api/roadmap/program-team-service');
        const { MetricSourceService, MetricDefinitionService, MetricRecordService, HealthEvaluationService } = await import('../api/metrics/metrics-service');
        const actor = 'QA';
        const p = ProgramService.create({ name: 'MetricProg', description: '', start_date: '2026-01-01', end_date: '2026-12-31' }, actor);
        const src = MetricSourceService.create({ name: 'API', type: 'api', description: '', connected_system: 'n8n' }, actor);
        const def = MetricDefinitionService.create({ name: 'Tasks Shipped', category: 'delivery', unit: 'count', aggregation_method: 'sum', description: '' }, actor);

        expect(() =>
            MetricRecordService.create({ metric_definition_id: def.id, program_id: p.id, team_id: null, source_id: src.id, value: Number.NaN }, actor)
        ).toThrow(/finite/i);

        // Odd-length (3 identical values) sum trend must be 'stable' (equal window sizes 1 vs 1)
        MetricRecordService.create({ metric_definition_id: def.id, program_id: p.id, team_id: null, source_id: src.id, value: 5 }, actor);
        MetricRecordService.create({ metric_definition_id: def.id, program_id: p.id, team_id: null, source_id: src.id, value: 5 }, actor);
        MetricRecordService.create({ metric_definition_id: def.id, program_id: p.id, team_id: null, source_id: src.id, value: 5 }, actor);
        const trends = HealthEvaluationService.detectProgramTrends(p.id);
        expect(trends[0].trend).toBe('stable');
    });

    it('renderTemplate preserves literal dollar amounts ($100, $&) safely', () => {
        const rendered = renderTemplate('Savings: {{amount}} for {{client}}', {
            amount: '$100 ($& / $$)',
            client: 'FerreMax',
        });
        expect(rendered).toBe('Savings: $100 ($& / $$) for FerreMax');
    });

    it('detectConflicts ignores completed initiatives and getDownstreamInitiatives excludes self', () => {
        const prog: Program = { id: 'p1' as ID, name: 'P1', description: '', start_date: '2026-01-01', end_date: '2026-12-31', audit: AUDIT };
        const a: Initiative = { id: 'a' as ID, title: 'A', description: '', team_id: 't1' as ID, program_id: prog.id, start_date: '2026-01-01', end_date: '2026-03-01', status: 'completed', criticality: 'high', audit: AUDIT };
        const b: Initiative = { id: 'b' as ID, title: 'B', description: '', team_id: 't1' as ID, program_id: prog.id, start_date: '2026-02-01', end_date: '2026-04-01', status: 'in_progress', criticality: 'high', audit: AUDIT };
        const deps: Dependency[] = [
            { id: 'd1' as ID, source_initiative_id: a.id, target_initiative_id: b.id, dependency_type: 'blocks', notes: '', audit: AUDIT },
            { id: 'd2' as ID, source_initiative_id: b.id, target_initiative_id: a.id, dependency_type: 'informs', notes: '', audit: AUDIT },
        ];
        expect(detectConflicts([a, b], deps, [prog])).toHaveLength(0);
        expect(getDownstreamInitiatives(deps, a.id)).toEqual([b.id]);
    });

    it('enforces RiskService 1..5 bounds, ArchEdgeService self-loop guard, and safe ensureLinkedProgram matching', async () => {
        const { ProgramService } = await import('../api/roadmap/program-team-service');
        const { RiskService } = await import('../api/risks/risk-service');
        const { ArchNodeService, ArchEdgeService } = await import('../api/architecture/architecture-service');
        const actor = 'QA';

        const p = ProgramService.create({ name: 'ACME Corp — Automation', description: '', start_date: '2026-01-01', end_date: '2026-12-31' }, actor);

        // RiskService rejects out-of-range P/I/D
        expect(() =>
            RiskService.create({ title: 'Bad', description: '', program_id: p.id, probability: 9, impact: 3, detectability: 2, category: 'ops', owner: 'QA' }, actor)
        ).toThrow(/between 1 and 5/i);

        // ArchEdgeService rejects self-loops & cascades edge delete when node deleted
        const n1 = ArchNodeService.create({ name: 'API', type: 'service', description: '', owner_team_id: null, program_id: p.id, tags: [] }, actor);
        const n2 = ArchNodeService.create({ name: 'DB', type: 'database', description: '', owner_team_id: null, program_id: p.id, tags: [] }, actor);
        expect(() =>
            ArchEdgeService.create({ source_node_id: n1.id, target_node_id: n1.id, edge_type: 'sync_call', description: '', program_id: p.id }, actor)
        ).toThrow(/self-loop/i);
        ArchEdgeService.create({ source_node_id: n1.id, target_node_id: n2.id, edge_type: 'data_flow', description: '', program_id: p.id }, actor);
        expect(ArchEdgeService.getByProgram(p.id)).toHaveLength(1);
        ArchNodeService.delete(n1.id, actor);
        expect(ArchEdgeService.getByProgram(p.id)).toHaveLength(0);

        // Substring collision prevention: client "AC" must NOT hijack "ACME Corp — Automation"
        const linked = ProgramService.ensureLinkedProgram({ id: 'client-ac', name: 'AC' }, actor);
        expect(linked.program.id).not.toBe(p.id);
    });

    it('OPI-T caps DCS with no sources, penalizes 7.1d ADR immediately, and merges live backend breakers', () => {
        const dcsEmpty = calculateDCS({ metricSources: [], metricRecords: [] });
        expect(dcsEmpty.score).toBe(DCS_UNCONFIGURED_CAP);

        const now = new Date('2026-06-15T12:00:00.000Z');
        const staleAdr: ADR = {
            id: 'adr1' as ID,
            program_id: 'p1' as ID,
            title: 'Pending 7.2d',
            context: '',
            decision: '',
            consequences: '',
            status: 'proposed',
            version: 1,
            tags: [],
            audit: { created_by: 'QA', created_at: new Date(now.getTime() - 7.2 * 86_400_000).toISOString(), updated_by: 'QA', updated_at: now.toISOString() },
        };
        expect(calculateRiskArchHealth({ adrs: [staleAdr], now }).score).toBe(24);

        const merged = calculateOpiT({
            initiatives: [],
            adrs: [],
            metricSources: [],
            metricRecords: [],
            releases: [],
            criteria: [],
            evaluations: [],
            risks: [],
            dependencies: [],
            hasCircularDependency: false,
            hasLegalComplianceBlock: false,
            telemetrySilentHours: 0,
            hasSecurityBypass: false,
            adoptionPercentage: 100,
            burnRateExceedsVelocityBy: 0,
            mitigationPlanWithin24h: true,
            externalBreakers: [{ id: 'compliance_breach', triggered: true, signal: 'PII leak blocked by EgressGuard' }],
            now,
        });
        expect(merged.status).toBe('critical');
        expect(merged.circuitBreakers.find(cb => cb.type === 'compliance_breach')?.active).toBe(true);
    });
});
