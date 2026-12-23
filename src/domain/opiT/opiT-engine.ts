// ============================================================
// OPI-T Deterministic Engine
// NEX-02 through NEX-07: Quadrant Calculators + Status Matrix
// SOP Ref: 00_Nexus_Command_Master_Governance.md
// SOP Ref: 01_Circuit_Breakers_System.md
//
// DESIGN CONSTRAINT: All calculations are deterministic,
// rule-based, and reproducible. No ML, no probabilistic logic.
// ============================================================

import {
    OpiTResult,
    QuadrantResult,
    ProgramStatus,
    STATUS_CONFIG,
    QUADRANT_MAX,
    OPI_T_MAX,
    CircuitBreakerState,
} from './entities';
import { Initiative, InitiativeStatus } from '../roadmap/entities';
import { ADR } from '../adr/entities';
import { Dependency } from '../roadmap/entities';
import { TechnicalRisk, classifyRisk } from '../risks/entities';
import { MetricSource, MetricRecord } from '../metrics/entities';
import {
    ReadinessCriterion,
    CriterionEvaluation,
    calculateGoNoGo,
    Release,
} from '../releases/entities';
import { ID } from '../shared/types';

// ============================================================
// Helper: Clamp to quadrant range [0, 25] & safe UTC date parsing
// ============================================================
function clamp(value: number, min = 0, max = QUADRANT_MAX): number {
    if (!Number.isFinite(value)) return min;
    return Math.max(min, Math.min(max, Math.round(value)));
}

const PLAIN_ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function parseStartOfDayUtcMs(dateStr: string): number {
    const trimmed = (dateStr || '').trim();
    if (!trimmed) return Number.NaN;
    return PLAIN_ISO_DATE_RE.test(trimmed)
        ? Date.parse(`${trimmed}T00:00:00.000Z`)
        : Date.parse(trimmed);
}

function parseEndOfDayUtcMs(dateStr: string): number {
    const trimmed = (dateStr || '').trim();
    if (!trimmed) return Number.NaN;
    return PLAIN_ISO_DATE_RE.test(trimmed)
        ? Date.parse(`${trimmed}T23:59:59.999Z`)
        : Date.parse(trimmed);
}

// ============================================================
// NEX-02: Flow & Velocity Quadrant Calculator
// SOP 00 §1: "Measures real Lead Time. Penalizes initiatives
// stuck in 'In Progress' state that exceed their estimated
// time limit."
// ============================================================

export interface FlowVelocityInput {
    initiatives: Initiative[];
    now?: Date;
}

/**
 * Calculate the Flow & Velocity quadrant (25 pts).
 *
 * Penalty model:
 * - Each initiative "in_progress" that exceeds its estimated
 *   duration (end_date - start_date) receives a penalty
 *   proportional to the overrun.
 * - Penalty per overrun day = 2 pts (configurable constant).
 * - The quadrant starts at 25 and subtracts penalties.
 *
 * Ref: SOP 00, §1
 */
export const FLOW_VELOCITY_PENALTY_PER_DAY = 2;

export function calculateFlowVelocity(input: FlowVelocityInput): QuadrantResult {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    let penalty = 0;
    const overrunDetails: string[] = [];

    for (const init of input.initiatives) {
        if (init.status !== 'in_progress') continue;

        const startMs = parseStartOfDayUtcMs(init.start_date);
        const estimatedEndMs = parseEndOfDayUtcMs(init.end_date);
        if (!Number.isFinite(startMs) || !Number.isFinite(estimatedEndMs)) continue;

        const estimatedDuration = estimatedEndMs - startMs;
        if (estimatedDuration <= 0) continue;

        const overrunMs = nowMs - estimatedEndMs;

        if (overrunMs > 0) {
            const overrunDays = Math.ceil(overrunMs / (1000 * 60 * 60 * 24));
            const penaltyPts = overrunDays * FLOW_VELOCITY_PENALTY_PER_DAY;
            penalty += penaltyPts;
            overrunDetails.push(`"${init.title}" overrun by ${overrunDays}d (−${penaltyPts} pts)`);
        }
    }

    const score = clamp(QUADRANT_MAX - penalty);

    const explanation = overrunDetails.length === 0
        ? `Flow & Velocity: ${score}/${QUADRANT_MAX}. All in-progress initiatives are within estimated time.`
        : `Flow & Velocity: ${score}/${QUADRANT_MAX}. Penalties: ${overrunDetails.join('; ')}.`;

    return { name: 'Flow & Velocity', score, explanation };
}

