// ============================================================
// Module 01 — Conflict Detection (Rule-Based)
// Ref: module-01-roadmaps-planning.md, section 4.4
// "Conflicts must be deterministic and rule-based"
// ============================================================

import { Initiative, Dependency, Conflict } from './entities';
import { Program, ID } from '../shared/types';

/**
 * Detect all conflicts for a set of initiatives.
 * Three deterministic rules:
 *
 * 1. Blocking violation: Initiative starts before all blocking dependencies end
 * 2. Team overlap: Overlapping initiatives within same team (warning only)
 * 3. Boundary violation: Initiative extends beyond program boundaries
 *
 * Ref: module-01, section 4.4
 */
export function detectConflicts(
    initiatives: Initiative[],
    dependencies: Dependency[],
    programs: Program[]
): Conflict[] {
    const conflicts: Conflict[] = [];

    // Index initiatives by ID for fast lookup
    const initiativeMap = new Map<ID, Initiative>();
    for (const init of initiatives) {
        initiativeMap.set(init.id, init);
    }

    // Index programs by ID
    const programMap = new Map<ID, Program>();
    for (const prog of programs) {
        programMap.set(prog.id, prog);
    }

    // Rule 1: Blocking violation (ignore already-completed predecessors/targets)
    // "Initiatives that start before all blocking dependencies end"
    const blockingDeps = dependencies.filter(d => d.dependency_type === 'blocks');
    for (const dep of blockingDeps) {
        const source = initiativeMap.get(dep.source_initiative_id);
        const target = initiativeMap.get(dep.target_initiative_id);
        if (source && target && source.status !== 'completed' && target.status !== 'completed') {
            const sourceEnd = new Date(source.end_date);
            const targetStart = new Date(target.start_date);
            if (targetStart < sourceEnd) {
                conflicts.push({
                    type: 'blocking_violation',
                    severity: 'error',
                    initiative_id: target.id,
                    related_initiative_id: source.id,
                    message: `"${target.title}" starts on ${target.start_date} but is blocked by "${source.title}" which ends on ${source.end_date}. The blocked initiative must not start before the blocking initiative ends.`,
                });
            }
        }
    }

    // Rule 2: Team overlap (informational warning — excludes completed initiatives)
    // "Overlapping initiatives within the same team"
    const teamInitiatives = new Map<ID, Initiative[]>();
    for (const init of initiatives) {
        if (init.status === 'completed') continue;
        const teamInits = teamInitiatives.get(init.team_id) || [];
        teamInits.push(init);
        teamInitiatives.set(init.team_id, teamInits);
    }

    for (const [, teamInits] of teamInitiatives) {
        for (let i = 0; i < teamInits.length; i++) {
            for (let j = i + 1; j < teamInits.length; j++) {
                const a = teamInits[i];
                const b = teamInits[j];
                const aStart = new Date(a.start_date);
                const aEnd = new Date(a.end_date);
                const bStart = new Date(b.start_date);
                const bEnd = new Date(b.end_date);

                if (aStart < bEnd && bStart < aEnd) {
                    conflicts.push({
                        type: 'team_overlap',
                        severity: 'warning',
                        initiative_id: a.id,
                        related_initiative_id: b.id,
                        message: `"${a.title}" and "${b.title}" overlap within the same team (${a.start_date} – ${a.end_date} vs ${b.start_date} – ${b.end_date}).`,
                    });
                }
            }
        }
    }

    // Rule 3: Boundary violation
    // "Initiatives extending beyond program boundaries"
    for (const init of initiatives) {
        const program = programMap.get(init.program_id);
        if (program) {
            const initStart = new Date(init.start_date);
            const initEnd = new Date(init.end_date);
            const progStart = new Date(program.start_date);
            const progEnd = new Date(program.end_date);

            if (initStart < progStart || initEnd > progEnd) {
                conflicts.push({
                    type: 'boundary_violation',
                    severity: 'error',
                    initiative_id: init.id,
                    message: `"${init.title}" (${init.start_date} – ${init.end_date}) extends beyond program "${program.name}" boundaries (${program.start_date} – ${program.end_date}).`,
                });
            }
        }
    }

    return conflicts;
}
