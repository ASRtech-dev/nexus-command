// ============================================================
// Nexus Command — Unified Multi-View Process Flow Canvas
// Phase 1: Swimlane Flowchart (H/V + BPMN 2.0 + VA/Handoffs),
//          Flow Graph (LR / TB + Expand Mode + Swimlane DNA)
//          & Blast Radius / SPOF
// Phase 2 hooks: Service Blueprint, VSM+Yamazumi, As-Is vs To-Be, SIPOC/RACI
// ============================================================

import '@xyflow/react/dist/style.css';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
    ReactFlow,
    ReactFlowProvider,
    Background,
    Controls,
    MiniMap,
    MarkerType,
    Handle,
    Position,
    useReactFlow,
    type Node,
    type Edge,
    type Viewport,
} from '@xyflow/react';
import dagre from 'dagre';
import { Maximize2, X } from 'lucide-react';
import { SwimlaneCanvas } from '../shared/process-maps/SwimlaneCanvas';
import {
    NODE_TYPE_ICONS,
    TIER_COLORS,
    VA_BADGE_COLORS,
    type MapEdgeItem,
    type MapNodeItem,
    type ProcessAnalysisOverlay,
    type StepOverlayItem,
} from '../shared/process-maps/types';

export interface ProcessGraphNode {
    id?: string;
    name?: string;
    type?: string;
    role_lane?: string;
    actor_subject?: string;
    lane_type?: 'human' | 'system' | 'ai_agent' | 'external';
    stage_layer?: 'customer' | 'frontstage' | 'backstage' | 'support';
    duration_min?: number;
    wait_min?: number;
    critical?: boolean;
    automated?: boolean;
}

export interface ProcessGraphEdge {
    source?: string;
    target?: string;
    source_node_id?: string;
    target_node_id?: string;
    edge_type?: string;
    decision_condition?: string;
    is_rework?: boolean;
}

export type StepTierOverlay = StepOverlayItem;

export interface ProcessMapExtraView {
    id: string;
    label: string;
    render: () => React.ReactNode;
}

function FlowViewportSync({
    direction,
    viewportRef,
}: {
    direction: 'LR' | 'TB';
    viewportRef: React.MutableRefObject<Viewport | null>;
}) {
    const { fitView, setViewport, getViewport } = useReactFlow();
    const prevDirRef = useRef<'LR' | 'TB'>(direction);

    useEffect(() => {
        const saved = viewportRef.current;
        const raf = requestAnimationFrame(() => {
            if (saved) {
                setViewport(saved, { duration: 0 });
            } else {
                fitView({ padding: 0.14, duration: 0 });
            }
        });
        return () => {
            cancelAnimationFrame(raf);
            viewportRef.current = getViewport();
        };
    }, [fitView, getViewport, setViewport, viewportRef]);

    useEffect(() => {
        if (prevDirRef.current === direction) return;
        prevDirRef.current = direction;
        const raf = requestAnimationFrame(() => {
            fitView({ padding: 0.14, duration: 220 });
        });
        return () => cancelAnimationFrame(raf);
    }, [direction, fitView]);

    return null;
}

