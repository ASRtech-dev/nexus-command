// ============================================================
// Module 03 — Technical Risk Management: Domain + Logic
// Ref: module-03-technical-risk-management.md
// ============================================================

import { ID, AuditInfo, generateId } from '../shared/types';

// === Entities ===

export const PROBABILITIES = [1, 2, 3, 4, 5] as const;
export type Probability = typeof PROBABILITIES[number];

export const IMPACTS = [1, 2, 3, 4, 5] as const;
export type Impact = typeof IMPACTS[number];

export const DETECTABILITIES = [1, 2, 3, 4, 5] as const;
export type Detectability = typeof DETECTABILITIES[number];

export const RISK_STATUSES = ['identified', 'mitigating', 'accepted', 'resolved'] as const;
export type RiskStatus = typeof RISK_STATUSES[number];

export const MITIGATION_STATUSES = ['planned', 'in_progress', 'completed', 'abandoned'] as const;
export type MitigationStatus = typeof MITIGATION_STATUSES[number];

export interface TechnicalRisk {
    id: ID;
    title: string;
    description: string;
    program_id: ID;
    probability: Probability;
    impact: Impact;
    detectability: Detectability;
    risk_score: number; // P × I × D
    status: RiskStatus;
    category: string;
    owner: string;
    audit: AuditInfo;
}

export interface RiskAssessment {
    id: ID;
    risk_id: ID;
    probability: Probability;
    impact: Impact;
    detectability: Detectability;
    risk_score: number;
    notes: string;
    assessed_by: string;
    assessed_at: string;
}

export interface MitigationAction {
    id: ID;
    risk_id: ID;
    title: string;
    description: string;
    status: MitigationStatus;
    due_date: string;
    assignee: string;
    audit: AuditInfo;
}

// === Domain Logic ===

/** Calculate risk score: P × I × D (deterministic, no ML)
 * Ref: module-03, section 4.1 */
export function calculateRiskScore(p: Probability, i: Impact, d: Detectability): number {
    return p * i * d;
}

/** Prioritize risks by score descending
 * Ref: module-03, section 4.2 */
export function prioritizeRisks(risks: TechnicalRisk[]): TechnicalRisk[] {
    return [...risks].sort((a, b) => b.risk_score - a.risk_score);
}

/** Risk severity classification
 * Ref: module-03, section 4.3 */
export type RiskSeverity = 'low' | 'medium' | 'high' | 'critical';

export function classifyRisk(score: number): RiskSeverity {
    if (score >= 80) return 'critical';
    if (score >= 40) return 'high';
    if (score >= 15) return 'medium';
    return 'low';
}

/** Get risk heatmap data: categorized by probability × impact */
export function getRiskHeatmap(risks: TechnicalRisk[]): Map<string, TechnicalRisk[]> {
    const map = new Map<string, TechnicalRisk[]>();
    for (const risk of risks) {
        const key = `${risk.probability}-${risk.impact}`;
        const group = map.get(key) || [];
        group.push(risk);
        map.set(key, group);
    }
    return map;
}
