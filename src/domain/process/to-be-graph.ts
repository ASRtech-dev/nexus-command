// ============================================================
// Nexus Command — To-Be graph editing primitives (pure, deterministic)
// Used by the Studio To-Be editor (HITL) and the As-Is vs. To-Be diff.
// Server remains the source of truth: PUT /processes/{id}/graph re-validates everything.
// ============================================================

export type LeanAction =
    | 'ELIMINATE'
    | 'SIMPLIFY_STANDARDIZE'
    | 'KEEP_MANUAL'
    | 'HUMAN_IN_THE_LOOP'
    | 'AUTOMATE_DETERMINISTIC'
    | 'AUTOMATE_AI_AGENT';

export interface LeanActionMeta {
    value: LeanAction;
    label: string;
    automated: boolean;
    color: string;
}

/** The 6 lean tiers (same keys/colours as TIER_COLORS); AUTOMATE_* imply automated=true. */
export const LEAN_ACTIONS: readonly LeanActionMeta[] = [
    { value: 'ELIMINATE', label: 'Eliminate', automated: false, color: '#ef4444' },
    { value: 'SIMPLIFY_STANDARDIZE', label: 'Simplify / standardize', automated: false, color: '#f59e0b' },
    { value: 'KEEP_MANUAL', label: 'Keep manual', automated: false, color: '#94a3b8' },
    { value: 'HUMAN_IN_THE_LOOP', label: 'Human in the loop', automated: false, color: '#8b5cf6' },
    { value: 'AUTOMATE_DETERMINISTIC', label: 'Automate (deterministic)', automated: true, color: '#10b981' },
    { value: 'AUTOMATE_AI_AGENT', label: 'Automate (AI agent)', automated: true, color: '#06b6d4' },
];

const LEAN_ACTION_SET = new Set<string>(LEAN_ACTIONS.map(a => a.value));

export function isLeanAction(value: unknown): value is LeanAction {
    return typeof value === 'string' && LEAN_ACTION_SET.has(value);
}

export interface ToBeNode {
    id: string;
    name: string;
    type: string;
    role_lane: string;
    lane_type?: 'human' | 'system' | 'ai_agent' | 'external';
    system?: string;
    lean_action?: LeanAction;
    duration_min: number;
    wait_min: number;
    critical?: boolean;
    automated?: boolean;
    source_step_id?: string;
}

export interface ToBeEdge {
    source: string;
    target: string;
    edge_type?: string;
    decision_condition?: string;
    is_rework?: boolean;
}

export interface ToBeGraph {
    nodes: ToBeNode[];
    edges: ToBeEdge[];
}

export interface GraphIssue {
    code:
        | 'too_few_steps'
        | 'too_many_steps'
        | 'missing_node_id'
        | 'duplicate_node_id'
        | 'empty_name'
        | 'empty_lane'
        | 'negative_time'
        | 'dangling_edge'
        | 'self_loop'
        | 'duplicate_edge'
        | 'cycle';
    node_id?: string;
    edge?: { source: string; target: string };
}

export interface GraphWarning {
    code: 'ai_agent_without_hitl';
    node_id: string;
}

function num(value: unknown): number {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : 0;
}

function edgeKey(source: string, target: string): string {
    return `${source}\u0000${target}`;
}

/** Normalize raw API graph_nodes/graph_edges into a strongly typed editable graph. */
export function normalizeGraph(rawNodes: unknown[] | undefined, rawEdges: unknown[] | undefined): ToBeGraph {
    const nodes: ToBeNode[] = (rawNodes ?? []).map((raw, idx) => {
        const n = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const node: ToBeNode = {
            id: String(n.id ?? `step_${idx + 1}`),
            name: String(n.name ?? n.id ?? `Step ${idx + 1}`),
            type: String(n.type ?? 'service'),
            role_lane: String(n.role_lane ?? n.team ?? 'Operations'),
            duration_min: num(n.duration_min),
            wait_min: num(n.wait_min),
        };
        if (typeof n.lane_type === 'string') node.lane_type = n.lane_type as ToBeNode['lane_type'];
        if (typeof n.system === 'string' && n.system) node.system = n.system;
        if (isLeanAction(n.lean_action)) node.lean_action = n.lean_action;
        if (typeof n.critical === 'boolean') node.critical = n.critical;
        if (typeof n.automated === 'boolean') node.automated = n.automated;
        if (typeof n.source_step_id === 'string' && n.source_step_id) node.source_step_id = n.source_step_id;
        return node;
    });
    const edges: ToBeEdge[] = (rawEdges ?? []).map(raw => {
        const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
        const edge: ToBeEdge = {
            source: String(e.source ?? e.source_node_id ?? ''),
            target: String(e.target ?? e.target_node_id ?? ''),
        };
        if (typeof e.edge_type === 'string') edge.edge_type = e.edge_type;
        if (typeof e.decision_condition === 'string' && e.decision_condition) edge.decision_condition = e.decision_condition;
        if (typeof e.is_rework === 'boolean') edge.is_rework = e.is_rework;
        return edge;
    });
    return { nodes, edges };
}

