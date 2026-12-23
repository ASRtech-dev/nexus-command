// ============================================================
// Program <-> Process Lifecycle Funnel (Deterministic)
// Uses canonical As-Is <-> To-Be lineage (`findAsIsFor`) so an
// As-Is process and its derived To-Be child count as 1 stream
// whose stage is the furthest stage reached.
// ============================================================

import { findAsIsFor } from '../process/process-lineage';
import { getProcessStage, type ProcessRecord, type ProcessStage } from '../process/process-stage';

export interface ProcessFunnelMetrics {
    /** Total improvement streams (root processes + standalone To-Be processes) */
    total: number;
    mapped: number;
    analysed: number;
    toBe: number;
    approved: number;
    readinessPct: number;
}

const STAGE_RANK: Record<ProcessStage, number> = {
    catalog: 0,
    discovery: 0,
    as_is: 1,
    analyzing: 1,
    analysed: 2,
    to_be: 3,
    to_be_approved: 4,
    automation: 4,
};

export function computeProcessFunnel(
    linkedProcesses: ProcessRecord[],
    allCompanyProcesses?: ProcessRecord[]
): ProcessFunnelMetrics {
    if (linkedProcesses.length === 0) {
        return { total: 0, mapped: 0, analysed: 0, toBe: 0, approved: 0, readinessPct: 0 };
    }

    const linkedIds = new Set(linkedProcesses.map(p => p.id));
    const lookupPool = allCompanyProcesses && allCompanyProcesses.length > 0 ? allCompanyProcesses : linkedProcesses;

    // Group processes by improvement stream root:
    // - If a To-Be's parent As-Is is in linkedProcesses, fold it into that parent's stream.
    // - Otherwise, it is its own stream root.
    const streamRanks = new Map<string, number>();

    for (const proc of linkedProcesses) {
        const parent = findAsIsFor(proc, lookupPool);
        const rootId = parent && linkedIds.has(parent.id) ? parent.id : proc.id;
        const rank = STAGE_RANK[getProcessStage(proc)];
        const prev = streamRanks.get(rootId) ?? -1;
        if (rank > prev) streamRanks.set(rootId, rank);
    }

    // Also reflect any known To-Be child in the company catalog whose parent As-Is is linked,
    // so linking an As-Is process still reflects its live To-Be progress in the funnel.
    for (const proc of lookupPool) {
        const parent = findAsIsFor(proc, lookupPool);
        if (parent && streamRanks.has(parent.id)) {
            const rank = STAGE_RANK[getProcessStage(proc)];
            const prev = streamRanks.get(parent.id) ?? -1;
            if (rank > prev) streamRanks.set(parent.id, rank);
        }
    }

    const total = streamRanks.size;
    let mapped = 0;
    let analysed = 0;
    let toBe = 0;
    let approved = 0;

    for (const rank of streamRanks.values()) {
        if (rank >= 1) mapped += 1;
        if (rank >= 2) analysed += 1;
        if (rank >= 3) toBe += 1;
        if (rank >= 4) approved += 1;
    }

    const readinessPct =
        total > 0
            ? Math.round(((mapped * 0.25 + analysed * 0.25 + toBe * 0.25 + approved * 0.25) / total) * 100)
            : 0;

    return { total, mapped, analysed, toBe, approved, readinessPct };
}