// ============================================================
// NEX-03: Risk & Architecture Health Quadrant Calculator
// SOP 00 §1: "Subtracts daily points for every ADR pending
// approval for more than 7 days."
// ============================================================

export interface RiskArchHealthInput {
    adrs: ADR[];
    now?: Date;
}

/**
 * ADR staleness threshold (days).
 * Ref: SOP 00, §1
 */
export const ADR_STALE_THRESHOLD_DAYS = 7;

/**
 * Penalty per stale ADR per day beyond threshold.
 * Ref: SOP 00, §1
 */
export const ADR_STALE_PENALTY_PER_DAY = 1;

export function calculateRiskArchHealth(input: RiskArchHealthInput): QuadrantResult {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    let penalty = 0;
    const details: string[] = [];

    for (const adr of input.adrs) {
        // ADRs pending approval = status 'proposed' or 'draft'
        if (adr.status !== 'proposed' && adr.status !== 'draft') continue;

        const createdAtMs = Date.parse(adr.audit.created_at);
        if (!Number.isFinite(createdAtMs)) continue;
        const exactAgeDays = (nowMs - createdAtMs) / (1000 * 60 * 60 * 24);

        if (exactAgeDays > ADR_STALE_THRESHOLD_DAYS) {
            const overDays = Math.ceil(exactAgeDays - ADR_STALE_THRESHOLD_DAYS);
            const penaltyPts = overDays * ADR_STALE_PENALTY_PER_DAY;
            penalty += penaltyPts;
            details.push(`ADR "${adr.title}" pending ${exactAgeDays.toFixed(1)}d (${overDays}d over threshold, −${penaltyPts} pts)`);
        }
    }

    const score = clamp(QUADRANT_MAX - penalty);

    const explanation = details.length === 0
        ? `Risk & Architecture Health: ${score}/${QUADRANT_MAX}. No ADRs stale beyond ${ADR_STALE_THRESHOLD_DAYS} days.`
        : `Risk & Architecture Health: ${score}/${QUADRANT_MAX}. ${details.join('; ')}.`;

    return { name: 'Risk & Architecture Health', score, explanation };
}

// ============================================================
// NEX-04: Dependency & Blocker Resolution Quadrant Calculator
// SOP 00 §1: "A blocker unmanaged for 48 hours reduces this
// quadrant's score to zero."
// ============================================================

export interface DependencyBlockerInput {
    initiatives: Initiative[];
    now?: Date;
}

/**
 * Blocker zero-out threshold (hours).
 * Ref: SOP 00, §1
 */
export const BLOCKER_ZERO_THRESHOLD_HOURS = 48;

export function calculateDependencyBlocker(input: DependencyBlockerInput): QuadrantResult {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    const blockedInits = input.initiatives.filter(i => i.status === 'blocked');

    // Check for any blocker unmanaged for 48+ hours
    let hasUnmanagedBlocker = false;
    const details: string[] = [];

    for (const init of blockedInits) {
        // Use updated_at as proxy for "when the block was last managed"
        const lastActionMs = Date.parse(init.audit.updated_at);
        if (!Number.isFinite(lastActionMs)) continue;
        const hoursSinceAction = (nowMs - lastActionMs) / (1000 * 60 * 60);

        if (hoursSinceAction >= BLOCKER_ZERO_THRESHOLD_HOURS) {
            hasUnmanagedBlocker = true;
            details.push(`"${init.title}" blocked for ${Math.round(hoursSinceAction)}h without resolution action`);
        }
    }

    // SOP rule: one qualifying blocker = 0 for the ENTIRE quadrant
    if (hasUnmanagedBlocker) {
        return {
            name: 'Dependency & Blocker Resolution',
            score: 0,
            explanation: `Dependency & Blocker Resolution: 0/${QUADRANT_MAX}. ZERO-OUT TRIGGERED: ${details.join('; ')}. SOP 00 §1: "A blocker unmanaged for ${BLOCKER_ZERO_THRESHOLD_HOURS} hours reduces this quadrant's score to zero."`,
        };
    }

    // If no zero-out, score based on TTR performance
    const totalInits = input.initiatives.length || 1;
    const blockedRatio = blockedInits.length / totalInits;
    const score = clamp(QUADRANT_MAX * (1 - blockedRatio));

    return {
        name: 'Dependency & Blocker Resolution',
        score,
        explanation: `Dependency & Blocker Resolution: ${score}/${QUADRANT_MAX}. ${blockedInits.length} blocked initiative(s) out of ${totalInits}. All within ${BLOCKER_ZERO_THRESHOLD_HOURS}h management window.`,
    };
}