/** Apply a lean action and its derived fields (mirrors the server-side derivation). */
export function applyLeanAction(node: ToBeNode, action: LeanAction | undefined): ToBeNode {
    const next: ToBeNode = { ...node };
    if (!action) {
        delete next.lean_action;
        return next;
    }
    next.lean_action = action;
    next.automated = action === 'AUTOMATE_DETERMINISTIC' || action === 'AUTOMATE_AI_AGENT';
    if (action === 'AUTOMATE_AI_AGENT') next.lane_type = 'ai_agent';
    return next;
}

/**
 * Remove a step and re-stitch predecessors to successors (port of the optimizer's NVA splice in
 * backend/app/services/process_generator.py) so forks/joins survive the deletion.
 */
export function removeStepWithSplice(graph: ToBeGraph, nodeId: string): ToBeGraph {
    if (!graph.nodes.some(n => n.id === nodeId)) return graph;
    const preds = graph.edges.filter(e => e.target === nodeId && e.source !== nodeId);
    const succs = graph.edges.filter(e => e.source === nodeId && e.target !== nodeId);
    const kept = graph.edges.filter(e => e.source !== nodeId && e.target !== nodeId);
    const seen = new Set(kept.map(e => edgeKey(e.source, e.target)));
    const stitched: ToBeEdge[] = [];
    for (const p of preds) {
        for (const s of succs) {
            const key = edgeKey(p.source, s.target);
            if (p.source === s.target || seen.has(key)) continue;
            seen.add(key);
            stitched.push({ source: p.source, target: s.target, edge_type: p.edge_type ?? 'async_event' });
        }
    }
    return { nodes: graph.nodes.filter(n => n.id !== nodeId), edges: [...kept, ...stitched] };
}

/** Deterministic unique id for a new step. */
export function nextStepId(graph: ToBeGraph, prefix = 'tobe_step'): string {
    const ids = new Set(graph.nodes.map(n => n.id));
    let i = graph.nodes.length + 1;
    while (ids.has(`${prefix}_${i}`)) i++;
    return `${prefix}_${i}`;
}

/**
 * Insert a step after `afterId` (taking over its outgoing edges) or, when afterId is null,
 * append it after the last listed step.
 */
export function insertStepAfter(graph: ToBeGraph, afterId: string | null, node: ToBeNode): ToBeGraph {
    if (graph.nodes.some(n => n.id === node.id)) return graph;
    const anchorId = afterId ?? graph.nodes[graph.nodes.length - 1]?.id ?? null;
    const idx = anchorId ? graph.nodes.findIndex(n => n.id === anchorId) : -1;
    const nodes = [...graph.nodes];
    nodes.splice(idx + 1, 0, node);
    if (!anchorId || idx < 0) return { nodes, edges: graph.edges };
    const outgoing = graph.edges.filter(e => e.source === anchorId);
    const edges: ToBeEdge[] = graph.edges.filter(e => e.source !== anchorId);
    edges.push({ source: anchorId, target: node.id, edge_type: 'async_event' });
    for (const e of outgoing) edges.push({ ...e, source: node.id });
    return { nodes, edges };
}

/**
 * Move a step one position up (-1) or down (+1). When the swapped neighbour is directly
 * connected, the two steps exchange their places in the flow (p→a→b→s becomes p→b→a→s).
 */
