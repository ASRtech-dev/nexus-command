// ============================================================
// Nexus Command — Phase 2A: Interactive Service Blueprint View
// 4 Fixed Consulting Bands + Line of Interaction + Line of Visibility (LoV)
// + PFMEA Fail Points Overlay
// ============================================================

import React, { useMemo } from 'react';
import {
    NODE_TYPE_ICONS,
    TIER_COLORS,
    VA_BADGE_COLORS,
    inferStageLayer,
    type MapEdgeItem,
    type MapNodeItem,
    type StageLayer,
    type StepOverlayItem,
} from './types';

const LAYERS: Array<{
    key: StageLayer;
    title: string;
    subtitle: string;
    accent: string;
    bg: string;
    dividerAfter?: { label: string; isLov?: boolean };
}> = [
    {
        key: 'customer',
        title: '1. Customer Actions & External Triggers',
        subtitle: 'Touchpoints initiated by customers, suppliers, or external webhooks',
        accent: '#f59e0b',
        bg: 'rgba(245, 158, 11, 0.06)',
        dividerAfter: { label: '─── Line of Interaction ───' },
    },
    {
        key: 'frontstage',
        title: '2. Frontstage (Customer-Visible Actions)',
        subtitle: 'Human or portal interactions directly seen by the client',
        accent: '#818cf8',
        bg: 'rgba(129, 140, 248, 0.06)',
        dividerAfter: { label: '═══ LINE OF VISIBILITY (LoV) ═══', isLov: true },
    },
    {
        key: 'backstage',
        title: '3. Backstage (Internal Operations)',
        subtitle: 'Invisible internal coordination, approvals, queues & n8n automations',
        accent: '#10b981',
        bg: 'rgba(16, 185, 129, 0.06)',
        dividerAfter: { label: '─── Line of Internal Interaction ───' },
    },
    {
        key: 'support',
        title: '4. Support Systems, Data & Zero-PII Vault',
        subtitle: 'ERP databases, PII Firewall, audit ledgers & storage infrastructure',
        accent: '#06b6d4',
        bg: 'rgba(6, 182, 212, 0.06)',
    },
];

