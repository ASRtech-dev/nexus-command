// ============================================================
// Module 01 — Phase 2B: Closed-Loop Roadmap Conflict Solver
// Generates candidate ScenarioAdjustment[] schedules and STRICTLY
// verifies EVERY candidate via runScenario() + detectConflicts().
// Any plan that does NOT mathematically reduce conflicts is discarded.
// ============================================================

import { Program, ID } from '../shared/types';
import { Initiative, Dependency, Conflict } from './entities';
import { detectConflicts } from './conflict-detector';
import { runScenario, type ScenarioAdjustment } from './scenario-engine';

export interface VerifiedResolutionPlan {
    id: string;
    strategyName: string;
    description: string;
    verificationMode: 'deterministic_closed_loop';
    conflictsBefore: number;
    conflictsAfter: number;
    errorsBefore: number;
    errorsAfter: number;
    affectedDownstreamCount: number;
    adjustments: ScenarioAdjustment[];
}

function parseIsoDay(iso: string): number {
    return Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
}

function formatIsoDay(ms: number): string {
    return new Date(ms).toISOString().slice(0, 10);
}

const DAY_MS = 86_400_000;

function durationDays(init: Initiative): number {
    const diff = Math.round((parseIsoDay(init.end_date) - parseIsoDay(init.start_date)) / DAY_MS);
    return Math.max(1, Number.isFinite(diff) ? diff : 14);
}

/** Shift downstream blocked initiatives so every `blocks` dependency is satisfied. */
function buildBlockingShiftAdjustments(
    initiatives: Initiative[],
    dependencies: Dependency[]
): ScenarioAdjustment[] {
    const map = new Map<ID, { startMs: number; dur: number; origStart: string; origEnd: string }>();
    for (const i of initiatives) {
        map.set(i.id, {
            startMs: parseIsoDay(i.start_date),
            dur: durationDays(i),
            origStart: i.start_date,
            origEnd: i.end_date,
        });
    }

    const blockingDeps = dependencies.filter(d => d.dependency_type === 'blocks');
    // Up to N relaxation passes (Bellman-Ford style, safely capped to avoid infinite loops)
    const maxPasses = Math.max(1, initiatives.length);
    for (let pass = 0; pass < maxPasses; pass++) {
        let changed = false;
        for (const dep of blockingDeps) {
            const src = map.get(dep.source_initiative_id);
            const tgt = map.get(dep.target_initiative_id);
            if (!src || !tgt) continue;
            const srcEndMs = src.startMs + src.dur * DAY_MS;
            const minTgtStart = srcEndMs + DAY_MS;
            if (tgt.startMs < minTgtStart) {
                tgt.startMs = minTgtStart;
                changed = true;
            }
        }
        if (!changed) break;
    }

    const adjustments: ScenarioAdjustment[] = [];
    for (const [id, st] of map.entries()) {
        const newStart = formatIsoDay(st.startMs);
        const newEnd = formatIsoDay(st.startMs + st.dur * DAY_MS);
        if (newStart !== st.origStart || newEnd !== st.origEnd) {
            adjustments.push({ initiative_id: id, new_start_date: newStart, new_end_date: newEnd });
        }
    }
    return adjustments;
}

/** Stagger overlapping active initiatives assigned to the same team sequentially. */
function buildTeamStaggerAdjustments(initiatives: Initiative[]): ScenarioAdjustment[] {
    const byTeam = new Map<ID, Initiative[]>();
    for (const init of initiatives) {
        if (init.status === 'completed') continue;
        const arr = byTeam.get(init.team_id) || [];
        arr.push(init);
        byTeam.set(init.team_id, arr);
    }

    const adjustments: ScenarioAdjustment[] = [];
    for (const [, teamInits] of byTeam.entries()) {
        const sorted = [...teamInits].sort((a, b) => parseIsoDay(a.start_date) - parseIsoDay(b.start_date));
        let cursorEndMs = -Infinity;
        for (const init of sorted) {
            const startMs = parseIsoDay(init.start_date);
            const dur = durationDays(init);
            if (startMs <= cursorEndMs) {
                const shiftedStart = cursorEndMs + DAY_MS;
                const shiftedEnd = shiftedStart + dur * DAY_MS;
                adjustments.push({
                    initiative_id: init.id,
                    new_start_date: formatIsoDay(shiftedStart),
                    new_end_date: formatIsoDay(shiftedEnd),
                });
                cursorEndMs = shiftedEnd;
            } else {
                cursorEndMs = startMs + dur * DAY_MS;
            }
        }
    }
    return adjustments;
}

