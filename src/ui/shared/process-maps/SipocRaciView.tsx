// ============================================================
// Nexus Command — Phase 2A: Interactive SIPOC & RACI Workload Heatmap
// 100% Deterministic derivation from graph_nodes, graph_edges & SIPOC
// ============================================================

import React, { useMemo } from 'react';
import type { MapEdgeItem, MapNodeItem } from './types';

export function SipocRaciView({
    processName,
    department,
    volumePerMonth,
    rawNodes,
    rawEdges,
    methodologies = null,
}: {
    processName: string;
    department?: string;
    volumePerMonth?: number;
    rawNodes: MapNodeItem[];
    rawEdges: MapEdgeItem[];
    methodologies?: Record<string, unknown> | null;
}) {
    const vol = Math.max(1, Number(volumePerMonth ?? 180));

    const { sipoc, lanes, raciRows, laneWorkloads, maxLaneHours } = useMemo(() => {
        const sipocMeth = (methodologies?.sipoc ?? {}) as {
            suppliers?: string[];
            inputs?: string[];
            process_steps?: string[];
            outputs?: string[];
            customers?: string[];
            boundary_warnings?: string[];
        };

        const laneOrder: string[] = [];
        const laneSet = new Set<string>();
        const nodeLane = new Map<string, string>();
        for (const n of rawNodes) {
            const lane = (n.role_lane || 'Operations').trim() || 'Operations';
            nodeLane.set(n.id, lane);
            if (!laneSet.has(lane)) {
                laneSet.add(lane);
                laneOrder.push(lane);
            }
        }
        const acctLane = (department || 'Management').trim() || 'Management';

        const computedSipoc = {
            suppliers:
                sipocMeth.suppliers && sipocMeth.suppliers.length > 0
                    ? sipocMeth.suppliers
                    : [laneOrder[0] || 'External Trigger', 'CRM / Client Intake'],
            inputs:
                sipocMeth.inputs && sipocMeth.inputs.length > 0
                    ? sipocMeth.inputs
                    : ['Client Request / Document', 'Master Data / Policies'],
            process_steps:
                sipocMeth.process_steps && sipocMeth.process_steps.length > 0
                    ? sipocMeth.process_steps
                    : rawNodes.map(n => n.name),
            outputs:
                sipocMeth.outputs && sipocMeth.outputs.length > 0
                    ? sipocMeth.outputs
                    : ['Validated Transaction / ERP Record', 'Audit Trail (SHA-256)'],
            customers:
                sipocMeth.customers && sipocMeth.customers.length > 0
                    ? sipocMeth.customers
                    : ['SME End Customer', `${acctLane} Sponsor`],
            warnings: sipocMeth.boundary_warnings ?? [],
        };

        // Derive RACI deterministically: R = step lane, A = department/sponsor (or R if same),
        // C = upstream connected lanes, I = downstream connected lanes
        const rows = rawNodes.map(n => {
            const rLane = n.raci?.R || nodeLane.get(n.id) || 'Operations';
            const upstreamLanes = new Set<string>();
            const downstreamLanes = new Set<string>();
            for (const e of rawEdges) {
                if (e.target === n.id) {
                    const ul = nodeLane.get(e.source);
                    if (ul && ul !== rLane) upstreamLanes.add(ul);
                }
                if (e.source === n.id) {
                    const dl = nodeLane.get(e.target);
                    if (dl && dl !== rLane) downstreamLanes.add(dl);
                }
            }
            const assignments: Record<string, string> = {};
            for (const lane of laneOrder) {
                if (lane === rLane) assignments[lane] = lane === acctLane ? 'R/A' : 'R';
                else if (upstreamLanes.has(lane)) assignments[lane] = 'C';
                else if (downstreamLanes.has(lane)) assignments[lane] = 'I';
                else assignments[lane] = '—';
            }
            return {
                nodeId: n.id,
                stepName: n.name,
                touchMin: Number(n.duration_min ?? 0),
                monthlyHours: Number(((Number(n.duration_min ?? 0) * vol) / 60).toFixed(1)),
                assignments,
            };
        });

        const workloads = laneOrder.map(lane => {
            const laneSteps = rawNodes.filter(n => (n.role_lane || 'Operations') === lane);
            const totalTouch = laneSteps.reduce((s, n) => s + Number(n.duration_min ?? 0), 0);
            const monthlyHours = Number(((totalTouch * vol) / 60).toFixed(1));
            return { lane, stepCount: laneSteps.length, totalTouch: Number(totalTouch.toFixed(1)), monthlyHours };
        });
        const maxH = Math.max(1, ...workloads.map(w => w.monthlyHours));

        return { sipoc: computedSipoc, lanes: laneOrder, raciRows: rows, laneWorkloads: workloads, maxLaneHours: maxH };
    }, [rawNodes, rawEdges, methodologies, department, vol]);

    const RACI_STYLES: Record<string, { bg: string; fg: string }> = {
        R: { bg: 'rgba(16,185,129,0.2)', fg: '#34d399' },
        'R/A': { bg: 'rgba(99,102,241,0.25)', fg: '#a5b4fc' },
        A: { bg: 'rgba(239,68,68,0.2)', fg: '#f87171' },
        C: { bg: 'rgba(245,158,11,0.2)', fg: '#fbbf24' },
        I: { bg: 'rgba(6,182,212,0.18)', fg: '#38bdf8' },
    };

    return (
        <div style={{ padding: '14px 16px', background: '#0b0e16', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
                <strong style={{ fontSize: 13 }}>🧩 SIPOC Boundary Map &amp; RACI Workload Matrix — {processName}</strong>
                <div className="text-xs text-muted">
                    Executive scope view (S → I → P → O → C) plus deterministic per-subject monthly hours ({vol}/mo volume).
                </div>
            </div>

            {/* 5-Column SIPOC Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, minmax(140px, 1fr))', gap: 8, overflowX: 'auto' }}>
                {(
                    [
                        ['S — Suppliers', sipoc.suppliers, '#f59e0b'],
                        ['I — Inputs', sipoc.inputs, '#06b6d4'],
                        ['P — Process Steps', sipoc.process_steps, '#818cf8'],
                        ['O — Outputs', sipoc.outputs, '#10b981'],
                        ['C — Customers', sipoc.customers, '#ec4899'],
                    ] as const
                ).map(([colTitle, items, accent]) => (
                    <div
                        key={colTitle}
                        style={{
                            borderRadius: 8,
                            background: '#131724',
                            border: `1px solid ${accent}44`,
                            overflow: 'hidden',
                        }}
                    >
                        <div style={{ padding: '6px 10px', background: `${accent}22`, borderBottom: `1px solid ${accent}44`, fontSize: 11, fontWeight: 800, color: accent }}>
                            {colTitle}
                        </div>
                        <ul style={{ margin: 0, padding: '8px 10px 8px 22px', fontSize: 11, color: '#e2e8f0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {items.map((it, idx) => (
                                <li key={idx}>{it}</li>
                            ))}
                        </ul>
                    </div>
                ))}
            </div>

            {sipoc.warnings.length > 0 && (
                <div className="text-xs" style={{ padding: '8px 10px', borderRadius: 6, background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.35)', color: '#fbbf24' }}>
                    ⚠ SIPOC Boundary Warnings: {sipoc.warnings.join(' · ')}
                </div>
            )}

            {/* Per-Subject Workload Heatmap Bars */}
            <div style={{ padding: 12, borderRadius: 10, background: '#131724', border: '1px solid var(--color-border)' }}>
                <strong style={{ fontSize: 12, display: 'block', marginBottom: 8 }}>
                    🔥 Monthly Workload by Subject / Swimlane ({vol} cases/mo)
                </strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    {laneWorkloads.map(w => {
                        const pct = Math.min(100, Math.round((w.monthlyHours / maxLaneHours) * 100));
                        return (
                            <div key={w.lane} style={{ display: 'grid', gridTemplateColumns: '160px 1fr 120px', alignItems: 'center', gap: 10, fontSize: 11.5 }}>
                                <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{w.lane}</strong>
                                <div style={{ height: 12, borderRadius: 999, background: '#1e293b', overflow: 'hidden' }}>
                                    <div
                                        style={{
                                            width: `${pct}%`,
                                            height: '100%',
                                            background: pct >= 80 ? '#ef4444' : pct >= 50 ? '#f59e0b' : '#10b981',
                                            borderRadius: 999,
                                        }}
                                    />
                                </div>
                                <span className="text-xs text-muted" style={{ textAlign: 'right' }}>
                                    <strong>{w.monthlyHours} h/mo</strong> ({w.stepCount} steps)
                                </span>
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* RACI Matrix Table */}
            <div className="table-wrapper" tabIndex={0} role="region" aria-label="RACI Responsibility Matrix">
                <table className="data-table" style={{ width: '100%', fontSize: 11.5 }}>
                    <thead>
                        <tr>
                            <th>Process Step</th>
                            <th>h/mo</th>
                            {lanes.map(l => (
                                <th key={l} style={{ textAlign: 'center' }}>{l}</th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {raciRows.map(r => (
                            <tr key={r.nodeId}>
                                <td><strong>{r.stepName}</strong></td>
                                <td className="text-xs text-muted">{r.monthlyHours}h</td>
                                {lanes.map(l => {
                                    const code = r.assignments[l] || '—';
                                    const st = RACI_STYLES[code];
                                    return (
                                        <td key={l} style={{ textAlign: 'center' }}>
                                            {st ? (
                                                <span style={{ padding: '2px 7px', borderRadius: 4, fontWeight: 800, fontSize: 10.5, background: st.bg, color: st.fg }}>
                                                    {code}
                                                </span>
                                            ) : (
                                                <span className="text-muted">—</span>
                                            )}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