export function ServiceBlueprintView({
    processName,
    rawNodes,
    rawEdges,
    stepOverlays = [],
}: {
    processName: string;
    rawNodes: MapNodeItem[];
    rawEdges: MapEdgeItem[];
    stepOverlays?: StepOverlayItem[];
}) {
    const overlayMap = useMemo(
        () => new Map(stepOverlays.map(o => [o.node_id, o])),
        [stepOverlays]
    );

    const { grouped, lovCrossings, failPointsCount } = useMemo(() => {
        const layerByNode = new Map<string, StageLayer>();
        const buckets: Record<StageLayer, MapNodeItem[]> = {
            customer: [],
            frontstage: [],
            backstage: [],
            support: [],
        };

        for (const n of rawNodes) {
            const layer = inferStageLayer(n);
            layerByNode.set(n.id, layer);
            buckets[layer].push(n);
        }

        const aboveLov = new Set<StageLayer>(['customer', 'frontstage']);
        const belowLov = new Set<StageLayer>(['backstage', 'support']);
        const lovEdges: Array<{ sourceName: string; targetName: string; direction: string }> = [];
        const nodeNameById = new Map(rawNodes.map(n => [n.id, n.name]));

        for (const e of rawEdges) {
            const sL = layerByNode.get(e.source);
            const tL = layerByNode.get(e.target);
            if (!sL || !tL) continue;
            if ((aboveLov.has(sL) && belowLov.has(tL)) || (belowLov.has(sL) && aboveLov.has(tL))) {
                lovEdges.push({
                    sourceName: nodeNameById.get(e.source) || e.source,
                    targetName: nodeNameById.get(e.target) || e.target,
                    direction: aboveLov.has(sL) ? 'Front → Back' : 'Back → Front',
                });
            }
        }

        const failCount = rawNodes.filter(n => {
            const ov = overlayMap.get(n.id);
            return (ov?.rpn !== undefined && ov.rpn >= 40) || (n.wait_min ?? 0) >= 30;
        }).length;

        return { grouped: buckets, lovCrossings: lovEdges, failPointsCount: failCount };
    }, [rawNodes, rawEdges, overlayMap]);

    return (
        <div style={{ padding: '14px 16px', background: '#0b0e16', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <div>
                    <strong style={{ fontSize: 13 }}>🎭 Service Blueprint — {processName}</strong>
                    <div className="text-xs text-muted">
                        Deterministic 4-band customer visibility map with Line of Visibility crossings &amp; PFMEA Fail Points.
                    </div>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className="badge badge--informs">👁 LoV Crossings: {lovCrossings.length}</span>
                    <span className={`badge ${failPointsCount > 0 ? 'badge--warning' : 'badge--success'}`}>
                        ⚠ Fail / Wait Points: {failPointsCount}
                    </span>
                </div>
            </div>

            {LAYERS.map(layer => {
                const items = grouped[layer.key];
                return (
                    <React.Fragment key={layer.key}>
                        <div
                            style={{
                                borderRadius: 10,
                                border: `1px solid ${layer.accent}44`,
                                background: layer.bg,
                                padding: '10px 12px',
                            }}
                        >
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8, gap: 8, flexWrap: 'wrap' }}>
                                <strong style={{ fontSize: 12, color: layer.accent }}>{layer.title}</strong>
                                <span className="text-xs text-muted">{layer.subtitle}</span>
                            </div>

                            {items.length === 0 ? (
                                <div className="text-xs text-muted" style={{ fontStyle: 'italic' }}>
                                    No steps mapped to this layer.
                                </div>
                            ) : (
                                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                                    {items.map(n => {
                                        const ov = overlayMap.get(n.id);
                                        const va = ov?.va_classification || '';
                                        const vaStyle = va ? VA_BADGE_COLORS[va] : null;
                                        const tierColor = ov?.recommended_tier ? TIER_COLORS[ov.recommended_tier] || layer.accent : layer.accent;
                                        const hasHighRpn = ov?.rpn !== undefined && ov.rpn >= 40;
                                        const hasHighWait = (n.wait_min ?? 0) >= 30;
                                        return (
                                            <div
                                                key={n.id}
                                                style={{
                                                    minWidth: 195,
                                                    maxWidth: 245,
                                                    flex: '1 1 200px',
                                                    padding: '9px 11px',
                                                    borderRadius: 8,
                                                    background: '#131724',
                                                    border: `1.5px solid ${hasHighRpn ? '#ef4444' : tierColor}`,
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    gap: 5,
                                                }}
                                            >
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                                                    <strong style={{ fontSize: 11.5, color: '#f8fafc', lineHeight: 1.25 }}>
                                                        {NODE_TYPE_ICONS[n.type || 'service'] || '⚙️'} {n.name}
                                                    </strong>
                                                    {hasHighRpn && (
                                                        <span className="badge badge--danger" style={{ fontSize: 9, flexShrink: 0 }}>
                                                            ⚠ RPN {ov?.rpn}
                                                        </span>
                                                    )}
                                                </div>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#94a3b8', gap: 6 }}>
                                                    <span>{n.role_lane || 'Operations'}</span>
                                                    <span>
                                                        {n.duration_min ?? 0}m ·{' '}
                                                        <strong style={{ color: hasHighWait ? '#fbbf24' : '#94a3b8' }}>
                                                            ⏳{n.wait_min ?? 0}m
                                                        </strong>
                                                    </span>
                                                </div>
                                                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap', alignItems: 'center' }}>
                                                    {va && vaStyle && (
                                                        <span style={{ fontSize: 9, fontWeight: 800, padding: '1px 5px', borderRadius: 4, background: vaStyle.bg, color: vaStyle.fg }}>
                                                            {va}
                                                        </span>
                                                    )}
                                                    {ov?.is_toc_bottleneck && (
                                                        <span style={{ fontSize: 9, fontWeight: 800, color: '#f87171' }}>🔥 TOC</span>
                                                    )}
                                                    {ov?.recommended_tier && (
                                                        <span style={{ fontSize: 9, fontWeight: 700, color: tierColor }}>
                                                            {ov.recommended_tier.replace(/_/g, ' ')}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        {layer.dividerAfter && (
                            <div
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 10,
                                    padding: layer.dividerAfter.isLov ? '5px 10px' : '2px 0',
                                    borderRadius: 6,
                                    background: layer.dividerAfter.isLov ? 'rgba(6, 182, 212, 0.14)' : 'transparent',
                                    border: layer.dividerAfter.isLov ? '1px dashed rgba(6, 182, 212, 0.6)' : 'none',
                                    color: layer.dividerAfter.isLov ? '#38bdf8' : '#64748b',
                                    fontSize: 10.5,
                                    fontWeight: 800,
                                    letterSpacing: '0.06em',
                                    flexWrap: 'wrap',
                                }}
                            >
                                <span>{layer.dividerAfter.label}</span>
                                {layer.dividerAfter.isLov &&
                                    lovCrossings.slice(0, 4).map((c, idx) => (
                                        <span
                                            key={idx}
                                            style={{
                                                fontSize: 9.5,
                                                fontWeight: 700,
                                                padding: '1px 7px',
                                                borderRadius: 999,
                                                background: 'rgba(15,23,42,0.85)',
                                                border: '1px solid #38bdf8',
                                                color: '#e0f2fe',
                                            }}
                                        >
                                            👁 LoV: {c.sourceName} → {c.targetName}
                                        </span>
                                    ))}
                            </div>
                        )}
                    </React.Fragment>
                );
            })}
        </div>
    );
}
