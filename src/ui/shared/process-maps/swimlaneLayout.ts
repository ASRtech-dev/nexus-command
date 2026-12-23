// ============================================================
// Nexus Command — Deterministic 2D Swimlane & BPMN Layout Engine
// Pure TypeScript (100% unit-testable, zero external layout deps)
// ============================================================

import { MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import {
    LANE_BAND_PALETTE,
    LANE_TYPE_META,
    NODE_TYPE_ICONS,
    TIER_COLORS,
    inferLaneType,
    type LaneType,
    type MapEdgeItem,
    type MapNodeItem,
    type ProcessAnalysisOverlay,
    type StepOverlayItem,
    type SwimlaneOrientation,
} from './types';

export interface LaneStat {
    lane: string;
    laneType: LaneType;
    stepCount: number;
    totalTouchMin: number;
    totalWaitMin: number;
    outgoingHandoffs: number;
    incomingHandoffs: number;
}

export interface SwimlaneLayoutOptions {
    orientation: SwimlaneOrientation;
    showBpmnOverlay: boolean;
    highlightHandoffs: boolean;
    highlightCriticalPath: boolean;
    showVaAndTiers: boolean;
    status?: string;
    blastSourceId?: string | null;
    blastImpactedIds?: Set<string>;
}

export interface SwimlaneLayoutResult {
    nodes: Node[];
    edges: Edge[];
    lanes: LaneStat[];
    crossLaneHandoffs: number;
    reworkEdgesCount: number;
    spofNodeIds: Set<string>;
}

const STEP_W = 192;
const STEP_H = 92;
const COL_STEP_H = 248;
const LANE_HEADER_W = 168;
const LANE_HEADER_H = 54;
const LANE_PAD_Y = 24;
const SUBROW_STEP = 112;
const BPMN_EVENT_SIZE = 44;
const BPMN_GW_SIZE = 46;

/** Identify DFS back-edges + explicitly marked rework edges so topological ranking stays acyclic. */
function detectBackEdges(nodeIds: string[], edges: MapEdgeItem[], analysis?: ProcessAnalysisOverlay | null): Set<string> {
    const reworkKeys = new Set<string>();
    const cyclePairs = new Set<string>();

    if (analysis?.cycles) {
        for (const cyc of analysis.cycles) {
            if (cyc.length >= 2) {
                // Last edge closing the cycle is the rework return edge
                const lastSrc = cyc[cyc.length - 1];
                const lastTgt = cyc[0];
                cyclePairs.add(`${lastSrc}->${lastTgt}`);
            }
        }
    }

    const adj = new Map<string, string[]>();
    for (const id of nodeIds) adj.set(id, []);
    for (const e of edges) {
        const key = `${e.source}->${e.target}`;
        if (e.is_rework || cyclePairs.has(key)) {
            reworkKeys.add(key);
            continue;
        }
        adj.get(e.source)?.push(e.target);
    }

    // DFS gray-set back-edge detection for any unmarked cycle
    const color = new Map<string, 0 | 1 | 2>();
    for (const id of nodeIds) color.set(id, 0);

    const dfs = (u: string) => {
        color.set(u, 1);
        for (const v of adj.get(u) || []) {
            const c = color.get(v) ?? 0;
            if (c === 1) {
                reworkKeys.add(`${u}->${v}`);
            } else if (c === 0) {
                dfs(v);
            }
        }
        color.set(u, 2);
    };

    for (const id of nodeIds) {
        if ((color.get(id) ?? 0) === 0) dfs(id);
    }

    return reworkKeys;
}

/** Compute topological column ranks (Kahn's longest-path rank on DAG edges). */
function computeTopologicalColumns(
    nodeIds: string[],
    forwardEdges: Array<{ source: string; target: string }>
): Map<string, number> {
    const inDeg = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const id of nodeIds) {
        inDeg.set(id, 0);
        adj.set(id, []);
    }
    for (const e of forwardEdges) {
        adj.get(e.source)?.push(e.target);
        inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }

    const rank = new Map<string, number>();
    const queue: string[] = [];
    for (const id of nodeIds) {
        if ((inDeg.get(id) ?? 0) === 0) {
            rank.set(id, 0);
            queue.push(id);
        }
    }

    let head = 0;
    while (head < queue.length) {
        const u = queue[head++];
        const ru = rank.get(u) ?? 0;
        for (const v of adj.get(u) || []) {
            const nextR = Math.max(rank.get(v) ?? 0, ru + 1);
            rank.set(v, nextR);
            const rem = (inDeg.get(v) ?? 1) - 1;
            inDeg.set(v, rem);
            if (rem === 0) queue.push(v);
        }
    }

    // Fallback for any disconnected/residual node
    nodeIds.forEach((id, i) => {
        if (!rank.has(id)) rank.set(id, i);
    });

    return rank;
}

