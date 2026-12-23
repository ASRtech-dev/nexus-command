// ============================================================
// Module 05 — Architecture Decision Records: Domain
// Ref: module-05-architecture-decisions.md
// ============================================================

import { ID, AuditInfo } from '../shared/types';

export const ADR_STATUSES = ['draft', 'proposed', 'accepted', 'rejected', 'deprecated', 'superseded'] as const;
export type ADRStatus = typeof ADR_STATUSES[number];


export interface ADR {
    id: ID;
    title: string;
    status: ADRStatus;
    context: string;
    decision: string;
    consequences: string;
    program_id: ID;
    tags: string[];
    version: number;
    review?: {
        owner: string;
        alternative: string;
        evidence: string;
        replaces?: ID;
    };
    audit: AuditInfo;
}

export interface ADRComment {
    id: ID;
    adr_id: ID;
    author: string;
    content: string;
    timestamp: string;
}
