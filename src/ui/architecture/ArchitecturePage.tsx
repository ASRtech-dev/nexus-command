import { LinkedProcessOrigin } from '../shared/components/LinkedProcessOrigin';
import { ProcessArchitectureView } from './ProcessArchitectureView';
import { Link, useSearchParams } from 'react-router-dom';
// ============================================================
// Module 04 — Architecture Map Page (Visual Graph)
// ============================================================

import '@xyflow/react/dist/style.css';
import React, { useState, useCallback, useEffect, useId, useMemo, useRef } from 'react';
import { Maximize2, X } from 'lucide-react';
import { toast } from 'sonner';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { useProgram, ALL_PROGRAMS } from '../../domain/program/program-context';
import { ID } from '../../domain/shared/types';
import { useTranslation } from '../../i18n/I18nContext';
import { ProgramService, TeamService } from '../../api/roadmap/program-team-service';
import { ArchNodeService, ArchEdgeService, ArchChangeService } from '../../api/architecture/architecture-service';
import { NODE_TYPES, EDGE_TYPES, findImpactedNodes } from '../../domain/architecture/entities';
import { SwimlaneCanvas } from '../shared/process-maps/SwimlaneCanvas';
import type { MapEdgeItem, MapNodeItem } from '../shared/process-maps/types';
import {
    ReactFlow,
    Background,
    Controls,
    MiniMap,
    MarkerType,
    Node,
    Edge,
    Handle,
    Position,
    ReactFlowProvider,
    useReactFlow,
    useNodesState,
    useEdgesState,
    Panel
} from '@xyflow/react';
import dagre from 'dagre';

const NODE_ICONS: Record<string, string> = {
    service: '⚙️', library: '📦', database: '🗄️', queue: '📨', external: '🌐', frontend: '🖥️',
};

const NODE_COLORS: Record<string, string> = {
    service: '#6366f1', library: '#06b6d4', database: '#10b981', queue: '#f59e0b', external: '#ef4444', frontend: '#8b5cf6',
};

const EDGE_STYLES: Record<string, { color: string; label: string; dash?: string }> = {
    sync_call: { color: '#6366f1', label: 'sync call' },
    async_event: { color: '#f59e0b', label: 'async event', dash: '6,4' },
    data_flow: { color: '#06b6d4', label: 'data flow' },
    depends_on: { color: '#ef4444', label: 'depends on' },
};

// --- Compact Left-to-Right Custom Node ---
const CustomNodeComponent = ({ data, selected }: any) => {
    const isVertical = data.direction === 'TB';
    return (
        <div
            style={{
                position: 'relative',
                width: 144,
                padding: '6px 9px',
                borderRadius: 8,
                background: '#141824',
                border: `1.5px ${data.isImpacted ? 'dashed' : 'solid'} ${
                    data.isImpacted ? '#ef4444' : data.isSource ? '#f59e0b' : selected ? '#fff' : data.color
                }`,
                boxShadow:
                    data.isImpacted || data.isSource || selected
                        ? `0 0 12px ${data.isImpacted ? 'rgba(239,68,68,0.45)' : data.isSource ? 'rgba(245,158,11,0.45)' : `${data.color}66`}`
                        : '0 2px 6px rgba(0,0,0,0.35)',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                opacity: data.dimmed ? 0.22 : 1,
                transition: 'all 0.2s ease',
                cursor: 'pointer',
            }}
        >
            <Handle
                type="target"
                position={isVertical ? Position.Top : Position.Left}
                style={{ width: 6, height: 6, background: data.color, border: '1px solid #0a0c10' }}
            />
            <Handle
                type="source"
                position={isVertical ? Position.Bottom : Position.Right}
                style={{ width: 6, height: 6, background: data.color, border: '1px solid #0a0c10' }}
            />

            {/* Critical Blast Radius Badge */}
            {data.critical && (
                <div
                    style={{
                        position: 'absolute',
                        top: -7,
                        right: -7,
                        zIndex: 10,
                        background: '#ef4444',
                        color: 'white',
                        borderRadius: '50%',
                        width: 18,
                        height: 18,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 10,
                        boxShadow: '0 0 8px #ef4444',
                        border: '1.5px solid #0f172a',
                    }}
                    title="High Blast Radius (Critical)"
                >
                    💥
                </div>
            )}

            {/* Compact Icon Badge */}
            <div
                style={{
                    width: 26,
                    height: 26,
                    borderRadius: 6,
                    background: `${data.color}22`,
                    border: `1px solid ${data.color}88`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 13,
                    flexShrink: 0,
                }}
            >
                {data.icon}
            </div>

            {/* Compact Label & Type */}
            <div style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
                <div
                    style={{
                        fontSize: 10.5,
                        fontWeight: 600,
                        color: '#f8fafc',
                        lineHeight: 1.2,
                        display: '-webkit-box',
                        WebkitLineClamp: 2,
                        WebkitBoxOrient: 'vertical',
                        overflow: 'hidden',
                        wordBreak: 'break-word',
                    }}
                    title={data.name}
                >
                    {data.name}
                </div>
                {data.nodeType && (
                    <div
                        style={{
                            fontSize: 8.5,
                            fontWeight: 700,
                            color: data.color,
                            textTransform: 'uppercase',
                            letterSpacing: '0.04em',
                            marginTop: 1,
                        }}
                    >
                        {data.nodeType}
                        {data.teamName ? ` · ${data.teamName}` : ''}
                    </div>
                )}
            </div>
        </div>
    );
};

const nodeTypes = { custom: CustomNodeComponent };

