// ============================================================
// NEX-01: OPI-T Quadrant Data Model
// SOP Ref: 00_Nexus_Command_Master_Governance.md, §1
// "OPI-T is calculated out of 100 total points, divided into
//  4 exact quadrants of 25 points each."
// ============================================================

/**
 * The four OPI-T quadrant names — deterministic, no deviation.
 * Ref: SOP 00, §1
 */
export const OPI_T_QUADRANT_NAMES = [
    'Flow & Velocity',
    'Risk & Architecture Health',
    'Dependency & Blocker Resolution',
    'Data Confidence Score (DCS)',
] as const;

export type OpiTQuadrantName = typeof OPI_T_QUADRANT_NAMES[number];

/** Maximum score per quadrant — hard-coded per SOP */
export const QUADRANT_MAX = 25;

/** Maximum total OPI-T score */
export const OPI_T_MAX = 100;

/**
 * Single quadrant result.
 * Score is always clamped to [0, QUADRANT_MAX].
 */
export interface QuadrantResult {
    name: OpiTQuadrantName;
    score: number;       // 0–25
    explanation: string; // Human-readable, rule-based justification
}

/**
 * Complete OPI-T calculation result.
 * Contains all 4 quadrants, the aggregate score, and the
 * deterministic status derived from the Status Matrix.
 */
export interface OpiTResult {
    quadrants: {
        flowVelocity: QuadrantResult;
        riskArchHealth: QuadrantResult;
        dependencyBlocker: QuadrantResult;
        dataConfidence: QuadrantResult;
    };
    totalScore: number;          // 0–100
    status: ProgramStatus;
    statusLabel: string;
    statusColor: string;
    calculatedAt: string;        // ISO 8601
    circuitBreakers: CircuitBreakerState[];
}

// ============================================================
// NEX-06: Deterministic Status Matrix
// SOP Ref: 00_Nexus_Command_Master_Governance.md, §2
// "Assignment is purely mathematical and allows no manual
//  overrides."
// ============================================================

/**
 * The 4-color status palette — strict, no manual override.
 * Ref: SOP 00, §2
 */
export type ProgramStatus = 'success' | 'pending_launch' | 'needs_attention' | 'critical';

export const STATUS_CONFIG: Record<ProgramStatus, { label: string; color: string }> = {
    success: { label: 'Success', color: '#10b981' },
    pending_launch: { label: 'Pending Launch', color: '#f59e0b' },
    needs_attention: { label: 'Needs Attention', color: '#f97316' },
    critical: { label: 'Critical', color: '#ef4444' },
};

// ============================================================
// Circuit Breaker Types
// SOP Ref: 01_Circuit_Breakers_System.md, §1–§2
// ============================================================

export const CIRCUIT_BREAKER_TYPES = [
    // Operational (SOP 01 §1)
    'deadlock',
    'risk_overload',
    'legal_block',
    // Hygiene (SOP 01 §2)
    'blind_flight',
    'compliance_breach',
    'low_adoption',
    'resource_burnout',
] as const;

export type CircuitBreakerType = typeof CIRCUIT_BREAKER_TYPES[number];

export interface CircuitBreakerState {
    type: CircuitBreakerType;
    active: boolean;
    reason: string;
}

// ============================================================
// Execution Module Types
// SOP Ref: 02_Execution_and_Delivery_Modules.md, §1
// "Zero Ambiguity Rule: Subjective intermediate states are
//  prohibited."
// ============================================================

/**
 * SOP-compliant initiative states.
 * Only these 4 are permitted — no subjective intermediates.
 * Ref: SOP 02, §1
 */
export const SOP_INITIATIVE_STATES = [
    'not_started',
    'in_flow',
    'blocked',
    'delivered',
] as const;

export type SopInitiativeState = typeof SOP_INITIATIVE_STATES[number];
