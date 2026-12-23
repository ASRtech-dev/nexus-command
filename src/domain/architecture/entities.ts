// ============================================================
// Module 04 — Dependency & Living Architecture: Domain
// Ref: module-04-dependency-living-architecture.md
// ============================================================

import { ID, AuditInfo } from '../shared/types';

export const NODE_TYPES = ['service', 'library', 'database', 'queue', 'external', 'frontend'] as const;
export type NodeType = typeof NODE_TYPES[number];

export const EDGE_TYPES = ['sync_call', 'async_event', 'data_flow', 'depends_on'] as const;
export type EdgeType = typeof EDGE_TYPES[number];

export interface ArchitecturalNode {
    id: ID;
    name: string;
    type: NodeType;
    description: string;
    owner_team_id: ID | null;
    program_id: ID;
    tags: string[];
    critical?: boolean;
    audit: AuditInfo;
}

export interface DependencyEdge {
    id: ID;
    source_node_id: ID;
    target_node_id: ID;
    edge_type: EdgeType;
    handoff?: {
        count: number;
        viaManual: boolean;
        rework: boolean;
        confirmed?: AuditInfo;
    };
    description: string;
    program_id: ID;
    audit: AuditInfo;
}

export interface ChangeEvent {
    id: ID;
    node_id: ID;
    program_id: ID;
    change_type: 'added' | 'modified' | 'deprecated' | 'removed';
    description: string;
    timestamp: string;
    actor: string;
}

// Domain Logic

/** Deterministic impact analysis: find all nodes downstream of a given node */
export function findImpactedNodes(edges: DependencyEdge[], nodeId: ID): ID[] {
    const adj = new Map<ID, ID[]>();
    for (const edge of edges) {
        const list = adj.get(edge.source_node_id) || [];
        list.push(edge.target_node_id);
        adj.set(edge.source_node_id, list);
    }

    const visited = new Set<ID>();
    const queue: ID[] = [nodeId];
    while (queue.length > 0) {
        const current = queue.shift()!;
        if (visited.has(current)) continue;
        visited.add(current);
        const neighbors = adj.get(current) || [];
        for (const n of neighbors) {
            if (!visited.has(n)) queue.push(n);
        }
    }
    visited.delete(nodeId);
    return Array.from(visited);
}
