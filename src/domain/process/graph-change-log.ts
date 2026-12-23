// ============================================================
// Nexus Command — Deterministic change log between two process-graph versions.
// Used to pre-fill the revision note (no typing needed) and to describe each saved
// revision in the version timeline. Pure functions, no LLM.
// ============================================================

import { diffGraphs, normalizeGraph, type DiffField, type ToBeGraph } from './to-be-graph';

export interface GraphChange {
    kind: 'added_step' | 'removed_step' | 'changed_step' | 'added_link' | 'removed_link';
    text: string;
}

const FIELD_LABEL: Record<DiffField, { es: string; en: string }> = {
    name: { es: 'nombre', en: 'name' },
    role_lane: { es: 'responsable', en: 'lane' },
    type: { es: 'tipo', en: 'type' },
    system: { es: 'sistema', en: 'system' },
    lean_action: { es: 'acción lean', en: 'lean action' },
    duration_min: { es: 'tiempo de trabajo', en: 'touch time' },
    wait_min: { es: 'espera', en: 'wait' },
    automated: { es: 'automatización', en: 'automation' },
};

const edgeKey = (s: string, t: string) => `${s}\u0000${t}`;

/** List the human-readable changes from `before` to `after` (ids are matched exactly). */
export function describeGraphChanges(before: ToBeGraph, after: ToBeGraph, es: boolean): GraphChange[] {
    const diff = diffGraphs(before, after);
    const beforeName = new Map(before.nodes.map(n => [n.id, n.name]));
    const afterName = new Map(after.nodes.map(n => [n.id, n.name]));
    const name = (id: string) => `«${afterName.get(id) ?? beforeName.get(id) ?? id}»`;
    const changes: GraphChange[] = [];
    for (const id of diff.added) {
        changes.push({ kind: 'added_step', text: (es ? 'Paso añadido ' : 'Added step ') + name(id) });
    }
    for (const id of diff.removed) {
        changes.push({ kind: 'removed_step', text: (es ? 'Paso eliminado ' : 'Removed step ') + `«${beforeName.get(id) ?? id}»` });
    }
    for (const c of diff.changed) {
        // `automated` follows the lean action; do not report it twice.
        const fields = c.fields.filter(f => !(f === 'automated' && c.fields.includes('lean_action')));
        if (!fields.length) continue;
        const labels = fields.map(f => FIELD_LABEL[f][es ? 'es' : 'en']).join(', ');
        const label = c.fields.includes('name')
            ? `«${beforeName.get(c.asIsId) ?? c.asIsId}» → ${name(c.id)}`
            : name(c.id);
        changes.push({ kind: 'changed_step', text: `${label}: ${labels}` });
    }
    const beforeEdges = new Set(before.edges.map(e => edgeKey(e.source, e.target)));
    const afterEdges = new Set(after.edges.map(e => edgeKey(e.source, e.target)));
    for (const e of after.edges) {
        if (beforeEdges.has(edgeKey(e.source, e.target))) continue;
        changes.push({ kind: 'added_link', text: (es ? 'Conexión ' : 'Link ') + `${name(e.source)} → ${name(e.target)}` });
    }
    for (const e of before.edges) {
        if (afterEdges.has(edgeKey(e.source, e.target))) continue;
        const from = `«${beforeName.get(e.source) ?? e.source}»`;
        const to = `«${beforeName.get(e.target) ?? e.target}»`;
        changes.push({ kind: 'removed_link', text: (es ? 'Conexión quitada ' : 'Link removed ') + `${from} → ${to}` });
    }
    return changes;
}

/** One-line note (3–500 chars, as the server requires) summarising the changes. */
export function summarizeGraphChanges(changes: GraphChange[], es: boolean): string {
    if (!changes.length) return es ? 'Revisión sin cambios de estructura' : 'Revision without structural changes';
    const parts: string[] = [];
    let used = 0;
    for (const c of changes) {
        if (used + c.text.length + 2 > 440) break;
        parts.push(c.text);
        used += c.text.length + 2;
    }
    const rest = changes.length - parts.length;
    const tail = rest > 0 ? (es ? ` (+${rest} cambios más)` : ` (+${rest} more changes)`) : '';
    return (parts.join('; ') + tail).slice(0, 500);
}

export interface RevisionLike {
    revision: number;
    previous_graph?: Record<string, unknown> | null;
}

export interface GraphVersion {
    revision: number;
    graph: ToBeGraph;
}

/**
 * Rebuild every reachable version from the append-only revision log: the graph of revision
 * r is the `previous_graph` stored by revision r + 1, and the latest one is the current graph.
 * Newest first. Revisions whose snapshot is missing are skipped, never invented.
 */
export function reconstructVersions(current: ToBeGraph, currentRevision: number, revisions: RevisionLike[]): GraphVersion[] {
    const versions: GraphVersion[] = [{ revision: currentRevision, graph: current }];
    for (const r of [...revisions].sort((a, b) => b.revision - a.revision)) {
        const prev = r.previous_graph as { nodes?: unknown[]; edges?: unknown[] } | null | undefined;
        if (!prev || !Array.isArray(prev.nodes) || r.revision < 2) continue;
        if (versions.some(v => v.revision === r.revision - 1)) continue;
        versions.push({ revision: r.revision - 1, graph: normalizeGraph(prev.nodes, prev.edges) });
    }
    return versions.sort((a, b) => b.revision - a.revision);
}
