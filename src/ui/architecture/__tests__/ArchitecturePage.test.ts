import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { Node, Edge } from '@xyflow/react';
import { getLayoutedElements } from '../ArchitecturePage';

describe('Architecture Dagre Layout Isolation & Change Scoping', () => {
    beforeEach(() => {
        localStorage.clear();
        vi.resetModules();
    });

    it('produces identical coordinates for Graph B regardless of prior larger Graph A layouts', () => {
        const makeNode = (id: string): Node => ({ id, position: { x: 0, y: 0 }, data: {} });
        const graphBNodes = [makeNode('b1'), makeNode('b2')];
        const graphBEdges: Edge[] = [{ id: 'eb1', source: 'b1', target: 'b2' }];

        const cleanB = getLayoutedElements(graphBNodes, graphBEdges);

        const graphANodes = ['a1', 'a2', 'a3', 'a4', 'a5'].map(makeNode);
        const graphAEdges: Edge[] = [
            { id: 'ea1', source: 'a1', target: 'a2' },
            { id: 'ea2', source: 'a2', target: 'a3' },
            { id: 'ea3', source: 'a2', target: 'a4' },
            { id: 'ea4', source: 'a4', target: 'a5' },
        ];
        getLayoutedElements(graphANodes, graphAEdges);

        const afterAB = getLayoutedElements(graphBNodes, graphBEdges);
        expect(afterAB.nodes.map(n => n.position)).toEqual(cleanB.nodes.map(n => n.position));
        // Default direction is Left-to-Right ('LR'): target node x > source node x
        const b1 = afterAB.nodes.find(n => n.id === 'b1')!;
        const b2 = afterAB.nodes.find(n => n.id === 'b2')!;
        expect(b2.position.x).toBeGreaterThan(b1.position.x);
    });

    it('scopes ArchChangeService events strictly by program_id', async () => {
        const { ProgramService } = await import('../../../api/roadmap/program-team-service');
        const { ArchNodeService, ArchChangeService } = await import('../../../api/architecture/architecture-service');

        const p1 = ProgramService.create(
            { name: 'P1', description: '', start_date: '2026-01-01', end_date: '2026-12-31' },
            'QA'
        );
        const p2 = ProgramService.create(
            { name: 'P2', description: '', start_date: '2026-01-01', end_date: '2026-12-31' },
            'QA'
        );

        ArchNodeService.create(
            { program_id: p1.id, name: 'Node P1', type: 'service', description: '', owner_team_id: null, tags: [] },
            'QA'
        );
        const n2 = ArchNodeService.create(
            { program_id: p2.id, name: 'Node P2', type: 'service', description: '', owner_team_id: null, tags: [] },
            'QA'
        );
        ArchNodeService.delete(n2.id, 'QA');

        expect(ArchChangeService.getByProgram(p1.id)).toHaveLength(1);
        expect(ArchChangeService.getByProgram(p2.id)).toHaveLength(2);
    });
});