// ============================================================
// NEX-05: Data Confidence Score (DCS) Quadrant Calculator
// SOP 00 §1: "Penalizes manually updated data lacking
// automated metric backups, or static data older than 5 days."
// ============================================================

export interface DCSInput {
    metricSources: MetricSource[];
    metricRecords: MetricRecord[];
    now?: Date;
}

/**
 * Data staleness threshold (days).
 * Ref: SOP 00, §1
 */
export const DCS_STALENESS_THRESHOLD_DAYS = 5;

/**
 * Penalty per stale data source.
 */
export const DCS_STALE_PENALTY = 5;

/**
 * Penalty per manual source without automated backup.
 */
export const DCS_MANUAL_PENALTY = 3;

/**
 * Baseline DCS cap when no active telemetry sources exist (prevents unearned 25/25 Green).
 */
export const DCS_UNCONFIGURED_CAP = 15;

export function calculateDCS(input: DCSInput): QuadrantResult {
    const now = input.now ?? new Date();
    const nowMs = now.getTime();
    let penalty = 0;
    const details: string[] = [];

    const activeSources = input.metricSources.filter(s => s.active);
    if (activeSources.length === 0) {
        return {
            name: 'Data Confidence Score (DCS)',
            score: DCS_UNCONFIGURED_CAP,
            explanation: `Data Confidence Score: ${DCS_UNCONFIGURED_CAP}/${QUADRANT_MAX}. No active telemetry metric sources configured — capped below 25 until automated metrics report.`,
        };
    }

    for (const source of activeSources) {
        // Check if manual without automated backup (connected_system must be non-empty)
        if (source.type === 'manual') {
            const systemKey = (source.connected_system || '').trim().toLowerCase();
            const hasApiBackup =
                systemKey.length > 0 &&
                activeSources.some(
                    s =>
                        s.id !== source.id &&
                        s.type === 'api' &&
                        (s.connected_system || '').trim().toLowerCase() === systemKey
                );
            if (!hasApiBackup) {
                penalty += DCS_MANUAL_PENALTY;
                details.push(`"${source.name}" is manual without automated backup (−${DCS_MANUAL_PENALTY} pts)`);
            }
        }

        // Check data freshness — latest valid record timestamp (no 24h Math.floor grace window)
        const sourceRecords = input.metricRecords.filter(
            r => r.source_id === source.id && Number.isFinite(Date.parse(r.timestamp))
        );
        if (sourceRecords.length === 0) {
            penalty += DCS_STALE_PENALTY;
            details.push(`"${source.name}" has no recorded telemetry yet (−${DCS_STALE_PENALTY} pts)`);
        } else {
            const latest = sourceRecords.reduce((a, b) =>
                Date.parse(a.timestamp) > Date.parse(b.timestamp) ? a : b
            );
            const exactAgeDays = (nowMs - Date.parse(latest.timestamp)) / (1000 * 60 * 60 * 24);
            if (exactAgeDays > DCS_STALENESS_THRESHOLD_DAYS) {
                penalty += DCS_STALE_PENALTY;
                details.push(`"${source.name}" data is ${exactAgeDays.toFixed(1)}d old (>${DCS_STALENESS_THRESHOLD_DAYS}d threshold, −${DCS_STALE_PENALTY} pts)`);
            }
        }
    }

    const score = clamp(QUADRANT_MAX - penalty);

    const explanation = details.length === 0
        ? `Data Confidence Score: ${score}/${QUADRANT_MAX}. All data sources are fresh and have automated backups.`
        : `Data Confidence Score: ${score}/${QUADRANT_MAX}. ${details.join('; ')}.`;

    return { name: 'Data Confidence Score (DCS)', score, explanation };
}