function CompactStepNode({ data }: { data: Record<string, unknown> }) {
    const color = String(data.color || '#6366f1');
    const isBottleneck = Boolean(data.isBottleneck);
    const isSpof = Boolean(data.isSpof);
    const isCriticalPath = Boolean(data.isCriticalPath);
    const isAutomated = Boolean(data.automated);
    const rpn = typeof data.rpn === 'number' ? data.rpn : 0;
    const tier = data.tier ? String(data.tier) : '';
    const va = data.va ? String(data.va) : '';
    const vaStyle = va ? VA_BADGE_COLORS[va] || { bg: 'rgba(148,163,184,0.2)', fg: '#cbd5e1' } : null;
    const dur = Number(data.duration_min ?? 0);
    const wait = Number(data.wait_min ?? 0);
    const isVertical = data.direction === 'TB';

    const borderColor = isCriticalPath ? '#38bdf8' : color;
    const boxShadow = isCriticalPath
        ? '0 0 14px rgba(56, 189, 248, 0.42)'
        : isBottleneck
          ? '0 0 12px rgba(239, 68, 68, 0.42)'
          : '0 3px 10px rgba(0, 0, 0, 0.42)';

    return (
        <div
            style={{
                position: 'relative',
                width: 192,
                padding: '8px 10px',
                borderRadius: 9,
                background: '#131724',
                border: `1.5px ${tier === 'ELIMINATE' ? 'dashed' : 'solid'} ${borderColor}`,
                boxShadow,
                color: '#f8fafc',
                transition: 'box-shadow 0.18s ease',
            }}
        >
            <Handle
                type="target"
                position={isVertical ? Position.Top : Position.Left}
                style={{ width: 7, height: 7, background: borderColor, border: '1px solid #0a0c10' }}
            />
            <Handle
                type="source"
                position={isVertical ? Position.Bottom : Position.Right}
                style={{ width: 7, height: 7, background: borderColor, border: '1px solid #0a0c10' }}
            />

            {/* Floating top-right status pills (Swimlane Visual DNA) */}
            {(isBottleneck || isSpof || rpn >= 40) && (
                <div
                    style={{
                        position: 'absolute',
                        top: -9,
                        right: -6,
                        display: 'flex',
                        gap: 4,
                    }}
                >
                    {isBottleneck && (
                        <span
                            style={{
                                background: '#ef4444',
                                color: '#fff',
                                borderRadius: '999px',
                                fontSize: 8.5,
                                fontWeight: 800,
                                padding: '1px 5px',
                                border: '1px solid #0f172a',
                            }}
                        >
                            🔥 TOC
                        </span>
                    )}
                    {isSpof && !isBottleneck && (
                        <span
                            style={{
                                background: '#f59e0b',
                                color: '#0f172a',
                                borderRadius: '999px',
                                fontSize: 8.5,
                                fontWeight: 800,
                                padding: '1px 5px',
                                border: '1px solid #0f172a',
                            }}
                        >
                            💥 SPOF
                        </span>
                    )}
                    {rpn >= 40 && (
                        <span
                            style={{
                                background: rpn >= 80 ? '#dc2626' : '#d97706',
                                color: '#fff',
                                borderRadius: '999px',
                                fontSize: 8.5,
                                fontWeight: 800,
                                padding: '1px 5px',
                                border: '1px solid #0f172a',
                            }}
                        >
                            ⚠ {rpn}
                        </span>
                    )}
                </div>
            )}

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontSize: 13 }}>{String(data.icon || '⚙️')}</span>
                <div
                    style={{
                        fontSize: 10.5,
                        fontWeight: 700,
                        lineHeight: 1.22,
                        overflow: 'hidden',
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                    }}
                    title={String(data.name || '')}
                >
                    {String(data.name || '')}
                </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, fontSize: 9, color: '#94a3b8' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, overflow: 'hidden', maxWidth: 112 }}>
                    {va && vaStyle && (
                        <span style={{ padding: '1px 5px', borderRadius: 4, background: vaStyle.bg, color: vaStyle.fg, fontSize: 8.5, fontWeight: 800 }}>
                            {va}
                        </span>
                    )}
                    {isAutomated && (
                        <span style={{ color: '#34d399', fontWeight: 700, fontSize: 8.5 }}>⚡Auto</span>
                    )}
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {String(data.role_lane || 'Ops')}
                    </span>
                </span>
                <span>
                    {dur}m · ⏳{wait}m
                </span>
            </div>

            {tier && (
                <div
                    style={{
                        marginTop: 4,
                        fontSize: 8.5,
                        fontWeight: 800,
                        color,
                        textTransform: 'uppercase',
                        letterSpacing: '0.03em',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                    }}
                >
                    {tier.replace(/_/g, ' ')}
                </div>
            )}
        </div>
    );
}

const COMPACT_NODE_TYPES = { step: CompactStepNode };

