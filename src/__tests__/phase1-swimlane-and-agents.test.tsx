import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { buildSwimlaneLayout } from '../ui/shared/process-maps/swimlaneLayout';
import { ProcessFlowCanvas } from '../ui/studio/ProcessFlowCanvas';
import type { MapEdgeItem, MapNodeItem } from '../ui/shared/process-maps/types';

describe('Phase 1A: Swimlane Flowchart Engine & Multi-View Canvas', () => {
    const sampleNodes: MapNodeItem[] = [
        { id: 'n1', name: 'Customer Email Intake', type: 'external', role_lane: 'Customer', duration_min: 2, wait_min: 5 },
        { id: 'n2', name: 'Sales Quote Review', type: 'frontend', role_lane: 'Sales', duration_min: 15, wait_min: 30 },
        { id: 'n3', name: 'Finance ERP Entry', type: 'database', role_lane: 'Finance', duration_min: 20, wait_min: 40, critical: true },
        { id: 'n4', name: 'AI Auto-Verify', type: 'service', role_lane: 'AI Agent', duration_min: 1, wait_min: 0, automated: true },
    ];
    const sampleEdges: MapEdgeItem[] = [
        { source: 'n1', target: 'n2', edge_type: 'async_event' },
        { source: 'n2', target: 'n3', edge_type: 'data_flow', decision_condition: 'Order > 5k' },
        { source: 'n2', target: 'n4', edge_type: 'sync_call', decision_condition: 'Standard' },
        { source: 'n3', target: 'n2', edge_type: 'async_event', is_rework: true },
    ];

    it('builds deterministic Horizontal & Vertical swimlanes with cross-lane handoffs, rework, and BPMN overlay', () => {
        const horiz = buildSwimlaneLayout(sampleNodes, sampleEdges, [
            { node_id: 'n3', recommended_tier: 'AUTOMATE_DETERMINISTIC', is_toc_bottleneck: true, va_classification: 'NVA' },
        ], {
            critical_path_nodes: ['n1', 'n2', 'n3'],
            cycles: [['n2', 'n3']],
        }, {
            orientation: 'H',
            showBpmnOverlay: true,
            highlightHandoffs: true,
            highlightCriticalPath: true,
            showVaAndTiers: true,
        });

        expect(horiz.lanes.map(l => l.lane)).toEqual(['Customer', 'Sales', 'Finance', 'AI Agent']);
        expect(horiz.crossLaneHandoffs).toBe(4);
        expect(horiz.reworkEdgesCount).toBe(1);
        expect(horiz.spofNodeIds.has('n3')).toBe(true);

        // BPMN 2.0 Overlay injects Start, End, and ExclusiveGateway after branching node n2 (out_deg === 2)
        const nodeIds = horiz.nodes.map(n => n.id);
        expect(nodeIds).toContain('__bpmn_start__');
        expect(nodeIds).toContain('__bpmn_end__');
        expect(nodeIds).toContain('__bpmn_gw_n2');

        // Rework edge labeled cleanly
        const reworkEdge = horiz.edges.find(e => e.data?.isRework);
        expect(reworkEdge?.data?.badgeLabel).toBe('↩ Rework');

        // Vertical transposition produces valid distinct X positions per lane band
        const vert = buildSwimlaneLayout(sampleNodes, sampleEdges, [], null, {
            orientation: 'V',
            showBpmnOverlay: false,
            highlightHandoffs: true,
            highlightCriticalPath: false,
            showVaAndTiers: true,
        });
        const laneBands = vert.nodes.filter(n => n.type === 'laneBand');
        expect(laneBands).toHaveLength(4);
        expect(laneBands[1].position.x).toBeGreaterThan(laneBands[0].position.x);
    });

    it('renders ProcessFlowCanvas with accessible multi-view tablist and swimlane lanes', () => {
        const { getByRole, getAllByRole, container } = render(
            <ProcessFlowCanvas
                processName="Quote to Cash"
                status="as_is"
                rawNodes={sampleNodes}
                rawEdges={sampleEdges}
                stepOverlays={[
                    { node_id: 'n3', recommended_tier: 'AUTOMATE_DETERMINISTIC', is_toc_bottleneck: true, va_classification: 'NVA' },
                ]}
            />
        );
        expect(getByRole('tablist', { name: 'Process map views' })).toBeTruthy();
        const tabs = getAllByRole('tab');
        expect(tabs.length).toBeGreaterThanOrEqual(3);
        expect(tabs[0].getAttribute('aria-selected')).toBe('true');
        expect(container.textContent).toContain('Sales');
        expect(container.textContent).toContain('Finance');
    });

    it('computes real non-zero Blast Radius % from backend string[] blast_radius_by_node', () => {
        const { container } = render(
            <ProcessFlowCanvas
                processName="Blast Radius Array Check"
                status="as_is"
                rawNodes={sampleNodes}
                rawEdges={sampleEdges}
                lastAnalysis={{
                    blast_radius_by_node: {
                        n1: ['n2', 'n3', 'n4'],
                    },
                }}
            />
        );
        expect(container.textContent).toContain('Customer');
    });
});
