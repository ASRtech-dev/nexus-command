// ============================================================
// Nexus Command — Interactive Swimlane Flowchart Canvas (@xyflow/react v12)
// Supports Horizontal/Vertical lanes, BPMN 2.0 Overlay, Handoffs,
// Critical Path, Rework Loops, VA/NVA badges, Inspector & Fullscreen
// ============================================================

import '@xyflow/react/dist/style.css';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
    Background,
    BaseEdge,
    Controls,
    EdgeLabelRenderer,
    Handle,
    MiniMap,
    Position,
    ReactFlow,
    ReactFlowProvider,
    getSmoothStepPath,
    useReactFlow,
    type EdgeProps,
    type Viewport,
} from '@xyflow/react';
import { Maximize2, X } from 'lucide-react';
import { buildSwimlaneLayout } from './swimlaneLayout';
import {
    LANE_TYPE_META,
    VA_BADGE_COLORS,
    type LaneType,
    type MapEdgeItem,
    type MapNodeItem,
    type ProcessAnalysisOverlay,
    type StepOverlayItem,
    type SwimlaneOrientation,
} from './types';

function LaneBandNode({ data }: { data: Record<string, unknown> }) {
    const orientation = (data.orientation as SwimlaneOrientation) || 'H';
    const isH = orientation === 'H';
    const accent = String(data.accent || '#818cf8');
    const bgTint = String(data.bgTint || 'rgba(99,102,241,0.08)');
    const headerW = Number(data.headerWidth ?? 168);
    const headerH = Number(data.headerHeight ?? 54);

    return (
        <div
            style={{
                width: '100%',
                height: '100%',
                borderRadius: 10,
                background: bgTint,
                border: `1px solid ${accent}40`,
                display: 'flex',
                flexDirection: isH ? 'row' : 'column',
                overflow: 'hidden',
                pointerEvents: 'none',
            }}
        >
            <div
                style={{
                    width: isH ? headerW : '100%',
                    height: isH ? '100%' : headerH,
                    flexShrink: 0,
                    background: 'rgba(15, 23, 42, 0.86)',
                    borderRight: isH ? `2px solid ${accent}88` : 'none',
                    borderBottom: isH ? 'none' : `2px solid ${accent}88`,
                    padding: '10px 12px',
                    display: 'flex',
                    flexDirection: isH ? 'column' : 'row',
                    justifyContent: isH ? 'center' : 'space-between',
                    alignItems: isH ? 'flex-start' : 'center',
                    gap: 4,
                }}
            >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
                    <span style={{ fontSize: 15 }}>{String(data.icon || '👤')}</span>
                    <strong
                        style={{
                            fontSize: 11.5,
                            color: '#f8fafc',
                            lineHeight: 1.2,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: isH ? 'normal' : 'nowrap',
                        }}
                    >
                        {String(data.lane || 'Operations')}
                    </strong>
                </div>
                <div style={{ fontSize: 9.5, color: '#94a3b8', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    <span style={{ color: accent, fontWeight: 700 }}>{String(data.stepCount ?? 0)} steps</span>
                    <span>· {String(data.totalTouchMin ?? 0)}m touch</span>
                    {Number(data.totalWaitMin ?? 0) > 0 && <span>· ⏳{String(data.totalWaitMin)}m</span>}
                </div>
            </div>
        </div>
    );
}

function ProcessStepCardNode({ data, selected }: { data: Record<string, unknown>; selected?: boolean }) {
    const color = String(data.color || '#6366f1');
    const isBottleneck = Boolean(data.isBottleneck);
    const isSpof = Boolean(data.isSpof);
    const isCriticalPath = Boolean(data.isCriticalPath);
    const isBlastSource = Boolean(data.isBlastSource);
    const isBlastImpacted = Boolean(data.isBlastImpacted);
    const dimmed = Boolean(data.dimmed);
    const tier = String(data.tier || '');
    const va = String(data.va || '');
    const rpn = data.rpn !== undefined && data.rpn !== null ? Number(data.rpn) : null;
    const dur = Number(data.duration_min ?? 0);
    const wait = Number(data.wait_min ?? 0);
    const isH = ((data.orientation as SwimlaneOrientation) || 'H') === 'H';
    const vaStyle = va ? VA_BADGE_COLORS[va] || { bg: 'rgba(148,163,184,0.2)', fg: '#cbd5e1' } : null;

    const borderColor = isBlastImpacted
        ? '#ef4444'
        : isBlastSource
          ? '#f59e0b'
          : selected
            ? '#f8fafc'
            : isCriticalPath
              ? '#38bdf8'
              : color;

    return (
        <div
            style={{
                position: 'relative',
                width: 192,
                padding: '8px 10px',
                borderRadius: 9,
                background: '#131724',
                border: `1.5px ${tier === 'ELIMINATE' || isBlastImpacted ? 'dashed' : 'solid'} ${borderColor}`,
                boxShadow: isCriticalPath
                    ? '0 0 14px rgba(56, 189, 248, 0.45)'
                    : isBottleneck
                      ? '0 0 12px rgba(239, 68, 68, 0.42)'
                      : '0 3px 10px rgba(0, 0, 0, 0.42)',
                color: '#f8fafc',
                opacity: dimmed ? 0.24 : 1,
                cursor: 'pointer',
                transition: 'opacity 0.18s ease, box-shadow 0.18s ease',
            }}
        >
            <Handle
                type="target"
                position={isH ? Position.Left : Position.Top}
                style={{ width: 7, height: 7, background: borderColor, border: '1px solid #0a0c10' }}
            />
            <Handle
                type="source"
                position={isH ? Position.Right : Position.Bottom}
                style={{ width: 7, height: 7, background: borderColor, border: '1px solid #0a0c10' }}
            />

            {/* Floating top-right badges (TOC / SPOF / RPN) */}
            <div style={{ position: 'absolute', top: -9, right: -6, display: 'flex', gap: 3 }}>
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
                {rpn !== null && rpn >= 40 && (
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

            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
                <span style={{ fontSize: 13, flexShrink: 0 }}>{String(data.icon || '⚙️')}</span>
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

            <div
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginTop: 6,
                    fontSize: 9,
                    color: '#94a3b8',
                    gap: 4,
                }}
            >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    {va && vaStyle && (
                        <span
                            style={{
                                padding: '1px 5px',
                                borderRadius: 4,
                                background: vaStyle.bg,
                                color: vaStyle.fg,
                                fontWeight: 800,
                                fontSize: 8.5,
                            }}
                        >
                            {va}
                        </span>
                    )}
                    {Boolean(data.automated) && (
                        <span style={{ color: '#34d399', fontWeight: 700 }} title="Automated">
                            ⚡Auto
                        </span>
                    )}
                </span>
                <span>
                    {dur > 0 || wait > 0 ? `${dur}m · ⏳${wait}m` : String(data.type || '')}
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

function BpmnEventNode({ data }: { data: Record<string, unknown> }) {
    const isStart = data.kind === 'start';
    const isH = ((data.orientation as SwimlaneOrientation) || 'H') === 'H';
    const color = isStart ? '#10b981' : '#ef4444';
    return (
        <div
            style={{
                width: 44,
                height: 44,
                borderRadius: '50%',
                background: isStart ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.18)',
                border: isStart ? `2.5px solid ${color}` : `4px double ${color}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color,
                fontSize: 9.5,
                fontWeight: 800,
            }}
            title={isStart ? 'BPMN Start Event' : 'BPMN End Event'}
        >
            {!isStart && (
                <Handle
                    type="target"
                    position={isH ? Position.Left : Position.Top}
                    style={{ width: 6, height: 6, background: color }}
                />
            )}
            {isStart ? '▶' : '■'}
            {isStart && (
                <Handle
                    type="source"
                    position={isH ? Position.Right : Position.Bottom}
                    style={{ width: 6, height: 6, background: color }}
                />
            )}
        </div>
    );
}

function BpmnGatewayNode({ data }: { data: Record<string, unknown> }) {
    const isH = ((data.orientation as SwimlaneOrientation) || 'H') === 'H';
    return (
        <div
            style={{
                width: 42,
                height: 42,
                position: 'relative',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
            }}
            title="BPMN Exclusive Gateway (XOR Decision)"
        >
            <Handle
                type="target"
                position={isH ? Position.Left : Position.Top}
                style={{ width: 6, height: 6, background: '#f59e0b' }}
            />
            <div
                style={{
                    width: 30,
                    height: 30,
                    transform: 'rotate(45deg)',
                    background: 'rgba(245,158,11,0.18)',
                    border: '2px solid #f59e0b',
                    borderRadius: 4,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                <span style={{ transform: 'rotate(-45deg)', color: '#fbbf24', fontSize: 12, fontWeight: 900 }}>
                    ×
                </span>
            </div>
            <Handle
                type="source"
                position={isH ? Position.Right : Position.Bottom}
                style={{ width: 6, height: 6, background: '#f59e0b' }}
            />
        </div>
    );
}

function SmartHandoffEdge(props: EdgeProps) {
    const { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, style, markerEnd, data } = props;
    const [edgePath, labelX, labelY] = getSmoothStepPath({
        sourceX,
        sourceY,
        sourcePosition,
        targetX,
        targetY,
        targetPosition,
        borderRadius: 10,
    });
    const badgeLabel = String(data?.badgeLabel || '');
    const badgeColor = String(data?.badgeColor || '#f59e0b');

    return (
        <>
            <BaseEdge path={edgePath} markerEnd={markerEnd} style={style} />
            {badgeLabel && (
                <EdgeLabelRenderer>
                    <div
                        style={{
                            position: 'absolute',
                            transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
                            pointerEvents: 'none',
                            background: 'rgba(10, 12, 18, 0.92)',
                            border: `1px solid ${badgeColor}88`,
                            color: badgeColor,
                            fontSize: 9,
                            fontWeight: 800,
                            padding: '1px 6px',
                            borderRadius: 999,
                            whiteSpace: 'nowrap',
                        }}
                    >
                        {badgeLabel}
                    </div>
                </EdgeLabelRenderer>
            )}
        </>
    );
}

const SWIMLANE_NODE_TYPES = {
    laneBand: LaneBandNode,
    processStep: ProcessStepCardNode,
    bpmnEvent: BpmnEventNode,
    bpmnGateway: BpmnGatewayNode,
};

const SWIMLANE_EDGE_TYPES = {
    smartHandoff: SmartHandoffEdge,
};

export interface SwimlaneCanvasProps {
    title: string;
    subtitle?: string;
    status?: string;
    rawNodes: MapNodeItem[];
    rawEdges: MapEdgeItem[];
    stepOverlays?: StepOverlayItem[];
    analysis?: ProcessAnalysisOverlay | null;
    defaultOrientation?: SwimlaneOrientation;
    defaultBpmnOverlay?: boolean;
    height?: number;
    enableBlastClick?: boolean;
    onSelectNodeExternal?: (nodeId: string | null) => void;
    externalSelectedId?: string | null;
    blastSourceId?: string | null;
    blastImpactedIds?: Set<string>;
}

function SwimlaneViewportSync({
    orientation,
    viewportRef,
}: {
    orientation: SwimlaneOrientation;
    viewportRef: React.MutableRefObject<Viewport | null>;
}) {
    const { fitView, setViewport, getViewport } = useReactFlow();
    const prevOrientationRef = useRef<SwimlaneOrientation>(orientation);

    // Restore saved viewport when toggling Expand/Collapse, or fit cleanly on first mount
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

    // Auto-refit smoothly ONLY when toggling H <-> V orientation
    useEffect(() => {
        if (prevOrientationRef.current === orientation) return;
        prevOrientationRef.current = orientation;
        const raf = requestAnimationFrame(() => {
            fitView({ padding: 0.14, duration: 220 });
        });
        return () => cancelAnimationFrame(raf);
    }, [orientation, fitView]);

    return null;
}

export function SwimlaneCanvas({
    title,
    subtitle,
    status,
    rawNodes,
    rawEdges,
    stepOverlays = [],
    analysis = null,
    defaultOrientation = 'H',
    defaultBpmnOverlay = false,
    height = 420,
    enableBlastClick = false,
    onSelectNodeExternal,
    externalSelectedId,
    blastSourceId = null,
    blastImpactedIds,
}: SwimlaneCanvasProps) {
    const [orientation, setOrientation] = useState<SwimlaneOrientation>(defaultOrientation);
    const [showBpmn, setShowBpmn] = useState<boolean>(defaultBpmnOverlay);
    const [showHandoffs, setShowHandoffs] = useState<boolean>(true);
    const [showCriticalPath, setShowCriticalPath] = useState<boolean>(true);
    const [showVaAndTiers, setShowVaAndTiers] = useState<boolean>(true);
    const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);
    const [localBlastId, setLocalBlastId] = useState<string | null>(null);
    const [fullscreenOpen, setFullscreenOpen] = useState<boolean>(false);
    const fsDialogRef = useRef<HTMLDialogElement | null>(null);
    const expandBtnRef = useRef<HTMLButtonElement | null>(null);
    const viewportRef = useRef<Viewport | null>(null);
    const fsTitleId = useId();

    const selectedNodeId = externalSelectedId !== undefined ? externalSelectedId : localSelectedId;

    // Helper to normalize blast_radius_by_node entries (backend returns string[], UI/tests may pass object)
    const resolveBlastEntry = (nodeId: string) => {
        const entry = analysis?.blast_radius_by_node?.[nodeId];
        if (!entry) return null;
        if (Array.isArray(entry)) {
            const denom = Math.max(1, rawNodes.length - 1);
            return {
                impactedNodes: entry,
                impactedCount: entry.length,
                blastRadiusPct: rawNodes.length > 1 ? Math.round((entry.length / denom) * 100) : 0,
            };
        }
        const nodesArr = entry.impacted_nodes ?? [];
        const cnt = entry.impacted_count ?? nodesArr.length;
        const denom = Math.max(1, rawNodes.length - 1);
        const pct =
            entry.blast_radius_pct ??
            (rawNodes.length > 1 ? Math.round((cnt / denom) * 100) : 0);
        return { impactedNodes: nodesArr, impactedCount: cnt, blastRadiusPct: pct };
    };

    // Derive blast radius impact when local click-to-blast is enabled
    const effectiveBlastSource = blastSourceId ?? (enableBlastClick ? localBlastId : null);
    const effectiveBlastImpacted = useMemo(() => {
        if (blastImpactedIds) return blastImpactedIds;
        if (!effectiveBlastSource) return undefined;
        const entry = analysis?.blast_radius_by_node?.[effectiveBlastSource];
        if (Array.isArray(entry)) return new Set(entry);
        if (entry?.impacted_nodes) return new Set(entry.impacted_nodes);
        // BFS downstream fallback directly from rawEdges
        const visited = new Set<string>();
        const queue = [effectiveBlastSource];
        while (queue.length > 0) {
            const cur = queue.shift()!;
            for (const e of rawEdges) {
                if (e.source === cur && !visited.has(e.target) && e.target !== effectiveBlastSource) {
                    visited.add(e.target);
                    queue.push(e.target);
                }
            }
        }
        return visited;
    }, [blastImpactedIds, effectiveBlastSource, analysis, rawEdges]);

    const layout = useMemo(
        () =>
            buildSwimlaneLayout(rawNodes, rawEdges, stepOverlays, analysis, {
                orientation,
                showBpmnOverlay: showBpmn,
                highlightHandoffs: showHandoffs,
                highlightCriticalPath: showCriticalPath,
                showVaAndTiers,
                status,
                blastSourceId: effectiveBlastSource,
                blastImpactedIds: effectiveBlastImpacted,
            }),
        [
            rawNodes,
            rawEdges,
            stepOverlays,
            analysis,
            orientation,
            showBpmn,
            showHandoffs,
            showCriticalPath,
            showVaAndTiers,
            status,
            effectiveBlastSource,
            effectiveBlastImpacted,
        ]
    );

    const selectedRawNode = useMemo(
        () => rawNodes.find(n => String(n.id) === selectedNodeId) || null,
        [rawNodes, selectedNodeId]
    );
    const selectedOverlay = useMemo(
        () => stepOverlays.find(o => o.node_id === selectedNodeId) || null,
        [stepOverlays, selectedNodeId]
    );
    const selectedIncoming = useMemo(
        () => rawEdges.filter(e => e.target === selectedNodeId),
        [rawEdges, selectedNodeId]
    );
    const selectedOutgoing = useMemo(
        () => rawEdges.filter(e => e.source === selectedNodeId),
        [rawEdges, selectedNodeId]
    );

    useEffect(() => {
        const dlg = fsDialogRef.current;
        if (!fullscreenOpen || !dlg) return;
        if (!dlg.open) {
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
        }
        const onClose = () => {
            dlg.returnValue = '';
            setFullscreenOpen(false);
            requestAnimationFrame(() => expandBtnRef.current?.focus());
        };
        dlg.addEventListener('close', onClose, { once: true });
        return () => dlg.removeEventListener('close', onClose);
    }, [fullscreenOpen]);

    const handleNodeClick = (nodeId: string) => {
        if (nodeId.startsWith('lane_band_') || nodeId.startsWith('__bpmn_')) return;
        const nextId = selectedNodeId === nodeId ? null : nodeId;
        if (onSelectNodeExternal) onSelectNodeExternal(nextId);
        else setLocalSelectedId(nextId);
        if (enableBlastClick) {
            setLocalBlastId(prev => (prev === nodeId ? null : nodeId));
        }
    };

    const toolbarControls = (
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
                <strong>🏊 {title}</strong>
                {subtitle && <span className="text-xs text-muted">{subtitle}</span>}
                <span className="badge badge--neutral" style={{ fontSize: 10 }}>
                    {layout.lanes.length} lanes · {rawNodes.length} steps · ⇄ {layout.crossLaneHandoffs} handoffs
                </span>
                {layout.reworkEdgesCount > 0 && (
                    <span className="badge badge--danger" style={{ fontSize: 10 }}>
                        ↩ {layout.reworkEdgesCount} rework
                    </span>
                )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                    onClick={() => setOrientation(o => (o === 'H' ? 'V' : 'H'))}
                    title="Toggle Horizontal vs Vertical Swimlanes"
                >
                    {orientation === 'H' ? '↔ Horizontal' : '↕ Vertical'}
                </button>
                <button
                    type="button"
                    className={`btn btn--sm ${showBpmn ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                    onClick={() => setShowBpmn(v => !v)}
                    title="Toggle BPMN 2.0 Start/End Events & XOR Gateways"
                >
                    ◇ BPMN 2.0
                </button>
                <button
                    type="button"
                    className={`btn btn--sm ${showHandoffs ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                    onClick={() => setShowHandoffs(v => !v)}
                >
                    ⇄ Handoffs
                </button>
                <button
                    type="button"
                    className={`btn btn--sm ${showCriticalPath ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                    onClick={() => setShowCriticalPath(v => !v)}
                >
                    ⚡ Critical Path
                </button>
                <button
                    type="button"
                    className={`btn btn--sm ${showVaAndTiers ? 'btn--primary' : 'btn--secondary'}`}
                    style={{ fontSize: 10.5, padding: '2px 8px' }}
                    onClick={() => setShowVaAndTiers(v => !v)}
                >
                    🏷 VA / Tiers
                </button>
                {!fullscreenOpen && (
                    <button
                        ref={expandBtnRef}
                        type="button"
                        className="btn btn--secondary btn--sm"
                        style={{ fontSize: 10.5, padding: '2px 8px' }}
                        onClick={() => setFullscreenOpen(true)}
                        title="Expand map fullscreen (Esc to exit)"
                    >
                        <Maximize2 size={11} aria-hidden="true" /> Expand
                    </button>
                )}
            </div>
        </div>
    );

    const renderGraph = (canvasHeight: number | string) => {
        if (typeof ResizeObserver === 'undefined') {
            return (
                <div style={{ padding: 14, fontSize: 12 }}>
                    <strong>🏊 Swimlane Map ({title})</strong>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
                        {layout.lanes.map(l => (
                            <div key={l.lane}>
                                <strong>
                                    {LANE_TYPE_META[l.laneType].icon} {l.lane}
                                </strong>{' '}
                                ({l.stepCount} steps, {l.totalTouchMin}m touch):{' '}
                                {rawNodes
                                    .filter(n => (n.role_lane || 'Operations') === l.lane)
                                    .map(n => n.name)
                                    .join(' → ')}
                            </div>
                        ))}
                    </div>
                </div>
            );
        }

        return (
            <div style={{ width: '100%', height: canvasHeight, background: '#0a0c12', position: 'relative' }}>
                <ReactFlowProvider>
                    <ReactFlow
                        nodes={layout.nodes}
                        edges={layout.edges}
                        nodeTypes={SWIMLANE_NODE_TYPES}
                        edgeTypes={SWIMLANE_EDGE_TYPES}
                        onNodeClick={(_, node) => handleNodeClick(node.id)}
                        onPaneClick={() => {
                            if (onSelectNodeExternal) onSelectNodeExternal(null);
                            else setLocalSelectedId(null);
                        }}
                        onMoveEnd={(_, vp) => {
                            viewportRef.current = vp;
                        }}
                        fitView
                        fitViewOptions={{ padding: 0.14 }}
                        minZoom={0.2}
                        nodesConnectable={false}
                        proOptions={{ hideAttribution: true }}
                    >
                        <SwimlaneViewportSync orientation={orientation} viewportRef={viewportRef} />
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
                            nodeColor={n => (n.type === 'laneBand' ? 'rgba(140,203,233,0.16)' : String(n.data?.color || '#8ccbe9'))}
                            maskColor="rgba(4,13,23,0.74)"
                        />
                    </ReactFlow>
                </ReactFlowProvider>
            </div>
        );
    };

    const inspectorPanel = selectedRawNode && !onSelectNodeExternal && (
        <aside
            aria-label="Step inspector"
            style={{
                background: 'var(--color-bg-secondary)',
                borderLeft: '1px solid var(--color-border)',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                fontSize: 11.5,
                overflowY: 'auto',
                maxHeight: height,
            }}
        >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                <div>
                    <strong style={{ fontSize: 12.5 }}>{selectedRawNode.name}</strong>
                    <div className="text-xs text-muted">
                        {LANE_TYPE_META[(selectedRawNode.lane_type || 'human') as LaneType]?.icon || '👤'}{' '}
                        {selectedRawNode.role_lane || 'Operations'} · {selectedRawNode.type || 'service'}
                    </div>
                </div>
                <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    style={{ padding: '1px 6px', fontSize: 11 }}
                    onClick={() => setLocalSelectedId(null)}
                >
                    ✕
                </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                <div style={{ padding: '6px 8px', borderRadius: 6, background: 'var(--color-bg-tertiary)' }}>
                    <div className="text-xs text-muted">Touch / Wait</div>
                    <strong>
                        {selectedRawNode.duration_min ?? 0}m / ⏳{selectedRawNode.wait_min ?? 0}m
                    </strong>
                </div>
                <div style={{ padding: '6px 8px', borderRadius: 6, background: 'var(--color-bg-tertiary)' }}>
                    <div className="text-xs text-muted">VA / Handoffs</div>
                    <strong>
                        {selectedOverlay?.va_classification || '—'} · {selectedIncoming.length}↓ / {selectedOutgoing.length}↑
                    </strong>
                </div>
            </div>

            {selectedOverlay && (
                <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--color-bg-tertiary)' }}>
                    <div className="text-xs text-muted">6-Tier Automation Recommendation</div>
                    <strong style={{ color: '#818cf8' }}>{selectedOverlay.recommended_tier}</strong>
                    {selectedOverlay.rationale && (
                        <div className="text-xs text-muted" style={{ marginTop: 4 }}>
                            {selectedOverlay.rationale}
                        </div>
                    )}
                    {selectedOverlay.annual_hard_savings !== undefined && (
                        <div className="text-xs" style={{ marginTop: 4, color: '#34d399' }}>
                            Modeled savings: {selectedOverlay.annual_hard_savings.toLocaleString()}/yr · Payback:{' '}
                            {selectedOverlay.payback_months !== null && selectedOverlay.payback_months !== undefined
                                ? `${selectedOverlay.payback_months}m`
                                : 'N/A'}
                        </div>
                    )}
                </div>
            )}

            {(() => {
                const blastInfo = resolveBlastEntry(selectedRawNode.id);
                if (!blastInfo) return null;
                return (
                    <div style={{ padding: '8px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.08)', border: '1px solid rgba(239,68,68,0.25)' }}>
                        <div className="text-xs" style={{ color: '#f87171', fontWeight: 700 }}>
                            💥 Blast Radius: {blastInfo.blastRadiusPct}%
                        </div>
                        <div className="text-xs text-muted">
                            Downstream impacted nodes: {blastInfo.impactedCount}
                        </div>
                    </div>
                );
            })()}
        </aside>
    );

    return (
        <>
            <div style={{ width: '100%' }}>
                {toolbarControls}
                <div
                    style={{
                        display: 'grid',
                        gridTemplateColumns: !fullscreenOpen && inspectorPanel ? '1fr 270px' : '1fr',
                    }}
                >
                    {fullscreenOpen ? (
                        <div
                            style={{
                                height,
                                background: '#0a0c12',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--color-text-muted)',
                                fontSize: 12,
                            }}
                        >
                            Viewing in Expanded Explorer (press Esc to return)
                        </div>
                    ) : (
                        <>
                            {renderGraph(height)}
                            {inspectorPanel}
                        </>
                    )}
                </div>
            </div>

            <dialog
                ref={fsDialogRef}
                className="nexus-fullscreen-dialog"
                aria-labelledby={fsTitleId}
            >
                {fullscreenOpen && (
                    <>
                        <div className="nexus-fullscreen-dialog__bar">
                            <h1 id={fsTitleId} className="nexus-confirm-dialog__title" style={{ fontSize: '1rem' }}>
                                🏊 {title} — Expanded Interactive Explorer
                            </h1>
                            <form method="dialog">
                                <button type="submit" value="close" className="btn btn--secondary btn--sm" autoFocus>
                                    <X size={13} aria-hidden="true" /> Close (Esc)
                                </button>
                            </form>
                        </div>
                        {toolbarControls}
                        <div
                            style={{
                                flex: 1,
                                minHeight: 0,
                                display: 'grid',
                                gridTemplateColumns: inspectorPanel ? '1fr 290px' : '1fr',
                            }}
                        >
                            {renderGraph('100%')}
                            {inspectorPanel}
                        </div>
                    </>
                )}
            </dialog>
        </>
    );
}
