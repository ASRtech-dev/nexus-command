// ============================================================
// Module 01 — Multi-Team Roadmaps & Planning: Domain Entities
// Ref: module-01-roadmaps-planning.md, section 3
// ============================================================

import { ID, AuditInfo } from '../shared/types';

/**
 * Initiative Status
 * Ref: module-01, section 3.3
 */
export const INITIATIVE_STATUSES = ['planned', 'in_progress', 'blocked', 'completed'] as const;
export type InitiativeStatus = typeof INITIATIVE_STATUSES[number];

/**
 * Initiative Criticality
 * Ref: module-01, section 3.3
 */
export const CRITICALITY_LEVELS = ['low', 'medium', 'high'] as const;
export type Criticality = typeof CRITICALITY_LEVELS[number];

/**
 * Dependency Type
 * Ref: module-01, section 3.4
 */
export const DEPENDENCY_TYPES = ['blocks', 'informs'] as const;
export type DependencyType = typeof DEPENDENCY_TYPES[number];

/**
 * Initiative (Roadmap Item)
 * Ref: module-01, section 3.3
 */
export interface Initiative {
    id: ID;
    title: string;
    description: string;
    team_id: ID;
    program_id: ID;
    start_date: string;  // ISO date
    end_date: string;    // ISO date
    status: InitiativeStatus;
    criticality: Criticality;
    validation_url?: string;
    source_mitigation_id?: ID;
    audit: AuditInfo;
}

/**
 * Dependency between Initiatives
 * Ref: module-01, section 3.4
 */
export interface Dependency {
    id: ID;
    source_initiative_id: ID;
    target_initiative_id: ID;
    dependency_type: DependencyType;
    notes: string;
    audit: AuditInfo;
}

/**
 * Conflict types detected by the system
 * Ref: module-01, section 4.4
 */
export type ConflictType = 'blocking_violation' | 'team_overlap' | 'boundary_violation';

export interface Conflict {
    type: ConflictType;
    severity: 'warning' | 'error';
    initiative_id: ID;
    related_initiative_id?: ID;
    message: string;
}
