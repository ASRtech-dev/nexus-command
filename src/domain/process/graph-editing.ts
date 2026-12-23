// ============================================================
// Nexus Command — pure editing operations and live metrics for the To-Be map editor.
// Every function returns a new graph (no mutation) so the editor keeps one undo entry per gesture.
// Metrics are deterministic (no LLM): lead time = longest path of touch + wait along the flow.
// ============================================================

import { nextStepId, type ToBeEdge, type ToBeGraph, type ToBeNode } from './to-be-graph';

export const DECISION_TYPE = 'decision';

export function isDecision(node: Pick<ToBeNode, 'type'>): boolean {
    return node.type === DECISION_TYPE;
}

/** Put a new step on the connection source → target (source → new → target). */
export function insertStepBetween(graph: ToBeGraph, source: string, target: string, node: ToBeNode): ToBeGraph {
    const edge = graph.edges.find(e => e.source === source && e.target === target);
    if (!edge || graph.nodes.some(n => n.id === node.id)) return graph;
    const at = graph.nodes.findIndex(n => n.id === source);
    const nodes = [...graph.nodes];
    nodes.splice(at + 1, 0, node);
    const edges = graph.edges.filter(e => e !== edge);
    // The label of a decision branch stays on the branch (decision → new step).
    edges.push({ ...edge, target: node.id }, { source: node.id, target, edge_type: edge.edge_type ?? 'async_event' });
    return { nodes, edges };
}

/** Copy a step right after the original (same lane, times and lean action). */
export function duplicateStep(graph: ToBeGraph, id: string, copySuffix: string): { graph: ToBeGraph; newId: string | null } {
    const original = graph.nodes.find(n => n.id === id);
    if (!original) return { graph, newId: null };
    const newId = nextStepId(graph);
    const copy: ToBeNode = { ...original, id: newId, name: `${original.name} ${copySuffix}`.slice(0, 220) };
    delete copy.source_step_id;
    const at = graph.nodes.findIndex(n => n.id === id);
    const nodes = [...graph.nodes];
    nodes.splice(at + 1, 0, copy);
    const outgoing = graph.edges.filter(e => e.source === id);
    const edges: ToBeEdge[] = graph.edges.filter(e => e.source !== id);
    edges.push({ source: id, target: newId, edge_type: 'async_event' });
    for (const e of outgoing) edges.push({ ...e, source: newId });
    return { graph: { nodes, edges }, newId };
}

/** Set (or clear with null/empty) the label of a connection, e.g. "Sí" / "No" on a decision. */
export function setEdgeLabel(graph: ToBeGraph, source: string, target: string, label: string | null): ToBeGraph {
    const text = label?.trim().slice(0, 200) ?? '';
    return {
        ...graph,
        edges: graph.edges.map(e => {
            if (e.source !== source || e.target !== target) return e;
            const next = { ...e };
            if (text) next.decision_condition = text;
            else delete next.decision_condition;
            return next;
        }),
    };
}

export function removeEdge(graph: ToBeGraph, source: string, target: string): ToBeGraph {
    return { ...graph, edges: graph.edges.filter(e => !(e.source === source && e.target === target)) };
}

/** Reverse a connection (target → source), keeping its label. */
export function reverseEdge(graph: ToBeGraph, source: string, target: string): ToBeGraph {
    if (graph.edges.some(e => e.source === target && e.target === source)) return graph;
    return { ...graph, edges: graph.edges.map(e => (e.source === source && e.target === target ? { ...e, source: target, target: source } : e)) };
}

/** Apply the same field change to several steps at once (one undo entry). */
export function patchSteps(graph: ToBeGraph, ids: Iterable<string>, update: (n: ToBeNode) => ToBeNode): ToBeGraph {
    const set = new Set(ids);
    return { ...graph, nodes: graph.nodes.map(n => (set.has(n.id) ? update(n) : n)) };
}

