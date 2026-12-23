// ============================================================
// Nexus Command — Process architecture, derived live from a process graph.
// The architecture of a process is the set of systems its steps run on and the hand-offs
// between them. It is never stored separately: the source of truth is the step `system`
// field of the As-Is / To-Be graph, so a change here is a change of the process (To-Be only).
// Pure and deterministic, no LLM.
// ============================================================

import type { ToBeGraph, ToBeNode } from './to-be-graph';

export type ArchComponentKind = 'system' | 'human' | 'ai_agent' | 'external' | 'unassigned';

export interface ArchComponent {
    /** Stable key: `sys:<normalised name>` or `kind:<kind>`. */
    key: string;
    label: string;
    kind: ArchComponentKind;
    steps: Array<Pick<ToBeNode, 'id' | 'name' | 'role_lane' | 'lean_action' | 'automated'> & { inferred: boolean }>;
    critical: boolean;
    /** True when no step names this system explicitly (it was read from step names). */
    inferred: boolean;
}

export interface ArchLink {
    source: string;
    target: string;
    /** Number of step-to-step hand-offs collapsed into this link. */
    count: number;
    /** True when at least one hand-off passes through steps with no system (e.g. a human). */
    viaManual: boolean;
    rework: boolean;
}

export interface ProcessArchitecture {
    components: ArchComponent[];
    links: ArchLink[];
    /** Steps that should name a system (lane_type 'system') but do not. */
    unassignedCount: number;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function systemOf(node: Pick<ToBeNode, 'system'>): string | null {
    const raw = typeof node.system === 'string' ? node.system.trim() : '';
    return raw ? raw : null;
}

/**
 * Deterministic suggestion from a step name ending in "(System)", e.g. "Approval (ERP)" → "ERP".
 * For "(Excel → ERP)" the step works in the first one. Never overrides an explicit system.
 */
export function inferSystemFromName(name: string): string | null {
    const m = /\(([^()]{2,60})\)\s*$/.exec(name ?? '');
    if (!m) return null;
    const first = m[1].split(/→|->/)[0].trim();
    return first.length >= 2 ? first : null;
}

function effectiveSystem(node: Pick<ToBeNode, 'system' | 'name'>): { name: string; inferred: boolean } | null {
    const explicit = systemOf(node);
    if (explicit) return { name: explicit, inferred: false };
    const guess = inferSystemFromName(node.name);
    return guess ? { name: guess, inferred: true } : null;
}

/** Steps whose system is only inferred from their name (for one-click "apply suggestions"). */
export function suggestedSystems(graph: ToBeGraph): Array<{ id: string; system: string }> {
    return graph.nodes.flatMap(n => {
        const eff = effectiveSystem(n);
        return eff?.inferred ? [{ id: n.id, system: eff.name }] : [];
    });
}

export function componentKey(node: Pick<ToBeNode, 'system' | 'lane_type' | 'name'>): string {
    const sys = effectiveSystem(node)?.name ?? null;
    if (sys) return `sys:${norm(sys)}`;
    return `kind:${fallbackKind(node)}`;
}

function fallbackKind(node: Pick<ToBeNode, 'lane_type' | 'automated'>): ArchComponentKind {
    if (!node.lane_type && node.automated) return 'unassigned';
    switch (node.lane_type) {
        case 'ai_agent':
            return 'ai_agent';
        case 'external':
            return 'external';
        case 'system':
            return 'unassigned';
        default:
            return 'human';
    }
}

export const KIND_LABELS: Record<ArchComponentKind, { es: string; en: string }> = {
    system: { es: 'Sistema', en: 'System' },
    human: { es: 'Trabajo manual', en: 'Manual work' },
    ai_agent: { es: 'Agente IA sin sistema', en: 'AI agent (no system)' },
    external: { es: 'Parte externa', en: 'External party' },
    unassigned: { es: 'Sistema sin indicar', en: 'Unassigned system' },
};

export function deriveProcessArchitecture(graph: ToBeGraph, es = true): ProcessArchitecture {
    const byKey = new Map<string, ArchComponent>();
    const keyOf = new Map<string, string>();
    let unassignedCount = 0;
    for (const n of graph.nodes) {
        const key = componentKey(n);
        keyOf.set(n.id, key);
        const eff = effectiveSystem(n);
        const sys = eff?.name ?? null;
        const kind: ArchComponentKind = sys ? 'system' : fallbackKind(n);
        if (kind === 'unassigned') unassignedCount++;
        let comp = byKey.get(key);
        if (!comp) {
            comp = { key, label: sys ?? KIND_LABELS[kind][es ? 'es' : 'en'], kind, steps: [], critical: false, inferred: true };
            byKey.set(key, comp);
        }
        const inferred = Boolean(eff?.inferred);
        if (!inferred && comp.inferred) {
            comp.inferred = false;
            comp.label = sys ?? comp.label; // the first explicit spelling wins over an inferred one
        }
        comp.steps.push({ id: n.id, name: n.name, role_lane: n.role_lane, lean_action: n.lean_action, automated: n.automated, inferred });
        if (n.critical) comp.critical = true;
    }

    // Hand-offs: from each step on a real system, walk forward through steps with no system
    // until another real system is reached (A → human → B still yields A→B, "via manual").
    const out = new Map<string, Array<{ target: string; rework: boolean }>>();
    for (const e of graph.edges) {
        const list = out.get(e.source) ?? [];
        list.push({ target: e.target, rework: Boolean(e.is_rework) });
        out.set(e.source, list);
    }
    const isReal = (id: string) => (keyOf.get(id) ?? '').startsWith('sys:');
    const links = new Map<string, ArchLink>();
    const addLink = (source: string, target: string, viaManual: boolean, rework: boolean) => {
        if (source === target) return;
        const k = `${source}\u0000${target}`;
        const prev = links.get(k);
        if (prev) {
            prev.count++;
            prev.viaManual ||= viaManual;
            prev.rework ||= rework;
        } else links.set(k, { source, target, count: 1, viaManual, rework });
    };
    for (const n of graph.nodes) {
        const fromKey = keyOf.get(n.id)!;
        for (const first of out.get(n.id) ?? []) {
            const firstKey = keyOf.get(first.target);
            if (!firstKey) continue;
            if (!isReal(n.id) || isReal(first.target)) {
                // Direct hand-off between two components (pseudo-components included).
                addLink(fromKey, firstKey, false, first.rework);
                continue;
            }
            // Real system → step without system: also record the system reached behind it.
            addLink(fromKey, firstKey, false, first.rework);
            const seen = new Set<string>([first.target]);
            const stack = [first.target];
            while (stack.length) {
                const cur = stack.pop()!;
                for (const nxt of out.get(cur) ?? []) {
                    if (seen.has(nxt.target)) continue;
                    seen.add(nxt.target);
                    if (isReal(nxt.target)) addLink(fromKey, keyOf.get(nxt.target)!, true, first.rework || nxt.rework);
                    else stack.push(nxt.target);
                }
            }
        }
    }
    const order = (c: ArchComponent) => (c.kind === 'system' ? 0 : c.kind === 'unassigned' ? 1 : 2);
    return {
        components: [...byKey.values()].sort((a, b) => order(a) - order(b) || a.label.localeCompare(b.label)),
        links: [...links.values()],
        unassignedCount,
    };
}

/** Distinct system names used in a graph (first spelling wins), for pickers. */
export function systemNames(...graphs: ToBeGraph[]): string[] {
    const seen = new Map<string, string>();
    for (const g of graphs) for (const n of g.nodes) {
        const s = effectiveSystem(n)?.name ?? null;
        if (s && !seen.has(norm(s))) seen.set(norm(s), s);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

/** Assign (or clear with null) the system of the given steps. Clearing sends '' so the server overwrites it. */
export function assignSystem(graph: ToBeGraph, stepIds: string[], system: string | null): ToBeGraph {
    const ids = new Set(stepIds);
    const value = system?.trim() ?? '';
    return {
        ...graph,
        nodes: graph.nodes.map(n => (ids.has(n.id) ? { ...n, system: value } : n)),
    };
}