export function moveStep(graph: ToBeGraph, nodeId: string, direction: -1 | 1): ToBeGraph {
    const idx = graph.nodes.findIndex(n => n.id === nodeId);
    const otherIdx = idx + direction;
    if (idx < 0 || otherIdx < 0 || otherIdx >= graph.nodes.length) return graph;
    const nodes = [...graph.nodes];
    [nodes[idx], nodes[otherIdx]] = [nodes[otherIdx], nodes[idx]];
    const a = graph.nodes[idx].id;
    const b = graph.nodes[otherIdx].id;
    const connected = graph.edges.some(
        e => (e.source === a && e.target === b) || (e.source === b && e.target === a)
    );
    if (!connected) return { nodes, edges: graph.edges };
    const swap = (id: string) => (id === a ? b : id === b ? a : id);
    const seen = new Set<string>();
    const edges: ToBeEdge[] = [];
    for (const e of graph.edges) {
        const next = { ...e, source: swap(e.source), target: swap(e.target) };
        const key = edgeKey(next.source, next.target);
        if (next.source === next.target || seen.has(key)) continue;
        seen.add(key);
        edges.push(next);
    }
    return { nodes, edges };
}

/** Client-side mirror of graph_engine.validate_process_graph (+ field checks); Kahn for cycles. */
export function validateGraph(graph: ToBeGraph): GraphIssue[] {
    const issues: GraphIssue[] = [];
    if (graph.nodes.length < 2) issues.push({ code: 'too_few_steps' });
    if (graph.nodes.length > 150) issues.push({ code: 'too_many_steps' });
    const ids = new Set<string>();
    for (const n of graph.nodes) {
        if (!n.id.trim()) {
            issues.push({ code: 'missing_node_id' });
            continue;
        }
        if (ids.has(n.id)) issues.push({ code: 'duplicate_node_id', node_id: n.id });
        ids.add(n.id);
        if (!n.name.trim()) issues.push({ code: 'empty_name', node_id: n.id });
        if (!n.role_lane.trim()) issues.push({ code: 'empty_lane', node_id: n.id });
        if (!(n.duration_min >= 0) || !(n.wait_min >= 0)) issues.push({ code: 'negative_time', node_id: n.id });
    }
    const seen = new Set<string>();
    const indeg = new Map<string, number>([...ids].map(id => [id, 0]));
    const adj = new Map<string, string[]>([...ids].map(id => [id, []]));
    for (const e of graph.edges) {
        const ref = { source: e.source, target: e.target };
        if (!ids.has(e.source) || !ids.has(e.target)) {
            issues.push({ code: 'dangling_edge', edge: ref });
            continue;
        }
        if (e.source === e.target) {
            issues.push({ code: 'self_loop', node_id: e.source, edge: ref });
            continue;
        }
        const key = edgeKey(e.source, e.target);
        if (seen.has(key)) {
            issues.push({ code: 'duplicate_edge', edge: ref });
            continue;
        }
        seen.add(key);
        adj.get(e.source)!.push(e.target);
        indeg.set(e.target, (indeg.get(e.target) ?? 0) + 1);
    }
    const queue = [...indeg.entries()].filter(([, d]) => d === 0).map(([id]) => id);
    let visited = 0;
    while (queue.length) {
        const id = queue.shift()!;
        visited++;
        for (const t of adj.get(id) ?? []) {
            const d = (indeg.get(t) ?? 0) - 1;
            indeg.set(t, d);
            if (d === 0) queue.push(t);
        }
    }
    if (visited < ids.size) {
        const inCycle = [...indeg.entries()].find(([, d]) => d > 0)?.[0];
        issues.push({ code: 'cycle', node_id: inCycle });
    }
    return issues;
}

/** HITL guard-rail: an AI-agent step should be followed by a human-in-the-loop checkpoint. */
export function graphWarnings(graph: ToBeGraph): GraphWarning[] {
    const byId = new Map(graph.nodes.map(n => [n.id, n]));
    const warnings: GraphWarning[] = [];
    for (const n of graph.nodes) {
        if (n.lean_action !== 'AUTOMATE_AI_AGENT') continue;
        // BFS downstream for any HUMAN_IN_THE_LOOP step
        const stack = graph.edges.filter(e => e.source === n.id).map(e => e.target);
        const visited = new Set<string>();
        let found = false;
        while (stack.length && !found) {
            const id = stack.pop()!;
            if (visited.has(id)) continue;
            visited.add(id);
            if (byId.get(id)?.lean_action === 'HUMAN_IN_THE_LOOP') found = true;
            for (const e of graph.edges) if (e.source === id) stack.push(e.target);
        }
        if (!found) warnings.push({ code: 'ai_agent_without_hitl', node_id: n.id });
    }
    return warnings;
}

