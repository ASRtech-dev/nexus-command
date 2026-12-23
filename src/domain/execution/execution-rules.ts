// ============================================================
// Execution Rules Engine
// NEX-22 through NEX-28: Execution & Delivery Module Rules
//
// SOP Ref: 02_Execution_and_Delivery_Modules.md
//
// This module enforces SOP 02 rules as a validation + automation
// layer. It maps existing statuses to SOP-compliant states and
// provides enforcement functions.
// ============================================================

import { Initiative, InitiativeStatus, Dependency } from '../roadmap/entities';
import { SOP_INITIATIVE_STATES, SopInitiativeState } from '../opiT/entities';
import { ID } from '../shared/types';

// ============================================================
// NEX-22: Zero Ambiguity Initiative States
// SOP 02 §1: "Only 4 states: Not Started, In Flow, Blocked,
// Delivered. Subjective intermediate states are prohibited."
// ============================================================

/**
 * Map existing codebase statuses to SOP-compliant states.
 * This ensures backward compatibility while enforcing SOP rules.
 *
 * Ref: SOP 02, §1
 */
export function mapToSopState(status: InitiativeStatus): SopInitiativeState {
    switch (status) {
        case 'planned': return 'not_started';
        case 'in_progress': return 'in_flow';
        case 'blocked': return 'blocked';
        case 'completed': return 'delivered';
        default:
            throw new Error(
                `[SOP VIOLATION] Initiative status "${status}" is not a valid SOP state. ` +
                `Only these states are permitted: ${SOP_INITIATIVE_STATES.join(', ')}. ` +
                `Ref: SOP 02 §1.`
            );
    }
}

/**
 * Validate that a proposed state transition is legal.
 * SOP 02 §1: "No subjective intermediate states."
 *
 * Valid transitions:
 *   not_started → in_flow
 *   in_flow → blocked | delivered
 *   blocked → in_flow
 *   delivered → (terminal, no transitions out)
 */
export function isValidTransition(from: SopInitiativeState, to: SopInitiativeState): boolean {
    const transitions: Record<SopInitiativeState, SopInitiativeState[]> = {
        'not_started': ['in_flow'],
        'in_flow': ['blocked', 'delivered'],
        'blocked': ['in_flow'],
        'delivered': [], // Terminal state — no exit
    };

    return transitions[from].includes(to);
}

// ============================================================
// NEX-23: Delivery Validation Link Requirement
// SOP 02 §1: "When status changes to 'Delivered', a mandatory
// validation link (URL to deployment/release/demo) must be
// provided."
// ============================================================

export interface DeliveryValidation {
    initiativeId: ID;
    validationLink: string; // URL to deployment, release, or demo
    validatedAt: string;    // ISO 8601
    validatedBy: string;
}

/**
 * Validate that an initiative being marked as "delivered" has
 * a mandatory validation link.
 *
 * @throws Error if validation link is missing
 */
export function enforceDeliveryValidation(
    initiative: Initiative,
    validationLink: string | null | undefined
): void {
    const sopState = mapToSopState(initiative.status);

    // Only enforce on transition TO delivered
    if (sopState !== 'delivered') return;

    if (!validationLink || validationLink.trim().length === 0) {
        throw new Error(
            `[SOP VIOLATION] Initiative "${initiative.title}" cannot be marked as Delivered ` +
            `without a mandatory validation link. ` +
            `Ref: SOP 02 §1: "Mandatory validation link (URL to deployment/release/demo)."`
        );
    }
}

// ============================================================
// NEX-24: Deterministic Waterfall Cascade
// SOP 02 §1: "If a critical predecessor fails or is delayed,
// all successor initiatives must automatically shift to
// 'Needs Attention' waterfall state."
// ============================================================

export interface CascadeEffect {
    affectedInitiativeId: ID;
    affectedInitiativeTitle: string;
    reason: string;
    triggeredBy: ID; // The predecessor that caused the cascade
}

/**
 * Calculate waterfall cascade effects.
 * Returns which initiatives should shift due to predecessor issues.
 *
 * Ref: SOP 02, §1
 */
export function calculateWaterfallCascade(
    initiatives: Initiative[],
    dependencies: Dependency[]
): CascadeEffect[] {
    const effects: CascadeEffect[] = [];

    for (const dep of dependencies) {
        if (dep.dependency_type !== 'blocks') continue;

        const predecessor = initiatives.find(i => i.id === dep.source_initiative_id);
        const successor = initiatives.find(i => i.id === dep.target_initiative_id);

        if (!predecessor || !successor) continue;

        const predState = mapToSopState(predecessor.status);

        // If predecessor is blocked or not_started, and successor is in_flow → cascade
        if (
            (predState === 'blocked' || predState === 'not_started') &&
            predecessor.criticality === 'high' &&
            mapToSopState(successor.status) === 'in_flow'
        ) {
            effects.push({
                affectedInitiativeId: successor.id,
                affectedInitiativeTitle: successor.title,
                reason: `Critical predecessor "${predecessor.title}" is ${predState}. ` +
                    `SOP 02 mandates this initiative shifts to "Needs Attention" (cascade effect).`,
                triggeredBy: predecessor.id,
            });
        }
    }

    return effects;
}

