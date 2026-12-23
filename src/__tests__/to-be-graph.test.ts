import { describe, expect, it } from 'vitest';
import {
    LEAN_ACTIONS,
    applyLeanAction,
    diffGraphs,
    graphWarnings,
    insertStepAfter,
    moveStep,
    normalizeGraph,
    removeStepWithSplice,
    validateGraph,
    type ToBeGraph,
} from '../domain/process/to-be-graph';

const linear = (): ToBeGraph =>
    normalizeGraph(
        [
            { id: 'a', name: 'Intake', role_lane: 'Sales', duration_min: 5, wait_min: 10 },
            { id: 'b', name: 'Copy to Excel', role_lane: 'Admin', duration_min: 20, wait_min: 30 },
            { id: 'c', name: 'Ship', role_lane: 'Logistics', duration_min: 5, wait_min: 0 },
        ],
        [
            { source: 'a', target: 'b', edge_type: 'data_flow' },
            { source_node_id: 'b', target_node_id: 'c' },
        ]
    );

describe('to-be-graph primitives', () => {
    it('exposes the 6 lean tiers and derives automated / ai_agent lane', () => {
        expect(LEAN_ACTIONS.map(a => a.value)).toHaveLength(6);
        const g = linear();
        const ai = applyLeanAction(g.nodes[0], 'AUTOMATE_AI_AGENT');
        expect(ai.automated).toBe(true);
        expect(ai.lane_type).toBe('ai_agent');
        expect(applyLeanAction(ai, 'KEEP_MANUAL').automated).toBe(false);
        expect(applyLeanAction(ai, undefined).lean_action).toBeUndefined();
    });

    it('normalizes legacy edge keys', () => {
        expect(linear().edges[1]).toEqual({ source: 'b', target: 'c' });
    });

    it('removes a step and splices predecessors to successors', () => {
        const g = removeStepWithSplice(linear(), 'b');
        expect(g.nodes.map(n => n.id)).toEqual(['a', 'c']);
        expect(g.edges).toEqual([{ source: 'a', target: 'c', edge_type: 'data_flow' }]);
        expect(validateGraph(g)).toEqual([]);
    });

    it('inserts after a step taking over its outgoing edges', () => {
        const g = insertStepAfter(linear(), 'a', {
            id: 'x', name: 'Validate', type: 'service', role_lane: 'QA', duration_min: 1, wait_min: 0,
        });
        expect(g.nodes.map(n => n.id)).toEqual(['a', 'x', 'b', 'c']);
        expect(g.edges.map(e => `${e.source}>${e.target}`).sort()).toEqual(['a>x', 'b>c', 'x>b']);
    });

    it('moves a connected step by swapping places in the flow', () => {
        const g = moveStep(linear(), 'b', -1);
        expect(g.nodes.map(n => n.id)).toEqual(['b', 'a', 'c']);
        expect(g.edges.map(e => `${e.source}>${e.target}`).sort()).toEqual(['a>c', 'b>a']);
        expect(moveStep(linear(), 'a', -1)).toEqual(linear());
    });

    it('validates duplicates, dangling edges, self loops and cycles (Kahn)', () => {
        const g = linear();
        const codes = (graph: ToBeGraph) => validateGraph(graph).map(i => i.code);
        expect(codes({ ...g, edges: [...g.edges, { source: 'c', target: 'a' }] })).toContain('cycle');
        expect(codes({ ...g, edges: [...g.edges, { source: 'a', target: 'zz' }] })).toContain('dangling_edge');
        expect(codes({ ...g, edges: [...g.edges, { source: 'a', target: 'a' }] })).toContain('self_loop');
        expect(codes({ ...g, edges: [...g.edges, { source: 'a', target: 'b' }] })).toContain('duplicate_edge');
        expect(codes({ ...g, nodes: [...g.nodes, g.nodes[0]] })).toContain('duplicate_node_id');
        expect(codes({ nodes: [g.nodes[0]], edges: [] })).toContain('too_few_steps');
    });

    it('warns when an AI agent step has no downstream human-in-the-loop', () => {
        const g = linear();
        const withAi = { ...g, nodes: [applyLeanAction(g.nodes[0], 'AUTOMATE_AI_AGENT'), g.nodes[1], g.nodes[2]] };
        expect(graphWarnings(withAi)).toEqual([{ code: 'ai_agent_without_hitl', node_id: 'a' }]);
        const guarded = { ...withAi, nodes: [withAi.nodes[0], applyLeanAction(g.nodes[1], 'HUMAN_IN_THE_LOOP'), g.nodes[2]] };
        expect(graphWarnings(guarded)).toEqual([]);
    });

    it('diffs by id then source_step_id with time and cost totals', () => {
        const asIs = linear();
        const toBe = normalizeGraph(
            [
                { id: 'a', name: 'Intake', role_lane: 'Sales', duration_min: 1, wait_min: 0, automated: true },
                { id: 'n9', name: 'Ship', role_lane: 'Logistics', duration_min: 5, wait_min: 0, source_step_id: 'c' },
                { id: 'ctrl', name: 'HITL check', role_lane: 'QA', duration_min: 2, wait_min: 0 },
            ],
            []
        );
        const d = diffGraphs(asIs, toBe, { volumePerMonth: 100, hourlyRate: 30 });
        expect(d.removed).toEqual(['b']);
        expect(d.added).toEqual(['ctrl']);
        expect(d.matches).toEqual({ a: 'a', n9: 'c' });
        expect(d.changed).toEqual([{ id: 'a', asIsId: 'a', fields: ['duration_min', 'wait_min', 'automated'] }]);
        expect(d.totals.asIsTouch).toBe(30);
        expect(d.totals.toBeTouch).toBe(8);
        expect(d.totals.leadDeltaPct).toBe(-88.6);
        // (8-30)/60 h * 100/month * 12 * 30 = -13200
        expect(d.totals.costDelta).toBe(-13200);
    });
});