// ============================================================
// NEX-06: Deterministic Status Matrix
// SOP 00 §2: "Assignment is purely mathematical and allows
// no manual overrides."
//
// Priority chain:
// Red (CB override) > Red (OPI-T < 60) > Orange (risk) >
// Orange (score) > Yellow > Green
// ============================================================

export interface StatusMatrixInput {
    opiT: number;
    dcs: number;
    allMandatoryGatesCertified: boolean;
    hasActiveCB: boolean;
    hasUnmitigatedHighRisk: boolean;
    hasProductionLaunch: boolean;
    hasConditionalLaunch: boolean;
}

export function determineStatus(input: StatusMatrixInput): {
    status: ProgramStatus;
    label: string;
    color: string;
    reason: string;
} {
    // 1. Red via Circuit Breaker — overrides everything
    // Ref: SOP 00 §2: "Critical (Red): any activated Circuit Breaker"
    if (input.hasActiveCB) {
        return {
            status: 'critical',
            label: 'Critical (Circuit Breaker)',
            color: STATUS_CONFIG.critical.color,
            reason: 'Active Circuit Breaker forces Critical status, bypassing mathematical OPI-T score.',
        };
    }

    // 2. Red via OPI-T < 60
    // Ref: SOP 00 §2: "Critical (Red): OPI-T < 60"
    if (input.opiT < 60) {
        return {
            status: 'critical',
            label: STATUS_CONFIG.critical.label,
            color: STATUS_CONFIG.critical.color,
            reason: `OPI-T is ${input.opiT} (< 60). Immediate intervention required.`,
        };
    }

    // 3. Orange via unmitigated High risk
    // Ref: SOP 00 §2: "Needs Attention (Orange): existence of a 'High' risk
    // without a documented mitigation plan in the last 24 hours"
    if (input.hasUnmitigatedHighRisk) {
        return {
            status: 'needs_attention',
            label: STATUS_CONFIG.needs_attention.label,
            color: STATUS_CONFIG.needs_attention.color,
            reason: 'A "High" severity risk exists without a documented mitigation plan in the last 24 hours.',
        };
    }

    // 4. Orange via OPI-T 60–74
    // Ref: SOP 00 §2: "Needs Attention (Orange): OPI-T between 60 and 74"
    if (input.opiT >= 60 && input.opiT <= 74) {
        return {
            status: 'needs_attention',
            label: STATUS_CONFIG.needs_attention.label,
            color: STATUS_CONFIG.needs_attention.color,
            reason: `OPI-T is ${input.opiT} (60–74 range). Requires attention.`,
        };
    }

    // 5. Yellow — Pending Launch
    // Ref: SOP 00 §2: "Pending Launch (Yellow): OPI-T >= 75. Healthy but
    // no production launches yet, or launches marked as 'Conditional'."
    if (input.opiT >= 75) {
        if (!input.hasProductionLaunch || input.hasConditionalLaunch) {
            return {
                status: 'pending_launch',
                label: STATUS_CONFIG.pending_launch.label,
                color: STATUS_CONFIG.pending_launch.color,
                reason: input.hasConditionalLaunch
                    ? 'Launches exist but are marked as "Conditional" (technical debt).'
                    : 'OPI-T is healthy but no production launches have occurred yet.',
            };
        }
    }

    // 6. Green — Success
    // Ref: SOP 00 §2: "Success (Green): OPI-T > 85, perfect DCS (25/25),
    // and 100% of mandatory Release Gates certified."
    if (input.opiT > 85 && input.dcs === QUADRANT_MAX && input.allMandatoryGatesCertified) {
        return {
            status: 'success',
            label: STATUS_CONFIG.success.label,
            color: STATUS_CONFIG.success.color,
            reason: 'OPI-T > 85, perfect DCS, all mandatory Release Gates certified.',
        };
    }

    // 7. Fallback: If OPI-T >= 75 but doesn't meet Green criteria
    if (input.opiT >= 75) {
        return {
            status: 'pending_launch',
            label: STATUS_CONFIG.pending_launch.label,
            color: STATUS_CONFIG.pending_launch.color,
            reason: `OPI-T is ${input.opiT} (≥ 75) but does not meet all Success criteria (DCS=${input.dcs}, Gates certified=${input.allMandatoryGatesCertified}).`,
        };
    }

    // Should not reach here, but defensive return
    return {
        status: 'needs_attention',
        label: STATUS_CONFIG.needs_attention.label,
        color: STATUS_CONFIG.needs_attention.color,
        reason: `OPI-T is ${input.opiT}. Status could not be resolved — defaulting to Needs Attention.`,
    };
}