const DIFF_FIELDS = ['name', 'role_lane', 'type', 'system', 'lean_action', 'duration_min', 'wait_min', 'automated'] as const;
export type DiffField = (typeof DIFF_FIELDS)[number];

export interface GraphDiff {
    /** As-Is node ids with no To-Be counterpart. */
    removed: string[];
    /** To-Be node ids with no As-Is counterpart. */
    added: string[];
    changed: Array<{ id: string; asIsId: string; fields: DiffField[] }>;
    /** To-Be id -> As-Is id. */
    matches: Record<string, string>;
    totals: {
        asIsTouch: number;
        asIsWait: number;
        toBeTouch: number;
        toBeWait: number;
        touchDelta: number;
        waitDelta: number;
        leadDeltaPct: number;
        /** Annual labour cost delta (negative = savings); 0 when volume/rate unknown. */
        costDelta: number;
    };
}

function normField(node: ToBeNode, field: DiffField): string | number | boolean | undefined {
    const v = node[field];
    if (field === 'automated') return Boolean(v);
    return v === '' ? undefined : v;
}

/** Deterministic diff: match by id first, then by source_step_id. */
export function diffGraphs(
    asIs: ToBeGraph,
    toBe: ToBeGraph,
    opts: { volumePerMonth?: number; hourlyRate?: number } = {}
): GraphDiff {
    const asIsById = new Map(asIs.nodes.map(n => [n.id, n]));
    const matches: Record<string, string> = {};
    const used = new Set<string>();
    for (const n of toBe.nodes) {
        if (asIsById.has(n.id) && !used.has(n.id)) {
            matches[n.id] = n.id;
            used.add(n.id);
        }
    }
    for (const n of toBe.nodes) {
        if (matches[n.id] || !n.source_step_id) continue;
        if (asIsById.has(n.source_step_id) && !used.has(n.source_step_id)) {
            matches[n.id] = n.source_step_id;
            used.add(n.source_step_id);
        }
    }
    const changed: GraphDiff['changed'] = [];
    for (const n of toBe.nodes) {
        const srcId = matches[n.id];
        if (!srcId) continue;
        const src = asIsById.get(srcId)!;
        const fields = DIFF_FIELDS.filter(f => normField(src, f) !== normField(n, f));
        if (fields.length) changed.push({ id: n.id, asIsId: srcId, fields });
    }
    const sum = (g: ToBeGraph, f: 'duration_min' | 'wait_min') => g.nodes.reduce((s, n) => s + num(n[f]), 0);
    const asIsTouch = sum(asIs, 'duration_min');
    const asIsWait = sum(asIs, 'wait_min');
    const toBeTouch = sum(toBe, 'duration_min');
    const toBeWait = sum(toBe, 'wait_min');
    const asIsLead = asIsTouch + asIsWait;
    const toBeLead = toBeTouch + toBeWait;
    const vol = num(opts.volumePerMonth);
    const rate = num(opts.hourlyRate);
    const round1 = (v: number) => Math.round(v * 10) / 10;
    return {
        removed: asIs.nodes.filter(n => !used.has(n.id)).map(n => n.id),
        added: toBe.nodes.filter(n => !matches[n.id]).map(n => n.id),
        changed,
        matches,
        totals: {
            asIsTouch: round1(asIsTouch),
            asIsWait: round1(asIsWait),
            toBeTouch: round1(toBeTouch),
            toBeWait: round1(toBeWait),
            touchDelta: round1(toBeTouch - asIsTouch),
            waitDelta: round1(toBeWait - asIsWait),
            leadDeltaPct: asIsLead > 0 ? round1(((toBeLead - asIsLead) / asIsLead) * 100) : 0,
            costDelta: Math.round(((toBeTouch - asIsTouch) / 60) * vol * 12 * rate * 100) / 100,
        },
    };
}