// --- Dagre Layout Setup (default LR = Left-to-Right; fresh graph instance per layout) ---
export const getLayoutedElements = (nodes: Node[], edges: Edge[], direction: 'LR' | 'TB' = 'LR') => {
    const dagreGraph = new dagre.graphlib.Graph().setDefaultEdgeLabel(() => ({}));
    const isHorizontal = direction === 'LR';
    const nodeWidth = 148;
    const nodeHeight = 54;

    dagreGraph.setGraph({
        rankdir: direction,
        ranksep: isHorizontal ? 68 : 56,
        nodesep: isHorizontal ? 28 : 40,
    });

    nodes.forEach((node) => {
        dagreGraph.setNode(node.id, { width: nodeWidth, height: nodeHeight });
    });

    edges.forEach((edge) => {
        dagreGraph.setEdge(edge.source, edge.target);
    });

    dagre.layout(dagreGraph);

    const newNodes = nodes.map((node) => {
        const nodeWithPosition = dagreGraph.node(node.id);
        return {
            ...node,
            targetPosition: isHorizontal ? Position.Left : Position.Top,
            sourcePosition: isHorizontal ? Position.Right : Position.Bottom,
            position: {
                x: nodeWithPosition.x - nodeWidth / 2,
                y: nodeWithPosition.y - nodeHeight / 2,
            },
        };
    });

    return { nodes: newNodes, edges };
};

// --- React Flow Wrapper Component ---
const ReactFlowGraph = ({
    nodesData,
    edgesData,
    teamNameById,
    impactedNodes,
    impactNodeId,
    selectedNodeId,
    setSelectedNodeId,
    onDirectBlastClick,
    spofMode = false,
    direction = 'LR',
}: any) => {
    const { fitView } = useReactFlow();
    const [nodes, setNodes, onNodesChange] = useNodesState<Node>([]);
    const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);

    const spofSet = useMemo(() => {
        const inCnt = new Map<string, number>();
        const outCnt = new Map<string, number>();
        for (const e of edgesData) {
            outCnt.set(e.source_node_id, (outCnt.get(e.source_node_id) ?? 0) + 1);
            inCnt.set(e.target_node_id, (inCnt.get(e.target_node_id) ?? 0) + 1);
        }
        const s = new Set<string>();
        for (const n of nodesData) {
            if (n.critical || ((inCnt.get(n.id) ?? 0) >= 2 && (outCnt.get(n.id) ?? 0) >= 2)) {
                s.add(n.id);
            }
        }
        return s;
    }, [nodesData, edgesData]);

    // 1. Re-run Dagre layout ONLY when underlying nodes/edges/direction change (preserves user drag positions on click/highlight)
    useEffect(() => {
        const initialNodes: Node[] = nodesData.map((node: any) => ({
            id: node.id,
            type: 'custom',
            position: { x: 0, y: 0 },
            data: {
                name: node.name,
                nodeType: node.type,
                teamName: (node.owner_team_id && teamNameById?.[node.owner_team_id]) || '',
                direction,
                icon: NODE_ICONS[node.type],
                color: NODE_COLORS[node.type] || '#888',
                isImpacted: false,
                isSource: false,
                dimmed: false,
                critical: Boolean(node.critical || (spofMode && spofSet.has(node.id))),
            },
        }));

        const initialEdges: Edge[] = edgesData.map((edge: any) => {
            const style = EDGE_STYLES[edge.edge_type] || { color: '#888', label: edge.edge_type };
            return {
                id: edge.id,
                source: edge.source_node_id,
                target: edge.target_node_id,
                animated: edge.edge_type === 'async_event',
                label: style.label,
                type: style.dash ? 'smoothstep' : 'bezier',
                style: {
                    stroke: style.color,
                    strokeWidth: 1.5,
                    strokeDasharray: style.dash,
                    opacity: 1,
                },
                labelStyle: { fill: style.color, fontSize: 9.5, fontWeight: 700, textShadow: '0 1px 2px #000' },
                labelBgStyle: { fill: 'rgba(10,12,16,0.85)' },
                labelBgBorderRadius: 3,
                labelBgPadding: [3, 1.5] as [number, number],
                markerEnd: {
                    type: MarkerType.ArrowClosed,
                    color: style.color,
                },
            };
        });

        const { nodes: layoutedNodes, edges: layoutedEdges } = getLayoutedElements(initialNodes, initialEdges, direction);
        setNodes(layoutedNodes);
        setEdges(layoutedEdges);
        window.requestAnimationFrame(() => fitView({ padding: 0.14, duration: 350 }));
    }, [nodesData, edgesData, teamNameById, spofMode, spofSet, direction, fitView, setNodes, setEdges]);

    // 2. Update Blast Radius / selection styling in-place without resetting layout or camera
    useEffect(() => {
        setNodes((prev) =>
            prev.map((node) => ({
                ...node,
                selected: node.id === selectedNodeId,
                data: {
                    ...node.data,
                    isImpacted: impactedNodes.includes(node.id),
                    isSource: impactNodeId === node.id,
                    dimmed: Boolean(impactNodeId && !impactedNodes.includes(node.id) && impactNodeId !== node.id),
                },
            }))
        );

        setEdges((prev) =>
            prev.map((edge) => {
                const inBlast = (nid: string) => nid === impactNodeId || impactedNodes.includes(nid);
                const isImpactEdge = Boolean(
                    impactNodeId && inBlast(edge.source) && inBlast(edge.target)
                );
                return {
                    ...edge,
                    style: {
                        ...edge.style,
                        strokeWidth: isImpactEdge ? 3 : 1.5,
                        opacity: impactNodeId && !isImpactEdge ? 0.2 : 1,
                    },
                };
            })
        );
    }, [impactNodeId, impactedNodes, selectedNodeId, setNodes, setEdges]);

    return (
        <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes}
            onNodeClick={(_, node) => {
                setSelectedNodeId(selectedNodeId === node.id ? null : node.id);
                if (spofMode && onDirectBlastClick) {
                    onDirectBlastClick(node.id);
                }
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            fitView
        >
            <Background color="#1e293b" gap={16} />
            <Controls style={{ background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)', borderRadius: '6px', overflow: 'hidden', transform: 'scale(0.88)', transformOrigin: 'bottom left' }} />
            <MiniMap
                style={{ width: 118, height: 74, background: '#0f172a', border: '1px solid var(--color-border)', borderRadius: 6 }}
                nodeStrokeColor={(n) => n.data.color as string}
                nodeColor="#1e293b"
                maskColor="rgba(0,0,0,0.72)"
            />
            <Panel position="bottom-center" style={{ background: 'rgba(10,12,16,0.82)', padding: '5px 12px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.08)', display: 'flex', gap: '12px', alignItems: 'center' }}>
                {Object.entries(EDGE_STYLES).map(([type, style]) => {
                    const hasEdge = edgesData.some((e: any) => e.edge_type === type);
                    if (!hasEdge) return null;
                    return (
                        <div key={type} style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '10px' }}>
                            <div style={{ width: 16, height: 2, background: style.color, borderTop: `2px ${style.dash ? 'dashed' : 'solid'} ${style.color}` }} />
                            <span style={{ color: style.color, fontWeight: 700 }}>{style.label}</span>
                        </div>
                    );
                })}
            </Panel>
        </ReactFlow>
    );
};


