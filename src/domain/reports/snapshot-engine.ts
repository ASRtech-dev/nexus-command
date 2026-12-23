// ============================================================
// NEX-10: SHA-256 Cryptographic Snapshots
// NEX-11: Integrity Audit on Report Retrieval
//
// SOP Ref: 04_Database_Immutability_Executive_Reports.md, §2
// "A cryptographic hash function (e.g., SHA-256) is applied
//  to the serialized JSON object. This hash is saved as a
//  column in the report record."
// "Whenever a user requests to view a historical report, the
//  system recalculates the hash of the stored JSON and compares
//  it with the original hash."
// ============================================================

/**
 * OPI-T Metric Snapshot — immutable JSON object capturing
 * the exact state of all metrics at report generation time.
 *
 * Ref: SOP 04, §2
 */
export interface OpiTSnapshot {
    flow_velocity: number;      // 0–25
    risk_arch_health: number;   // 0–25
    dependency_blocker: number; // 0–25
    data_confidence: number;    // 0–25
    total_opi_t: number;        // 0–100
    status: string;
    circuit_breakers_active: string[];
    generated_at: string;       // ISO 8601
}

/**
 * Serialize an OPI-T snapshot into canonical JSON.
 * "Canonical" = sorted keys, no whitespace variance.
 * This ensures SHA-256 determinism: same data → same hash.
 *
 * Ref: SOP 04, §2
 */
export function serializeSnapshot(snapshot: OpiTSnapshot): string {
    // Sort keys deterministically using replacer
    return JSON.stringify(snapshot, Object.keys(snapshot).sort());
}

/**
 * Compute SHA-256 hash of a string using the Web Crypto API.
 * Returns a 64-character hex digest.
 *
 * Ref: SOP 04, §2
 */
export async function computeSHA256(data: string): Promise<string> {
    const encoder = new TextEncoder();
    const buffer = encoder.encode(data);
    const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Integrity verification result.
 * Ref: SOP 04, §2
 */
export interface IntegrityCheckResult {
    isValid: boolean;
    originalHash: string;
    recalculatedHash: string;
    tamperingDetected: boolean;
}

/**
 * NEX-11: Verify the integrity of a stored report by recalculating
 * the SHA-256 hash of the snapshot_data and comparing it to the
 * stored snapshot_hash.
 *
 * If they mismatch, the report is flagged with "Data Tampering".
 *
 * Ref: SOP 04, §2: "If they mismatch, the system flags the report
 * with a red 'Data Tampering' alert and notifies administrators."
 */
export async function verifyReportIntegrity(
    snapshotData: string,
    storedHash: string
): Promise<IntegrityCheckResult> {
    const recalculatedHash = await computeSHA256(snapshotData);
    const isValid = recalculatedHash === storedHash;

    return {
        isValid,
        originalHash: storedHash,
        recalculatedHash,
        tamperingDetected: !isValid,
    };
}
