// ============================================================
// NEX-12: Event Sourcing Audit Trail
// SOP Ref: 04_Database_Immutability_Executive_Reports.md, §3
//
// "Any state change does not overwrite the previous state.
//  Instead, it is logged as an event in an audit table."
// "The sum of these events must allow the exact OPI-T score
//  to be reconstructed at any given second in the past."
// ============================================================

import { ID, generateId } from '../shared/types';
import { AppendOnlyStore } from '../../api/shared/append-only-store';

/**
 * Trigger source: who caused the event.
 * Ref: SOP 04, §3: "Trigger_Source (Manual action vs. System automation)"
 */
export type TriggerSource = 'manual' | 'system';

/**
 * Entity types tracked by the audit trail.
 * Ref: SOP 04, §3: "Initiatives, Risk Intelligence, or Release Gates"
 */
export type AuditEntityType = 'initiative' | 'risk' | 'release_gate' | 'adr' | 'metric' | 'report';

/**
 * Single audit event — immutable, append-only.
 *
 * Mandatory Fields per Event (SOP 04, §3):
 *   - Timestamp (Exact time)
 *   - User_ID (Who executed the action)
 *   - Previous_State
 *   - New_State
 *   - Trigger_Source (Manual action vs. System automation)
 */
export interface AuditEvent {
    id: ID;
    timestamp: string;         // ISO 8601 — exact server time
    user_id: string;           // Who executed the action
    entity_type: AuditEntityType;
    entity_id: ID;
    previous_state: string;
    new_state: string;
    trigger_source: TriggerSource;
    metadata?: Record<string, unknown>; // Optional extra context
}

// ============================================================
// Audit Event Store — Append-Only (immutable)
// ============================================================

const auditStore = new AppendOnlyStore<AuditEvent>('audit_logs_events');

/**
 * Log a state transition event.
 * This creates an immutable record in the audit trail.
 *
 * Ref: SOP 04, §3
 */
export function logAuditEvent(params: {
    userId: string;
    entityType: AuditEntityType;
    entityId: ID;
    previousState: string;
    newState: string;
    triggerSource: TriggerSource;
    metadata?: Record<string, unknown>;
}): AuditEvent {
    const event: AuditEvent = {
        id: generateId(),
        timestamp: new Date().toISOString(),
        user_id: params.userId,
        entity_type: params.entityType,
        entity_id: params.entityId,
        previous_state: params.previousState,
        new_state: params.newState,
        trigger_source: params.triggerSource,
        metadata: params.metadata,
    };

    return auditStore.create(event);
}

/**
 * Get all audit events — read-only.
 */
export function getAllAuditEvents(): AuditEvent[] {
    return auditStore.getAll();
}

/**
 * Get audit events for a specific entity.
 */
export function getAuditEventsForEntity(entityType: AuditEntityType, entityId: ID): AuditEvent[] {
    return auditStore.filter(e => e.entity_type === entityType && e.entity_id === entityId);
}

/**
 * Get audit events up to a specific point in time.
 * This is the basis for OPI-T reconstruction.
 *
 * Ref: SOP 04, §3: "The sum of these events must allow the exact
 * OPI-T score to be reconstructed at any given second in the past."
 */
export function getAuditEventsUpTo(timestamp: string): AuditEvent[] {
    const targetTime = new Date(timestamp).getTime();
    return auditStore
        .filter(e => new Date(e.timestamp).getTime() <= targetTime)
        .sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
}

/**
 * Reconstruct entity states at a given point in time.
 * Replays events chronologically to derive the exact state.
 *
 * Returns a map of entityId → last known state at that timestamp.
 */
export function reconstructStatesAt(
    entityType: AuditEntityType,
    timestamp: string
): Map<string, string> {
    const events = getAuditEventsUpTo(timestamp).filter(e => e.entity_type === entityType);
    const states = new Map<string, string>();

    for (const event of events) {
        states.set(event.entity_id, event.new_state);
    }

    return states;
}