// ============================================================
// Circuit Breaker Evaluator
// SOP 01 §1–§2
// ============================================================

export interface CircuitBreakerInput {
    // For Deadlock (SOP 01 §1)
    hasCircularDependency: boolean;
    hasUnresolvableCrossedDates: boolean;

    // For Risk Overload (SOP 01 §1)
    criticalRiskCount: number;  // PxIxD >= 80

    // For Legal Block (SOP 01 §1)
    hasLegalComplianceBlock: boolean;

    // For Blind Flight (SOP 01 §2)
    dcsScore: number;
    telemetrySilentHours: number;

    // For Compliance Breach (SOP 01 §2)
    hasSecurityBypass: boolean;

    // For Low Adoption (SOP 01 §2)
    adoptionPercentage: number; // relative to expected active user base

    // For Resource Burnout (SOP 01 §2)
    burnRateExceedsVelocityBy: number; // percentage (e.g., 25 = 25%)
}

export function evaluateCircuitBreakers(input: CircuitBreakerInput): CircuitBreakerState[] {
    const states: CircuitBreakerState[] = [];

    // CB-1: Deadlock
    // Ref: SOP 01 §1: "Automatically triggers if the Roadmap engine detects
    // a circular dependency or unresolvable crossed dates"
    states.push({
        type: 'deadlock',
        active: input.hasCircularDependency || input.hasUnresolvableCrossedDates,
        reason: input.hasCircularDependency
            ? 'Circular dependency detected in Roadmap.'
            : input.hasUnresolvableCrossedDates
                ? 'Unresolvable crossed dates between initiatives.'
                : '',
    });

    // CB-2: Risk Overload
    // Ref: SOP 01 §1: "Triggers if the Risk Intelligence module logs
    // 2 or more simultaneous risks with 'Critical' severity (PxIxD >= 80)"
    states.push({
        type: 'risk_overload',
        active: input.criticalRiskCount >= 2,
        reason: input.criticalRiskCount >= 2
            ? `${input.criticalRiskCount} simultaneous Critical risks (PxIxD ≥ 80).`
            : '',
    });

    // CB-3: Legal Block
    // Ref: SOP 01 §1: "Triggers if any initiative tagged with a
    // 'Legal/Compliance' dependency changes its status to blocked"
    states.push({
        type: 'legal_block',
        active: input.hasLegalComplianceBlock,
        reason: input.hasLegalComplianceBlock
            ? 'Initiative with Legal/Compliance dependency is blocked.'
            : '',
    });

    // CB-4: Blind Flight
    // Ref: SOP 01 §2: "Triggers if DCS drops below 10/25 or if
    // telemetry APIs stop sending data for more than 24 hours"
    states.push({
        type: 'blind_flight',
        active: input.dcsScore < 10 || input.telemetrySilentHours > 24,
        reason: input.dcsScore < 10
            ? `DCS is ${input.dcsScore}/25 (< 10 threshold).`
            : input.telemetrySilentHours > 24
                ? `Telemetry APIs silent for ${input.telemetrySilentHours}h (> 24h threshold).`
                : '',
    });

    // CB-5: Compliance Breach
    // Ref: SOP 01 §2: "Triggers if the Release Gates module detects
    // an attempted production deployment bypassing a mandatory security control"
    states.push({
        type: 'compliance_breach',
        active: input.hasSecurityBypass,
        reason: input.hasSecurityBypass
            ? 'Attempted deployment bypassing mandatory security control.'
            : '',
    });

    // CB-6: Low Adoption
    // Ref: SOP 01 §2: "Triggers if product usage metrics fall below
    // 20% relative to the expected active user base"
    states.push({
        type: 'low_adoption',
        active: input.adoptionPercentage < 20,
        reason: input.adoptionPercentage < 20
            ? `Adoption is ${input.adoptionPercentage}% (< 20% threshold).`
            : '',
    });

    // CB-7: Resource Burnout
    // Ref: SOP 01 §2: "Triggers if the budget/hours burn rate exceeds
    // the initiative delivery rate (Initiative Velocity) by 20%"
    states.push({
        type: 'resource_burnout',
        active: input.burnRateExceedsVelocityBy > 20,
        reason: input.burnRateExceedsVelocityBy > 20
            ? `Burn rate exceeds Initiative Velocity by ${input.burnRateExceedsVelocityBy}% (> 20% threshold).`
            : '',
    });

    return states;
}

