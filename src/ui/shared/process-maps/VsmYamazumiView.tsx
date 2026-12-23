// ============================================================
// Nexus Command — Phase 2A: Value Stream Map (VSM) + SVG Ladder
// + Yamazumi Stacked Bar Chart vs. Takt Time Reference Line
// ============================================================

import React, { useMemo } from 'react';
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
    ReferenceLine,
    Legend,
} from 'recharts';
import {
    VA_BADGE_COLORS,
    type MapNodeItem,
    type ProcessAnalysisOverlay,
    type StepOverlayItem,
} from './types';

export function VsmYamazumiView({
    processName,
    rawNodes,
    stepOverlays = [],
    analysis = null,
    methodologies = null,
}: {
    processName: string;
    rawNodes: MapNodeItem[];
    stepOverlays?: StepOverlayItem[];
    analysis?: ProcessAnalysisOverlay | null;
    methodologies?: Record<string, unknown> | null;
}) {
    const overlayMap = useMemo(
        () => new Map(stepOverlays.map(o => [o.node_id, o])),
        [stepOverlays]
    );

    const vsmMetrics = useMemo(() => {
        const totalTouch = Number(
            rawNodes.reduce((s, n) => s + Number(n.duration_min ?? 0), 0).toFixed(1)
        );
        const totalWait = Number(
            rawNodes.reduce((s, n) => s + Number(n.wait_min ?? 0), 0).toFixed(1)
        );
        const leadTime = Number(
            (analysis?.vsm_summary?.critical_path_lead_time_min ?? totalTouch + totalWait).toFixed(1)
        );
        const vsmMeth = (methodologies?.vsm ?? {}) as Record<string, unknown>;
        const pce = Number(
            vsmMeth.process_cycle_efficiency_pct ??
                vsmMeth.pce_pct ??
                (leadTime > 0 ? (totalTouch / leadTime) * 100 : 0)
        );
        const rty = Number(vsmMeth.rolled_complete_accurate_pct ?? 0);
        const wip = Number(vsmMeth.wip_littles_law_units ?? vsmMeth.wip_littles_law ?? 0);

        const taktObj = (methodologies?.takt_yamazumi ?? {}) as Record<string, unknown>;
        const taktTimeMin = Number(taktObj.takt_time_min ?? 0);

        const yamazumiData = rawNodes.map(n => {
            const ov = overlayMap.get(n.id);
            const vaClass = (ov?.va_classification || 'VA').toUpperCase();
            const dur = Number(n.duration_min ?? 0);
            return {
                name: n.name.length > 16 ? `${n.name.slice(0, 15)}…` : n.name,
                VA: vaClass === 'VA' ? dur : 0,
                BNVA: vaClass === 'BNVA' ? dur : 0,
                NVA: vaClass === 'NVA' ? dur : 0,
                Wait: Number(n.wait_min ?? 0),
                overloaded: taktTimeMin > 0 && dur > taktTimeMin,
            };
        });

        return { totalTouch, totalWait, leadTime, pce: Number(pce.toFixed(1)), rty, wip, taktTimeMin, yamazumiData };
    }, [rawNodes, analysis, methodologies, overlayMap]);

    // SVG Timeline Ladder geometry
    const stepW = 148;
    const svgWidth = Math.max(540, rawNodes.length * stepW + 60);

    return (
        <div style={{ padding: '14px 16px', background: '#0b0e16', display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                    <strong style={{ fontSize: 13 }}>📊 Value Stream Map (VSM) &amp; Yamazumi — {processName}</strong>
                    <div className="text-xs text-muted">
                        Deterministic Touch Time vs. Queue Wait Ladder + Takt Time overload detection (Zona Roja).
                    </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span className="badge badge--success">Touch: {vsmMetrics.totalTouch}m</span>
                    <span className="badge badge--warning">Wait: ⏳{vsmMetrics.totalWait}m</span>
                    <span className="badge badge--informs">Lead Time: {vsmMetrics.leadTime}m</span>
                    <span className="badge badge--neutral">PCE: {vsmMetrics.pce}%</span>
                    {vsmMetrics.rty > 0 && <span className="badge badge--neutral">Rolled %C&amp;A: {vsmMetrics.rty}%</span>}
                    {vsmMetrics.wip > 0 && <span className="badge badge--neutral">WIP (Little): {vsmMetrics.wip}</span>}
                </div>
            </div>

            {/* VSM Process Boxes + Wait Triangles + Synchronized SVG Lead-Time Ladder */}
            <div style={{ overflowX: 'auto', paddingBottom: 6 }}>
                <div style={{ minWidth: svgWidth }}>
                    <div style={{ display: 'flex', alignItems: 'stretch', gap: 8 }}>
                        {rawNodes.map((n, idx) => {
                            const ov = overlayMap.get(n.id);
                            const va = ov?.va_classification || 'VA';
                            const vaStyle = VA_BADGE_COLORS[va] || { bg: 'rgba(148,163,184,0.2)', fg: '#cbd5e1' };
                            return (
                                <React.Fragment key={n.id}>
                                    {idx > 0 && (
                                        <div
                                            style={{
                                                display: 'flex',
                                                flexDirection: 'column',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                minWidth: 44,
                                                color: '#fbbf24',
                                                fontSize: 10,
                                                fontWeight: 800,
                                            }}
                                            title="Queue / Wait Inventory"
                                        >
                                            <span style={{ fontSize: 18, lineHeight: 1 }}>△</span>
                                            <span>⏳{n.wait_min ?? 0}m</span>
                                        </div>
                                    )}
                                    <div
                                        style={{
                                            width: 146,
                                            flexShrink: 0,
                                            borderRadius: 8,
                                            background: '#131724',
                                            border: `1.5px solid ${ov?.is_toc_bottleneck ? '#ef4444' : '#334155'}`,
                                            overflow: 'hidden',
                                        }}
                                    >
                                        <div style={{ padding: '6px 8px', background: 'rgba(99,102,241,0.14)', borderBottom: '1px solid #334155' }}>
                                            <div style={{ fontSize: 10.5, fontWeight: 700, color: '#f8fafc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={n.name}>
                                                {n.name}
                                            </div>
                                            <div style={{ fontSize: 9, color: '#94a3b8' }}>{n.role_lane || 'Operations'}</div>
                                        </div>
                                        <div style={{ padding: '6px 8px', fontSize: 10, display: 'flex', flexDirection: 'column', gap: 3 }}>
                                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                                <span className="text-muted">C/T:</span>
                                                <strong>{n.duration_min ?? 0} min</strong>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                                                <span className="text-muted">Wait:</span>
                                                <strong style={{ color: '#fbbf24' }}>{n.wait_min ?? 0} min</strong>
                                            </div>
                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                                <span style={{ fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 4, background: vaStyle.bg, color: vaStyle.fg }}>
                                                    {va}
                                                </span>
                                                {ov?.is_toc_bottleneck && <span style={{ fontSize: 9, color: '#f87171', fontWeight: 800 }}>🔥 TOC</span>}
                                                {n.automated && <span style={{ fontSize: 9, color: '#34d399', fontWeight: 700 }}>⚡Auto</span>}
                                            </div>
                                        </div>
                                    </div>
                                </React.Fragment>
                            );
                        })}
                    </div>

                    {/* SVG Timeline Ladder (High = Wait, Low = Touch) */}
                    <svg
                        width="100%"
                        height="68"
                        viewBox={`0 0 ${svgWidth} 68`}
                        role="img"
                        aria-label="VSM Lead Time Timeline Ladder"
                        style={{ marginTop: 8, display: 'block' }}
                    >
                        {rawNodes.map((n, i) => {
                            const x0 = i * stepW + 10;
                            const waitEnd = x0 + 48;
                            const touchEnd = x0 + stepW - 8;
                            return (
                                <g key={n.id}>
                                    {/* High Wait Plateau */}
                                    <line x1={x0} y1={16} x2={waitEnd} y2={16} stroke="#fbbf24" strokeWidth="2.5" />
                                    <text x={x0 + 24} y={11} textAnchor="middle" fill="#fbbf24" fontSize="9" fontWeight="700">
                                        {n.wait_min ?? 0}m
                                    </text>
                                    {/* Step down */}
                                    <line x1={waitEnd} y1={16} x2={waitEnd} y2={48} stroke="#475569" strokeWidth="1.5" />
                                    {/* Low Touch Trough */}
                                    <line x1={waitEnd} y1={48} x2={touchEnd} y2={48} stroke="#10b981" strokeWidth="3" />
                                    <text x={(waitEnd + touchEnd) / 2} y={62} textAnchor="middle" fill="#34d399" fontSize="9.5" fontWeight="700">
                                        C/T {n.duration_min ?? 0}m
                                    </text>
                                    {/* Step up to next wait */}
                                    {i < rawNodes.length - 1 && (
                                        <line x1={touchEnd} y1={48} x2={touchEnd} y2={16} stroke="#475569" strokeWidth="1.5" />
                                    )}
                                </g>
                            );
                        })}
                    </svg>
                </div>
            </div>

            {/* Coupled Yamazumi Stacked Chart vs Takt Time */}
            <div style={{ padding: 12, borderRadius: 10, background: '#131724', border: '1px solid var(--color-border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
                    <strong style={{ fontSize: 12 }}>
                        📈 Yamazumi Operator Balance Chart (VA / BNVA / NVA vs. Takt Time)
                    </strong>
                    {vsmMetrics.taktTimeMin > 0 && (
                        <span className="badge badge--danger" style={{ fontSize: 10 }}>
                            Takt Line: {vsmMetrics.taktTimeMin} min / unit
                        </span>
                    )}
                </div>
                {typeof ResizeObserver === 'undefined' ? (
                    <div className="text-xs text-muted">
                        Yamazumi steps: {vsmMetrics.yamazumiData.map(d => `${d.name}(VA:${d.VA},NVA:${d.NVA})`).join(', ')}
                    </div>
                ) : (
                    <div style={{ width: '100%', height: 210 }}>
                        <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={vsmMetrics.yamazumiData}>
                                <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                                <XAxis dataKey="name" stroke="#94a3b8" fontSize={10} />
                                <YAxis stroke="#94a3b8" fontSize={10} unit="m" />
                                <Tooltip contentStyle={{ background: '#13151f', border: '1px solid #334155', borderRadius: 8, color: '#f8fafc' }} />
                                <Legend wrapperStyle={{ fontSize: 11 }} />
                                <Bar dataKey="VA" stackId="a" fill="#10b981" name="Value-Add (VA)" />
                                <Bar dataKey="BNVA" stackId="a" fill="#f59e0b" name="Business NVA" />
                                <Bar dataKey="NVA" stackId="a" fill="#ef4444" name="Waste (NVA)" radius={[4, 4, 0, 0]} />
                                {vsmMetrics.taktTimeMin > 0 && (
                                    <ReferenceLine
                                        y={vsmMetrics.taktTimeMin}
                                        stroke="#ef4444"
                                        strokeDasharray="6 4"
                                        strokeWidth={2}
                                        label={{ value: `Takt ${vsmMetrics.taktTimeMin}m`, fill: '#f87171', fontSize: 10, position: 'insideTopRight' }}
                                    />
                                )}
                            </BarChart>
                        </ResponsiveContainer>
                    </div>
                )}
            </div>
        </div>
    );
}
