// ============================================================
// Nexus Command — Mouse-first To-Be map editor (controlled).
// Swimlanes (drag a step to another lane to reassign it) or free layout; decisions with labelled
// branches; click a connection to label it, insert a step on it, reverse or remove it; right-click
// a step or the empty canvas for options; Shift+drag / Ctrl+click to select several steps and
// change them together. Live deterministic metrics (lead time = longest touch + wait path).
// Every change goes through onChange so the parent keeps undo/redo and the HITL revision
// workflow. Node positions are a view aid only (not part of the process graph).
// ============================================================

import '@xyflow/react/dist/style.css';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
    type Connection,
    type Edge,
    type EdgeChange,
    type Node,
    type NodeChange,
} from '@xyflow/react';
import dagre from 'dagre';
import {
    LEAN_ACTIONS,
    applyLeanAction,
    insertStepAfter,
    nextStepId,
    removeStepWithSplice,
    type LeanAction,
    type ToBeGraph,
    type ToBeNode,
} from '../../domain/process/to-be-graph';
import {
    DECISION_TYPE,
    duplicateStep,
    graphMetrics,
    insertStepBetween,
    isDecision,
    laneOrder,
    patchSteps,
    removeEdge,
    reverseEdge,
    setEdgeLabel,
    type GraphMetrics,
} from '../../domain/process/graph-editing';

const NODE_W = 200;
const NODE_H = 78;
const LANE_LABEL_W = 130;
const LANE_PAD = 16;
const ROW_H = NODE_H + 18;
const CRITICAL = '#f43f5e';
const DECISION_COLOR = '#f59e0b';

type XY = { x: number; y: number };
type LayoutMode = 'lanes' | 'free';

function dagreLayout(graph: ToBeGraph): Record<string, XY> {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: 36, ranksep: 70 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const n of graph.nodes) g.setNode(n.id, { width: NODE_W, height: NODE_H });
    for (const e of graph.edges) if (g.hasNode(e.source) && g.hasNode(e.target)) g.setEdge(e.source, e.target);
    dagre.layout(g);
    const out: Record<string, XY> = {};
    for (const n of graph.nodes) {
        const p = g.node(n.id);
        out[n.id] = p ? { x: p.x - NODE_W / 2, y: p.y - NODE_H / 2 } : { x: 0, y: 0 };
    }
    return out;
}

interface Band {
    lane: string;
    top: number;
    height: number;
}

/** Swimlanes: x from the flow order (or the user's drag), y from the step's lane band. */
function laneLayout(graph: ToBeGraph, auto: Record<string, XY>, manualX: Record<string, XY>): { pos: Record<string, XY>; bands: Band[]; left: number; width: number } {
    const lanes = laneOrder(graph);
    const pos: Record<string, XY> = {};
    const bands: Band[] = [];
    let top = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const lane of lanes) {
        const members = graph.nodes
            .filter(n => (n.role_lane.trim() || '—') === lane)
            .map(n => ({ id: n.id, x: manualX[n.id]?.x ?? auto[n.id]?.x ?? 0 }))
            .sort((a, b) => a.x - b.x);
        const rowsEnd: number[] = [];
        for (const m of members) {
            let row = rowsEnd.findIndex(end => end + 14 <= m.x);
            if (row < 0) {
                row = rowsEnd.length;
                rowsEnd.push(-Infinity);
            }
            rowsEnd[row] = m.x + NODE_W;
            pos[m.id] = { x: m.x, y: top + LANE_PAD + row * ROW_H };
            minX = Math.min(minX, m.x);
            maxX = Math.max(maxX, m.x + NODE_W);
        }
        const height = Math.max(1, rowsEnd.length) * ROW_H + LANE_PAD * 2 - 18;
        bands.push({ lane, top, height });
        top += height + 6;
    }
    if (!Number.isFinite(minX)) {
        minX = 0;
        maxX = NODE_W;
    }
    const left = minX - LANE_LABEL_W - 24;
    return { pos, bands, left, width: maxX - left + 40 };
}

interface StepData extends Record<string, unknown> {
    node: ToBeNode;
    issues?: string[];
    editing: boolean;
    readOnly: boolean;
    critical: boolean;
    onRename: (id: string, name: string | null) => void;
    es: boolean;
}

interface LaneData extends Record<string, unknown> {
    lane: string;
    width: number;
    height: number;
    index: number;
    highlighted: boolean;
}

/** Generated names carry a "[To-Be Automate AI Agent]" style prefix; the lean badge already says it. */
function displayName(name: string): string {
    return name.replace(/^\s*\[[^\]]{2,60}\]\s*/, '');
}

function LaneNode({ data }: { data: LaneData }) {
    return (
        <div
            style={{
                width: data.width,
                height: data.height,
                borderRadius: 10,
                border: `1px ${data.highlighted ? 'solid #818cf8' : 'solid rgba(148,163,184,.18)'}`,
                background: data.highlighted ? 'rgba(99,102,241,.12)' : data.index % 2 ? 'rgba(148,163,184,.035)' : 'rgba(148,163,184,.07)',
                display: 'flex',
                pointerEvents: 'none',
            }}
        >
            <div
                style={{
                    width: LANE_LABEL_W,
                    padding: '10px 12px',
                    borderRight: '1px solid rgba(148,163,184,.18)',
                    color: '#cbd5e1',
                    fontSize: 12,
                    fontWeight: 700,
                    lineHeight: 1.3,
                    overflow: 'hidden',
                }}
            >
                👤 {data.lane}
            </div>
        </div>
    );
}