/** Topological order (Kahn); steps in a cycle are appended in list order. */
export function topoOrder(graph: ToBeGraph): string[] {
    const ids = graph.nodes.map(n => n.id);
    const indeg = new Map(ids.map(id => [id, 0]));
    const out = new Map<string, string[]>(ids.map(id => [id, []]));
    for (const e of graph.edges) {
        if (!indeg.has(e.source) || !indeg.has(e.target) || e.source === e.target) continue;
        indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
        out.get(e.source)?.push(e.target);
    }
    const queue = ids.filter(id => indeg.get(id) === 0);
    const order: string[] = [];
    while (queue.length) {
        const id = queue.shift() as string;
        order.push(id);
        for (const t of out.get(id) ?? []) {
            indeg.set(t, (indeg.get(t) ?? 0) - 1);
            if (indeg.get(t) === 0) queue.push(t);
        }
    }
    for (const id of ids) if (!order.includes(id)) order.push(id);
    return order;
}

/** Lanes in flow order (first lane to act comes first). */
export function laneOrder(graph: ToBeGraph): string[] {
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    const lanes: string[] = [];
    for (const id of topoOrder(graph)) {
        const lane = byId.get(id)?.role_lane?.trim() || '—';
        if (!lanes.includes(lane)) lanes.push(lane);
    }
    return lanes;
}

export interface GraphMetrics {
    steps: number;
    decisions: number;
    touchMin: number;
    waitMin: number;
    /** Longest path of touch + wait through the flow (parallel branches do not add up). */
    leadTimeMin: number;
    /** Connections whose two steps sit in different lanes. */
    handoffs: number;
    automatedPct: number;
    eliminated: number;
    criticalPath: string[];
}

export function graphMetrics(graph: ToBeGraph): GraphMetrics {
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    // Eliminated steps are planned to disappear: they count for nothing in the To-Be totals.
    const active = (n: ToBeNode | undefined) => Boolean(n) && n?.lean_action !== 'ELIMINATE';
    const cost = (id: string) => {
        const n = byId.get(id);
        return active(n) ? (n?.duration_min ?? 0) + (n?.wait_min ?? 0) : 0;
    };
    const best = new Map<string, number>();
    const prev = new Map<string, string | null>();
    const order = topoOrder(graph);
    for (const id of order) {
        if (!best.has(id)) {
            best.set(id, cost(id));
            prev.set(id, null);
        }
        for (const e of graph.edges) {
            if (e.source !== id || !byId.has(e.target) || e.target === id) continue;
            const cand = (best.get(id) ?? 0) + cost(e.target);
            if (order.indexOf(e.target) > order.indexOf(id) && cand > (best.get(e.target) ?? -1)) {
                best.set(e.target, cand);
                prev.set(e.target, id);
            }
        }
    }
    let end: string | null = null;
    for (const [id, v] of best) if (end === null || v > (best.get(end) ?? 0)) end = id;
    const path: string[] = [];
    for (let cur = end; cur; cur = prev.get(cur) ?? null) path.unshift(cur);

    const live = graph.nodes.filter(n => active(n));
    const tasks = live.filter(n => !isDecision(n));
    return {
        steps: tasks.length,
        decisions: live.length - tasks.length,
        touchMin: round(live.reduce((s, n) => s + n.duration_min, 0)),
        waitMin: round(live.reduce((s, n) => s + n.wait_min, 0)),
        leadTimeMin: round(end ? best.get(end) ?? 0 : 0),
        handoffs: graph.edges.filter(e => {
            const a = byId.get(e.source);
            const b = byId.get(e.target);
            return active(a) && active(b) && a?.role_lane.trim() !== b?.role_lane.trim();
        }).length,
        automatedPct: tasks.length ? Math.round((tasks.filter(n => n.automated).length / tasks.length) * 100) : 0,
        eliminated: graph.nodes.length - live.length,
        criticalPath: path,
    };
}

function round(v: number): number {
    return Math.round(v * 10) / 10;
}
