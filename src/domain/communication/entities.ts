// ============================================================
// Module 07 — Technical Communication: Domain
// Ref: module-07-technical-communication.md
// ============================================================

import { ID, AuditInfo } from '../shared/types';

export const AUDIENCE_TYPES = ['engineering', 'management', 'executive', 'external'] as const;
export type AudienceType = typeof AUDIENCE_TYPES[number];

export const TEMPLATE_TYPES = ['status_update', 'incident_report', 'milestone_announcement', 'change_notification', 'custom'] as const;
export type TemplateType = typeof TEMPLATE_TYPES[number];

export const DELIVERY_STATUSES = ['draft', 'sent', 'delivered', 'failed'] as const;
export type DeliveryStatus = typeof DELIVERY_STATUSES[number];

export interface StakeholderGroup {
    id: ID;
    name: string;
    audience_type: AudienceType;
    members: string[];
    program_id: ID;
    audit: AuditInfo;
}

export interface CommunicationTemplate {
    id: ID;
    name: string;
    type: TemplateType;
    audience_type: AudienceType;
    subject_template: string;
    body_template: string;
    program_id: ID;
    audit: AuditInfo;
}

export interface CommunicationEvent {
    id: ID;
    template_id: ID | null;
    stakeholder_group_id: ID;
    subject: string;
    body: string;
    status: DeliveryStatus;
    sent_at: string | null;
    sent_by: string;
    program_id: ID;
    audit: AuditInfo;
}

/** Generate communication content from template
 * Simple variable substitution — no AI summarization per spec.
 * Uses a replacement callback so literal `$` sequences (e.g. `$100`, `$&`) are preserved intact. */
export function renderTemplate(
    template: string,
    variables: Record<string, string>
): string {
    if (!template) return '';
    let result = template;
    for (const [key, value] of Object.entries(variables)) {
        const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const replacement = value ?? '';
        result = result.replace(new RegExp(`\\{\\{${escapedKey}\\}\\}`, 'g'), () => replacement);
    }
    return result;
}