function StepNode({ data, selected }: { data: StepData; selected?: boolean }) {
    const { node, issues, editing, readOnly, onRename, es, critical } = data;
    const decision = isDecision(node);
    const meta = LEAN_ACTIONS.find(a => a.value === node.lean_action);
    const color = decision ? DECISION_COLOR : meta?.color ?? '#6366f1';
    // React Flow keeps focus on the node after a double-click; move it into the field.
    const inputRef = useRef<HTMLInputElement | null>(null);
    useEffect(() => {
        if (!editing) return;
        const id = window.setTimeout(() => {
            inputRef.current?.focus();
            inputRef.current?.select();
        }, 30);
        return () => window.clearTimeout(id);
    }, [editing]);
    const ring = selected ? `0 0 0 2px ${color}` : critical ? `0 0 0 2px ${CRITICAL}` : '0 0 0 0 transparent';
    return (
        <div
            data-testid={`canvas-step-${node.id}`}
            title={readOnly ? node.name : `${node.name}\n${es ? 'Doble clic: renombrar · Clic derecho: opciones' : 'Double-click: rename · Right-click: options'}`}
            style={{
                width: NODE_W,
                minHeight: NODE_H,
                padding: '6px 9px',
                borderRadius: decision ? 4 : 9,
                background: decision ? '#1c1606' : node.lean_action === 'ELIMINATE' ? '#1a0f12' : '#131724',
                color: '#f8fafc',
                opacity: node.lean_action === 'ELIMINATE' ? 0.7 : 1,
                border: `1.5px ${node.lean_action === 'ELIMINATE' ? 'dashed' : 'solid'} ${issues?.length ? '#ef4444' : color}`,
                borderLeftWidth: 5,
                boxShadow: `${ring}, 0 3px 10px rgba(0,0,0,.4)`,
                fontSize: 11,
            }}
        >
            <Handle type="target" position={Position.Left} style={{ width: 13, height: 13, background: '#94a3b8' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, fontSize: 9.5, color: '#94a3b8' }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {decision ? `◆ ${es ? 'Decisión' : 'Decision'}` : node.system ? `🖥 ${node.system}` : es ? 'Tarea' : 'Task'}
                </span>
                {!decision && meta && <span style={{ color, fontWeight: 700, whiteSpace: 'nowrap' }}>{meta.label}</span>}
            </div>
            {editing ? (
                <input
                    ref={inputRef}
                    className="nodrag nopan nowheel"
                    aria-label={es ? 'Nombre del paso' : 'Step name'}
                    defaultValue={node.name}
                    maxLength={220}
                    onBlur={e => onRename(node.id, e.currentTarget.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') onRename(node.id, e.currentTarget.value);
                        if (e.key === 'Escape') onRename(node.id, null);
                        e.stopPropagation();
                    }}
                    style={{ width: '100%', margin: '3px 0', fontSize: 11.5, padding: '2px 4px', borderRadius: 4, border: '1px solid #475569', background: '#0b0f1a', color: '#f8fafc' }}
                />
            ) : (
                <div style={{ fontWeight: 700, fontSize: 11.5, margin: '3px 0', lineHeight: 1.25, textDecoration: node.lean_action === 'ELIMINATE' ? 'line-through' : undefined }}>
                    {displayName(node.name) || '—'}
                </div>
            )}
            {(!decision || node.duration_min > 0 || node.wait_min > 0) && (
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4, fontSize: 9.5, color: '#cbd5e1' }}>
                    <span>⏱ {node.duration_min}m · ⌛ {node.wait_min}m</span>
                    {node.automated ? <span style={{ color: '#34d399' }}>⚡ {es ? 'auto' : 'auto'}</span> : null}
                </div>
            )}
            {issues?.length ? <div style={{ color: '#fca5a5', fontSize: 9.5, marginTop: 2 }}>⚠ {issues[0]}</div> : null}
            <Handle type="source" position={Position.Right} style={{ width: 13, height: 13, background: color }} />
        </div>
    );
}

const nodeTypes = { step: StepNode, lane: LaneNode };

type Menu =
    | { kind: 'step'; id: string; x: number; y: number; bw: number; custom?: 'lane' | 'system' }
    | { kind: 'edge'; source: string; target: string; x: number; y: number; bw: number; custom?: boolean }
    | { kind: 'pane'; x: number; y: number; bw: number; flow: XY };

export interface ToBeCanvasEditorProps {
    graph: ToBeGraph;
    onChange: (next: ToBeGraph) => void;
    lanes: string[];
    systems: string[];
    issuesByNode?: Map<string, string[]>;
    readOnly?: boolean;
    es: boolean;
    height?: number;
    /** Graph the live metrics are compared with (e.g. the saved revision). */
    reference?: ToBeGraph | null;
    referenceLabel?: string;
}

function fmtMin(min: number): string {
    if (min >= 600) return `${Math.round((min / 60) * 10) / 10} h`;
    return `${Math.round(min * 10) / 10} min`;
}

function MetricsBar({ m, ref0, refLabel, es }: { m: GraphMetrics; ref0: GraphMetrics | null; refLabel: string; es: boolean }) {
    const L = (a: string, b: string) => (es ? a : b);
    const items: Array<{ label: string; value: string; delta?: number; better?: 'down' | 'up'; unit?: 'min' | '' | '%' }> = [
        { label: L('Pasos', 'Steps'), value: String(m.steps), delta: ref0 ? m.steps - ref0.steps : undefined, better: 'down', unit: '' },
        { label: L('Decisiones', 'Decisions'), value: String(m.decisions) },
        { label: 'Lead time', value: fmtMin(m.leadTimeMin), delta: ref0 ? m.leadTimeMin - ref0.leadTimeMin : undefined, better: 'down', unit: 'min' },
        { label: L('Trabajo', 'Touch'), value: fmtMin(m.touchMin), delta: ref0 ? m.touchMin - ref0.touchMin : undefined, better: 'down', unit: 'min' },
        { label: L('Espera', 'Wait'), value: fmtMin(m.waitMin), delta: ref0 ? m.waitMin - ref0.waitMin : undefined, better: 'down', unit: 'min' },
        { label: L('Traspasos', 'Handoffs'), value: String(m.handoffs), delta: ref0 ? m.handoffs - ref0.handoffs : undefined, better: 'down', unit: '' },
        { label: L('Automatizado', 'Automated'), value: `${m.automatedPct}%`, delta: ref0 ? m.automatedPct - ref0.automatedPct : undefined, better: 'up', unit: '%' },
    ];
    return (
        <div className="tobe-canvas-metrics" role="status" aria-label={L('Métricas en vivo del mapa', 'Live map metrics')}>
            {items.map(it => {
                const d = it.delta ?? 0;
                const good = it.better === 'down' ? d < 0 : d > 0;
                return (
                    <span key={it.label} className="tobe-canvas-metrics__item">
                        <span className="text-muted">{it.label}</span> <strong>{it.value}</strong>
                        {it.delta !== undefined && Math.abs(d) > 0.05 && (
                            <span style={{ color: good ? '#34d399' : '#fca5a5', marginLeft: 4 }} title={refLabel}>
                                {d > 0 ? '+' : '−'}{Math.round(Math.abs(d) * 10) / 10}{it.unit === 'min' ? 'm' : it.unit}
                            </span>
                        )}
                    </span>
                );
            })}
            {m.eliminated > 0 && (
                <span className="tobe-canvas-metrics__item" style={{ color: '#fca5a5' }}>
                    {L(`${m.eliminated} a eliminar`, `${m.eliminated} to eliminate`)}
                </span>
            )}
        </div>
    );
}

