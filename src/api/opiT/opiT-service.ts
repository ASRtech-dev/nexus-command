// ============================================================
// OPI-T Calculation Service — Application Layer Facade
// Orchestrates data gathering from all modules and feeds
// the OPI-T engine. Used by the Dashboard.
//
// NEX-07: Aggregate Calculator & API Endpoint
// ============================================================

import { calculateOpiT, OpiTCalculationInput } from '../../domain/opiT/opiT-engine';
import { OpiTResult } from '../../domain/opiT/entities';
import { InitiativeService } from '../roadmap/initiative-service';
import { DependencyService } from '../roadmap/dependency-service';
import { RiskService, MitigationService } from '../risks/risk-service';
import { classifyRisk } from '../../domain/risks/entities';
import { MetricDefinitionService, MetricRecordService, MetricSourceService } from '../metrics/metrics-service';
import { ADRService } from '../adr/adr-service';
import { ReleaseService, CriterionService, EvaluationService } from '../releases/release-service';
import { hasExistingCycle } from '../../domain/roadmap/dependency-graph';
import { ID } from '../../domain/shared/types';

export interface LiveBackendBreakersSnapshot {
    telemetry_events_24h?: number;
    breakers?: Array<{ id?: string; triggered?: boolean; signal?: string }>;
}

/**
 * Calculate OPI-T for a specific program or globally.
 * This is the single entry point for all OPI-T calculations.
 *
 * @param programId - Specific program ID, or null for global
 * @param backendBreakers - Optional live backend n8n Circuit Breaker status snapshot
 */
export function calculateOpiTForProgram(
    programId: ID | null,
    backendBreakers?: LiveBackendBreakersSnapshot | null
): OpiTResult {
    const now = new Date();

    const allInitiatives = InitiativeService.getAll();
    const initiatives = programId
        ? allInitiatives.filter(i => i.program_id === programId)
        : allInitiatives;

    const dependencies = programId
        ? DependencyService.getByProgram(programId, allInitiatives)
        : DependencyService.getAll();

    const adrs = programId ? ADRService.getByProgram(programId) : ADRService.getAll();

    const risks = programId ? RiskService.getByProgram(programId) : RiskService.getAll();

    const releases = programId ? ReleaseService.getByProgram(programId) : ReleaseService.getAll();
    const releaseIds = new Set(releases.map(r => r.id));
    const criteria = programId
        ? CriterionService.getAll().filter(c => releaseIds.has(c.release_id))
        : CriterionService.getAll();

    const evaluations = releases.flatMap(r => EvaluationService.getByRelease(r.id));

    const metricRecords = programId
        ? MetricRecordService.getByProgram(programId)
        : MetricRecordService.getAll();

    const allMetricSources = MetricSourceService.getAll();
    const usedSourceIds = new Set(metricRecords.map(r => r.source_id));
    const metricSources = programId
        ? allMetricSources.filter(s => usedSourceIds.has(s.id))
        : allMetricSources;

    // Detect real circular dependencies via DFS (crossed dates are evaluated separately by opiT-engine)
    const hasCircularDep = hasExistingCycle(dependencies);

    // Check legal/compliance blocks (SOP 01 §1: triggers only when an initiative is actively blocked)
    const legalDeps = dependencies.filter(
        d =>
            d.dependency_type === 'blocks' &&
            (d.notes?.toLowerCase().includes('legal') || d.notes?.toLowerCase().includes('compliance'))
    );
    const hasLegalBlock = legalDeps.some(d => {
        const source = initiatives.find(i => i.id === d.source_initiative_id);
        const target = initiatives.find(i => i.id === d.target_initiative_id);
        return source?.status === 'blocked' || target?.status === 'blocked';
    });

    // Adoption check (scoped to program metricRecords)
    let adoptionPct = 100;
    const adoptionDefs = MetricDefinitionService.getAll().filter(m =>
        m.name.toLowerCase().includes('adoption')
    );
    if (adoptionDefs.length > 0) {
        const records = metricRecords.filter(r =>
            adoptionDefs.some(d => d.id === r.metric_definition_id)
        );
        if (records.length > 0) {
            const latest = [...records].sort(
                (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
            )[0];
            if (Number.isFinite(latest.value)) {
                adoptionPct = latest.value;
            }
        }
    }

    // Per-risk mitigation check: EVERY active High/Critical risk must have a documented mitigation tactic
    // (eliminates single-risk masking and 24-hour self-demotion of properly mitigated risks).
    const activeHighOrCriticalRisks = risks.filter(
        r =>
            (classifyRisk(r.risk_score) === 'high' || classifyRisk(r.risk_score) === 'critical') &&
            (r.status === 'identified' || r.status === 'mitigating')
    );
    const unmitigatedHighRisksCount = activeHighOrCriticalRisks.filter(r => {
        const mitigations = MitigationService.getByRisk(r.id);
        return mitigations.length === 0;
    }).length;
    const mitigationPlanWithin24h =
        activeHighOrCriticalRisks.length === 0 || unmitigatedHighRisksCount === 0;

    // Extract live backend security/blind-flight/legal signals when backend telemetry snapshot is available
    const externalBreakers = backendBreakers?.breakers ?? [];
    const extSecurityBypass = externalBreakers.some(
        b => b.id === 'compliance_breach' && Boolean(b.triggered)
    );
    const extLegalBlock = externalBreakers.some(
        b => b.id === 'legal_block' && Boolean(b.triggered)
    );

    const input: OpiTCalculationInput = {
        initiatives,
        adrs,
        metricSources,
        metricRecords,
        releases,
        criteria,
        evaluations,
        risks,
        dependencies,
        hasCircularDependency: hasCircularDep,
        hasLegalComplianceBlock: hasLegalBlock || extLegalBlock,
        telemetrySilentHours: 0,
        hasSecurityBypass: extSecurityBypass,
        adoptionPercentage: adoptionPct,
        burnRateExceedsVelocityBy: 0,
        mitigationPlanWithin24h,
        unmitigatedHighRisksCount,
        externalBreakers,
        now,
    };

    return calculateOpiT(input);
}
