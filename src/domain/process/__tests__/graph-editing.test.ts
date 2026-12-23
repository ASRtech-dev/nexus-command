import { describe, expect, it } from 'vitest';
import type { ToBeGraph, ToBeNode } from '../to-be-graph';
import {
    duplicateStep,
    graphMetrics,
    insertStepBetween,
    laneOrder,
    patchSteps,
    reverseEdge,
    setEdgeLabel,
} from '../graph-editing';

const step = (id: string, lane: string, d: number, w: number, extra: Partial<ToBeNode> = {}): ToBeNode => ({
    id,
    name: id.toUpperCase(),
    type: 'service',
    role_lane: lane,
    duration_min: d,
    wait_min: w,
    ...extra,
});

// a → b → d and a → c → d (c is the slower branch)
const g: ToBeGraph = {
    nodes: [step('a', 'Sales', 5, 0), step('b', 'Ops', 2, 3), step('c', 'Finance', 10, 20, { automated: true }), step('d', 'Sales', 1, 0)],
    edges: [
        { source: 'a', target: 'b' },
        { source: 'a', target: 'c', decision_condition: 'No' },
        { source: 'b', target: 'd' },
        { source: 'c', target: 'd' },
    ],
};

describe('graph editing operations', () => {
    it('inserts a step on a connection and keeps the branch label on the first half', () => {
        const next = insertStepBetween(g, 'a', 'c', step('x', 'Finance', 1, 0));
        expect(next.edges).toContainEqual(expect.objectContaining({ source: 'a', target: 'x', decision_condition: 'No' }));
        expect(next.edges).toContainEqual(expect.objectContaining({ source: 'x', target: 'c' }));
        expect(next.edges.some(e => e.source === 'a' && e.target === 'c')).toBe(false);
        expect(next.nodes.map(n => n.id)).toEqual(['a', 'x', 'b', 'c', 'd']);
    });

    it('duplicates a step right after the original', () => {
        const { graph, newId } = duplicateStep(g, 'b', '(copy)');
        expect(newId).toBeTruthy();
        const copy = graph.nodes.find(n => n.id === newId);
        expect(copy?.name).toBe('B (copy)');
        expect(graph.edges).toContainEqual(expect.objectContaining({ source: 'b', target: newId }));
        expect(graph.edges).toContainEqual(expect.objectContaining({ source: newId, target: 'd' }));
    });

    it('labels, clears and reverses connections', () => {
        const labelled = setEdgeLabel(g, 'a', 'b', '  Sí ');
        expect(labelled.edges[0].decision_condition).toBe('Sí');
        expect(setEdgeLabel(labelled, 'a', 'b', '').edges[0].decision_condition).toBeUndefined();
        const rev = reverseEdge(g, 'b', 'd');
        expect(rev.edges).toContainEqual(expect.objectContaining({ source: 'd', target: 'b' }));
    });

    it('patches several steps in one change', () => {
        const next = patchSteps(g, ['a', 'd'], n => ({ ...n, role_lane: 'Ops' }));
        expect(next.nodes.filter(n => n.role_lane === 'Ops').map(n => n.id)).toEqual(['a', 'b', 'd']);
    });

    it('orders lanes by when they first act', () => {
        expect(laneOrder(g)).toEqual(['Sales', 'Ops', 'Finance']);
    });
});

describe('graphMetrics', () => {
    it('uses the longest touch + wait path as lead time and counts handoffs', () => {
        const m = graphMetrics(g);
        expect(m.leadTimeMin).toBe(36); // a(5) + c(30) + d(1)
        expect(m.criticalPath).toEqual(['a', 'c', 'd']);
        expect(m.touchMin).toBe(18);
        expect(m.waitMin).toBe(23);
        expect(m.handoffs).toBe(4);
        expect(m.automatedPct).toBe(25);
    });

    it('ignores steps marked for elimination and counts decisions apart', () => {
        const next = patchSteps(g, ['c'], n => ({ ...n, lean_action: 'ELIMINATE' }));
        const withDecision = patchSteps(next, ['b'], n => ({ ...n, type: 'decision' }));
        const m = graphMetrics(withDecision);
        expect(m.eliminated).toBe(1);
        expect(m.decisions).toBe(1);
        expect(m.steps).toBe(2);
        expect(m.leadTimeMin).toBe(11); // a(5) + b(5) + d(1)
    });
});
