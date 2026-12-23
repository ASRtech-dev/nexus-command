// ============================================================
// NEX-09: Compensation Record System
// NEX-10: SHA-256 Snapshot Integration for Executive Reports
// NEX-13: Cold Storage Retention Logic
//
// SOP Ref: 04_Database_Immutability_Executive_Reports.md, §1–§4
// ============================================================

import { ID, generateId, AuditInfo, createAuditInfo } from '../../domain/shared/types';
import { AppendOnlyStore } from '../shared/append-only-store';
import {
    OpiTSnapshot,
    serializeSnapshot,
    computeSHA256,
    verifyReportIntegrity,
    IntegrityCheckResult,
} from '../../domain/reports/snapshot-engine';
import { OpiTResult } from '../../domain/opiT/entities';

// ============================================================
// Immutable Report Entity
// Extended from the original GeneratedReport to include:
// - snapshot_data (serialized JSON)
// - snapshot_hash (SHA-256 hex digest, 64 chars)
// - original_report_id (for compensation records)
// - adjustment_reason (mandatory for compensation records)
// ============================================================

export interface ImmutableReport {
    id: ID;
    template_id: ID | null;
    title: string;
    content: string;
    format: 'markdown' | 'html';
    program_id: ID | null;
    generated_at: string;
    generated_by: string;

    // NEX-10: Cryptographic Snapshot
    snapshot_data: string | null;       // Canonical JSON
    snapshot_hash: string | null;       // SHA-256 hex (64 chars)

    // NEX-09: Compensation Records
    original_report_id: ID | null;     // FK to the report being corrected
    adjustment_reason: string | null;  // Mandatory when original_report_id is set

    // NEX-13: Cold Storage
    is_cold_storage: boolean;          // true after 90 days
    cold_storage_date: string | null;  // ISO 8601

    // Tampering flag (NEX-11)
    tampering_detected: boolean;
}

// ============================================================
// Store — Append-Only (SOP 04, §1)
// ============================================================

const immutableReportStore = new AppendOnlyStore<ImmutableReport>('immutable_exec_reports');
const opiTHistoryStore = new AppendOnlyStore<{
    id: ID;
    program_id: ID;
    opi_t_score: number;
    snapshot_data: string;
    snapshot_hash: string;
    recorded_at: string;
}>('opi_t_history');

// ============================================================
// Service API
// ============================================================