function CanvasInner({ graph, onChange, lanes, systems, issuesByNode, readOnly = false, es, height = 460, reference, referenceLabel }: ToBeCanvasEditorProps) {
    const L = (esText: string, enText: string) => (es ? esText : enText);
    const { fitView, screenToFlowPosition } = useReactFlow();
    const [mode, setMode] = useState<LayoutMode>('lanes');
    const [positions, setPositions] = useState<Record<string, XY>>({});
    const [dragging, setDragging] = useState<{ id: string; y: number } | null>(null);
    const [editingId, setEditingId] = useState<string | null>(null);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    const [selectedEdges, setSelectedEdges] = useState<string[]>([]);
    const [menu, setMenu] = useState<Menu | null>(null);
    const [customText, setCustomText] = useState('');
    const [showCritical, setShowCritical] = useState(true);
    const [full, setFull] = useState(false);
    const [search, setSearch] = useState('');
    const wrapRef = useRef<HTMLDivElement | null>(null);

    const canvasH = full ? Math.max(320, window.innerHeight - 190) : height;
    const metrics = useMemo(() => graphMetrics(graph), [graph]);
    const refMetrics = useMemo(() => (reference ? graphMetrics(reference) : null), [reference]);
    const critical = useMemo(() => new Set(showCritical && metrics.criticalPath.length > 1 ? metrics.criticalPath : []), [showCritical, metrics]);
    const criticalEdges = useMemo(() => {
        const s = new Set<string>();
        const p = metrics.criticalPath;
        if (showCritical) for (let i = 1; i < p.length; i++) s.add(`${p[i - 1]}>${p[i]}`);
        return s;
    }, [showCritical, metrics]);

    // Steps the user has not dragged use the automatic layout.
    const autoPositions = useMemo(() => dagreLayout(graph), [graph]);
    const lanesView = useMemo(() => laneLayout(graph, autoPositions, positions), [graph, autoPositions, positions]);
    const hoverLane = dragging && mode === 'lanes' ? lanesView.bands.find(b => dragging.y + NODE_H / 2 >= b.top && dragging.y + NODE_H / 2 < b.top + b.height + 6)?.lane ?? null : null;

    useEffect(() => {
        const t = window.setTimeout(() => void fitView({ padding: 0.12, maxZoom: full ? 1.5 : 1.1, duration: 200 }), 60);
        return () => window.clearTimeout(t);
    }, [mode, full, fitView]);

    const rename = useCallback(
        (id: string, name: string | null) => {
            setEditingId(null);
            const trimmed = name?.trim();
            if (!trimmed) return;
            const current = graph.nodes.find(n => n.id === id);
            if (!current || current.name === trimmed) return;
            onChange({ ...graph, nodes: graph.nodes.map(n => (n.id === id ? { ...n, name: trimmed } : n)) });
        },
        [graph, onChange]
    );

    const positionOf = (id: string): XY => {
        if (dragging?.id === id && positions[id]) return positions[id];
        if (mode === 'lanes') return lanesView.pos[id] ?? { x: 0, y: 0 };
        return positions[id] ?? autoPositions[id] ?? { x: 0, y: 0 };
    };

    const laneNodes: Node[] =
        mode === 'lanes'
            ? lanesView.bands.map((b, index) => ({
                  id: `lane:${b.lane}`,
                  type: 'lane',
                  position: { x: lanesView.left, y: b.top },
                  data: { lane: b.lane, width: lanesView.width, height: b.height, index, highlighted: hoverLane === b.lane } satisfies LaneData,
                  selectable: false,
                  draggable: false,
                  connectable: false,
                  focusable: false,
                  zIndex: -1,
                  initialWidth: lanesView.width,
                  initialHeight: b.height,
                  style: { pointerEvents: 'none' },
              }))
            : [];
    const rfNodes: Node[] = [
        ...laneNodes,
        ...graph.nodes.map(n => ({
            id: n.id,
            type: 'step',
            position: positionOf(n.id),
            // Size hint for the minimap and fitView (controlled nodes are not re-measured here).
            initialWidth: NODE_W,
            initialHeight: NODE_H,
            selected: selectedIds.includes(n.id),
            draggable: editingId !== n.id && !readOnly,
            focusable: editingId !== n.id,
            connectable: !readOnly,
            data: { node: n, issues: issuesByNode?.get(n.id), editing: editingId === n.id, readOnly, onRename: rename, es, critical: critical.has(n.id) } satisfies StepData,
        })),
    ];
    const rfEdges: Edge[] = graph.edges.map(e => {
        const id = `${e.source}>${e.target}`;
        const onPath = criticalEdges.has(id);
        const stroke = e.is_rework ? '#f59e0b' : onPath ? CRITICAL : '#94a3b8';
        return {
            id,
            source: e.source,
            target: e.target,
            type: 'smoothstep',
            selected: selectedEdges.includes(id),
            animated: Boolean(e.is_rework),
            label: e.decision_condition,
            labelStyle: { fill: '#fde68a', fontWeight: 700, fontSize: 11 },
            labelBgStyle: { fill: '#1c1606', stroke: DECISION_COLOR },
            labelBgPadding: [6, 3] as [number, number],
            labelBgBorderRadius: 4,
            interactionWidth: 18,
            markerEnd: { type: MarkerType.ArrowClosed, color: stroke },
            style: { stroke, strokeWidth: onPath ? 2.4 : 1.6, strokeDasharray: e.is_rework ? '5 4' : undefined },
            deletable: !readOnly,
        };
    });

    const onNodesChange = (changes: NodeChange[]) => {
        const sel = changes.filter((c): c is Extract<NodeChange, { type: 'select' }> => c.type === 'select' && !c.id.startsWith('lane:'));
        if (sel.length) {
            setSelectedIds(prev => {
                const next = new Set(prev);
                for (const c of sel) {
                    if (c.selected) next.add(c.id);
                    else next.delete(c.id);
                }
                return [...next];
            });
        }
        const moved = changes.filter((c): c is Extract<NodeChange, { type: 'position' }> => c.type === 'position' && Boolean(c.position) && !c.id.startsWith('lane:'));
        if (!moved.length) return;
        setPositions(prev => {
            const next = { ...prev };
            for (const c of moved) if (c.position) next[c.id] = c.position;
            return next;
        });
        const last = moved[moved.length - 1];
        if (last.dragging && last.position) setDragging({ id: last.id, y: last.position.y });
    };

    const onEdgesChange = (changes: EdgeChange[]) => {
        const sel = changes.filter((c): c is Extract<EdgeChange, { type: 'select' }> => c.type === 'select');
        if (!sel.length) return;
        setSelectedEdges(prev => {
            const next = new Set(prev);
            for (const c of sel) {
                if (c.selected) next.add(c.id);
                else next.delete(c.id);
            }
            return [...next];
        });
    };

    const onNodeDragStop = (_: unknown, node: Node) => {
        setDragging(null);
        if (readOnly || mode !== 'lanes' || node.id.startsWith('lane:')) return;
        const center = node.position.y + NODE_H / 2;
        const band = lanesView.bands.find(b => center >= b.top && center < b.top + b.height + 6);
        const moving = selectedIds.includes(node.id) ? selectedIds : [node.id];
        if (band && band.lane !== '—') {
            const changed = graph.nodes.filter(n => moving.includes(n.id) && n.role_lane.trim() !== band.lane);
            if (changed.length) onChange(patchSteps(graph, changed.map(n => n.id), n => ({ ...n, role_lane: band.lane })));
        }
    };

    const onConnect = (c: Connection) => {
        if (readOnly || !c.source || !c.target || c.source === c.target) return;
        if (graph.edges.some(e => e.source === c.source && e.target === c.target)) return;
        const from = graph.nodes.find(n => n.id === c.source);
        // A second branch out of a decision gets a label straight away ("Sí" first, then "No").
        const branches = graph.edges.filter(e => e.source === c.source);
        const label = from && isDecision(from) ? (branches.length === 0 ? L('Sí', 'Yes') : branches.length === 1 ? L('No', 'No') : undefined) : undefined;
        let next: ToBeGraph = { ...graph, edges: [...graph.edges, { source: c.source, target: c.target, edge_type: 'async_event', ...(label ? { decision_condition: label } : {}) }] };
        if (from && isDecision(from) && branches.length === 1 && !branches[0].decision_condition) next = setEdgeLabel(next, branches[0].source, branches[0].target, L('Sí', 'Yes'));
        onChange(next);
    };

    const clearSelection = () => {
        setSelectedIds([]);
        setSelectedEdges([]);
        setMenu(null);
    };

    const removeSteps = (ids: string[]) => {
        if (readOnly || !ids.length) return;
        let next = graph;
        for (const id of ids) next = removeStepWithSplice(next, id);
        onChange(next);
        clearSelection();
    };

    /** One history entry per Delete: steps are spliced (their links re-stitched), other links dropped. */
    const removeSelection = ({ nodes, edges }: { nodes: Node[]; edges: Edge[] }) => {
        if (readOnly || (!nodes.length && !edges.length)) return;
        const stepIds = new Set(nodes.map(n => n.id).filter(id => !id.startsWith('lane:')));
        const keys = new Set(edges.filter(e => !stepIds.has(e.source) && !stepIds.has(e.target)).map(e => `${e.source}>${e.target}`));
        let next: ToBeGraph = { ...graph, edges: graph.edges.filter(e => !keys.has(`${e.source}>${e.target}`)) };
        for (const id of stepIds) next = removeStepWithSplice(next, id);
        onChange(next);
        clearSelection();
    };

    const newNode = (id: string, kind: 'task' | 'decision', lane: string | undefined): ToBeNode => ({
        id,
        name: kind === 'decision' ? L('¿Se cumple la condición?', 'Condition met?') : L('Nuevo paso', 'New step'),
        type: kind === 'decision' ? DECISION_TYPE : 'service',
        role_lane: lane || graph.nodes[graph.nodes.length - 1]?.role_lane || 'Operations',
        duration_min: kind === 'decision' ? 0 : 1,
        wait_min: 0,
        automated: false,
    });

    const startEditing = (id: string) => {
        setSelectedIds([id]);
        setEditingId(id);
        setMenu(null);
    };

    const addStep = (afterId: string | null, kind: 'task' | 'decision' = 'task') => {
        const anchor = graph.nodes.find(n => n.id === afterId) ?? null;
        const id = nextStepId(graph);
        if (anchor && mode === 'free') {
            const p = positionOf(anchor.id);
            setPositions(prev => ({ ...prev, [id]: { x: p.x + NODE_W + 40, y: p.y + 30 } }));
        }
        onChange(insertStepAfter(graph, afterId ?? graph.nodes[graph.nodes.length - 1]?.id ?? null, newNode(id, kind, anchor?.role_lane)));
        startEditing(id);
    };

    /** A free step dropped where the user right-clicked (lane taken from the band under the pointer). */
    const addStepAt = (flow: XY, kind: 'task' | 'decision') => {
        const id = nextStepId(graph);
        const band = mode === 'lanes' ? lanesView.bands.find(b => flow.y >= b.top && flow.y < b.top + b.height + 6) : undefined;
        setPositions(prev => ({ ...prev, [id]: { x: flow.x - NODE_W / 2, y: flow.y - NODE_H / 2 } }));
        onChange({ ...graph, nodes: [...graph.nodes, newNode(id, kind, band && band.lane !== '—' ? band.lane : undefined)] });
        startEditing(id);
    };

    const insertOnEdge = (source: string, target: string) => {
        const id = nextStepId(graph);
        if (mode === 'free') {
            const a = positionOf(source);
            const b = positionOf(target);
            setPositions(prev => ({ ...prev, [id]: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 + 40 } }));
        }
        const lane = graph.nodes.find(n => n.id === source)?.role_lane;
        onChange(insertStepBetween(graph, source, target, newNode(id, 'task', lane)));
        startEditing(id);
    };

    const duplicate = (id: string) => {
        const res = duplicateStep(graph, id, L('(copia)', '(copy)'));
        if (!res.newId) return;
        if (mode === 'free') {
            const p = positionOf(id);
            setPositions(prev => ({ ...prev, [res.newId as string]: { x: p.x + NODE_W + 40, y: p.y + 30 } }));
        }
        onChange(res.graph);
        setSelectedIds([res.newId]);
        setMenu(null);
    };

    const patch = (ids: string[], update: (n: ToBeNode) => ToBeNode) => onChange(patchSteps(graph, ids, update));
    const setLean = (ids: string[], action: LeanAction | undefined) => patch(ids, n => applyLeanAction(n, action));

    const focusStep = (id: string) => {
        setSelectedIds([id]);
        void fitView({ nodes: [{ id }], duration: 300, maxZoom: 1.2, padding: 0.6 });
    };
    const runSearch = (text: string) => {
        const q = text.trim().toLowerCase();
        if (!q) return;
        const hit = graph.nodes.find(n => n.name.toLowerCase() === q) ?? graph.nodes.find(n => n.name.toLowerCase().includes(q));
        if (hit) focusStep(hit.id);
    };

    const tidy = () => {
        setPositions({});
        void fitView({ padding: 0.12, maxZoom: 1.1, duration: 200 });
    };

    const onKeyDown = (e: React.KeyboardEvent) => {
        const el = e.target as HTMLElement;
        if (el.closest('input, textarea, select, [contenteditable="true"]')) return;
        const mod = e.ctrlKey || e.metaKey;
        if (e.key === 'Escape') {
            if (menu) setMenu(null);
            else if (full) setFull(false);
            return;
        }
        if (readOnly) return;
        const single = selectedIds.length === 1 ? selectedIds[0] : null;
        if (mod && e.key.toLowerCase() === 'd' && single) {
            e.preventDefault();
            duplicate(single);
        } else if (mod && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            setSelectedIds(graph.nodes.map(n => n.id));
        } else if ((e.key === 'F2' || e.key === 'Enter') && single) {
            e.preventDefault();
            startEditing(single);
        }
    };

    /** Pointer position inside the canvas, and the canvas width (read in the handler, not in render). */
    const openMenuAt = (ev: React.MouseEvent | MouseEvent): { x: number; y: number; bw: number } => {
        const box = wrapRef.current?.getBoundingClientRect();
        return { x: ev.clientX - (box?.left ?? 0), y: ev.clientY - (box?.top ?? 0), bw: box?.width ?? 800 };
    };
    const menuBox = (x: number, y: number, w: number, boxW: number): React.CSSProperties => {
        return {
            position: 'absolute',
            left: Math.max(0, Math.min(x, boxW - w - 10)),
            top: Math.max(0, Math.min(y, canvasH - 380)),
            width: w,
            maxHeight: canvasH - 10,
            overflowY: 'auto',
            zIndex: 20,
            padding: 10,
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            fontSize: 11,
            boxShadow: '0 10px 30px rgba(0,0,0,.5)',
        };
    };

    const chip = (active: boolean, color?: string): React.CSSProperties => ({
        padding: '2px 7px',
        borderRadius: 999,
        fontSize: 10.5,
        cursor: 'pointer',
        border: `1px solid ${active ? color ?? 'var(--color-accent-primary)' : color ?? 'var(--color-border)'}`,
        background: active ? color ?? 'var(--color-accent-primary)' : 'transparent',
        color: active ? '#fff' : 'var(--color-text-primary)',
    });
    const stepper = (id: string, field: 'duration_min' | 'wait_min', value: number, label: string) => (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <span style={{ width: 70 }}>{label}</span>
            {[-5, -1].map(d => (
                <button key={d} type="button" style={chip(false)} disabled={value <= 0} onClick={() => patch([id], n => ({ ...n, [field]: Math.max(0, value + d) }))}>
                    {d}
                </button>
            ))}
            <strong style={{ minWidth: 34, textAlign: 'center' }}>{value}m</strong>
            {[1, 5, 15].map(d => (
                <button key={d} type="button" style={chip(false)} onClick={() => patch([id], n => ({ ...n, [field]: value + d }))}>
                    +{d}
                </button>
            ))}
        </div>
    );
    const leanChips = (ids: string[], current: LeanAction | undefined | 'mixed') => (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            <button type="button" style={chip(current === undefined)} onClick={() => setLean(ids, undefined)}>
                {L('Decide el motor', 'Engine decides')}
            </button>
            {LEAN_ACTIONS.map(a => (
                <button key={a.value} type="button" style={chip(current === a.value, a.color)} onClick={() => setLean(ids, a.value)}>
                    {a.label}
                </button>
            ))}
        </div>
    );

    const stepMenuNode = menu?.kind === 'step' ? graph.nodes.find(n => n.id === menu.id) : undefined;
    const edgeMenu = menu?.kind === 'edge' ? graph.edges.find(e => e.source === menu.source && e.target === menu.target) : undefined;
    const edgeFrom = edgeMenu ? graph.nodes.find(n => n.id === edgeMenu.source) : undefined;
    const nameOf = (id: string) => {
        const n = graph.nodes.find(x => x.id === id);
        const t = displayName(n?.name ?? id);
        return t.length > 26 ? `${t.slice(0, 25)}…` : t;
    };
    const multi = selectedIds.length > 1 ? graph.nodes.filter(n => selectedIds.includes(n.id)) : [];
    const multiLean = multi.length && multi.every(n => n.lean_action === multi[0].lean_action) ? multi[0].lean_action : 'mixed';
    const datalistId = 'tobe-canvas-steps';

    return (
        <div className={full ? 'tobe-canvas tobe-canvas--full' : 'tobe-canvas'} onKeyDown={onKeyDown}>
            <MetricsBar m={metrics} ref0={refMetrics} refLabel={referenceLabel ?? ''} es={es} />
            <div className="tobe-canvas-toolbar">
                {!readOnly && (
                    <>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStep(selectedIds.length === 1 ? selectedIds[0] : null)}
                            title={L('Añade un paso después del seleccionado (o al final)', 'Add a step after the selected one (or at the end)')}>
                            ＋ {L('Paso', 'Step')}
                        </button>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStep(selectedIds.length === 1 ? selectedIds[0] : null, 'decision')}
                            title={L('Añade una decisión con ramas Sí / No', 'Add a decision with Yes / No branches')}>
                            ◆ {L('Decisión', 'Decision')}
                        </button>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={selectedIds.length !== 1} onClick={() => duplicate(selectedIds[0])} title="Ctrl+D">
                            ⧉ {L('Duplicar', 'Duplicate')}
                        </button>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={!selectedIds.length} onClick={() => removeSteps(selectedIds)} title={L('Supr', 'Delete')}>
                            🗑 {selectedIds.length > 1 ? L(`Quitar ${selectedIds.length}`, `Remove ${selectedIds.length}`) : L('Quitar', 'Remove')}
                        </button>
                        <span className="tobe-canvas-toolbar__sep" />
                    </>
                )}
                <div className="segmented-control" role="group" aria-label={L('Disposición', 'Layout')} style={{ padding: 2 }}>
                    {(['lanes', 'free'] as const).map(m => (
                        <button key={m} type="button" aria-pressed={mode === m} style={{ padding: '3px 9px', fontSize: 11.5 }}
                            className={`segmented-control__btn ${mode === m ? 'segmented-control__btn--active' : ''}`} onClick={() => setMode(m)}>
                            {m === 'lanes' ? L('☰ Carriles', '☰ Swimlanes') : L('◇ Libre', '◇ Free')}
                        </button>
                    ))}
                </div>
                <button type="button" className="btn btn--secondary btn--sm" onClick={tidy}>⤧ {L('Ordenar', 'Tidy up')}</button>
                <button type="button" className={`btn btn--sm ${showCritical ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={showCritical} onClick={() => setShowCritical(v => !v)}
                    title={L('Resalta la cadena de pasos que marca el lead time', 'Highlights the chain of steps that sets the lead time')}>
                    ⚑ {L('Ruta crítica', 'Critical path')}
                </button>
                <input
                    className="form-input tobe-canvas-toolbar__search"
                    type="search"
                    list={datalistId}
                    placeholder={L('Buscar paso…', 'Find step…')}
                    aria-label={L('Buscar paso', 'Find step')}
                    value={search}
                    onChange={e => {
                        setSearch(e.target.value);
                        const exact = graph.nodes.find(n => n.name === e.target.value);
                        if (exact) focusStep(exact.id);
                    }}
                    onKeyDown={e => {
                        if (e.key === 'Enter') runSearch(search);
                    }}
                />
                <datalist id={datalistId}>
                    {graph.nodes.map(n => (
                        <option key={n.id} value={n.name} />
                    ))}
                </datalist>
                <button type="button" className="btn btn--secondary btn--sm" aria-pressed={full} onClick={() => setFull(v => !v)}>
                    {full ? `✕ ${L('Salir de pantalla completa', 'Exit full screen')}` : `⛶ ${L('Pantalla completa', 'Full screen')}`}
                </button>
            </div>

            {multi.length > 0 && !readOnly && (
                <div className="tobe-canvas-bulk" role="region" aria-label={L('Cambiar varios pasos', 'Change several steps')}>
                    <strong>{L(`${multi.length} pasos seleccionados`, `${multi.length} steps selected`)}</strong>
                    {leanChips(selectedIds, multiLean as LeanAction | undefined | 'mixed')}
                    <select className="form-select" style={{ width: 'auto', fontSize: 11, padding: '2px 6px' }} aria-label={L('Responsable para todos', 'Lane for all')}
                        value="" onChange={e => e.target.value && patch(selectedIds, n => ({ ...n, role_lane: e.target.value }))}>
                        <option value="">{L('Responsable…', 'Lane…')}</option>
                        {lanes.map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                    <select className="form-select" style={{ width: 'auto', fontSize: 11, padding: '2px 6px' }} aria-label={L('Sistema para todos', 'System for all')}
                        value="" onChange={e => e.target.value && patch(selectedIds, n => ({ ...n, system: e.target.value === '∅' ? '' : e.target.value }))}>
                        <option value="">{L('Sistema…', 'System…')}</option>
                        <option value="∅">{L('Ninguno', 'None')}</option>
                        {systems.map(s => <option key={s} value={s}>{s}</option>)}
                    </select>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelectedIds([])}>{L('Deseleccionar', 'Clear selection')}</button>
                </div>
            )}

            {!readOnly && (
                <p className="text-xs text-muted" style={{ margin: '0 0 6px' }}>
                    {L(
                        'Arrastra un paso a otro carril para cambiar el responsable · del punto derecho al izquierdo para conectar · clic en una conexión para etiquetarla o insertar un paso · clic derecho en un paso o en el fondo para más opciones · Mayús+arrastrar o Ctrl+clic para elegir varios · Supr, Ctrl+D, F2, Ctrl+Z / Ctrl+Y',
                        'Drag a step to another lane to change its owner · right dot to left dot to connect · click a connection to label it or insert a step · right-click a step or the background for more · Shift+drag or Ctrl+click to pick several · Delete, Ctrl+D, F2, Ctrl+Z / Ctrl+Y'
                    )}
                </p>
            )}

            <div ref={wrapRef} style={{ position: 'relative', height: canvasH, border: '1px solid var(--color-border)', borderRadius: 8, background: '#0b0f1a' }}>
                <ReactFlow
                    nodes={rfNodes}
                    edges={rfEdges}
                    nodeTypes={nodeTypes}
                    onNodesChange={onNodesChange}
                    onEdgesChange={onEdgesChange}
                    onNodeDragStop={onNodeDragStop}
                    onConnect={onConnect}
                    onDelete={removeSelection}
                    onNodeClick={(ev, n) => {
                        setMenu(null);
                        // Ctrl/Cmd/Shift+click adds or removes a step from the selection (read from the
                        // click itself, so it also works when the key was pressed outside the canvas).
                        if ((ev.ctrlKey || ev.metaKey || ev.shiftKey) && !n.id.startsWith('lane:')) {
                            const prev = selectedIds;
                            setSelectedIds(prev.includes(n.id) ? prev.filter(id => id !== n.id) : [...prev, n.id]);
                        }
                    }}
                    onPaneClick={clearSelection}
                    onNodeDoubleClick={(_, n) => !readOnly && !n.id.startsWith('lane:') && startEditing(n.id)}
                    onNodeContextMenu={(ev, n) => {
                        if (readOnly || n.id.startsWith('lane:')) return;
                        ev.preventDefault();
                        if (!selectedIds.includes(n.id)) setSelectedIds([n.id]);
                        setCustomText('');
                        setMenu({ kind: 'step', id: n.id, ...openMenuAt(ev) });
                    }}
                    onEdgeClick={(ev, e) => {
                        if (readOnly) return;
                        setCustomText('');
                        setMenu({ kind: 'edge', source: e.source, target: e.target, ...openMenuAt(ev) });
                    }}
                    onPaneContextMenu={ev => {
                        if (readOnly) return;
                        ev.preventDefault();
                        setMenu({ kind: 'pane', ...openMenuAt(ev), flow: screenToFlowPosition({ x: ev.clientX, y: ev.clientY }) });
                    }}
                    deleteKeyCode={readOnly ? null : ['Delete', 'Backspace']}
                    multiSelectionKeyCode={['Control', 'Meta', 'Shift']}
                    selectionKeyCode="Shift"
                    nodesConnectable={!readOnly}
                    zoomOnDoubleClick={false}
                    fitView
                    fitViewOptions={{ padding: 0.12, maxZoom: 1.1 }}
                    minZoom={0.25}
                    proOptions={{ hideAttribution: true }}
                >
                    <Background color="#1e293b" gap={18} />
                    <Controls showInteractive={false} />
                    <MiniMap
                        pannable
                        zoomable
                        position="top-right"
                        style={{ background: '#0f172a', width: 120, height: 76, opacity: 0.85 }}
                        maskColor="rgba(2,6,23,.65)"
                        nodeColor={n => {
                            if (n.type === 'lane') return 'rgba(148,163,184,.08)';
                            const node = (n.data as StepData).node;
                            if (isDecision(node)) return DECISION_COLOR;
                            return LEAN_ACTIONS.find(a => a.value === node.lean_action)?.color ?? '#6366f1';
                        }}
                    />
                </ReactFlow>

                {menu?.kind === 'step' && stepMenuNode && (
                    <div role="menu" aria-label={L('Opciones del paso', 'Step options')} className="card" style={menuBox(menu.x, menu.y, 330, menu.bw)}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong>{displayName(stepMenuNode.name)}</strong>
                            <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={L('Cerrar', 'Close')} onClick={() => setMenu(null)}>✕</button>
                        </div>
                        <div>
                            <div className="text-muted">{L('Tipo', 'Type')}</div>
                            <div style={{ display: 'flex', gap: 4, marginTop: 3 }}>
                                <button type="button" style={chip(!isDecision(stepMenuNode))} onClick={() => patch([stepMenuNode.id], n => ({ ...n, type: 'service' }))}>▭ {L('Tarea', 'Task')}</button>
                                <button type="button" style={chip(isDecision(stepMenuNode), DECISION_COLOR)} onClick={() => patch([stepMenuNode.id], n => ({ ...n, type: DECISION_TYPE }))}>◆ {L('Decisión', 'Decision')}</button>
                            </div>
                        </div>
                        {!isDecision(stepMenuNode) && (
                            <div>
                                <div className="text-muted">{L('Acción lean', 'Lean action')}</div>
                                <div style={{ marginTop: 3 }}>{leanChips([stepMenuNode.id], stepMenuNode.lean_action)}</div>
                            </div>
                        )}
                        {(['lane', 'system'] as const).map(kind => {
                            const options = kind === 'lane' ? lanes : systems;
                            const current = kind === 'lane' ? stepMenuNode.role_lane : stepMenuNode.system ?? '';
                            const set = (v: string) => patch([stepMenuNode.id], n => (kind === 'lane' ? { ...n, role_lane: v } : { ...n, system: v }));
                            return (
                                <div key={kind}>
                                    <div className="text-muted">{kind === 'lane' ? L('Responsable (carril)', 'Lane') : L('Sistema', 'System')}</div>
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                                        {kind === 'system' && (
                                            <button type="button" style={chip(!current)} onClick={() => set('')}>{L('Ninguno', 'None')}</button>
                                        )}
                                        {options.map(o => (
                                            <button key={o} type="button" style={chip(current === o)} onClick={() => set(o)}>{o}</button>
                                        ))}
                                        {menu.custom === kind ? (
                                            <form
                                                style={{ display: 'flex', gap: 4 }}
                                                onSubmit={e => {
                                                    e.preventDefault();
                                                    if (customText.trim()) set(customText.trim());
                                                    setMenu({ ...menu, custom: undefined });
                                                }}
                                            >
                                                <input
                                                    autoFocus
                                                    className="form-input"
                                                    style={{ padding: '2px 6px', fontSize: 11, width: 130 }}
                                                    aria-label={kind === 'lane' ? L('Nuevo responsable', 'New lane') : L('Nuevo sistema', 'New system')}
                                                    maxLength={120}
                                                    value={customText}
                                                    onChange={e => setCustomText(e.target.value)}
                                                />
                                                <button type="submit" className="btn btn--primary btn--sm">OK</button>
                                            </form>
                                        ) : (
                                            <button type="button" style={chip(false)} onClick={() => { setCustomText(''); setMenu({ ...menu, custom: kind }); }}>
                                                ＋ {L('Otro…', 'Other…')}
                                            </button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                        <div>
                            <div className="text-muted">{L('Conectar con (este paso → …)', 'Connect to (this step → …)')}</div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                                {graph.nodes.filter(n => n.id !== stepMenuNode.id).map(n => {
                                    const linked = graph.edges.some(e => e.source === stepMenuNode.id && e.target === n.id);
                                    return (
                                        <button key={n.id} type="button" style={chip(linked)}
                                            title={linked ? L('Clic para quitar la conexión', 'Click to remove the link') : L('Clic para conectar', 'Click to connect')}
                                            onClick={() => (linked ? onChange(removeEdge(graph, stepMenuNode.id, n.id)) : onConnect({ source: stepMenuNode.id, target: n.id, sourceHandle: null, targetHandle: null }))}>
                                            {linked ? '✓ ' : '→ '}{nameOf(n.id)}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                            {stepper(stepMenuNode.id, 'duration_min', stepMenuNode.duration_min, L('Trabajo', 'Touch'))}
                            {stepper(stepMenuNode.id, 'wait_min', stepMenuNode.wait_min, L('Espera', 'Wait'))}
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => startEditing(stepMenuNode.id)}>✎ {L('Renombrar', 'Rename')}</button>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStep(stepMenuNode.id)}>＋ {L('Paso después', 'Step after')}</button>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStep(stepMenuNode.id, 'decision')}>◆ {L('Decisión después', 'Decision after')}</button>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => duplicate(stepMenuNode.id)}>⧉ {L('Duplicar', 'Duplicate')}</button>
                            <button type="button" className="btn btn--danger btn--sm" onClick={() => removeSteps([stepMenuNode.id])}>🗑 {L('Quitar', 'Remove')}</button>
                        </div>
                    </div>
                )}

                {menu?.kind === 'edge' && edgeMenu && (
                    <div role="menu" aria-label={L('Opciones de la conexión', 'Connection options')} className="card" style={menuBox(menu.x, menu.y, 300, menu.bw)}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong>{nameOf(edgeMenu.source)} → {nameOf(edgeMenu.target)}</strong>
                            <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={L('Cerrar', 'Close')} onClick={() => setMenu(null)}>✕</button>
                        </div>
                        <div>
                            <div className="text-muted">
                                {edgeFrom && isDecision(edgeFrom) ? L('Rama de la decisión', 'Decision branch') : L('Etiqueta (condición)', 'Label (condition)')}
                            </div>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 3 }}>
                                <button type="button" style={chip(!edgeMenu.decision_condition)} onClick={() => onChange(setEdgeLabel(graph, edgeMenu.source, edgeMenu.target, null))}>{L('Sin etiqueta', 'No label')}</button>
                                {[L('Sí', 'Yes'), L('No', 'No'), L('Aprobado', 'Approved'), L('Rechazado', 'Rejected'), L('Incompleto', 'Incomplete')].map(t => (
                                    <button key={t} type="button" style={chip(edgeMenu.decision_condition === t, DECISION_COLOR)} onClick={() => onChange(setEdgeLabel(graph, edgeMenu.source, edgeMenu.target, t))}>{t}</button>
                                ))}
                                {menu.custom ? (
                                    <form style={{ display: 'flex', gap: 4 }} onSubmit={e => {
                                        e.preventDefault();
                                        if (customText.trim()) onChange(setEdgeLabel(graph, edgeMenu.source, edgeMenu.target, customText));
                                        setMenu({ ...menu, custom: false });
                                    }}>
                                        <input autoFocus className="form-input" style={{ padding: '2px 6px', fontSize: 11, width: 140 }} maxLength={200}
                                            aria-label={L('Etiqueta', 'Label')} value={customText} onChange={e => setCustomText(e.target.value)} />
                                        <button type="submit" className="btn btn--primary btn--sm">OK</button>
                                    </form>
                                ) : (
                                    <button type="button" style={chip(false)} onClick={() => { setCustomText(edgeMenu.decision_condition ?? ''); setMenu({ ...menu, custom: true }); }}>＋ {L('Otra…', 'Other…')}</button>
                                )}
                            </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => insertOnEdge(edgeMenu.source, edgeMenu.target)}>＋ {L('Paso en medio', 'Step in between')}</button>
                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => { onChange(reverseEdge(graph, edgeMenu.source, edgeMenu.target)); setMenu(null); }}>⇄ {L('Invertir', 'Reverse')}</button>
                            <button type="button" className="btn btn--danger btn--sm" onClick={() => { onChange(removeEdge(graph, edgeMenu.source, edgeMenu.target)); setMenu(null); }}>🗑 {L('Quitar conexión', 'Remove connection')}</button>
                        </div>
                    </div>
                )}

                {menu?.kind === 'pane' && (
                    <div role="menu" aria-label={L('Opciones del lienzo', 'Canvas options')} className="card" style={menuBox(menu.x, menu.y, 220, menu.bw)}>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStepAt(menu.flow, 'task')}>＋ {L('Paso aquí', 'Step here')}</button>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => addStepAt(menu.flow, 'decision')}>◆ {L('Decisión aquí', 'Decision here')}</button>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { setSelectedIds(graph.nodes.map(n => n.id)); setMenu(null); }}>☐ {L('Seleccionar todo', 'Select all')}</button>
                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => { tidy(); setMenu(null); }}>⤧ {L('Ordenar', 'Tidy up')}</button>
                    </div>
                )}
            </div>

            <div className="tobe-canvas-legend" aria-label={L('Leyenda', 'Legend')}>
                {LEAN_ACTIONS.map(a => (
                    <span key={a.value}><i style={{ background: a.color }} />{a.label}</span>
                ))}
                <span><i style={{ background: DECISION_COLOR, borderRadius: 1, transform: 'rotate(45deg)' }} />{L('Decisión', 'Decision')}</span>
                <span><i style={{ background: CRITICAL, height: 3 }} />{L('Ruta crítica', 'Critical path')}</span>
            </div>
        </div>
    );
}

export function ToBeCanvasEditor(props: ToBeCanvasEditorProps) {
    return (
        <ReactFlowProvider>
            <CanvasInner {...props} />
        </ReactFlowProvider>
    );
}
