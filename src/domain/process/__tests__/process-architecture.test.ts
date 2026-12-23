import { describe, expect, it } from 'vitest';
import { normalizeGraph } from '../to-be-graph';
import { assignSystem, deriveProcessArchitecture, suggestedSystems, systemNames } from '../process-architecture';
import { describeGraphChanges, reconstructVersions, summarizeGraphChanges } from '../graph-change-log';

const graph = normalizeGraph(
    [
        { id: 'a', name: 'Receive PO', role_lane: 'Sales', system: 'Outlook', duration_min: 2 },
        { id: 'b', name: 'Check stock', role_lane: 'Sales', lane_type: 'human', duration_min: 5 },
        { id: 'c', name: 'Enter order', role_lane: 'Admin', system: ' erp ', duration_min: 4 },
        { id: 'd', name: 'Confirm', role_lane: 'Admin', system: 'ERP', duration_min: 1 },
        { id: 'e', name: 'Sync', role_lane: 'IT', lane_type: 'system', duration_min: 1 },
    ],
    [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'c' },
        { source: 'c', target: 'd' },
        { source: 'd', target: 'e' },
    ]
);

describe('deriveProcessArchitecture', () => {
    it('groups steps by normalised system and falls back to lane type', () => {
        const arch = deriveProcessArchitecture(graph, false);
        const labels = arch.components.map(c => `${c.kind}:${c.label}:${c.steps.length}`);
        expect(labels).toEqual(['system:erp:2', 'system:Outlook:1', 'unassigned:Unassigned system:1', 'human:Manual work:1']);
        expect(arch.unassignedCount).toBe(1);
    });

    it('links systems through manual steps and never self-links', () => {
        const arch = deriveProcessArchitecture(graph, false);
        const via = arch.links.find(l => l.source === 'sys:outlook' && l.target === 'sys:erp');
        expect(via).toMatchObject({ viaManual: true, count: 1 });
        expect(arch.links.some(l => l.source === l.target)).toBe(false);
        expect(arch.links.some(l => l.source === 'sys:erp' && l.target === 'kind:unassigned')).toBe(true);
    });

    it('assigns and clears a system (clearing keeps an empty string for the server merge)', () => {
        const moved = assignSystem(graph, ['b'], 'SAP');
        expect(moved.nodes.find(n => n.id === 'b')?.system).toBe('SAP');
        const cleared = assignSystem(moved, ['b'], null);
        expect(cleared.nodes.find(n => n.id === 'b')?.system).toBe('');
        expect(systemNames(graph)).toEqual(['erp', 'Outlook']);
    });
});

describe('graph change log', () => {
    it('describes added/removed steps, field changes and links', () => {
        let after = assignSystem(graph, ['b'], 'SAP');
        after = { nodes: after.nodes.filter(n => n.id !== 'e'), edges: after.edges.filter(e => e.target !== 'e') };
        const changes = describeGraphChanges(graph, after, true).map(c => c.text);
        expect(changes).toContain('Paso eliminado «Sync»');
        expect(changes).toContain('«Check stock»: sistema');
        expect(changes).toContain('Conexión quitada «Confirm» → «Sync»');
        const note = summarizeGraphChanges(describeGraphChanges(graph, after, true), true);
        expect(note.length).toBeGreaterThanOrEqual(3);
        expect(note.length).toBeLessThanOrEqual(500);
    });

    it('rebuilds versions newest first from previous_graph snapshots', () => {
        const versions = reconstructVersions(graph, 3, [
            { revision: 3, previous_graph: { nodes: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }], edges: [] } },
            { revision: 2, previous_graph: { nodes: [{ id: 'x', name: 'X0' }, { id: 'y', name: 'Y' }], edges: [] } },
        ]);
        expect(versions.map(v => v.revision)).toEqual([3, 2, 1]);
        expect(versions[2].graph.nodes[0].name).toBe('X0');
    });
});

describe('system inference from step names', () => {
    it('suggests the system named in brackets without overriding explicit ones', () => {
        const g = normalizeGraph(
            [
                { id: 'a', name: 'Capture & Triage (Email)', role_lane: 'Intake', duration_min: 1 },
                { id: 'b', name: 'Fix (Excel / Spreadsheet → ERP)', role_lane: 'QA', duration_min: 1 },
                { id: 'c', name: 'Post (ERP)', role_lane: 'Admin', system: 'SAP', duration_min: 1 },
            ],
            [{ source: 'a', target: 'b' }, { source: 'b', target: 'c' }]
        );
        const arch = deriveProcessArchitecture(g, false);
        expect(arch.components.map(c => `${c.label}:${c.inferred}`)).toEqual(['Email:true', 'Excel / Spreadsheet:true', 'SAP:false']);
        expect(suggestedSystems(g)).toEqual([{ id: 'a', system: 'Email' }, { id: 'b', system: 'Excel / Spreadsheet' }]);
    });
});
