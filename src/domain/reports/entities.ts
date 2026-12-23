// ============================================================
// Module 08 — Executive Reporting: Domain
// Ref: module-08-executive-reporting.md
// ============================================================

import { ID, AuditInfo } from '../shared/types';

export const REPORT_TYPES = ['program_status', 'risk_summary', 'release_readiness', 'health_overview', 'custom'] as const;
export type ReportType = typeof REPORT_TYPES[number];

export const REPORT_FORMATS = ['markdown', 'html'] as const;
export type ReportFormat = typeof REPORT_FORMATS[number];

export interface ReportTemplate {
    id: ID;
    name: string;
    type: ReportType;
    sections: ReportSection[];
    program_id: ID;
    audit: AuditInfo;
}

export interface ReportSection {
    title: string;
    content_template: string;
    order: number;
}

export interface GeneratedReport {
    id: ID;
    template_id: ID;
    title: string;
    content: string;
    format: ReportFormat;
    program_id: ID;
    generated_at: string;
    generated_by: string;
}
