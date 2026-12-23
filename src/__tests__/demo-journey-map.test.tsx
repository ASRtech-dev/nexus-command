import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, afterEach, beforeAll, afterAll } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { buildSwimlaneLayout } from '../ui/shared/process-maps/swimlaneLayout';
import { ProcessFlowCanvas } from '../ui/studio/ProcessFlowCanvas';
import type { MapEdgeItem, MapNodeItem } from '../ui/shared/process-maps/types';

// Same synthetic Discovery candidate pinned by backend/tests/test_demo_journey_isolated.py.
const candidate = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/__tests__/fixtures/demo-journey-candidate.json'), 'utf8')
) as { name: string; graph_nodes: MapNodeItem[]; graph_edges: MapEdgeItem[] };

const nodes = candidate.graph_nodes;
const edges = candidate.graph_edges;
const LANES = ['Customer / Intake', 'Operations', 'Operations QA', 'Finance / Management', 'Administration'];

describe('Demo journey map (synthetic Discovery candidate)', () => {
    // jsdom lacks scrollIntoView (map tab onClick) and ResizeObserver (without it the Flow Graph
    // falls back to a text summary); stub both for this suite only so the real toolbar/dialog render.
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const originalResizeObserver = globalThis.ResizeObserver;
    const originalDOMMatrixReadOnly = globalThis.DOMMatrixReadOnly;
    beforeAll(() => {
        Element.prototype.scrollIntoView = () => {};
        // React Flow reads only the zoom scale (m22) from DOMMatrixReadOnly, which jsdom lacks.
        globalThis.DOMMatrixReadOnly = class {
            m22: number;
            constructor(transform?: string) {
                const scale = transform?.match(/scale\(([\d.]+)\)/)?.[1];
                this.m22 = scale !== undefined ? Number(scale) : 1;
            }
        } as unknown as typeof DOMMatrixReadOnly;
        globalThis.ResizeObserver = class {
            observe() {}
            unobserve() {}
            disconnect() {}
        } as unknown as typeof ResizeObserver;
    });
    afterAll(() => {
        Element.prototype.scrollIntoView = originalScrollIntoView;
        globalThis.ResizeObserver = originalResizeObserver;
        globalThis.DOMMatrixReadOnly = originalDOMMatrixReadOnly;
    });
    afterEach(() => {
        cleanup();
    });

    it('lays out one swimlane per discovered role lane in horizontal and vertical orientation', () => {
        const opts = { showBpmnOverlay: false, highlightHandoffs: true, highlightCriticalPath: false, showVaAndTiers: true };
        const horiz = buildSwimlaneLayout(nodes, edges, [], null, { ...opts, orientation: 'H' });
        expect(horiz.lanes.map(l => l.lane)).toEqual(LANES);
        expect(horiz.crossLaneHandoffs).toBe(4);

        const vert = buildSwimlaneLayout(nodes, edges, [], null, { ...opts, orientation: 'V' });
        expect(vert.nodes.filter(n => n.type === 'laneBand')).toHaveLength(LANES.length);
    });

    it('opens on Swimlanes, toggles the Flow Graph LR/TB and expands it into a native dialog', () => {
        const { container } = render(
            <ProcessFlowCanvas processName={candidate.name} status="as_is" rawNodes={nodes} rawEdges={edges} />
        );

        const tabs = screen.getAllByRole('tab');
        expect(tabs[0].textContent).toContain('Swimlanes');
        expect(tabs[0].getAttribute('aria-selected')).toBe('true');
        for (const lane of LANES) expect(container.textContent).toContain(lane);

        fireEvent.click(screen.getByRole('tab', { name: /Flow Graph \(LR\/TB\)/ }));
        const [lrBtn, tbBtn] = within(screen.getByRole('group', { name: 'Flow direction' })).getAllByRole('button');
        expect(lrBtn.getAttribute('aria-pressed')).toBe('true');
        fireEvent.click(tbBtn);
        expect(tbBtn.getAttribute('aria-pressed')).toBe('true');
        expect(container.textContent).toContain(`${candidate.name} — Flow Graph (TB)`);

        fireEvent.click(screen.getByRole('button', { name: /Expand/ }));
        const dialog = container.querySelector('dialog.nexus-fullscreen-dialog');
        expect(dialog?.hasAttribute('open')).toBe(true);
        expect(dialog?.textContent).toContain('Expanded Flow Viewer (TB)');
        expect(container.textContent).toContain('Viewing Flow Graph (TB) in Expanded Mode');
    });
});