export function ArchitecturePage() {
    const { t, language } = useTranslation();
    const { currentUser } = useAuth();
    const confirmAction = useConfirm();
    const actor = currentUser.name;
    const canEdit = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const [refreshKey, setRefreshKey] = useState(0);
    const [showNodeForm, setShowNodeForm] = useState(false);
    const [showEdgeForm, setShowEdgeForm] = useState(false);
    const { selectedProgramId, setSelectedProgramId: selectProgram } = useProgram();
    const [contextParams, setContextParams] = useSearchParams();
    const contextProgram = contextParams.get('program');
    const setSelectedProgramId = (id: ID) => {
        selectProgram(id);
        if (contextParams.has('program')) setContextParams({}, { replace: true });
    };
    const [scope, setScope] = useState<'process' | 'company'>(() => (contextParams.get('record') || contextParams.get('view') === 'systems' || !contextParams.has('process') ? 'company' : 'process'));
    const esUi = language === 'es';
    const [impactNodeId, setImpactNodeId] = useState<ID | null>(null);
    const [selectedNodeId, setSelectedNodeId] = useState<ID | null>(() => contextParams.get('record') as ID | null);
    const [activeTab, setActiveTab] = useState<'graph' | 'edges' | 'changes'>(() => contextParams.get('view') === 'edges' ? 'edges' : 'graph');
    const [graphViewMode, setGraphViewMode] = useState<'topology' | 'swimlanes' | 'spof'>('topology');
    const [layoutDirection, setLayoutDirection] = useState<'LR' | 'TB'>('LR');
    const [topologyExpanded, setTopologyExpanded] = useState(false);
    const topologyDialogRef = useRef<HTMLDialogElement | null>(null);
    const topologyExpandBtnRef = useRef<HTMLButtonElement | null>(null);
    const topologyDialogTitleId = useId();

    useEffect(() => {
        const dlg = topologyDialogRef.current;
        if (!topologyExpanded || !dlg) return;
        if (!dlg.open) {
            if (typeof dlg.showModal === 'function') dlg.showModal();
            else dlg.setAttribute('open', '');
        }
        const onClose = () => {
            dlg.returnValue = '';
            setTopologyExpanded(false);
            requestAnimationFrame(() => topologyExpandBtnRef.current?.focus());
        };
        dlg.addEventListener('close', onClose, { once: true });
        return () => dlg.removeEventListener('close', onClose);
    }, [topologyExpanded]);
    const refresh = useCallback(() => setRefreshKey(k => k + 1), []);
    const programs = useMemo(() => ProgramService.getAll(), [refreshKey]);
    const program = programs.find(p => p.id === contextProgram) ?? ((selectedProgramId && selectedProgramId !== ALL_PROGRAMS)
        ? programs.find(p => p.id === selectedProgramId) || programs[0]
        : programs[0]);

    const teams = useMemo(
        () => (program ? TeamService.getByProgram(program.id) : []),
        [program?.id, refreshKey]
    );
    const nodes = useMemo(
        () => (program ? ArchNodeService.getByProgram(program.id) : []),
        [program?.id, refreshKey]
    );
    const allConnections = program ? ArchEdgeService.getByProgram(program.id) : [];
    const edges = useMemo(
        () => program ? ArchEdgeService.getTechnicalByProgram(program.id) : [],
        [program, refreshKey]
    );
    const changes = useMemo(
        () => (program ? ArchChangeService.getByProgram(program.id) : []),
        [program?.id, refreshKey]
    );

    const activeImpactNodeId = useMemo(
        () => (impactNodeId && nodes.some(n => n.id === impactNodeId) ? impactNodeId : null),
        [impactNodeId, nodes]
    );
    const activeSelectedNodeId = useMemo(
        () => (selectedNodeId && nodes.some(n => n.id === selectedNodeId) ? selectedNodeId : null),
        [selectedNodeId, nodes]
    );

    const impactedNodes = useMemo(
        () => (activeImpactNodeId ? findImpactedNodes(edges, activeImpactNodeId) : []),
        [edges, activeImpactNodeId]
    );

    const handleCreateNode = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program) return;
        try {
            ArchNodeService.create({
                name: fd.get('name') as string, type: fd.get('type') as string,
                description: fd.get('description') as string, owner_team_id: (fd.get('owner_team_id') as string || null) as ID | null,
                program_id: program.id, tags: (fd.get('tags') as string || '').split(',').map(t => t.trim()).filter(Boolean),
            }, actor);
            setShowNodeForm(false); toast.success('Architectural node added.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleCreateEdge = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        if (!program) return;
        try {
            ArchEdgeService.create({
                source_node_id: fd.get('source_node_id') as ID, target_node_id: fd.get('target_node_id') as ID,
                edge_type: fd.get('edge_type') as string, description: fd.get('description') as string,
                program_id: program.id,
            }, actor);
            setShowEdgeForm(false); toast.success('Dependency edge added.'); refresh();
        } catch (err: any) { toast.error(err.message); }
    };

    const handleDeleteNode = async (id: ID) => {
        const confirmed = await confirmAction({
            title: 'Delete Architectural Node?',
            message: 'Delete this node and all its connections?',
            confirmLabel: 'Delete Node',
            destructive: true,
        });
        if (!confirmed) return;
        // Delete edges connected to this node first
        edges.filter(e => e.source_node_id === id || e.target_node_id === id).forEach(e => ArchEdgeService.delete(e.id));
        ArchNodeService.delete(id, actor);
        setSelectedNodeId(null); setImpactNodeId(null); toast.success('Node removed.'); refresh();
    };

    const handleDeleteEdge = (id: ID) => {
        ArchEdgeService.delete(id);
        refresh();
    };

    const teamNameById = useMemo(
        () => Object.fromEntries(teams.map(tm => [tm.id, tm.name])) as Record<string, string>,
        [teams]
    );

    const swimlaneNodes: MapNodeItem[] = useMemo(
        () =>
            nodes.map(n => {
                const laneTag = n.tags.find(t => t.toLowerCase().startsWith('lane:'));
                const resolvedLane =
                    (n.owner_team_id && teamNameById[n.owner_team_id]) ||
                    (laneTag ? laneTag.slice(5) : '') ||
                    'External / Shared';
                return {
                    id: n.id,
                    name: n.name,
                    type: n.type,
                    role_lane: resolvedLane,
                    critical: n.critical,
                    description: n.description,
                    tags: n.tags,
                };
            }),
        [nodes, teamNameById]
    );

    const swimlaneEdges: MapEdgeItem[] = useMemo(
        () =>
            edges.map(e => ({
                id: e.id,
                source: e.source_node_id,
                target: e.target_node_id,
                edge_type: e.edge_type,
                description: e.description,
            })),
        [edges]
    );

    const handleChangeNodeTeam = (nodeId: ID, teamId: ID | null) => {
        try {
            ArchNodeService.update(nodeId, { owner_team_id: teamId }, actor);
            toast.success('Updated component owner team / swimlane.');
            refresh();
        } catch (err: any) {
            toast.error(err?.message || 'Failed to update owner team.');
        }
    };

    const selectedNode = activeSelectedNodeId ? nodes.find(n => n.id === activeSelectedNodeId) : null;
    const selectedNodeEdges = selectedNode ? edges.filter(e => e.source_node_id === selectedNode.id || e.target_node_id === selectedNode.id) : [];

    return (
        <div className="architecture-page">
            <div className="page__header" style={{ marginBottom: 'var(--space-md)' }}>
                <div>
                    <h2 className="page__title">{t('arch.title')}</h2>
                    <p className="page__subtitle">{t('arch.subtitle')}</p>
                </div>
                <Link className="btn btn--secondary btn--sm" to={'/roadmap' + (program
                    ? '?' + new URLSearchParams({ program: program.id }) : '')}>
                    {esUi ? 'Plan de mejora' : 'Improvement plan'}
                </Link>
            </div>

            <div role="group" aria-label={esUi ? 'Alcance de la arquitectura' : 'Architecture scope'} style={{ display: 'flex', gap: 4, marginBottom: 'var(--space-sm)', alignItems: 'center', flexWrap: 'wrap' }}>
                <button type="button" className={`btn btn--sm ${scope === 'process' ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={scope === 'process'} onClick={() => setScope('process')}>
                    {esUi ? '🔀 Por proceso (As-Is / To-Be)' : '🔀 By process (As-Is / To-Be)'}
                </button>
                <button type="button" className={`btn btn--sm ${scope === 'company' ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={scope === 'company'} onClick={() => setScope('company')}>
                    {esUi ? 'Sistemas del programa' : 'Program systems'}
                </button>
                <span className="text-xs text-muted">
                    {scope === 'process'
                        ? (esUi ? 'Sistemas que usa cada proceso, leídos en vivo de AI Process Studio.' : 'Systems each process uses, read live from AI Process Studio.')
                        : (esUi ? 'Inventario de sistemas publicado desde los procesos, agrupado por programa de mejora.' : 'Systems inventory published from processes, grouped by improvement program.')}
                </span>
            </div>

            {scope === 'process' ? (
                <ProcessArchitectureView />
            ) : programs.length === 0 ? (
                <div className="empty-state">
                    <div className="empty-state__icon">🏗️</div>
                    <div className="empty-state__title">No programs yet</div>
                    <div className="empty-state__text">Create a program to start mapping your architecture.</div>
                </div>
            ) : (
                <>
                    <div className="toolbar" style={{ flexWrap: 'wrap', gap: 'var(--space-sm)', marginBottom: 'var(--space-sm)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-sm)' }}>
                            <label style={{ fontSize: 'var(--font-size-xs)', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                                {esUi ? 'Programa de mejora:' : 'Improvement program:'}
                            </label>
                            <select
                                className="form-select"
                                style={{ width: 'auto', minWidth: '210px', padding: '5px 28px 5px 10px', fontSize: 'var(--font-size-xs)' }}
                                value={program?.id || ''}
                                onChange={e => { setSelectedProgramId(e.target.value as ID); setSelectedNodeId(null); setImpactNodeId(null); refresh(); }}
                            >
                                {programs.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                        </div>

                        <div className="toolbar__spacer" />

                        <div style={{ display: 'flex', background: 'var(--color-bg-tertiary)', padding: '3px', borderRadius: 'var(--radius-md)' }}>
                            {([['graph', '🗺️ Graph'], ['edges', '🔗 Edges'], ['changes', '📜 Changes']] as const).map(([tab, label]) => (
                                <button
                                    key={tab}
                                    style={{
                                        border: 'none',
                                        background: activeTab === tab ? 'var(--color-bg-secondary)' : 'transparent',
                                        color: activeTab === tab ? 'var(--color-accent-primary)' : 'var(--color-text-muted)',
                                        padding: '4px 12px',
                                        borderRadius: '5px',
                                        fontSize: 'var(--font-size-xs)',
                                        fontWeight: 600,
                                        cursor: 'pointer',
                                        transition: 'all 0.2s ease',
                                        boxShadow: activeTab === tab ? 'var(--shadow-sm)' : 'none',
                                    }}
                                    onClick={() => setActiveTab(tab as any)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        <div style={{ display: 'flex', gap: 'var(--space-xs)' }}>
                            <button className="btn btn--secondary btn--sm" onClick={() => setShowEdgeForm(!showEdgeForm)} disabled={!canEdit || nodes.length < 2}>🔗 Add Edge</button>
                            <button className="btn btn--primary btn--sm" disabled={!canEdit} onClick={() => setShowNodeForm(!showNodeForm)}>🧩 ＋ Add Node</button>
                        </div>
                    </div>

                    {/* Compact horizontal KPI strip */}
                    <div
                        style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                            gap: '8px',
                            marginBottom: 'var(--space-md)',
                        }}
                    >
                        {[
                            { label: '🧩 Nodes', value: nodes.length, color: 'var(--color-accent-primary)' },
                            { label: '🔗 Edges', value: edges.length, color: 'var(--color-accent-primary)' },
                            { label: '📜 Changes', value: changes.length, color: 'var(--color-accent-primary)' },
                            { label: '💥 Impacted', value: impactedNodes.length, color: 'var(--color-danger)' },
                        ].map((stat) => (
                            <div
                                key={stat.label}
                                style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    padding: '6px 12px',
                                    background: 'var(--color-bg-secondary)',
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 'var(--radius-md)',
                                }}
                            >
                                <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                                    {stat.label}
                                </span>
                                <span style={{ fontSize: '1rem', fontWeight: 700, color: stat.color }}>
                                    {stat.value}
                                </span>
                            </div>
                        ))}
                    </div>

                    {/* Forms */}
                    {showNodeForm && (
                        <div className="card mb-base" style={{ padding: 'var(--space-md)', animation: 'slideUp 0.25s ease', border: '1px solid var(--color-border)' }}>
                            <div className="card__header" style={{ marginBottom: 'var(--space-sm)', paddingBottom: 'var(--space-xs)', borderBottom: '1px solid var(--color-border)' }}>
                                <h3 className="card__title" style={{ fontSize: 'var(--font-size-sm)' }}>🧩 New Architecture Component</h3>
                            </div>
                            <form onSubmit={handleCreateNode}>
                                <div className="form-row">
                                    <div className="form-group"><label className="form-label">Name *</label><input className="form-input" name="name" required placeholder="e.g. User Service" autoFocus /></div>
                                    <div className="form-group"><label className="form-label">Type</label><select className="form-select" name="type">{NODE_TYPES.map(t => <option key={t} value={t}>{NODE_ICONS[t]} {t}</option>)}</select></div>
                                </div>
                                <div className="form-row">
                                    <div className="form-group"><label className="form-label">Owner Team</label><select className="form-select" name="owner_team_id"><option value="">None</option>{teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></div>
                                    <div className="form-group"><label className="form-label">Tags (comma-separated)</label><input className="form-input" name="tags" placeholder="auth, core, payments" /></div>
                                </div>
                                <div className="form-group"><label className="form-label">Description</label><textarea className="form-textarea" name="description" placeholder="What does this component do?" rows={2} /></div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setShowNodeForm(false)}>Cancel</button>
                                    <button type="submit" className="btn btn--primary btn--sm">Create Node</button>
                                </div>
                            </form>
                        </div>
                    )}

                    {showEdgeForm && nodes.length >= 2 && (
                        <div className="card mb-base" style={{ padding: 'var(--space-md)', animation: 'slideUp 0.25s ease', border: '1px solid var(--color-border)' }}>
                            <div className="card__header" style={{ marginBottom: 'var(--space-sm)', paddingBottom: 'var(--space-xs)', borderBottom: '1px solid var(--color-border)' }}>
                                <h3 className="card__title" style={{ fontSize: 'var(--font-size-sm)' }}>🔗 New Dependency Connection</h3>
                            </div>
                            <form onSubmit={handleCreateEdge}>
                                <div className="form-row">
                                    <div className="form-group"><label className="form-label">Source *</label><select className="form-select" name="source_node_id" required><option value="">Select source node...</option>{nodes.map(n => <option key={n.id} value={n.id}>{NODE_ICONS[n.type]} {n.name}</option>)}</select></div>
                                    <div className="form-group">
                                        <label className="form-label">Connection Type</label>
                                        <select className="form-select" name="edge_type">
                                            {EDGE_TYPES.map(t => <option key={t} value={t}>{EDGE_STYLES[t]?.label || t}</option>)}
                                        </select>
                                    </div>
                                    <div className="form-group"><label className="form-label">Target *</label><select className="form-select" name="target_node_id" required><option value="">Select target node...</option>{nodes.map(n => <option key={n.id} value={n.id}>{NODE_ICONS[n.type]} {n.name}</option>)}</select></div>
                                </div>
                                <div className="form-group"><label className="form-label">Description</label><input className="form-input" name="description" placeholder="e.g. REST API calls for user data" /></div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--space-sm)' }}>
                                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setShowEdgeForm(false)}>Cancel</button>
                                    <button type="submit" className="btn btn--primary btn--sm">Create Connection</button>
                                </div>
                            </form>
                        </div>
                    )}

                    {/* ==================== GRAPH TAB ==================== */}
                    {activeTab === 'graph' && (
                        <div style={{ display: 'grid', gridTemplateColumns: selectedNode ? '1fr 256px' : '1fr', gap: 'var(--space-md)', alignItems: 'start' }}>
                            <div className="card" style={{ padding: 0, overflow: 'hidden', border: '1px solid var(--color-border)' }}>
                                <div className="card__header" style={{ padding: '8px 12px', marginBottom: 0, background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)', flexWrap: 'wrap', gap: '8px' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                        <div role="tablist" aria-label="Architecture map views" className="nexus-view-tablist">
                                            {(
                                                [
                                                    ['topology', '🗺️ Topología (LR/TB)'],
                                                    ['swimlanes', '🏊 Swimlanes por Equipo'],
                                                    ['spof', '💥 SPOF / Blast Radius'],
                                                ] as const
                                            ).map(([mode, label]) => (
                                                <button
                                                    key={mode}
                                                    type="button"
                                                    role="tab"
                                                    aria-selected={graphViewMode === mode}
                                                    className="nexus-view-tab"
                                                    onClick={() => setGraphViewMode(mode)}
                                                >
                                                    {label}
                                                </button>
                                            ))}
                                        </div>
                                        {graphViewMode !== 'swimlanes' && (
                                            <>
                                                <button
                                                    type="button"
                                                    className="btn btn--secondary btn--sm"
                                                    style={{ padding: '3px 9px', fontSize: '11px' }}
                                                    onClick={() => setLayoutDirection(d => (d === 'LR' ? 'TB' : 'LR'))}
                                                    title="Toggle map flow direction"
                                                >
                                                    {layoutDirection === 'LR' ? t('arch.dir_lr') : t('arch.dir_tb')}
                                                </button>
                                                <button
                                                    ref={topologyExpandBtnRef}
                                                    type="button"
                                                    className="btn btn--secondary btn--sm"
                                                    style={{ padding: '3px 9px', fontSize: '11px' }}
                                                    onClick={() => setTopologyExpanded(true)}
                                                    title="Expand LR/TB topology fullscreen (Esc to exit)"
                                                >
                                                    <Maximize2 size={11} aria-hidden="true" /> Expand
                                                </button>
                                            </>
                                        )}
                                    </div>
                                    <div style={{ display: 'flex', gap: 'var(--space-xs)', alignItems: 'center' }}>
                                        <span style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Blast Radius:</span>
                                        <select
                                            className="form-select"
                                            style={{ width: 'auto', minWidth: '165px', fontSize: '11px', padding: '3px 24px 3px 8px' }}
                                            value={activeImpactNodeId || ''}
                                            onChange={e => setImpactNodeId((e.target.value || null) as ID | null)}
                                        >
                                            <option value="">None (Default)</option>
                                            {nodes.map(n => <option key={n.id} value={n.id}>{NODE_ICONS[n.type]} {n.name}</option>)}
                                        </select>
                                    </div>
                                </div>

                                {nodes.length === 0 ? (
                                    <div className="empty-state" style={{ padding: 'var(--space-2xl)' }}>
                                        <div className="empty-state__icon">🏗️</div>
                                        <div className="empty-state__title">No nodes yet</div>
                                        <div className="empty-state__text">Add your first architectural node to start mapping.</div>
                                    </div>
                                ) : graphViewMode === 'swimlanes' ? (
                                    <SwimlaneCanvas
                                        title={`${program?.name || 'Program'} — Team Swimlanes`}
                                        subtitle="Grouped by Owner Team · Cross-team dependencies highlighted"
                                        rawNodes={swimlaneNodes}
                                        rawEdges={swimlaneEdges}
                                        height={540}
                                        externalSelectedId={activeSelectedNodeId}
                                        onSelectNodeExternal={id => setSelectedNodeId(id as ID | null)}
                                        blastSourceId={activeImpactNodeId}
                                        blastImpactedIds={new Set(impactedNodes)}
                                    />
                                ) : (
                                    <>
                                        <div style={{ width: '100%', height: '540px', background: '#0a0c12', position: 'relative' }}>
                                            {topologyExpanded ? (
                                                <div
                                                    style={{
                                                        height: '100%',
                                                        display: 'flex',
                                                        alignItems: 'center',
                                                        justifyContent: 'center',
                                                        color: 'var(--color-text-muted)',
                                                        fontSize: '12px',
                                                    }}
                                                >
                                                    Viewing Topology ({layoutDirection}) in Expanded Mode (press Esc to return)
                                                </div>
                                            ) : (
                                                <ReactFlowProvider>
                                                    <ReactFlowGraph
                                                        nodesData={nodes}
                                                        edgesData={edges}
                                                        teamNameById={teamNameById}
                                                        impactedNodes={impactedNodes}
                                                        impactNodeId={activeImpactNodeId}
                                                        selectedNodeId={activeSelectedNodeId}
                                                        setSelectedNodeId={setSelectedNodeId}
                                                        spofMode={graphViewMode === 'spof'}
                                                        onDirectBlastClick={(id: ID) =>
                                                            setImpactNodeId(prev => (prev === id ? null : id))
                                                        }
                                                        direction={layoutDirection}
                                                    />
                                                </ReactFlowProvider>
                                            )}
                                        </div>
                                        <dialog
                                            ref={topologyDialogRef}
                                            className="nexus-fullscreen-dialog"
                                            aria-labelledby={topologyDialogTitleId}
                                        >
                                            {topologyExpanded && (
                                                <>
                                                    <div className="nexus-fullscreen-dialog__bar">
                                                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                                                            <h1 id={topologyDialogTitleId} className="nexus-confirm-dialog__title" style={{ fontSize: '1rem' }}>
                                                                🗺️ {program?.name || 'Architecture'} — Expanded Topology ({layoutDirection})
                                                            </h1>
                                                            <button
                                                                type="button"
                                                                className="btn btn--secondary btn--sm"
                                                                onClick={() => setLayoutDirection(d => (d === 'LR' ? 'TB' : 'LR'))}
                                                            >
                                                                {layoutDirection === 'LR' ? t('arch.dir_lr') : t('arch.dir_tb')}
                                                            </button>
                                                        </div>
                                                        <form method="dialog">
                                                            <button type="submit" value="close" className="btn btn--secondary btn--sm" autoFocus>
                                                                <X size={13} aria-hidden="true" /> Close (Esc)
                                                            </button>
                                                        </form>
                                                    </div>
                                                    <div className="nexus-fullscreen-dialog__body">
                                                        <div style={{ width: '100%', height: '100%', background: '#0a0c12', position: 'relative' }}>
                                                            <ReactFlowProvider>
                                                                <ReactFlowGraph
                                                                    nodesData={nodes}
                                                                    edgesData={edges}
                                                                    teamNameById={teamNameById}
                                                                    impactedNodes={impactedNodes}
                                                                    impactNodeId={activeImpactNodeId}
                                                                    selectedNodeId={activeSelectedNodeId}
                                                                    setSelectedNodeId={setSelectedNodeId}
                                                                    spofMode={graphViewMode === 'spof'}
                                                                    onDirectBlastClick={(id: ID) =>
                                                                        setImpactNodeId(prev => (prev === id ? null : id))
                                                                    }
                                                                    direction={layoutDirection}
                                                                />
                                                            </ReactFlowProvider>
                                                        </div>
                                                    </div>
                                                </>
                                            )}
                                        </dialog>
                                    </>
                                )}
                            </div>

                            {/* Compact Node detail panel */}
                            {selectedNode && (
                                <div className="card" style={{ padding: 0, position: 'sticky', top: 'var(--space-md)', animation: 'slideLeft 0.2s ease', border: '1px solid var(--color-border)', boxShadow: 'var(--shadow-md)' }}>
                                    <div className="card__header" style={{ padding: '10px 12px', marginBottom: 0, background: 'var(--color-bg-tertiary)', borderBottom: '1px solid var(--color-border)' }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
                                            <span style={{ fontSize: '1.05rem', background: 'var(--color-bg-elevated)', borderRadius: '6px', width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                                {NODE_ICONS[selectedNode.type]}
                                            </span>
                                            <div style={{ flex: 1, minWidth: 0 }}>
                                                <h3 className="card__title" style={{ fontSize: '0.85rem', lineHeight: 1.2 }}>{selectedNode.name}</h3>
                                                <LinkedProcessOrigin kind="architecture" recordId={selectedNode.id} />
                                                <div style={{ fontSize: '9.5px', color: NODE_COLORS[selectedNode.type], fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>{selectedNode.type}</div>
                                            </div>
                                            <button
                                                type="button"
                                                onClick={() => setSelectedNodeId(null)}
                                                style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', fontSize: '12px', padding: '2px 4px' }}
                                                title="Close inspector"
                                            >
                                                ✕
                                            </button>
                                        </div>
                                    </div>

                                    <div style={{ padding: '10px 12px' }}>
                                        <div style={{ marginBottom: '10px' }}>
                                            <label
                                                htmlFor="inspector-owner-team"
                                                style={{ display: 'block', fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '4px' }}
                                            >
                                                🏊 Owner Team / Swimlane
                                            </label>
                                            <select
                                                id="inspector-owner-team" disabled={!canEdit}
                                                className="form-select"
                                                style={{ fontSize: '11.5px', padding: '4px 8px' }}
                                                value={selectedNode.owner_team_id || ''}
                                                onChange={e =>
                                                    handleChangeNodeTeam(
                                                        selectedNode.id,
                                                        (e.target.value || null) as ID | null
                                                    )
                                                }
                                            >
                                                <option value="">External / Shared</option>
                                                {teams.map(tm => (
                                                    <option key={tm.id} value={tm.id}>
                                                        {tm.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                        {selectedNode.description ? (
                                            <div style={{ marginBottom: '8px', padding: '6px 8px', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-sm)', fontSize: '11.5px', lineHeight: '1.4', color: 'var(--color-text-secondary)' }}>
                                                {selectedNode.description}
                                            </div>
                                        ) : (
                                            <div className="text-muted text-xs italic" style={{ marginBottom: '8px' }}>No description provided.</div>
                                        )}

                                        {selectedNode.tags.length > 0 && (
                                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', marginBottom: '10px' }}>
                                                {selectedNode.tags.map(t => <span key={t} className="badge badge--neutral" style={{ fontSize: '9.5px', padding: '1px 6px' }}>#{t}</span>)}
                                            </div>
                                        )}

                                        <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '8px' }}>
                                            <h4 style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '6px' }}>
                                                Dependencies ({selectedNodeEdges.length})
                                            </h4>

                                            {selectedNodeEdges.length === 0 ? (
                                                <div className="text-muted text-xs">No connections found.</div>
                                            ) : (
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px', maxHeight: '240px', overflowY: 'auto' }}>
                                                    {selectedNodeEdges.map(edge => {
                                                        const isSource = edge.source_node_id === selectedNode.id;
                                                        const otherNode = nodes.find(n => n.id === (isSource ? edge.target_node_id : edge.source_node_id));
                                                        const style = EDGE_STYLES[edge.edge_type] || { color: '#888', label: edge.edge_type };
                                                        return (
                                                            <div key={edge.id} style={{
                                                                display: 'flex', alignItems: 'center', gap: '6px', padding: '5px 7px',
                                                                background: 'var(--color-bg-elevated)', borderRadius: 'var(--radius-sm)',
                                                                fontSize: '11px', borderLeft: `2.5px solid ${style.color}`,
                                                            }}>
                                                                <span style={{ fontSize: '11px' }}>{isSource ? '➡️' : '⬅️'}</span>
                                                                <div style={{ flex: 1, minWidth: 0 }}>
                                                                    <div style={{ fontWeight: 600, color: 'var(--color-text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{otherNode ? otherNode.name : '(Unknown)'}</div>
                                                                    <div style={{ fontSize: '9.5px', color: style.color }}>{style.label}</div>
                                                                </div>
                                                                <button className="btn btn--sm" style={{ color: 'var(--color-danger)', padding: '1px 3px', opacity: 0.65 }} onClick={() => handleDeleteEdge(edge.id)} title="Remove connection">✕</button>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                        </div>

                                        <div style={{ marginTop: '10px', paddingTop: '8px', borderTop: '1px solid var(--color-border)', textAlign: 'right' }}>
                                            <button className="btn btn--secondary btn--sm" style={{ width: '100%', justifyContent: 'center', color: 'var(--color-danger)', borderColor: 'var(--color-danger)', padding: '4px 8px', fontSize: '11px' }} disabled={!canEdit} onClick={() => handleDeleteNode(selectedNode.id)}>Delete Component</button>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* ==================== EDGES TAB ==================== */}
                    {activeTab === 'edges' && (
                        <div className="card">
                            <div className="card__header" style={{ padding: 'var(--space-md) var(--space-lg)', borderBottom: '1px solid var(--color-border)' }}>
                                <h3 className="card__title">🔗 All Connections ({allConnections.length})</h3>
                            </div>
                            {allConnections.length === 0 ? (
                                <div style={{ padding: 'var(--space-xl)', textAlign: 'center' }} className="text-muted">
                                    No connections yet. Add nodes first, then create edges to connect them.
                                </div>
                            ) : (
                                <div className="table-wrapper" tabIndex={0} role="region" aria-label="Architecture connections">
                                    <table>
                                        <thead>
                                            <tr><th>Source</th><th>Connection Type</th><th>Target</th><th>Description</th><th>Action</th></tr>
                                        </thead>
                                        <tbody>
                                            {allConnections.map(edge => {
                                                const src = nodes.find(n => n.id === edge.source_node_id);
                                                const tgt = nodes.find(n => n.id === edge.target_node_id);
                                                const style = EDGE_STYLES[edge.edge_type] || { color: '#888', label: edge.edge_type };
                                                return (
                                                    <tr key={edge.id} className="hover-row" aria-current={contextParams.get('record') === edge.id || undefined}
                                                        style={contextParams.get('record') === edge.id ? { background: 'var(--color-bg-tertiary)' } : undefined}>
                                                        <td style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                                                            {src ? <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>{NODE_ICONS[src.type]} {src.name}</span> : '(deleted)'}
                                                        </td>
                                                        <td>
                                                            <span className="badge" style={{ color: style.color, background: 'var(--color-bg-tertiary)', border: `1px solid ${style.color}40` }}>
                                                                {edge.handoff && !edge.handoff.confirmed
                                                                    ? (esUi ? 'Traspaso pendiente' : 'Handoff pending review')
                                                                    : style.label}
                                                            </span>
                                                        </td>
                                                        <td style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                                                            {tgt ? <span style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>{NODE_ICONS[tgt.type]} {tgt.name}</span> : '(deleted)'}
                                                        </td>
                                                        <td className="text-muted" style={{ fontSize: '13px' }}>
                                                            {edge.description || '—'}
                                                            {edge.handoff && <div>
                                                                {edge.handoff.count}×
                                                                {edge.handoff.viaManual && (esUi ? ' · Vía manual' : ' · Via manual')}
                                                                {edge.handoff.rework && (esUi ? ' · Retrabajo' : ' · Rework')}
                                                                {edge.handoff.confirmed && (esUi ? ' · Confirmado por ' : ' · Confirmed by ') + edge.handoff.confirmed.created_by}
                                                                <LinkedProcessOrigin kind="architecture-edge" recordId={edge.id} />
                                                            </div>}
                                                        </td>
                                                        <td>
                                                            {canEdit && edge.handoff && !edge.handoff.confirmed && !edge.handoff.viaManual && (
                                                                <button type="button" className="btn btn--secondary btn--sm" onClick={async () => {
                                                                    if (!await confirmAction({
                                                                        title: esUi ? 'Confirmar integración técnica' : 'Confirm technical integration',
                                                                        message: esUi ? 'Confirma que los sistemas se comunican directamente y que has verificado la conexión.' : 'Confirm that the systems communicate directly and you have verified the connection.',
                                                                    })) return;
                                                                    ArchEdgeService.confirmHandoff(edge.id, actor);
                                                                    refresh();
                                                                }}>
                                                                    {esUi ? 'Confirmar integración' : 'Confirm integration'}
                                                                </button>
                                                            )}
                                                            <button disabled={!canEdit} className="btn btn--sm" style={{ color: 'var(--color-danger)', background: 'none', border: 'none', cursor: 'pointer', fontSize: '16px', opacity: 0.7 }} onClick={() => handleDeleteEdge(edge.id)} title="Delete connection">🗑️</button>
                                                        </td>
                                                    </tr>
                                                );
                                            })}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                        </div>
                    )}

                    {/* ==================== CHANGES TAB ==================== */}
                    {activeTab === 'changes' && (
                        <div className="card">
                            <div className="card__header" style={{ padding: 'var(--space-md) var(--space-lg)', borderBottom: '1px solid var(--color-border)' }}>
                                <h3 className="card__title">📜 Change Audit Log ({changes.length})</h3>
                            </div>
                            {changes.length === 0 ? (
                                <div style={{ padding: 'var(--space-xl)', textAlign: 'center' }} className="text-muted">No changes recorded yet.</div>
                            ) : (
                                <div style={{ padding: 'var(--space-sm)' }}>
                                    {changes.slice().reverse().map(c => (
                                        <div key={c.id} style={{
                                            display: 'flex', gap: 'var(--space-md)', alignItems: 'center',
                                            padding: 'var(--space-md)',
                                            borderBottom: '1px solid var(--color-border)',
                                            transition: 'background 0.2s'
                                        }} className="hover:bg-tertiary">
                                            <span style={{
                                                width: '10px', height: '10px', borderRadius: '50%', flexShrink: 0,
                                                background: c.change_type === 'added' ? 'var(--color-success)' : c.change_type === 'removed' ? 'var(--color-danger)' : 'var(--color-warning)',
                                                boxShadow: c.change_type === 'added' ? '0 0 5px var(--color-success)' : 'none'
                                            }} />
                                            <span style={{ flex: 1, color: 'var(--color-text-primary)', fontSize: 'var(--font-size-sm)' }}>{c.description}</span>
                                            <div style={{ textAlign: 'right' }}>
                                                <div style={{ fontSize: '11px', fontWeight: 600, color: 'var(--color-text-primary)' }}>{c.actor}</div>
                                                <div className="text-xs text-muted">{new Date(c.timestamp).toLocaleString()}</div>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}
        </div>
    );
}
