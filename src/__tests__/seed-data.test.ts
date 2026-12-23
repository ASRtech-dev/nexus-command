import { describe, it, expect, beforeEach, vi } from 'vitest';

describe('Generalist SME Seed Data & Persistence Safety', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('seeds all 3 SME programs cleanly across all 8 modules with zero errors and forward dependencies', async () => {
        const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

        const { seedDemoData } = await import('../seed-data');
        const { ProgramService, TeamMemberService } = await import('../api/roadmap/program-team-service');
        const { InitiativeService } = await import('../api/roadmap/initiative-service');
        const { DependencyService } = await import('../api/roadmap/dependency-service');
        const { RiskService } = await import('../api/risks/risk-service');
        const { HealthRuleService } = await import('../api/metrics/metrics-service');
        const { ArchNodeService } = await import('../api/architecture/architecture-service');
        const { ADRService } = await import('../api/adr/adr-service');
        const { ReleaseService } = await import('../api/releases/release-service');
        const { CommEventService } = await import('../api/communication/communication-service');
        const { GeneratedReportService } = await import('../api/reports/report-service');
        const { detectConflicts } = await import('../domain/roadmap/conflict-detector');
        const { calculateOpiTForProgram } = await import('../api/opiT/opiT-service');

        seedDemoData();
        expect(errorSpy).not.toHaveBeenCalled();

        const programs = ProgramService.getAll();
        expect(programs).toHaveLength(3);

        // Every program must have selectable TeamMembers (prevents RisksPage form deadlock)
        for (const p of programs) {
            expect(TeamMemberService.getByProgram(p.id).length).toBeGreaterThanOrEqual(2);
        }

        // Program 1 (Success track): 0 blocking conflicts & Green status
        const p1 = programs[0];
        const p1Inits = InitiativeService.getByProgram(p1.id);
        const p1Deps = DependencyService.getByProgram(p1.id, p1Inits);
        const p1Conflicts = detectConflicts(p1Inits, p1Deps, [p1]);
        expect(p1Conflicts.filter(c => c.type === 'blocking_violation')).toHaveLength(0);
        expect(calculateOpiTForProgram(p1.id).status).toBe('success');

        // Program 3 (Vértice PyME + 11-node n8n map): full 8-module hydration (previously aborted at line 176!)
        const p3 = programs[2];
        expect(ArchNodeService.getByProgram(p3.id)).toHaveLength(11);
        expect(RiskService.getByProgram(p3.id).length).toBeGreaterThanOrEqual(2);
        expect(ADRService.getByProgram(p3.id).length).toBeGreaterThanOrEqual(1);
        expect(ReleaseService.getByProgram(p3.id).length).toBeGreaterThanOrEqual(1);
        expect(CommEventService.getByProgram(p3.id).length).toBeGreaterThanOrEqual(1);
        expect(GeneratedReportService.getByProgram(p3.id).length).toBeGreaterThanOrEqual(1);
        expect(HealthRuleService.getAll().length).toBeGreaterThanOrEqual(3);

        // Idempotency: user-created programs are never wiped or duplicated on subsequent seedDemoData() calls
        ProgramService.create(
            { name: 'Custom SME Engagement', description: 'User created', start_date: '2026-01-01', end_date: '2026-06-01' },
            'Consultant'
        );
        seedDemoData();
        expect(ProgramService.getAll()).toHaveLength(4);

        errorSpy.mockRestore();
    });
});