/** Combined strategy: resolve blockers first, stagger team overlaps, then clamp within program end. */
function buildCombinedAdjustments(
    initiatives: Initiative[],
    dependencies: Dependency[],
    program?: Program
): ScenarioAdjustment[] {
    const step1 = buildBlockingShiftAdjustments(initiatives, dependencies);
    const adjMap1 = new Map(step1.map(a => [a.initiative_id, a]));
    const afterBlockers = initiatives.map(i => {
        const a = adjMap1.get(i.id);
        return a ? { ...i, start_date: a.new_start_date, end_date: a.new_end_date } : { ...i };
    });

    const step2 = buildTeamStaggerAdjustments(afterBlockers);
    const adjMap2 = new Map(step2.map(a => [a.initiative_id, a]));
    const afterStagger = afterBlockers.map(i => {
        const a = adjMap2.get(i.id);
        return a ? { ...i, start_date: a.new_start_date, end_date: a.new_end_date } : i;
    });

    // Re-run blocker relaxation once more in case team staggering shifted an upstream blocker
    const step3 = buildBlockingShiftAdjustments(afterStagger, dependencies);
    const adjMap3 = new Map(step3.map(a => [a.initiative_id, a]));
    const finalInits = afterStagger.map(i => {
        const a = adjMap3.get(i.id);
        return a ? { ...i, start_date: a.new_start_date, end_date: a.new_end_date } : i;
    });

    // Optional clamp inside program window when duration fits
    const progStartMs = program ? parseIsoDay(program.start_date) : null;
    const progEndMs = program ? parseIsoDay(program.end_date) : null;

    const origById = new Map(initiatives.map(i => [i.id, i]));
    const combined: ScenarioAdjustment[] = [];
    for (const cur of finalInits) {
        let sMs = parseIsoDay(cur.start_date);
        let eMs = parseIsoDay(cur.end_date);
        if (progStartMs !== null && sMs < progStartMs) {
            const shift = progStartMs - sMs;
            sMs += shift;
            eMs += shift;
        }
        if (progEndMs !== null && eMs > progEndMs && progStartMs !== null) {
            const durMs = eMs - sMs;
            if (progEndMs - progStartMs >= durMs) {
                eMs = progEndMs;
                sMs = Math.max(progStartMs, progEndMs - durMs);
            }
        }
        const orig = origById.get(cur.id);
        const ns = formatIsoDay(sMs);
        const ne = formatIsoDay(eMs);
        if (orig && (ns !== orig.start_date || ne !== orig.end_date)) {
            combined.push({ initiative_id: cur.id, new_start_date: ns, new_end_date: ne });
        }
    }
    return combined;
}

/**
 * Closed-loop conflict solver: ONLY returns plans proven by runScenario() to reduce conflicts.
 */
export function generateVerifiedResolutionPlans(
    initiatives: Initiative[],
    dependencies: Dependency[],
    programs: Program[],
    activeProgram?: Program | null
): VerifiedResolutionPlan[] {
    const baselineConflicts: Conflict[] = detectConflicts(initiatives, dependencies, programs);
    if (baselineConflicts.length === 0) return [];

    const baselineErrors = baselineConflicts.filter(c => c.severity === 'error').length;

    const candidates: Array<{ id: string; name: string; desc: string; adjustments: ScenarioAdjustment[] }> = [
        {
            id: 'plan-blockers',
            name: '1. Resolve Dependency Blockers',
            desc: 'Shifts blocked downstream initiatives to start cleanly after their upstream blockers finish.',
            adjustments: buildBlockingShiftAdjustments(initiatives, dependencies),
        },
        {
            id: 'plan-team-stagger',
            name: '2. Stagger Overlapping Team Workload',
            desc: 'Sequences overlapping initiatives within the same squad to eliminate capacity collisions.',
            adjustments: buildTeamStaggerAdjustments(initiatives),
        },
        {
            id: 'plan-combined',
            name: '3. Full De-Conflict & Boundary Fit',
            desc: 'Resolves blockers, staggers squad overlaps, and aligns dates within program boundaries.',
            adjustments: buildCombinedAdjustments(initiatives, dependencies, activeProgram ?? programs[0]),
        },
    ];

    const verified: VerifiedResolutionPlan[] = [];
    const seenSignatures = new Set<string>();

    for (const cand of candidates) {
        if (cand.adjustments.length === 0) continue;
        const sig = JSON.stringify(
            cand.adjustments.map(a => `${a.initiative_id}:${a.new_start_date}:${a.new_end_date}`).sort()
        );
        if (seenSignatures.has(sig)) continue;
        seenSignatures.add(sig);

        // Mandatory closed-loop simulation gate via runScenario()
        const sim = runScenario(initiatives, dependencies, programs, cand.adjustments);
        const afterTotal = sim.conflicts.length;
        const afterErrors = sim.conflicts.filter(c => c.severity === 'error').length;

        // Strict Anti-Hallucination Rule: discard unless conflicts mathematically decrease!
        if (afterTotal < baselineConflicts.length || afterErrors < baselineErrors) {
            verified.push({
                id: cand.id,
                strategyName: cand.name,
                description: cand.desc,
                verificationMode: 'deterministic_closed_loop',
                conflictsBefore: baselineConflicts.length,
                conflictsAfter: afterTotal,
                errorsBefore: baselineErrors,
                errorsAfter: afterErrors,
                affectedDownstreamCount: sim.affectedDownstream.length,
                adjustments: cand.adjustments,
            });
        }
    }

    verified.sort((a, b) => a.conflictsAfter - b.conflictsAfter || a.errorsAfter - b.errorsAfter);
    return verified;
}
