// ============================================================
// Nexus Command — Phase 2A: Visual As-Is vs. To-Be Diff Comparator
// Deterministic diff (id, then source_step_id): Eliminated (red), Optimized (green),
// Changed (amber), New Control (cyan). Optional live draft preview for the To-Be editor.
// ============================================================

import React, { useMemo, useState } from 'react';
import {
    ArrowLeftRight,
    Clock,
    GitCompare,
    Pencil,
    PlusCircle,
    Sparkles,
    Trash2,
    Zap,
} from 'lucide-react';
import { diffGraphs, normalizeGraph, type ToBeGraph } from '../../../domain/process/to-be-graph';
import { InfoPopover } from '../components/InfoPopover';
import type { MapEdgeItem, MapNodeItem, ProcessAnalysisOverlay } from './types';

export interface ComparableProcessSummary {
    id: string;
    name: string;
    status: string;
    source_process_id?: string | null;
    volume_per_month?: number;
    hourly_rate?: number;
    graph_nodes?: MapNodeItem[];
    graph_edges?: MapEdgeItem[];
    last_analysis?: ProcessAnalysisOverlay | null;
}

const PERF_FIELDS = new Set(['duration_min', 'wait_min', 'automated']);

function sourceOf(p: ComparableProcessSummary | undefined): string | undefined {
    return p?.source_process_id || p?.last_analysis?.lineage?.source_process_id || undefined;
}

function countCrossLaneHandoffs(nodes: MapNodeItem[], edges: MapEdgeItem[]): number {
    const laneById = new Map(nodes.map(n => [String(n.id), String(n.role_lane || 'Operations')]));
    let count = 0;
    for (const e of edges) {
        const s = laneById.get(String(e.source || (e as { source_node_id?: string }).source_node_id || ''));
        const t = laneById.get(String(e.target || (e as { target_node_id?: string }).target_node_id || ''));
        if (s && t && s !== t) count++;
    }
    return count;
}

function fmtSigned(value: number, unit: string): string {
    if (value === 0) return `±0${unit}`;
    return `${value > 0 ? '+' : '−'}${Math.abs(value).toLocaleString()}${unit}`;
}