// ============================================================
// NEX-07: OPI-T Aggregate Calculator
// Orchestrates all 4 quadrant calculators, sums the result,
// evaluates circuit breakers, and feeds the status matrix.
// ============================================================

export interface OpiTCalculationInput {
    // For Flow & Velocity (NEX-02)
    initiatives: Initiative[];

    // For Risk & Arch Health (NEX-03)
    adrs: ADR[];

    // For Dependency & Blocker Resolution (NEX-04)
    // (uses initiatives from above)

    // For DCS (NEX-05)
    metricSources: MetricSource[];
    metricRecords: MetricRecord[];

    // For Status Matrix (NEX-06)
    releases: Release[];
    criteria: ReadinessCriterion[];
    evaluations: CriterionEvaluation[];

    // For Circuit Breakers
    risks: TechnicalRisk[];
    dependencies: Dependency[];
    hasCircularDependency: boolean;
    hasLegalComplianceBlock: boolean;
    telemetrySilentHours: number;
    hasSecurityBypass: boolean;
    adoptionPercentage: number;
    burnRateExceedsVelocityBy: number;

    // For Risk mitigation check
    mitigationPlanWithin24h: boolean;
    /** Optional per-risk unmitigated High/Critical count (prevents single-risk masking) */
    unmitigatedHighRisksCount?: number;
    /** Optional live backend n8n circuit breaker signals merged into SOP 01 evaluation */
    externalBreakers?: Array<{ id?: string; triggered?: boolean; signal?: string }>;

    now?: Date;
}

