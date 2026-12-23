// ============================================================
// Module 01 — Dependency Graph (Directed + Cycle Detection)
// Ref: module-01-roadmaps-planning.md, section 4.2
// "Dependencies must form a directed graph"
// "Circular dependencies must be detected and rejected"
// ============================================================

import { ID } from '../shared/types';
import { CircularDependencyError } from '../shared/errors';
import { Dependency } from './entities';

/**
 * Build an adjacency list from a set of dependencies.
 * source → [targets] (source blocks/informs targets)
 */
export function buildAdjacencyList(dependencies: Dependency[]): Map<ID, ID[]> {
    const graph = new Map<ID, ID[]>();
    for (const dep of dependencies) {
        const neighbors = graph.get(dep.source_initiative_id) || [];
        neighbors.push(dep.target_initiative_id);
        graph.set(dep.source_initiative_id, neighbors);
    }
    return graph;
}

/**
 * Detect circular dependencies using DFS.
 * Returns the cycle path if found, null otherwise.
 *
 * This is deterministic — same input always produces same result.
 * Ref: module-01, section 4.2
 */
export function detectCycle(
    dependencies: Dependency[],
    newSourceId: ID,
    newTargetId: ID
): string[] | null {
    const graph = buildAdjacencyList(dependencies);

    // Add the proposed new edge
    const existing = graph.get(newSourceId) || [];
    existing.push(newTargetId);
    graph.set(newSourceId, existing);

    // DFS from newTargetId to see if we can reach newSourceId
    const visited = new Set<ID>();
    const recursionStack = new Set<ID>();
    const path: ID[] = [];

    function dfs(node: ID): string[] | null {
        visited.add(node);
        recursionStack.add(node);
        path.push(node);

        const neighbors = graph.get(node) || [];
        for (const neighbor of neighbors) {
            if (!visited.has(neighbor)) {
                const result = dfs(neighbor);
                if (result) return result;
            } else if (recursionStack.has(neighbor)) {
                // Found a cycle: extract it from path
                const cycleStart = path.indexOf(neighbor);
                return [...path.slice(cycleStart), neighbor];
            }
        }

        path.pop();
        recursionStack.delete(node);
        return null;
    }

    // Check all nodes reachable from the graph
    const allNodes = new Set<ID>();
    for (const [source, targets] of graph) {
        allNodes.add(source);
        for (const t of targets) allNodes.add(t);
    }

    for (const node of allNodes) {
        if (!visited.has(node)) {
            const cycle = dfs(node);
            if (cycle) return cycle;
        }
    }

    return null;
}

/**
 * Check if an existing set of dependencies already contains any cycle (DFS).
 */
export function hasExistingCycle(dependencies: Dependency[]): boolean {
    const graph = buildAdjacencyList(dependencies);
    const visited = new Set<ID>();
    const recursionStack = new Set<ID>();

    function dfs(node: ID): boolean {
        visited.add(node);
        recursionStack.add(node);
        for (const neighbor of graph.get(node) || []) {
            if (!visited.has(neighbor)) {
                if (dfs(neighbor)) return true;
            } else if (recursionStack.has(neighbor)) {
                return true;
            }
        }
        recursionStack.delete(node);
        return false;
    }

    const allNodes = new Set<ID>();
    for (const [source, targets] of graph) {
        allNodes.add(source);
        for (const t of targets) allNodes.add(t);
    }

    for (const node of allNodes) {
        if (!visited.has(node) && dfs(node)) return true;
    }
    return false;
}

/**
 * Validate that adding a dependency would not create a cycle.
 * Throws CircularDependencyError if it would.
 */
export function validateNoCycle(
    existingDependencies: Dependency[],
    newSourceId: ID,
    newTargetId: ID
): void {
    const cycle = detectCycle(existingDependencies, newSourceId, newTargetId);
    if (cycle) {
        throw new CircularDependencyError(cycle);
    }
}

/**
 * Get all downstream dependencies (transitive) from a given initiative.
 * Used for impact analysis and scenario simulation.
 * Ref: module-01, section 5
 */
export function getDownstreamInitiatives(
    dependencies: Dependency[],
    initiativeId: ID
): ID[] {
    const graph = buildAdjacencyList(dependencies);
    const visited = new Set<ID>([initiativeId]);
    const result: ID[] = [];

    function bfs(startId: ID): void {
        const queue: ID[] = [startId];
        while (queue.length > 0) {
            const current = queue.shift()!;
            const neighbors = graph.get(current) || [];
            for (const neighbor of neighbors) {
                if (!visited.has(neighbor)) {
                    visited.add(neighbor);
                    result.push(neighbor);
                    queue.push(neighbor);
                }
            }
        }
    }

    bfs(initiativeId);
    return result;
}
