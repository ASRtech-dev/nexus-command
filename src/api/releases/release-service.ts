// ============================================================
// Module 06 — Release Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import {
    Release, ReadinessCriterion, CriterionEvaluation,
    RELEASE_STATUSES, CRITERION_CATEGORIES, EVALUATION_RESULTS,
    ReleaseStatus, CriterionCategory, EvaluationResult, calculateGoNoGo,
} from '../../domain/releases/entities';
import { enforceGoNoGo } from '../../domain/execution/execution-rules';

const releaseStore = new Store<Release>('releases');
const criterionStore = new Store<ReadinessCriterion>('readiness-criteria');
const evalStore = new Store<CriterionEvaluation>('criterion-evaluations');

function assertReleaseMutable(releaseId: ID): void {
    const parent = releaseStore.getById(releaseId);
    if (parent && parent.status === 'released') {
        throw new ValidationError(
            `Release "${parent.name}" is already released — criteria and evaluations are immutable for SOP 02/04 auditability.`
        );
    }
}

export const ReleaseService = {
    getAll: () => releaseStore.getAll(),
    getByProgram: (pId: ID) => releaseStore.filter(r => r.program_id === pId),
    getById(id: ID) { const r = releaseStore.getById(id); if (!r) throw new NotFoundError('Release', id); return r; },

    create(data: Pick<Release, 'name' | 'version' | 'program_id' | 'target_date' | 'description'> &
        Partial<Pick<Release, 'is_mandatory' | 'origin'>>, actor: string) {
        validateRequired(data.name, 'name');
        validateRequired(data.version, 'version');
        return releaseStore.create({
            id: generateId(), name: data.name.trim(), version: data.version.trim(),
            program_id: data.program_id, target_date: data.target_date,
            status: 'planning' as ReleaseStatus, description: data.description?.trim() || '',
            is_mandatory: data.is_mandatory || false,
            origin: data.origin,
            audit: createAuditInfo(actor),
        });
    },

    bindServerGate(id: ID, serverGateId: string) {
        return releaseStore.update(id, row => ({ ...row, server_gate_id: serverGateId }));
    },

    update(id: ID, data: { name: string; version: string; target_date: string; description: string; is_mandatory?: boolean }, actor: string) {
        validateRequired(data.name, 'name');
        validateRequired(data.version, 'version');
        const gate = this.getById(id);
        if ((gate.origin || gate.server_gate_id) && data.version.trim() !== gate.version) {
            throw new ValidationError('The version of a linked release gate cannot be changed.');
        }
        return releaseStore.update(id, prev => ({
            ...prev,
            name: data.name.trim(),
            version: data.version.trim(),
            target_date: data.target_date,
            description: data.description?.trim() || '',
            is_mandatory: data.is_mandatory !== undefined ? data.is_mandatory : prev.is_mandatory,
            audit: updateAuditInfo(prev.audit, actor)
        }));
    },

    updateStatus(id: ID, status: string, actor: string) {
        validateEnum(status, RELEASE_STATUSES, 'status');
        this.getById(id);
        if (status === 'released') {
            const criteria = criterionStore.filter(c => c.release_id === id);
            if (criteria.length === 0) {
                throw new ValidationError(
                    'SOP 02 Go/No-Go Gate: Add and evaluate at least one readiness criterion before releasing.'
                );
            }
            const evaluations = evalStore.filter(e => e.release_id === id);
            const goNoGo = calculateGoNoGo(criteria, evaluations);
            const gate = enforceGoNoGo(goNoGo.result);
            if (!gate.deploymentAllowed) {
                throw new ValidationError(gate.reason);
            }
        }
        return releaseStore.update(id, prev => ({
            ...prev, status: status as ReleaseStatus, audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete: (id: ID) => {
        // Cascade delete criteria and evaluations (internal bypass of immutability when deleting whole release)
        const criteria = criterionStore.filter(c => c.release_id === id);
        for (const c of criteria) {
            const evals = evalStore.filter(e => e.criterion_id === c.id);
            for (const e of evals) evalStore.delete(e.id);
            criterionStore.delete(c.id);
        }
        releaseStore.delete(id);
    },
};

export const CriterionService = {
    getAll: () => criterionStore.getAll(),
    getByRelease: (rId: ID) => criterionStore.filter(c => c.release_id === rId),
    getById(id: ID) { const c = criterionStore.getById(id); if (!c) throw new NotFoundError('ReadinessCriterion', id); return c; },

    create(data: { release_id: ID; name: string; category: string; description: string; required: boolean }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.category, CRITERION_CATEGORIES, 'category');
        assertReleaseMutable(data.release_id);
        return criterionStore.create({
            id: generateId(), release_id: data.release_id, name: data.name.trim(),
            category: data.category as CriterionCategory, description: data.description?.trim() || '',
            required: data.required, audit: createAuditInfo(actor),
        });
    },

    update(id: ID, data: { name: string; category: string; description: string; required: boolean }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.category, CRITERION_CATEGORIES, 'category');
        const existing = this.getById(id);
        assertReleaseMutable(existing.release_id);
        return criterionStore.update(id, prev => ({
            ...prev,
            name: data.name.trim(),
            category: data.category as CriterionCategory,
            description: data.description?.trim() || '',
            required: data.required,
            audit: updateAuditInfo(prev.audit, actor)
        }));
    },

    delete(id: ID) {
        const existing = criterionStore.getById(id);
        if (existing) {
            assertReleaseMutable(existing.release_id);
        }
        // Cascade delete evaluation
        const evals = evalStore.filter(e => e.criterion_id === id);
        for (const e of evals) evalStore.delete(e.id);
        criterionStore.delete(id);
    },
};

export const EvaluationService = {
    getByRelease: (rId: ID) => evalStore.filter(e => e.release_id === rId),

    evaluate(data: { criterion_id: ID; release_id: ID; result: string; evidence: string }, actor: string) {
        validateEnum(data.result, EVALUATION_RESULTS, 'result');
        assertReleaseMutable(data.release_id);
        // Remove old eval for this criterion if exists
        const existing = evalStore.filter(e => e.criterion_id === data.criterion_id);
        for (const e of existing) evalStore.delete(e.id);
        return evalStore.create({
            id: generateId(), criterion_id: data.criterion_id, release_id: data.release_id,
            result: data.result as EvaluationResult, evidence: data.evidence?.trim() || '',
            evaluated_by: actor, evaluated_at: new Date().toISOString(),
        });
    },
};