export function AsIsToBeCompareView({
    currentProcessId,
    allProcesses,
    draftToBe,
    pairLocked = false,
}: {
    currentProcessId: string;
    allProcesses: ComparableProcessSummary[];
    /** Unsaved To-Be draft from the editor: previewed live on the right-hand side. */
    draftToBe?: ToBeGraph | null;
    /** Lock the pair to (linked As-Is, current To-Be) and hide the selectors. */
    pairLocked?: boolean;
}) {
    // Auto-pair As-Is and To-Be using the durable source_process_id, then last_analysis.lineage
    const defaultPair = useMemo(() => {
        const cur = allProcesses.find(p => p.id === currentProcessId) || allProcesses[0];
        const linkedSourceId = sourceOf(cur);
        if (linkedSourceId && allProcesses.some(p => p.id === linkedSourceId)) {
            return { leftId: linkedSourceId, rightId: cur!.id };
        }
        const childToBe = allProcesses.find(p => sourceOf(p) === cur?.id);
        if (childToBe && cur) {
            return { leftId: cur.id, rightId: childToBe.id };
        }
        const firstAsIs = allProcesses.find(p => p.status === 'as_is') || allProcesses[0];
        const firstToBe =
            allProcesses.find(p => p.status === 'to_be_designed' || p.status === 'automated') ||
            allProcesses.find(p => p.id !== firstAsIs?.id) ||
            firstAsIs;
        return { leftId: firstAsIs?.id || '', rightId: firstToBe?.id || '' };
    }, [allProcesses, currentProcessId]);

    const [leftOverride, setLeftOverride] = useState<string | null>(null);
    const [rightOverride, setRightOverride] = useState<string | null>(null);

    const pick = (override: string | null, fallback: string) =>
        !pairLocked && override && allProcesses.some(p => p.id === override) ? override : fallback;
    const leftId = pick(leftOverride, defaultPair.leftId);
    const rightId = pick(rightOverride, defaultPair.rightId);

    const leftProc = allProcesses.find(p => p.id === leftId) || null;
    const rightProc = allProcesses.find(p => p.id === rightId) || null;

    const diff = useMemo(() => {
        const lGraph = normalizeGraph(leftProc?.graph_nodes, leftProc?.graph_edges);
        const rGraph = draftToBe ?? normalizeGraph(rightProc?.graph_nodes, rightProc?.graph_edges);
        const gd = diffGraphs(lGraph, rGraph, {
            volumePerMonth: leftProc?.volume_per_month,
            hourlyRate: leftProc?.hourly_rate,
        });
        const lNodes = lGraph.nodes;
        const rNodes = rGraph.nodes;
        const lMap = new Map(lNodes.map(n => [n.id, n]));

        const optimizedMap = new Map<string, number>();
        const changedMap = new Map<string, string[]>();
        for (const c of gd.changed) {
            const rn = rNodes.find(n => n.id === c.id);
            const ln = lMap.get(c.asIsId);
            if (!rn || !ln) continue;
            const beforeTot = ln.duration_min + ln.wait_min;
            const afterTot = rn.duration_min + rn.wait_min;
            const isOpt = afterTot < beforeTot || (Boolean(rn.automated) && !ln.automated);
            if (isOpt) {
                optimizedMap.set(rn.id, beforeTot > 0 ? Math.round(((beforeTot - afterTot) / beforeTot) * 100) : 0);
            }
            const fields = isOpt ? c.fields.filter(f => !PERF_FIELDS.has(f)) : c.fields;
            if (fields.length) changedMap.set(rn.id, fields);
        }

        const lLead = draftToBe
            ? gd.totals.asIsTouch + gd.totals.asIsWait
            : (leftProc?.last_analysis?.vsm_summary?.critical_path_lead_time_min ?? gd.totals.asIsTouch + gd.totals.asIsWait);
        const rLead = draftToBe
            ? gd.totals.toBeTouch + gd.totals.toBeWait
            : (rightProc?.last_analysis?.vsm_summary?.critical_path_lead_time_min ?? gd.totals.toBeTouch + gd.totals.toBeWait);
        const leadDeltaPct = lLead > 0 ? Math.round(((lLead - rLead) / lLead) * 100) : 0;

        return {
            lNodes,
            rNodes,
            eliminatedIds: new Set(gd.removed),
            addedIds: new Set(gd.added),
            optimizedMap,
            changedMap,
            totals: gd.totals,
            lLead: Number(lLead.toFixed(1)),
            rLead: Number(rLead.toFixed(1)),
            leadDeltaPct,
            lHandoffs: countCrossLaneHandoffs(lNodes, lGraph.edges),
            rHandoffs: countCrossLaneHandoffs(rNodes, rGraph.edges),
        };
    }, [leftProc, rightProc, draftToBe]);

    if (allProcesses.length < 2 && !(draftToBe && leftProc)) {
        return (
            <div style={{ padding: 20, background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-md)', fontSize: 12.5, color: 'var(--color-text-muted)' }}>
                Create or optimize a <strong>To-Be</strong> process (in the Target design &amp; SOP stage) to compare <strong>As-Is vs. To-Be</strong> side by side.
            </div>
        );
    }

    return (
        <div
            style={{
                padding: '14px 16px',
                background: 'var(--color-bg-primary)',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
            }}
        >
            {/* Top Selectors & Delta Strip */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
                {pairLocked ? (
                    <div className="text-xs text-muted" data-testid="compare-locked-pair">
                        Baseline (As-Is): <strong>{leftProc?.name ?? '—'}</strong> ⇄ Target (To-Be):{' '}
                        <strong>{rightProc?.name ?? '—'}</strong>
                        {draftToBe ? ' · live draft' : ''}
                    </div>
                ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <label className="text-xs text-muted">
                            Baseline (As-Is):{' '}
                            <select
                                className="form-select"
                                style={{ width: 'auto', display: 'inline-block', padding: '3px 22px 3px 8px', fontSize: 11.5 }}
                                value={leftId}
                                onChange={e => setLeftOverride(e.target.value)}
                            >
                                {allProcesses.map(p => (
                                    <option key={p.id} value={p.id}>
                                        {p.name} ({p.status})
                                    </option>
                                ))}
                            </select>
                        </label>
                        <span style={{ fontWeight: 800, color: '#818cf8' }}>⇄</span>
                        <label className="text-xs text-muted">
                            Target (To-Be):{' '}
                            <select
                                className="form-select"
                                style={{ width: 'auto', display: 'inline-block', padding: '3px 22px 3px 8px', fontSize: 11.5 }}
                                value={rightId}
                                onChange={e => setRightOverride(e.target.value)}
                            >
                                {allProcesses.map(p => (
                                    <option key={p.id} value={p.id}>
                                        {p.name} ({p.status})
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                )}

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className={`badge ${diff.leadDeltaPct > 0 ? 'badge--success' : 'badge--neutral'}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Clock size={11} aria-hidden="true" />
                        <span>Lead Time: {diff.lLead}m → {diff.rLead}m ({diff.leadDeltaPct === 0 ? "±0%" : diff.leadDeltaPct > 0 ? `-${diff.leadDeltaPct}%` : `+${Math.abs(diff.leadDeltaPct)}%`})</span>
                    </span>
                    <span className="badge badge--informs" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <ArrowLeftRight size={11} aria-hidden="true" />
                        <span>Handoffs: {diff.lHandoffs} → {diff.rHandoffs}</span>
                    </span>
                    <span className="badge badge--danger" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Trash2 size={11} aria-hidden="true" />
                        <span>Eliminated: {diff.eliminatedIds.size}</span>
                    </span>
                    <span className="badge badge--success" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Zap size={11} aria-hidden="true" />
                        <span>Optimized: {diff.optimizedMap.size}</span>
                    </span>
                    <span className="badge badge--warning" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Pencil size={11} aria-hidden="true" />
                        <span>Changed: {diff.changedMap.size}</span>
                    </span>
                    <span className="badge badge--informs" style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <PlusCircle size={11} aria-hidden="true" />
                        <span>Added steps: {diff.addedIds.size}</span>
                    </span>
                </div>
            </div>

            {/* Time / cost delta strip (deterministic sums of step minutes) */}
            <div
                className="text-xs text-muted"
                data-testid="compare-delta-strip"
                style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}
            >
                <span>
                    Touch: {diff.totals.asIsTouch}m → {diff.totals.toBeTouch}m ({fmtSigned(diff.totals.touchDelta, 'm')})
                </span>
                <span>
                    Wait: {diff.totals.asIsWait}m → {diff.totals.toBeWait}m ({fmtSigned(diff.totals.waitDelta, 'm')})
                </span>
                {leftProc?.volume_per_month && leftProc?.hourly_rate ? (
                    <span>Annual labour cost: {fmtSigned(diff.totals.costDelta, '')}/yr</span>
                ) : null}
                <InfoPopover
                    label="How To-Be numbers are calculated"
                    title="Deterministic As-Is vs. To-Be math"
                    body="Initial To-Be times start from deterministic tier benchmarks (e.g. AI Agent: 0.25× touch, 0.15× wait; HITL: 0.35× touch, 0.25× wait; NVA steps removed). Annual labour cost delta uses only touch minutes × monthly volume × 12 × hourly rate, and updates live as you edit steps on the right."
                />
            </div>

            {/* Split-Screen Visual Step Comparison */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
                <div style={{ padding: 12, borderRadius: 10, background: 'var(--color-bg-secondary)', border: '1px solid rgba(239,68,68,0.34)' }}>
                    <strong style={{ fontSize: 12, color: '#fca5a5', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                        <GitCompare size={13} aria-hidden="true" />
                        <span>AS-IS Baseline — {leftProc?.name} ({diff.lNodes.length} steps)</span>
                    </strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {diff.lNodes.map(n => {
                            const isElim = diff.eliminatedIds.has(n.id);
                            return (
                                <div
                                    key={n.id}
                                    style={{
                                        padding: '8px 10px',
                                        borderRadius: 7,
                                        background: isElim ? 'rgba(239,68,68,0.1)' : 'var(--color-bg-tertiary)',
                                        border: `1px ${isElim ? 'dashed rgba(248,113,113,0.6)' : 'solid var(--color-border-subtle)'}`,
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: 8,
                                    }}
                                >
                                    <div>
                                        <div
                                            style={{
                                                fontSize: 11.5,
                                                fontWeight: 700,
                                                textDecoration: isElim ? 'line-through' : 'none',
                                                color: isElim ? '#fca5a5' : 'var(--color-text-primary)',
                                            }}
                                        >
                                            {n.name}
                                        </div>
                                        <div className="text-xs text-muted">
                                            {n.role_lane || 'Operations'} · {n.duration_min ?? 0}m touch · {n.wait_min ?? 0}m wait
                                        </div>
                                    </div>
                                    {isElim && (
                                        <span className="badge badge--danger" style={{ fontSize: 9.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                            <Trash2 size={10} aria-hidden="true" />
                                            <span>ELIMINATED (NVA)</span>
                                        </span>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div style={{ padding: 12, borderRadius: 10, background: 'var(--color-bg-secondary)', border: '1px solid rgba(52,211,153,0.36)' }}>
                    <strong style={{ fontSize: 12, color: '#6ee7b7', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                        <Sparkles size={13} aria-hidden="true" />
                        <span>
                            TO-BE Target — {rightProc?.name}
                            {draftToBe ? ' (draft)' : ''} ({diff.rNodes.length} steps)
                        </span>
                    </strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                        {diff.rNodes.map(n => {
                            const isNew = diff.addedIds.has(n.id);
                            const optPct = diff.optimizedMap.get(n.id);
                            const isOpt = optPct !== undefined;
                            const changedFields = diff.changedMap.get(n.id);
                            return (
                                <div
                                    key={n.id}
                                    style={{
                                        padding: '8px 10px',
                                        borderRadius: 7,
                                        background: isNew
                                            ? 'rgba(56,189,248,0.1)'
                                            : isOpt
                                              ? 'rgba(16,185,129,0.1)'
                                              : changedFields
                                                ? 'rgba(245,158,11,0.09)'
                                                : 'var(--color-bg-tertiary)',
                                        border: `1px solid ${isNew ? 'rgba(56,189,248,0.45)' : isOpt ? 'rgba(52,211,153,0.42)' : changedFields ? 'rgba(251,191,36,0.42)' : 'var(--color-border-subtle)'}`,
                                        display: 'flex',
                                        justifyContent: 'space-between',
                                        alignItems: 'center',
                                        gap: 8,
                                    }}
                                >
                                    <div>
                                        <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--color-text-primary)' }}>{n.name}</div>
                                        <div className="text-xs text-muted">
                                            {n.role_lane || 'Operations'} · {n.duration_min ?? 0}m touch · {n.wait_min ?? 0}m wait
                                            {n.automated ? ' · Auto' : ''}
                                        </div>
                                    </div>
                                    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 3 }}>
                                        {isNew && (
                                            <span className="badge badge--informs" style={{ fontSize: 9.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                <PlusCircle size={10} aria-hidden="true" />
                                                <span>NEW CONTROL</span>
                                            </span>
                                        )}
                                        {!isNew && isOpt && (
                                            <span className="badge badge--success" style={{ fontSize: 9.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                                                <Zap size={10} aria-hidden="true" />
                                                <span>OPTIMIZED {optPct > 0 ? `-${optPct}%` : ''}</span>
                                            </span>
                                        )}
                                        {!isNew && changedFields && (
                                            <span
                                                className="badge badge--warning"
                                                style={{ fontSize: 9.5, display: 'inline-flex', alignItems: 'center', gap: 4 }}
                                                title={`Changed vs. As-Is: ${changedFields.join(', ')}`}
                                            >
                                                <Pencil size={10} aria-hidden="true" />
                                                <span>CHANGED: {changedFields.join(', ')}</span>
                                            </span>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            </div>
        </div>
    );
}