export const ImmutableReportService = {
    /**
     * Get all immutable reports.
     */
    getAll(): ImmutableReport[] {
        return immutableReportStore.getAll();
    },

    /**
     * Get report by ID.
     */
    getById(id: ID): ImmutableReport | undefined {
        return immutableReportStore.getById(id);
    },

    /**
     * Create a new immutable report with SHA-256 snapshot.
     * Ref: SOP 04, §1 (Append-Only) + §2 (Cryptographic Snapshot)
     */
    async createWithSnapshot(params: {
        title: string;
        content: string;
        format: 'markdown' | 'html';
        programId: ID | null;
        templateId: ID | null;
        generatedBy: string;
        opiTResult: OpiTResult;
    }): Promise<ImmutableReport> {
        // Build the snapshot
        const snapshot: OpiTSnapshot = {
            flow_velocity: params.opiTResult.quadrants.flowVelocity.score,
            risk_arch_health: params.opiTResult.quadrants.riskArchHealth.score,
            dependency_blocker: params.opiTResult.quadrants.dependencyBlocker.score,
            data_confidence: params.opiTResult.quadrants.dataConfidence.score,
            total_opi_t: params.opiTResult.totalScore,
            status: params.opiTResult.status,
            circuit_breakers_active: params.opiTResult.circuitBreakers
                .filter(cb => cb.active)
                .map(cb => cb.type),
            generated_at: new Date().toISOString(),
        };

        const snapshotData = serializeSnapshot(snapshot);
        const snapshotHash = await computeSHA256(snapshotData);

        const report: ImmutableReport = {
            id: generateId(),
            template_id: params.templateId,
            title: params.title,
            content: params.content,
            format: params.format,
            program_id: params.programId,
            generated_at: new Date().toISOString(),
            generated_by: params.generatedBy,
            snapshot_data: snapshotData,
            snapshot_hash: snapshotHash,
            original_report_id: null,
            adjustment_reason: null,
            is_cold_storage: false,
            cold_storage_date: null,
            tampering_detected: false,
        };

        return immutableReportStore.create(report);
    },

    /**
     * NEX-09: Create a compensation record.
     * Ref: SOP 04, §1: "The system must insert a new compensation
     * record linked to the original report ID, explaining the
     * adjustment reason, but leaving the initial report intact."
     *
     * @throws Error if adjustment_reason is empty
     */
    async createCompensationRecord(params: {
        originalReportId: ID;
        title: string;
        content: string;
        format: 'markdown' | 'html';
        adjustmentReason: string;
        generatedBy: string;
        opiTResult: OpiTResult;
    }): Promise<ImmutableReport> {
        // Validate: adjustment_reason is mandatory
        if (!params.adjustmentReason || params.adjustmentReason.trim().length === 0) {
            throw new Error(
                '[VALIDATION ERROR] Compensation records require a non-empty adjustment_reason. Ref: SOP 04, §1.'
            );
        }

        const original = immutableReportStore.getById(params.originalReportId);
        if (!original) {
            throw new Error(`Original report ${params.originalReportId} not found.`);
        }

        // Build new snapshot
        const snapshot: OpiTSnapshot = {
            flow_velocity: params.opiTResult.quadrants.flowVelocity.score,
            risk_arch_health: params.opiTResult.quadrants.riskArchHealth.score,
            dependency_blocker: params.opiTResult.quadrants.dependencyBlocker.score,
            data_confidence: params.opiTResult.quadrants.dataConfidence.score,
            total_opi_t: params.opiTResult.totalScore,
            status: params.opiTResult.status,
            circuit_breakers_active: params.opiTResult.circuitBreakers
                .filter(cb => cb.active)
                .map(cb => cb.type),
            generated_at: new Date().toISOString(),
        };

        const snapshotData = serializeSnapshot(snapshot);
        const snapshotHash = await computeSHA256(snapshotData);

        const compensation: ImmutableReport = {
            id: generateId(),
            template_id: original.template_id,
            title: `[COMPENSATION] ${params.title}`,
            content: params.content,
            format: params.format,
            program_id: original.program_id,
            generated_at: new Date().toISOString(),
            generated_by: params.generatedBy,
            snapshot_data: snapshotData,
            snapshot_hash: snapshotHash,
            original_report_id: params.originalReportId,
            adjustment_reason: params.adjustmentReason,
            is_cold_storage: false,
            cold_storage_date: null,
            tampering_detected: false,
        };

        return immutableReportStore.create(compensation);
    },

    /**
     * NEX-11: Verify report integrity on retrieval.
     * Ref: SOP 04, §2
     */
    async verifyIntegrity(reportId: ID): Promise<IntegrityCheckResult | null> {
        const report = immutableReportStore.getById(reportId);
        if (!report || !report.snapshot_data || !report.snapshot_hash) {
            return null;
        }

        return verifyReportIntegrity(report.snapshot_data, report.snapshot_hash);
    },

    /**
     * NEX-13: Get reports eligible for cold storage (> 90 days old).
     * Ref: SOP 04, §4
     */
    getColdStorageEligible(): ImmutableReport[] {
        const thresholdMs = 90 * 24 * 60 * 60 * 1000;
        const now = Date.now();

        return immutableReportStore.filter(
            r => !r.is_cold_storage && (now - new Date(r.generated_at).getTime()) > thresholdMs
        );
    },

    /**
     * Get compensation records for a given original report.
     */
    getCompensationRecords(originalReportId: ID): ImmutableReport[] {
        return immutableReportStore.filter(r => r.original_report_id === originalReportId);
    },
};

// ============================================================
// OPI-T History Service (Append-Only)
// ============================================================

export const OpiTHistoryService = {
    /**
     * Record an OPI-T score snapshot for historical tracking.
     */
    async record(programId: ID, opiTResult: OpiTResult): Promise<void> {
        const snapshot: OpiTSnapshot = {
            flow_velocity: opiTResult.quadrants.flowVelocity.score,
            risk_arch_health: opiTResult.quadrants.riskArchHealth.score,
            dependency_blocker: opiTResult.quadrants.dependencyBlocker.score,
            data_confidence: opiTResult.quadrants.dataConfidence.score,
            total_opi_t: opiTResult.totalScore,
            status: opiTResult.status,
            circuit_breakers_active: opiTResult.circuitBreakers
                .filter(cb => cb.active)
                .map(cb => cb.type),
            generated_at: new Date().toISOString(),
        };

        const snapshotData = serializeSnapshot(snapshot);
        const snapshotHash = await computeSHA256(snapshotData);

        opiTHistoryStore.create({
            id: generateId(),
            program_id: programId,
            opi_t_score: opiTResult.totalScore,
            snapshot_data: snapshotData,
            snapshot_hash: snapshotHash,
            recorded_at: new Date().toISOString(),
        });
    },

    /**
     * Get full OPI-T history for a program.
     */
    getByProgram(programId: ID) {
        return opiTHistoryStore.filter(r => r.program_id === programId);
    },

    /**
     * Get all OPI-T history records.
     */
    getAll() {
        return opiTHistoryStore.getAll();
    },
};
