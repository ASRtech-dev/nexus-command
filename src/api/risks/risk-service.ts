// ============================================================
// Module 03 — Risk Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import {
    TechnicalRisk, MitigationAction, RiskAssessment,
    RISK_STATUSES, MITIGATION_STATUSES, RiskStatus, MitigationStatus,
    Probability, Impact, Detectability, calculateRiskScore,
} from '../../domain/risks/entities';

const riskStore = new Store<TechnicalRisk>('risks');
const mitigationStore = new Store<MitigationAction>('mitigations');
const assessmentStore = new Store<RiskAssessment>('risk-assessments');

function validateRiskScale(value: number, fieldName: string): 1 | 2 | 3 | 4 | 5 {
    if (!Number.isInteger(value) || value < 1 || value > 5) {
        throw new ValidationError(`${fieldName} must be an integer between 1 and 5.`);
    }
    return value as 1 | 2 | 3 | 4 | 5;
}

export const RiskService = {
    getAll: () => riskStore.getAll(),
    getByProgram: (pId: ID) => riskStore.filter(r => r.program_id === pId),
    getById(id: ID) { const r = riskStore.getById(id); if (!r) throw new NotFoundError('Risk', id); return r; },

    create(data: { title: string; description: string; program_id: ID; probability: number; impact: number; detectability: number; category: string; owner: string }, actor: string) {
        validateRequired(data.title, 'title');
        validateRequired(data.program_id, 'program_id');
        const p = validateRiskScale(data.probability, 'probability') as Probability;
        const i = validateRiskScale(data.impact, 'impact') as Impact;
        const d = validateRiskScale(data.detectability, 'detectability') as Detectability;
        const score = calculateRiskScore(p, i, d);
        return riskStore.create({
            id: generateId(), title: data.title.trim(), description: data.description?.trim() || '',
            program_id: data.program_id, probability: p,
            impact: i, detectability: d,
            risk_score: score, status: 'identified' as RiskStatus, category: data.category?.trim() || '',
            owner: data.owner?.trim() || '', audit: createAuditInfo(actor),
        });
    },

    update(id: ID, data: Partial<{ title: string; description: string; probability: number; impact: number; detectability: number; status: string; category: string; owner: string }>, actor: string) {
        const existing = this.getById(id);
        if (data.status) validateEnum(data.status, RISK_STATUSES, 'status');
        const p = data.probability !== undefined ? (validateRiskScale(data.probability, 'probability') as Probability) : existing.probability;
        const i = data.impact !== undefined ? (validateRiskScale(data.impact, 'impact') as Impact) : existing.impact;
        const d = data.detectability !== undefined ? (validateRiskScale(data.detectability, 'detectability') as Detectability) : existing.detectability;
        return riskStore.update(id, prev => ({
            ...prev, title: data.title?.trim() || prev.title, description: data.description?.trim() ?? prev.description,
            probability: p, impact: i, detectability: d, risk_score: calculateRiskScore(p, i, d),
            status: (data.status as RiskStatus) || prev.status, category: data.category?.trim() ?? prev.category,
            owner: data.owner?.trim() ?? prev.owner, audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete: (id: ID) => riskStore.delete(id),
};

export const MitigationService = {
    getAll: () => mitigationStore.getAll(),
    getByRisk: (riskId: ID) => mitigationStore.filter(m => m.risk_id === riskId),

    create(data: { risk_id: ID; title: string; description: string; due_date: string; assignee: string }, actor: string) {
        validateRequired(data.title, 'title');
        validateRequired(data.risk_id, 'risk_id');
        return mitigationStore.create({
            id: generateId(), risk_id: data.risk_id, title: data.title.trim(),
            description: data.description?.trim() || '', status: 'planned' as MitigationStatus,
            due_date: data.due_date || '', assignee: data.assignee?.trim() || '',
            audit: createAuditInfo(actor),
        });
    },

    updateStatus(id: ID, status: string, actor: string) {
        validateEnum(status, MITIGATION_STATUSES, 'status');
        const mitigation = mitigationStore.update(id, prev => ({
            ...prev, status: status as MitigationStatus, audit: updateAuditInfo(prev.audit, actor),
        }));

        // Auto-resolve risk if all its mitigations are completed
        const allMits = this.getByRisk(mitigation.risk_id);
        if (allMits.length > 0 && allMits.every(m => m.status === 'completed')) {
            RiskService.update(mitigation.risk_id, { status: 'resolved' }, actor);
        } else if (status !== 'completed' && allMits.some(m => m.status !== 'completed')) {
            // If we un-complete a tactic, make sure the risk goes back to mitigating if it was resolved
            const risk = RiskService.getById(mitigation.risk_id);
            if (risk.status === 'resolved') {
                RiskService.update(mitigation.risk_id, { status: 'mitigating' }, actor);
            }
        }

        return mitigation;
    },

    delete: (id: ID) => mitigationStore.delete(id),
};
