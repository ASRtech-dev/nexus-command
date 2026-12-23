// ============================================================
// Module 06 — Release Readiness: Domain
// Ref: module-06-release-readiness.md
// ============================================================

import { ID, AuditInfo } from '../shared/types';

export const RELEASE_STATUSES = ['planning', 'in_progress', 'ready', 'released', 'cancelled'] as const;
export type ReleaseStatus = typeof RELEASE_STATUSES[number];

export const CRITERION_CATEGORIES = ['testing', 'security', 'performance', 'documentation', 'approval', 'infrastructure'] as const;
export type CriterionCategory = typeof CRITERION_CATEGORIES[number];

export const EVALUATION_RESULTS = ['pass', 'fail', 'partial', 'not_evaluated'] as const;
export type EvaluationResult = typeof EVALUATION_RESULTS[number];

export interface Release {
    server_gate_id?: string;
    origin?: import('../process/process-origin').ProcessOrigin;
    id: ID;
    name: string;
    version: string;
    program_id: ID;
    target_date: string;
    status: ReleaseStatus;
    description: string;
    is_mandatory: boolean;
    audit: AuditInfo;
}

export interface ReadinessCriterion {
    id: ID;
    release_id: ID;
    name: string;
    category: CriterionCategory;
    description: string;
    required: boolean;
    audit: AuditInfo;
}

export interface CriterionEvaluation {
    id: ID;
    criterion_id: ID;
    release_id: ID;
    result: EvaluationResult;
    evidence: string;
    evaluated_by: string;
    evaluated_at: string;
}

// Domain Logic

/** Deterministic Go/No-Go logic
 * Ref: module-06, section 4.3 */
export type GoNoGoResult = 'GO' | 'NO_GO' | 'CONDITIONAL';

export function calculateGoNoGo(
    criteria: ReadinessCriterion[],
    evaluations: CriterionEvaluation[]
): { result: GoNoGoResult; explanation: string; passRate: number } {
    const evalMap = new Map<ID, CriterionEvaluation>();
    for (const ev of evaluations) {
        evalMap.set(ev.criterion_id, ev);
    }

    let totalRequired = 0;
    let passedRequired = 0;
    let totalOptional = 0;
    let passedOptional = 0;
    const failures: string[] = [];

    for (const criterion of criteria) {
        const ev = evalMap.get(criterion.id);
        if (criterion.required) {
            totalRequired++;
            if (ev?.result === 'pass') {
                passedRequired++;
            } else {
                failures.push(`[REQUIRED] ${criterion.name}: ${ev?.result || 'not_evaluated'}`);
            }
        } else {
            totalOptional++;
            if (ev?.result === 'pass') passedOptional++;
        }
    }

    const total = totalRequired + totalOptional;
    const passed = passedRequired + passedOptional;
    const passRate = total > 0 ? Math.round((passed / total) * 100) : 0;

    if (total === 0) {
        return {
            result: 'NO_GO',
            explanation: 'No readiness criteria defined for this release.',
            passRate: 0,
        };
    }

    let result: GoNoGoResult;
    let explanation: string;

    if (totalRequired === 0) {
        if (passed === total) {
            result = 'CONDITIONAL';
            explanation = `All ${totalOptional} optional criteria passed (${passRate}%), but no mandatory (required) gate criteria are defined.`;
        } else {
            result = 'NO_GO';
            explanation = `No mandatory criteria defined and ${totalOptional - passedOptional} optional criteria not met (${passRate}%).`;
        }
    } else if (passedRequired === totalRequired) {
        if (passed === total) {
            result = 'GO';
            explanation = `All ${total} criteria passed (${passRate}%). Release is ready.`;
        } else {
            result = 'CONDITIONAL';
            explanation = `All ${totalRequired} required criteria passed. ${total - passed} optional criteria pending. (${passRate}%)`;
        }
    } else {
        result = 'NO_GO';
        explanation = `${totalRequired - passedRequired} required criteria not met:\n${failures.join('\n')}`;
    }

    return { result, explanation, passRate };
}