// ============================================================
// NEX-25: Sequential Blocking Enforcement
// SOP 02 §1: "A milestone is 100% blocked until ALL
// predecessors reach 100% completion."
// ============================================================

export interface BlockingStatus {
    initiativeId: ID;
    isBlocked: boolean;
    unblockedPredecessors: number;
    totalPredecessors: number;
    blockingPredecessors: string[]; // Titles
}

/**
 * Check if an initiative is sequentially blocked by
 * incomplete predecessors.
 *
 * Ref: SOP 02, §1
 */
export function checkSequentialBlocking(
    initiative: Initiative,
    initiatives: Initiative[],
    dependencies: Dependency[]
): BlockingStatus {
    const blockingDeps = dependencies.filter(
        d => d.dependency_type === 'blocks' && d.target_initiative_id === initiative.id
    );

    if (blockingDeps.length === 0) {
        return {
            initiativeId: initiative.id,
            isBlocked: false,
            unblockedPredecessors: 0,
            totalPredecessors: 0,
            blockingPredecessors: [],
        };
    }

    const blockingPreds: string[] = [];
    let completed = 0;

    for (const dep of blockingDeps) {
        const pred = initiatives.find(i => i.id === dep.source_initiative_id);
        if (!pred) continue;

        if (mapToSopState(pred.status) === 'delivered') {
            completed++;
        } else {
            blockingPreds.push(pred.title);
        }
    }

    return {
        initiativeId: initiative.id,
        isBlocked: blockingPreds.length > 0,
        unblockedPredecessors: completed,
        totalPredecessors: blockingDeps.length,
        blockingPredecessors: blockingPreds,
    };
}

// ============================================================
// NEX-26: Mandatory Telemetry for Health Metrics
// SOP 02 §2: "Health metrics must include telemetry from
// automated sources. Missing telemetry continuously drains
// DCS."
// ============================================================

/**
 * Check if telemetry is active for health metrics.
 * Returns true if all metric sources have recent data.
 */
export function isTelemetryActive(
    sourceTimestamps: Array<{ sourceId: ID; lastDataAt: string | null }>,
    thresholdHours: number = 24
): { active: boolean; silentSources: string[] } {
    const now = Date.now();
    const silentSources: string[] = [];

    for (const source of sourceTimestamps) {
        if (!source.lastDataAt) {
            silentSources.push(source.sourceId as string);
            continue;
        }
        const hoursSince = (now - new Date(source.lastDataAt).getTime()) / (1000 * 60 * 60);
        if (hoursSince > thresholdHours) {
            silentSources.push(source.sourceId as string);
        }
    }

    return {
        active: silentSources.length === 0,
        silentSources,
    };
}

// ============================================================
// NEX-27: Strict Go/No-Go Release Gates
// SOP 02 §3: "A NO_GO result permanently blocks deployment.
// No manual exceptions are permitted."
// ============================================================

/**
 * Enforce strict Go/No-Go rules.
 * Returns whether deployment is permitted.
 *
 * Ref: SOP 02, §3
 */
export function enforceGoNoGo(goNoGoResult: 'GO' | 'NO_GO' | 'CONDITIONAL'): {
    deploymentAllowed: boolean;
    statusLock: string | null;
    reason: string;
} {
    switch (goNoGoResult) {
        case 'GO':
            return {
                deploymentAllowed: true,
                statusLock: null,
                reason: 'All release criteria met. Deployment authorized.',
            };

        case 'NO_GO':
            return {
                deploymentAllowed: false,
                statusLock: 'critical',
                reason: 'NO_GO: Deployment permanently blocked. Required criteria are failing. ' +
                    'No manual exceptions permitted. Ref: SOP 02 §3.',
            };

        case 'CONDITIONAL':
            return {
                deploymentAllowed: true,
                statusLock: 'pending_launch', // NEX-28: Locked to Yellow
                reason: 'CONDITIONAL: Deployment allowed with technical debt. ' +
                    'Program status locked to "Pending Launch" until debt is resolved. ' +
                    'Ref: SOP 02 §3, NEX-28.',
            };
    }
}

// ============================================================
// NEX-28: Technical Debt Conditional Tagging
// SOP 02 §3: "Conditional launches lock the program status
// to Yellow (Pending Launch) until technical debt is resolved."
// ============================================================

/**
 * Check if any release has a CONDITIONAL Go/No-Go result,
 * which locks program status to Yellow.
 */
export function hasConditionalTechDebt(
    releaseGoNoGoResults: Array<{ releaseId: ID; result: 'GO' | 'NO_GO' | 'CONDITIONAL' }>
): { locked: boolean; conditionalReleases: ID[] } {
    const conditionalReleases = releaseGoNoGoResults
        .filter(r => r.result === 'CONDITIONAL')
        .map(r => r.releaseId);

    return {
        locked: conditionalReleases.length > 0,
        conditionalReleases,
    };
}