export function ProcessFlowCanvas({
    processName,
    status,
    rawNodes,
    rawEdges,
    stepOverlays = [],
    lastAnalysis = null,
    extraViews = [],
    groupFlowViews = false,
}: {
    processName: string;
    status?: string;
    rawNodes: ProcessGraphNode[];
    rawEdges: ProcessGraphEdge[];
    stepOverlays?: StepTierOverlay[];
    lastAnalysis?: ProcessAnalysisOverlay | null;
    extraViews?: ProcessMapExtraView[];
    groupFlowViews?: boolean;
}) {
    const [activeView, setActiveView] = useState<string>('swimlane');
    const [flowDirection, setFlowDirection] = useState<'LR' | 'TB'>('LR');
    const [flowExpanded, setFlowExpanded] = useState<boolean>(false);
    const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
    const flowDialogRef = useRef<HTMLDialogElement | null>(null);
    const flowExpandBtnRef = useRef<HTMLButtonElement | null>(null);
    const flowViewportRef = useRef<Viewport | null>(null);
    const flowDialogTitleId = useId();

    useEffect(() => {
        const dlg = flowDialogRef.current;
        if (!flowExpanded || !dlg) return;
        if (!dlg.open) {
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
        }
        const onClose = () => {
            dlg.returnValue = '';
            setFlowExpanded(false);
            requestAnimationFrame(() => flowExpandBtnRef.current?.focus());
        };
        dlg.addEventListener('close', onClose, { once: true });
        return () => dlg.removeEventListener('close', onClose);
    }, [flowExpanded]);

    const mapNodes: MapNodeItem[] = useMemo(
        () =>
            rawNodes.map((n, i) => ({
                id: String(n.id || `step_${i}`),
                name: String(n.name || n.id || `Step ${i + 1}`),
                type: n.type || 'service',
                role_lane: n.role_lane || 'Operations',
                actor_subject: n.actor_subject,
                lane_type: n.lane_type,
                stage_layer: n.stage_layer,
                duration_min: n.duration_min ?? 0,
                wait_min: n.wait_min ?? 0,
                critical: Boolean(n.critical),
                automated: Boolean(n.automated),
            })),
        [rawNodes]
    );

    const mapEdges: MapEdgeItem[] = useMemo(
        () =>
            rawEdges
                .map((e, idx) => ({
                    id: `pe_${idx}_${e.source || e.source_node_id || ''}_${e.target || e.target_node_id || ''}`,
                    source: String(e.source || e.source_node_id || ''),
                    target: String(e.target || e.target_node_id || ''),
                    edge_type: e.edge_type || 'data_flow',
                    decision_condition: e.decision_condition,
                    is_rework: Boolean(e.is_rework),
                }))
                .filter(e => e.source && e.target && e.source !== e.target),
        [rawEdges]
    );

    const compactLayout = useMemo(() => {
        const overlayMap = new Map(stepOverlays.map(o => [o.node_id, o]));
        const criticalPathSet = new Set(lastAnalysis?.critical_path_nodes ?? []);
        const spofSet = new Set(
            (lastAnalysis?.spof_nodes ?? [])
                .map(s => String(s.node_id || s.id || ''))
                .filter(Boolean)
        );
        const g = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
        const nodeW = 192;
        const nodeH = 92;
        g.setGraph({
            rankdir: flowDirection,
            ranksep: flowDirection === 'TB' ? 56 : 72,
            nodesep: flowDirection === 'TB' ? 38 : 30,
        });

        const isToBe = status === 'to_be_designed' || status === 'automated';
        const baseNodes: Node[] = mapNodes.map((n, i) => {
            const ov = overlayMap.get(n.id);
            const tier = ov?.recommended_tier || '';
            const defaultColor = isToBe ? '#10b981' : '#6366f1';
            const color = tier ? TIER_COLORS[tier] || defaultColor : defaultColor;
            g.setNode(n.id, { width: nodeW, height: nodeH });
            return {
                id: n.id,
                type: 'step',
                position: { x: i * 220, y: 40 },
                targetPosition: flowDirection === 'TB' ? Position.Top : Position.Left,
                sourcePosition: flowDirection === 'TB' ? Position.Bottom : Position.Right,
                data: {
                    name: n.name,
                    icon: NODE_TYPE_ICONS[String(n.type || 'service')] || '⚙️',
                    role_lane: n.role_lane || 'Operations',
                    duration_min: n.duration_min ?? 0,
                    wait_min: n.wait_min ?? 0,
                    automated: Boolean(n.automated),
                    tier,
                    va: ov?.va_classification || '',
                    rpn: ov?.rpn ?? 0,
                    isBottleneck: Boolean(ov?.is_toc_bottleneck || n.critical),
                    isSpof: spofSet.has(n.id),
                    isCriticalPath: criticalPathSet.has(n.id),
                    direction: flowDirection,
                    color,
                },
            };
        });

        const nodeIds = new Set(baseNodes.map(n => n.id));
        const baseEdges: Edge[] = [];
        mapEdges.forEach((e, idx) => {
            if (nodeIds.has(e.source) && nodeIds.has(e.target)) {
                g.setEdge(e.source, e.target);
                const isCritEdge = criticalPathSet.has(e.source) && criticalPathSet.has(e.target);
                const isRework = Boolean(e.is_rework);
                const stroke = isRework
                    ? '#ef4444'
                    : isCritEdge
                      ? '#38bdf8'
                      : isToBe
                        ? '#10b981'
                        : '#6366f1';
                baseEdges.push({
                    id: `compact_e_${idx}_${e.source}_${e.target}`,
                    source: e.source,
                    target: e.target,
                    type: 'smoothstep',
                    animated: isRework || isCritEdge || isToBe,
                    label: isRework ? '↩ Rework' : e.decision_condition || undefined,
                    labelStyle: { fill: stroke, fontSize: 9.5, fontWeight: 700 },
                    labelBgStyle: { fill: 'rgba(10, 12, 18, 0.92)', fillOpacity: 0.92 },
                    labelBgPadding: [5, 3],
                    labelBgBorderRadius: 8,
                    style: {
                        stroke,
                        strokeWidth: isCritEdge ? 2.6 : isRework ? 2.2 : 1.8,
                        strokeDasharray: isRework ? '6,4' : undefined,
                    },
                    markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
                });
            }
        });

        if (baseNodes.length > 0) {
            dagre.layout(g);
            for (const n of baseNodes) {
                const pos = g.node(n.id);
                if (pos) n.position = { x: pos.x - nodeW / 2, y: pos.y - nodeH / 2 };
            }
        }
        return { nodes: baseNodes, edges: baseEdges };
    }, [mapNodes, mapEdges, stepOverlays, status, lastAnalysis, flowDirection]);

    if (mapNodes.length === 0) return null;

    const flowViews = [
        { id: 'swimlane', label: '🏊 Swimlanes (H/V + BPMN)' },
        { id: 'compact', label: '🗺️ Flow Graph (LR/TB)' },
        { id: 'blast', label: '💥 Blast Radius & SPOF' },
    ];
    const allTabs = [
        ...(groupFlowViews ? [{ id: 'flow', label: 'Process flow' }] : flowViews),
        ...extraViews.map(v => ({ id: v.id, label: v.label })),
    ];

    const isFlowView = flowViews.some(view => view.id === activeView);
    const safeActiveView = isFlowView || allTabs.some(t => t.id === activeView) ? activeView : 'swimlane';
    const activeTab = groupFlowViews && flowViews.some(view => view.id === safeActiveView) ? 'flow' : safeActiveView;

    const handleTabKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
        e.preventDefault();
        const nextIdx =
            e.key === 'Home'
                ? 0
                : e.key === 'End'
                  ? allTabs.length - 1
                  : (idx + (e.key === 'ArrowRight' ? 1 : -1) + allTabs.length) % allTabs.length;
        const next = allTabs[nextIdx].id;
        setActiveView(next === 'flow' ? 'swimlane' : next);
        tabRefs.current[nextIdx]?.focus();
        tabRefs.current[nextIdx]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    };

    const activeExtra = extraViews.find(v => v.id === safeActiveView);

    const flowToolbar = (
        <div
            style={{
                padding: '7px 12px',
                background: 'var(--color-bg-tertiary)',
                borderBottom: '1px solid var(--color-border)',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                fontSize: 11.5,
            }}
        >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <strong>🗺️ {processName} — Flow Graph ({flowDirection})</strong>
                <span className="badge badge--neutral tabular-nums" style={{ fontSize: 10 }}>
                    {compactLayout.nodes.length} steps · {compactLayout.edges.length} connections
                </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <div className="segmented-control" style={{ padding: '2px' }} role="group" aria-label="Flow direction">
                    <button
                        type="button"
                        className={`segmented-control__btn ${flowDirection === 'LR' ? 'segmented-control__btn--active' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 10.5 }}
                        aria-pressed={flowDirection === 'LR'}
                        onClick={() => setFlowDirection('LR')}
                    >
                        ↔ LR
                    </button>
                    <button
                        type="button"
                        className={`segmented-control__btn ${flowDirection === 'TB' ? 'segmented-control__btn--active' : ''}`}
                        style={{ padding: '2px 8px', fontSize: 10.5 }}
                        aria-pressed={flowDirection === 'TB'}
                        onClick={() => setFlowDirection('TB')}
                    >
                        ↕ TB
                    </button>
                </div>
                {!flowExpanded && (
                    <button
                        ref={flowExpandBtnRef}
                        type="button"
                        className="btn btn--secondary btn--sm"
                        style={{ fontSize: 10.5, padding: '3px 9px' }}
                        onClick={() => setFlowExpanded(true)}
                        title="Expand LR/TB Flow Graph fullscreen (Esc to exit)"
                    >
                        <Maximize2 size={11} aria-hidden="true" /> Expand
                    </button>
                )}
            </div>
        </div>
    );

    const renderCompactGraph = (canvasHeight: number | string) => (
        <div style={{ width: '100%', height: canvasHeight, background: '#0a0c12', position: 'relative' }}>
            <ReactFlowProvider>
                <ReactFlow
                    nodes={compactLayout.nodes}
                    edges={compactLayout.edges}
                    nodeTypes={COMPACT_NODE_TYPES}
                    onMoveEnd={(_, vp) => {
                        flowViewportRef.current = vp;
                    }}
                    fitView
                    fitViewOptions={{ padding: 0.14 }}
                    minZoom={0.2}
                    nodesConnectable={false}
                    proOptions={{ hideAttribution: true }}
                >
                    <FlowViewportSync direction={flowDirection} viewportRef={flowViewportRef} />
                    <Background color="#1e293b" gap={18} />
                    <Controls
                        showInteractive={false}
                        style={{
                            transform: 'scale(0.88)',
                            transformOrigin: 'bottom left',
                        }}
                    />
                    <MiniMap
                        style={{
                            width: 128,
                            height: 78,
                            background: '#0b1726',
                            border: '1px solid var(--color-border)',
                            borderRadius: 6,
                        }}
                        nodeColor={n => String(n.data?.color || '#8ccbe9')}
                        maskColor="rgba(4,13,23,0.74)"
                    />
                </ReactFlow>
            </ReactFlowProvider>
        </div>
    );

    return (
        <div
            className="card glass-panel"
            style={{ padding: 0, overflow: 'hidden', border: '1px solid var(--color-border)' }}
        >
            {/* Unified Multi-View Header + Accessible Single-Row Tablist */}
            <div
                style={{
                    padding: '8px 12px',
                    background: 'var(--color-bg-secondary)',
                    borderBottom: '1px solid var(--color-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span className="badge badge--informs" style={{ fontSize: 10 }}>
                        {status === 'to_be_designed' || status === 'automated' ? '✨ To-Be' : '📐 As-Is'}
                    </span>
                    <strong style={{ fontSize: 12.5 }}>{processName}</strong>
                </div>

                <div
                    role="tablist"
                    aria-label="Process map views"
                    className="nexus-view-tablist"
                >
                    {allTabs.map((t, idx) => (
                        <button
                            key={t.id}
                            ref={el => {
                                tabRefs.current[idx] = el;
                            }}
                            type="button"
                            role="tab"
                            id={`proc-map-tab-${t.id}`}
                            aria-selected={activeTab === t.id}
                            tabIndex={activeTab === t.id ? 0 : -1}
                            className="nexus-view-tab"
                            onClick={ev => {
                                setActiveView(t.id === 'flow' ? 'swimlane' : t.id);
                                ev.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
                            }}
                            onKeyDown={ev => handleTabKeyDown(ev, idx)}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Active Tab Panel */}
            <div role="tabpanel" aria-labelledby={`proc-map-tab-${activeTab}`}>
                {groupFlowViews && activeTab === 'flow' && (
                    <div className="toolbar" role="group" aria-label="Flow display">
                        {flowViews.map(view => (
                            <button type="button" className={`btn btn--sm ${safeActiveView === view.id ? 'btn--primary' : 'btn--secondary'}`}
                                key={view.id} aria-pressed={safeActiveView === view.id} onClick={() => setActiveView(view.id)}>
                                {view.label}
                            </button>
                        ))}
                    </div>
                )}
                {safeActiveView === 'swimlane' && (
                    <SwimlaneCanvas
                        title={`${processName} — Swimlane Flowchart`}
                        status={status}
                        rawNodes={mapNodes}
                        rawEdges={mapEdges}
                        stepOverlays={stepOverlays}
                        analysis={lastAnalysis}
                        height={420}
                    />
                )}

                {safeActiveView === 'blast' && (
                    <SwimlaneCanvas
                        title={`${processName} — Click any step to trace Blast Radius & SPOF`}
                        subtitle="Click a node to highlight all downstream impacted steps"
                        status={status}
                        rawNodes={mapNodes}
                        rawEdges={mapEdges}
                        stepOverlays={stepOverlays}
                        analysis={lastAnalysis}
                        enableBlastClick
                        height={420}
                    />
                )}

                {safeActiveView === 'compact' &&
                    (typeof ResizeObserver === 'undefined' ? (
                        <div style={{ padding: '12px 14px', fontSize: 12 }}>
                            🗺️ Flow Map ({processName}):{' '}
                            {compactLayout.nodes.map(n => String(n.data.name)).join(' → ')}
                        </div>
                    ) : (
                        <>
                            {flowToolbar}
                            {flowExpanded ? (
                                <div
                                    style={{
                                        height: 420,
                                        background: '#0a0c12',
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        color: 'var(--color-text-muted)',
                                        fontSize: 12,
                                    }}
                                >
                                    Viewing Flow Graph ({flowDirection}) in Expanded Mode (press Esc to return)
                                </div>
                            ) : (
                                renderCompactGraph(420)
                            )}
                            <dialog
                                ref={flowDialogRef}
                                className="nexus-fullscreen-dialog"
                                aria-labelledby={flowDialogTitleId}
                            >
                                {flowExpanded && (
                                    <>
                                        <div className="nexus-fullscreen-dialog__bar">
                                            <h1 id={flowDialogTitleId} className="nexus-confirm-dialog__title" style={{ fontSize: '1rem' }}>
                                                🗺️ {processName} — Expanded Flow Viewer ({flowDirection})
                                            </h1>
                                            <form method="dialog">
                                                <button type="submit" value="close" className="btn btn--secondary btn--sm" autoFocus>
                                                    <X size={13} aria-hidden="true" /> Close (Esc)
                                                </button>
                                            </form>
                                        </div>
                                        {flowToolbar}
                                        <div className="nexus-fullscreen-dialog__body">
                                            {renderCompactGraph('100%')}
                                        </div>
                                    </>
                                )}
                            </dialog>
                        </>
                    ))}

                {activeExtra && activeExtra.render()}
            </div>
        </div>
    );
}
