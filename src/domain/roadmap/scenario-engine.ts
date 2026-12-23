// ============================================================
// Module 01 — Scenario Simulation Engine
// Ref: module-01-roadmaps-planning.md, section 5
// "User can temporarily adjust initiative dates"
// "Changes are not persisted unless explicitly saved"
// "No probabilistic modeling is allowed"
// ============================================================

import { Initiative, Dependency, Conflict } from './entities';
import { Program, ID } from '../shared/types';
import { detectConflicts } from './conflict-detector';
import { getDownstreamInitiatives } from './dependency-graph';

export interface ScenarioAdjustment {
    initiative_id: ID;
    new_start_date: string;
    new_end_date: string;
}

export interface ScenarioResult {
    adjustedInitiatives: Initiative[];
    conflicts: Conflict[];
    affectedDownstream: ID[];
}

/**
 * Run a "what-if" simulation by applying temporary date adjustments.
 * Returns the recalculated conflicts and affected downstream initiatives.
 *
 * IMPORTANT: This function does NOT mutate any stored data.
 * All operations are on cloned copies.
 *
 * Ref: module-01, section 5
 */
export function runScenario(
    initiatives: Initiative[],
    dependencies: Dependency[],
    programs: Program[],
    adjustments: ScenarioAdjustment[]
): ScenarioResult {
    // Clone initiatives to avoid mutation
    const adjusted = initiatives.map(init => ({ ...init }));

    // Apply adjustments
    const adjustmentMap = new Map<ID, ScenarioAdjustment>();
    for (const adj of adjustments) {
        adjustmentMap.set(adj.initiative_id, adj);
    }

    for (const init of adjusted) {
        const adj = adjustmentMap.get(init.id);
        if (adj) {
            init.start_date = adj.new_start_date;
            init.end_date = adj.new_end_date;
        }
    }

    // Recalculate conflicts with adjusted data
    const conflicts = detectConflicts(adjusted, dependencies, programs);

    // Find all downstream initiatives affected by the adjusted ones
    const allAffected = new Set<ID>();
    for (const adj of adjustments) {
        const downstream = getDownstreamInitiatives(dependencies, adj.initiative_id);
        for (const id of downstream) {
            allAffected.add(id);
        }
    }

    return {
        adjustedInitiatives: adjusted,
        conflicts,
        affectedDownstream: Array.from(allAffected),
    };
}