export function calculateOpiT(input: OpiTCalculationInput): OpiTResult {
    const now = input.now ?? new Date();

    // 1. Calculate all 4 quadrants
    const flowVelocity = calculateFlowVelocity({
        initiatives: input.initiatives,
        now,
    });

    const riskArchHealth = calculateRiskArchHealth({
        adrs: input.adrs,
        now,
    });

    const dependencyBlocker = calculateDependencyBlocker({
        initiatives: input.initiatives,
        now,
    });

    const dataConfidence = calculateDCS({
        metricSources: input.metricSources,
        metricRecords: input.metricRecords,
        now,
    });

    // 2. Sum to total OPI-T (0–100)
    const totalScore = Math.min(OPI_T_MAX, Math.max(0,
        flowVelocity.score +
        riskArchHealth.score +
        dependencyBlocker.score +
        dataConfidence.score
    ));

    // 3. Evaluate Circuit Breakers
    const criticalRiskCount = input.risks.filter(
        r => classifyRisk(r.risk_score) === 'critical' && (r.status === 'identified' || r.status === 'mitigating')
    ).length;

    // Detect unresolvable crossed dates
    const hasUnresolvableCrossedDates = input.initiatives.some(init => {
        if (init.status !== 'in_progress' && init.status !== 'planned') return false;
        const initStartMs = parseStartOfDayUtcMs(init.start_date);
        if (!Number.isFinite(initStartMs)) return false;
        return input.dependencies.some(dep => {
            if (dep.dependency_type !== 'blocks') return false;
            if (dep.target_initiative_id !== init.id) return false;
            const source = input.initiatives.find(i => i.id === dep.source_initiative_id);
            if (!source || source.status === 'completed') return false;
            const sourceEndMs = parseEndOfDayUtcMs(source.end_date);
            return Number.isFinite(sourceEndMs) && sourceEndMs > initStartMs;
        });
    });

    const localBreakers = evaluateCircuitBreakers({
        hasCircularDependency: input.hasCircularDependency,
        hasUnresolvableCrossedDates,
        criticalRiskCount,
        hasLegalComplianceBlock: input.hasLegalComplianceBlock,
        dcsScore: dataConfidence.score,
        telemetrySilentHours: input.telemetrySilentHours,
        hasSecurityBypass: input.hasSecurityBypass,
        adoptionPercentage: input.adoptionPercentage,
        burnRateExceedsVelocityBy: input.burnRateExceedsVelocityBy,
    });

    // Merge live backend n8n Circuit Breaker signals cleanly so both layers agree
    const externalMap = new Map<string, { triggered: boolean; signal: string }>();
    for (const ext of input.externalBreakers ?? []) {
        if (ext.id && ext.triggered) {
            externalMap.set(ext.id, {
                triggered: true,
                signal: ext.signal || `Live n8n breaker "${ext.id}" tripped.`,
            });
        }
    }

    const circuitBreakers: CircuitBreakerState[] = localBreakers.map(cb => {
        const ext = externalMap.get(cb.type);
        if (!ext || !ext.triggered) return cb;
        return {
            ...cb,
            active: true,
            reason: cb.active ? `${cb.reason} | Live telemetry: ${ext.signal}` : `Live telemetry: ${ext.signal}`,
        };
    });

    const hasActiveCB = circuitBreakers.some(cb => cb.active);

    // 4. Evaluate Status Matrix
    // Cancelled releases never block mandatory gate certification
    const mandatoryReleases = input.releases.filter(r => r.is_mandatory && r.status !== 'cancelled');
    const allMandatoryGatesCertified = mandatoryReleases.length === 0 ||
        mandatoryReleases.every(rel => {
            const relCriteria = input.criteria.filter(c => c.release_id === rel.id);
            const relEvals = input.evaluations.filter(e => e.release_id === rel.id);
            if (relCriteria.length === 0) return false;
            return calculateGoNoGo(relCriteria, relEvals).result === 'GO';
        });

    const launchedReleases = input.releases.filter(r => r.status === 'released');
    const hasProductionLaunch = launchedReleases.length > 0;

    // Only launched releases with CONDITIONAL tech debt lock status to Pending Launch (Yellow)
    const hasConditionalLaunch = launchedReleases.some(rel => {
        const relCriteria = input.criteria.filter(c => c.release_id === rel.id);
        const relEvals = input.evaluations.filter(e => e.release_id === rel.id);
        if (relCriteria.length === 0) return false;
        return calculateGoNoGo(relCriteria, relEvals).result === 'CONDITIONAL';
    });

    // Check for high/critical risks without documented mitigation plans
    const highRisks = input.risks.filter(
        r => (classifyRisk(r.risk_score) === 'high' || classifyRisk(r.risk_score) === 'critical') &&
            (r.status === 'identified' || r.status === 'mitigating')
    );
    const hasUnmitigatedHighRisk =
        input.unmitigatedHighRisksCount !== undefined
            ? input.unmitigatedHighRisksCount > 0
            : (highRisks.length > 0 && !input.mitigationPlanWithin24h);

    const statusResult = determineStatus({
        opiT: totalScore,
        dcs: dataConfidence.score,
        allMandatoryGatesCertified,
        hasActiveCB,
        hasUnmitigatedHighRisk,
        hasProductionLaunch,
        hasConditionalLaunch,
    });

    return {
        quadrants: {
            flowVelocity,
            riskArchHealth,
            dependencyBlocker,
            dataConfidence,
        },
        totalScore,
        status: statusResult.status,
        statusLabel: statusResult.label,
        statusColor: statusResult.color,
        calculatedAt: now.toISOString(),
        circuitBreakers,
    };
}
