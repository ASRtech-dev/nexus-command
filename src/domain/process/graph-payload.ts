// Serialise an editable graph into the PUT /processes/{id}/graph body (nodes + edges).
// An empty `system` is sent as '' so the server merge clears it (null values are skipped there).

import type { ToBeGraph, ToBeNode, ToBeEdge } from './to-be-graph';

export type GraphNodePayload = Pick<ToBeNode, 'id' | 'name' | 'type' | 'role_lane' | 'duration_min' | 'wait_min'> &
    Partial<Pick<ToBeNode, 'lane_type' | 'system' | 'lean_action' | 'critical' | 'automated' | 'source_step_id'>>;
export type GraphEdgePayload = ToBeEdge;

export function toPayload(graph: ToBeGraph): { nodes: GraphNodePayload[]; edges: GraphEdgePayload[] } {
    return {
        nodes: graph.nodes.map(n => ({
            id: n.id,
            name: n.name.trim(),
            type: n.type || 'service',
            role_lane: n.role_lane.trim(),
            duration_min: n.duration_min,
            wait_min: n.wait_min,
            ...(n.lane_type ? { lane_type: n.lane_type } : {}),
            // Always sent: an empty value clears it, so restoring an older version is exact.
            system: (n.system ?? '').trim(),
            ...(n.lean_action ? { lean_action: n.lean_action } : {}),
            ...(n.critical !== undefined ? { critical: n.critical } : {}),
            ...(n.automated !== undefined ? { automated: n.automated } : {}),
            ...(n.source_step_id ? { source_step_id: n.source_step_id } : {}),
        })),
        edges: graph.edges.map(e => ({
            source: e.source,
            target: e.target,
            ...(e.edge_type ? { edge_type: e.edge_type } : {}),
            ...(e.decision_condition ? { decision_condition: e.decision_condition } : {}),
            ...(e.is_rework !== undefined ? { is_rework: e.is_rework } : {}),
        })),
    };
}