export function buildSwimlaneLayout(
    rawNodes: MapNodeItem[],
    rawEdges: MapEdgeItem[],
    stepOverlays: StepOverlayItem[] = [],
    analysis: ProcessAnalysisOverlay | null | undefined = null,
    options: SwimlaneLayoutOptions
): SwimlaneLayoutResult {
    const overlayById = new Map(stepOverlays.map(o => [o.node_id, o]));
    const cleanNodes = rawNodes.map((n, idx) => ({
        ...n,
        id: String(n.id || `step_${idx}`),
        name: String(n.name || n.id || `Step ${idx + 1}`),
        role_lane: String(n.role_lane || 'Operations').trim() || 'Operations',
        duration_min: Number(n.duration_min ?? 0),
        wait_min: Number(n.wait_min ?? 0),
    }));

    const nodeIds = cleanNodes.map(n => n.id);
    const nodeIdSet = new Set(nodeIds);
    const nodeById = new Map(cleanNodes.map(n => [n.id, n]));

    // Deduplicate valid edges
    const seenEdges = new Set<string>();
    const validEdges: MapEdgeItem[] = [];
    rawEdges.forEach((e, idx) => {
        const src = String(e.source || '');
        const tgt = String(e.target || '');
        const key = `${src}->${tgt}`;
        if (nodeIdSet.has(src) && nodeIdSet.has(tgt) && src !== tgt && !seenEdges.has(key)) {
            seenEdges.add(key);
            validEdges.push({ ...e, id: e.id || `sl_edge_${idx}_${src}_${tgt}`, source: src, target: tgt });
        }
    });

    const reworkKeys = detectBackEdges(nodeIds, validEdges, analysis);
    const forwardEdges = validEdges.filter(e => !reworkKeys.has(`${e.source}->${e.target}`));

    // Compute degrees for BPMN Start/End/Gateway + SPOF
    const inDeg = new Map<string, number>();
    const outDeg = new Map<string, number>();
    for (const id of nodeIds) {
        inDeg.set(id, 0);
        outDeg.set(id, 0);
    }
    for (const e of forwardEdges) {
        outDeg.set(e.source, (outDeg.get(e.source) ?? 0) + 1);
        inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
    }

    const spofNodeIds = new Set<string>();
    for (const sp of analysis?.spof_nodes || []) {
        const sid = sp.node_id || sp.id;
        if (sid) spofNodeIds.add(String(sid));
    }
    for (const n of cleanNodes) {
        if (n.critical || ((inDeg.get(n.id) ?? 0) >= 2 && (outDeg.get(n.id) ?? 0) >= 2)) {
            spofNodeIds.add(n.id);
        }
    }

    // Critical path set
    const cpList = analysis?.critical_path_nodes || [];
    const cpNodeSet = new Set(cpList);
    const cpEdgeSet = new Set<string>();
    for (let i = 0; i < cpList.length - 1; i++) {
        cpEdgeSet.add(`${cpList[i]}->${cpList[i + 1]}`);
    }

    // Group lanes in deterministic order of first appearance
    const laneOrder: string[] = [];
    const laneNodesMap = new Map<string, typeof cleanNodes>();
    for (const n of cleanNodes) {
        if (!laneNodesMap.has(n.role_lane)) {
            laneOrder.push(n.role_lane);
            laneNodesMap.set(n.role_lane, []);
        }
        laneNodesMap.get(n.role_lane)!.push(n);
    }

    // Topological columns (shift by +1 when BPMN StartEvent is shown)
    const rawCols = computeTopologicalColumns(nodeIds, forwardEdges);
    const colOffset = options.showBpmnOverlay ? 1 : 0;
    const nodeCols = new Map<string, number>();
    let maxCol = 0;
    for (const id of nodeIds) {
        const c = (rawCols.get(id) ?? 0) + colOffset;
        nodeCols.set(id, c);
        if (c > maxCol) maxCol = c;
    }

    // Determine sub-rows within each (lane, col) cell so nodes never overlap
    const cellOccupancy = new Map<string, string[]>();
    const laneMaxSubrows = new Map<string, number>();
    for (const lane of laneOrder) laneMaxSubrows.set(lane, 1);

    for (const n of cleanNodes) {
        const col = nodeCols.get(n.id) ?? 0;
        const cKey = `${n.role_lane}::${col}`;
        const list = cellOccupancy.get(cKey) || [];
        list.push(n.id);
        cellOccupancy.set(cKey, list);
        laneMaxSubrows.set(n.role_lane, Math.max(laneMaxSubrows.get(n.role_lane) ?? 1, list.length));
    }

    // Compute per-lane stats
    let crossLaneHandoffs = 0;
    let reworkEdgesCount = 0;
    const laneOutgoing = new Map<string, number>();
    const laneIncoming = new Map<string, number>();
    for (const e of validEdges) {
        const sLane = nodeById.get(e.source)?.role_lane || '';
        const tLane = nodeById.get(e.target)?.role_lane || '';
        if (reworkKeys.has(`${e.source}->${e.target}`)) reworkEdgesCount++;
        if (sLane && tLane && sLane !== tLane) {
            crossLaneHandoffs++;
            laneOutgoing.set(sLane, (laneOutgoing.get(sLane) ?? 0) + 1);
            laneIncoming.set(tLane, (laneIncoming.get(tLane) ?? 0) + 1);
        }
    }

    const lanes: LaneStat[] = laneOrder.map(lane => {
        const items = laneNodesMap.get(lane) || [];
        const laneType = items.length > 0 ? inferLaneType(items[0]) : 'human';
        return {
            lane,
            laneType,
            stepCount: items.length,
            totalTouchMin: Number(items.reduce((s, x) => s + x.duration_min, 0).toFixed(1)),
            totalWaitMin: Number(items.reduce((s, x) => s + x.wait_min, 0).toFixed(1)),
            outgoingHandoffs: laneOutgoing.get(lane) ?? 0,
            incomingHandoffs: laneIncoming.get(lane) ?? 0,
        };
    });

    const isHorizontal = options.orientation === 'H';
    const totalCols = maxCol + (options.showBpmnOverlay ? 2 : 1);
    const totalMainSpan = Math.max(totalCols * COL_STEP_H + 100, 620);

    const rfNodes: Node[] = [];
    const rfEdges: Edge[] = [];
    const laneOffsets = new Map<string, { start: number; size: number }>();

    // 1. Emit Lane Background Bands
    let cursorCross = 16;
    lanes.forEach((lStat, idx) => {
        const subrows = laneMaxSubrows.get(lStat.lane) ?? 1;
        const bandCrossSize = isHorizontal
            ? Math.max(146, LANE_PAD_Y * 2 + subrows * SUBROW_STEP)
            : Math.max(244, 28 * 2 + subrows * (STEP_W + 24));

        laneOffsets.set(lStat.lane, { start: cursorCross, size: bandCrossSize });
        const meta = LANE_TYPE_META[lStat.laneType];

        rfNodes.push({
            id: `lane_band_${idx}`,
            type: 'laneBand',
            position: isHorizontal ? { x: 12, y: cursorCross } : { x: cursorCross, y: 12 },
            draggable: false,
            selectable: false,
            connectable: false,
            focusable: false,
            zIndex: -1,
            style: isHorizontal
                ? { width: LANE_HEADER_W + totalMainSpan, height: bandCrossSize, pointerEvents: 'none' }
                : { width: bandCrossSize, height: LANE_HEADER_H + totalMainSpan, pointerEvents: 'none' },
            data: {
                lane: lStat.lane,
                laneType: lStat.laneType,
                icon: meta.icon,
                accent: meta.accent,
                bgTint: LANE_BAND_PALETTE[idx % LANE_BAND_PALETTE.length],
                stepCount: lStat.stepCount,
                totalTouchMin: lStat.totalTouchMin,
                totalWaitMin: lStat.totalWaitMin,
                orientation: options.orientation,
                headerWidth: LANE_HEADER_W,
                headerHeight: LANE_HEADER_H,
            },
        });

        cursorCross += bandCrossSize + 10;
    });

    // 2. Emit Process Step Nodes positioned inside their Swimlane band
    const stepPositionMap = new Map<string, { x: number; y: number }>();
    for (const n of cleanNodes) {
        const col = nodeCols.get(n.id) ?? 0;
        const cKey = `${n.role_lane}::${col}`;
        const cellItems = cellOccupancy.get(cKey) || [n.id];
        const subIdx = Math.max(0, cellItems.indexOf(n.id));
        const band = laneOffsets.get(n.role_lane) || { start: 16, size: 150 };

        const x = isHorizontal
            ? 12 + LANE_HEADER_W + 36 + col * COL_STEP_H
            : band.start + 26 + subIdx * (STEP_W + 24);
        const y = isHorizontal
            ? band.start + LANE_PAD_Y + subIdx * SUBROW_STEP
            : 12 + LANE_HEADER_H + 34 + col * 156;

        stepPositionMap.set(n.id, { x, y });

        const ov = overlayById.get(n.id);
        const tier = options.showVaAndTiers ? ov?.recommended_tier || '' : '';
        const va = options.showVaAndTiers ? ov?.va_classification || '' : '';
        const defaultColor =
            options.status === 'to_be_designed' || options.status === 'automated' ? '#10b981' : '#6366f1';
        const color = tier ? TIER_COLORS[tier] || defaultColor : defaultColor;
        const isCriticalPath = options.highlightCriticalPath && cpNodeSet.has(n.id);
        const isSpof = spofNodeIds.has(n.id);
        const isBlastSource = options.blastSourceId === n.id;
        const isBlastImpacted = Boolean(options.blastImpactedIds?.has(n.id));
        const isDimmed = Boolean(options.blastSourceId && !isBlastSource && !isBlastImpacted);

        rfNodes.push({
            id: n.id,
            type: 'processStep',
            position: { x, y },
            targetPosition: isHorizontal ? Position.Left : Position.Top,
            sourcePosition: isHorizontal ? Position.Right : Position.Bottom,
            data: {
                id: n.id,
                name: n.name,
                type: n.type || 'service',
                icon: NODE_TYPE_ICONS[String(n.type || 'service')] || '⚙️',
                role_lane: n.role_lane,
                actor_subject: n.actor_subject || '',
                laneType: inferLaneType(n),
                duration_min: n.duration_min,
                wait_min: n.wait_min,
                automated: Boolean(n.automated),
                tier,
                va,
                rpn: ov?.rpn,
                isBottleneck: Boolean(ov?.is_toc_bottleneck || n.critical),
                isSpof,
                isCriticalPath,
                isBlastSource,
                isBlastImpacted,
                dimmed: isDimmed,
                color,
                orientation: options.orientation,
            },
        });
    }

    // 3. Optional BPMN 2.0 Overlay (StartEvent, EndEvent, ExclusiveGateway on out_deg > 1)
    const gatewayRedirectSource = new Map<string, string>();
    if (options.showBpmnOverlay && cleanNodes.length > 0) {
        const roots = cleanNodes.filter(n => (inDeg.get(n.id) ?? 0) === 0);
        const leaves = cleanNodes.filter(n => (outDeg.get(n.id) ?? 0) === 0);

        const firstRoot = roots[0] || cleanNodes[0];
        const firstBand = laneOffsets.get(firstRoot.role_lane) || { start: 16, size: 150 };
        const startPos = isHorizontal
            ? { x: 12 + LANE_HEADER_W + 40, y: firstBand.start + LANE_PAD_Y + 24 }
            : { x: firstBand.start + firstBand.size / 2 - BPMN_EVENT_SIZE / 2, y: 12 + LANE_HEADER_H + 24 };

        rfNodes.push({
            id: '__bpmn_start__',
            type: 'bpmnEvent',
            position: startPos,
            draggable: false,
            selectable: false,
            data: { kind: 'start', label: 'Start', orientation: options.orientation },
        });
        for (const r of roots.length > 0 ? roots : [cleanNodes[0]]) {
            rfEdges.push({
                id: `__bpmn_e_start_${r.id}`,
                source: '__bpmn_start__',
                target: r.id,
                type: 'smoothstep',
                style: { stroke: '#10b981', strokeWidth: 1.8 },
                markerEnd: { type: MarkerType.ArrowClosed, color: '#10b981' },
            });
        }

        const lastLeaf = leaves[leaves.length - 1] || cleanNodes[cleanNodes.length - 1];
        const lastBand = laneOffsets.get(lastLeaf.role_lane) || { start: 16, size: 150 };
        const endCol = maxCol + 1;
        const endPos = isHorizontal
            ? { x: 12 + LANE_HEADER_W + 36 + endCol * COL_STEP_H, y: lastBand.start + LANE_PAD_Y + 24 }
            : {
                  x: lastBand.start + lastBand.size / 2 - BPMN_EVENT_SIZE / 2,
                  y: 12 + LANE_HEADER_H + 34 + endCol * 156,
              };

        rfNodes.push({
            id: '__bpmn_end__',
            type: 'bpmnEvent',
            position: endPos,
            draggable: false,
            selectable: false,
            data: { kind: 'end', label: 'End', orientation: options.orientation },
        });
        for (const lf of leaves.length > 0 ? leaves : [cleanNodes[cleanNodes.length - 1]]) {
            rfEdges.push({
                id: `__bpmn_e_end_${lf.id}`,
                source: lf.id,
                target: '__bpmn_end__',
                type: 'smoothstep',
                style: { stroke: '#ef4444', strokeWidth: 1.8 },
                markerEnd: { type: MarkerType.ArrowClosed, color: '#ef4444' },
            });
        }

        // Inject ExclusiveGateway diamonds after branching nodes (out_deg > 1)
        for (const n of cleanNodes) {
            if ((outDeg.get(n.id) ?? 0) > 1) {
                const pos = stepPositionMap.get(n.id);
                if (!pos) continue;
                const gwId = `__bpmn_gw_${n.id}`;
                gatewayRedirectSource.set(n.id, gwId);
                rfNodes.push({
                    id: gwId,
                    type: 'bpmnGateway',
                    position: isHorizontal
                        ? { x: pos.x + STEP_W + 14, y: pos.y + STEP_H / 2 - BPMN_GW_SIZE / 2 }
                        : { x: pos.x + STEP_W / 2 - BPMN_GW_SIZE / 2, y: pos.y + STEP_H + 14 },
                    draggable: false,
                    selectable: false,
                    data: { label: 'XOR', orientation: options.orientation },
                });
                rfEdges.push({
                    id: `__bpmn_e_gw_${n.id}`,
                    source: n.id,
                    target: gwId,
                    type: 'straight',
                    style: { stroke: '#f59e0b', strokeWidth: 1.8 },
                    markerEnd: { type: MarkerType.ArrowClosed, color: '#f59e0b' },
                });
            }
        }
    }

    // 4. Emit Smart Handoff / Critical-Path / Rework Edges
    validEdges.forEach((e, idx) => {
        const key = `${e.source}->${e.target}`;
        const isRework = reworkKeys.has(key);
        const sLane = nodeById.get(e.source)?.role_lane || '';
        const tLane = nodeById.get(e.target)?.role_lane || '';
        const isCrossLane = Boolean(sLane && tLane && sLane !== tLane);
        const isCritical = options.highlightCriticalPath && cpEdgeSet.has(key);
        const effectiveSource = !isRework && gatewayRedirectSource.has(e.source)
            ? gatewayRedirectSource.get(e.source)!
            : e.source;

        const inBlast =
            options.blastSourceId &&
            (e.source === options.blastSourceId || options.blastImpactedIds?.has(e.source)) &&
            (e.target === options.blastSourceId || options.blastImpactedIds?.has(e.target));

        let strokeColor = '#6366f1';
        let strokeWidth = 1.7;
        let dashArray: string | undefined = e.edge_type === 'async_event' ? '6,4' : undefined;

        if (isRework) {
            strokeColor = '#ef4444';
            strokeWidth = 2.2;
            dashArray = '6,4';
        } else if (isCritical) {
            strokeColor = '#38bdf8';
            strokeWidth = 2.8;
        } else if (options.highlightHandoffs && isCrossLane) {
            strokeColor = '#f59e0b';
            strokeWidth = 2.4;
        } else if (options.status === 'to_be_designed' || options.status === 'automated') {
            strokeColor = '#10b981';
        }

        if (options.blastSourceId) {
            if (inBlast) {
                strokeColor = '#ef4444';
                strokeWidth = 2.8;
            }
        }

        const badgeLabel = isRework
            ? '↩ Rework'
            : e.decision_condition
              ? e.decision_condition
              : options.highlightHandoffs && isCrossLane
                ? '⇄ Handoff'
                : '';

        rfEdges.push({
            id: e.id || `sl_edge_${idx}`,
            source: effectiveSource,
            target: e.target,
            type: 'smartHandoff',
            animated: isRework || isCritical || e.edge_type === 'async_event',
            style: {
                stroke: strokeColor,
                strokeWidth,
                strokeDasharray: dashArray,
                opacity: options.blastSourceId && !inBlast ? 0.18 : 1,
            },
            markerEnd: { type: MarkerType.ArrowClosed, color: strokeColor },
            data: {
                badgeLabel,
                badgeColor: strokeColor,
                isCrossLane,
                isRework,
                isCritical,
                edgeType: e.edge_type || 'data_flow',
                fromLane: sLane,
                toLane: tLane,
            },
        });
    });

    return {
        nodes: rfNodes,
        edges: rfEdges,
        lanes,
        crossLaneHandoffs,
        reworkEdgesCount,
        spofNodeIds,
    };
}
