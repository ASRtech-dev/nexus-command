import React from 'react';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { ServiceBlueprintView } from '../ui/shared/process-maps/ServiceBlueprintView';
import { VsmYamazumiView } from '../ui/shared/process-maps/VsmYamazumiView';
import { AsIsToBeCompareView } from '../ui/shared/process-maps/AsIsToBeCompareView';
import { SipocRaciView } from '../ui/shared/process-maps/SipocRaciView';
import { generateVerifiedResolutionPlans } from '../domain/roadmap/conflict-solver';
import { detectConflicts } from '../domain/roadmap/conflict-detector';
import { runScenario } from '../domain/roadmap/scenario-engine';
import type { MapEdgeItem, MapNodeItem } from '../ui/shared/process-maps/types';
import type { Initiative, Dependency } from '../domain/roadmap/entities';
import type { ID, Program } from '../domain/shared/types';

describe('Phase 2A: Advanced Process Map Views (Blueprint, VSM+Yamazumi, Diff, SIPOC/RACI)', () => {
    const sampleNodes: MapNodeItem[] = [
        { id: 's1', name: 'Customer Portal Request', type: 'external', role_lane: 'Customer', duration_min: 3, wait_min: 5 },
        { id: 's2', name: 'Sales Quote Triage', type: 'frontend', role_lane: 'Sales', duration_min: 18, wait_min: 40 },
        { id: 's3', name: 'Finance Manual ERP Entry', type: 'database', role_lane: 'Finance', duration_min: 25, wait_min: 60, critical: true },
        { id: 's4', name: 'PII Firewall & n8n Sync', type: 'service', role_lane: 'Privacy / Automation', duration_min: 1, wait_min: 0, automated: true },
    ];
    const sampleEdges: MapEdgeItem[] = [
        { source: 's1', target: 's2', edge_type: 'async_event' },
        { source: 's2', target: 's3', edge_type: 'data_flow' },
        { source: 's3', target: 's4', edge_type: 'sync_call' },
    ];

    it('renders ServiceBlueprintView with 4 bands, Line of Visibility crossings, and PFMEA RPN badges', () => {
        const { container } = render(
            <ServiceBlueprintView
                processName="Quote to Order"
                rawNodes={sampleNodes}
                rawEdges={sampleEdges}
                stepOverlays={[
                    {
                        node_id: 's3',
                        recommended_tier: 'AUTOMATE_DETERMINISTIC',
                        va_classification: 'NVA',
                        rpn: 96,
                        is_toc_bottleneck: true,
                    },
                ]}
            />
        );
        expect(container.textContent).toContain('Customer Actions');
        expect(container.textContent).toContain('Frontstage');
        expect(container.textContent).toContain('Backstage');
        expect(container.textContent).toContain('Support Systems');
        expect(container.textContent).toContain('Line of Visibility');
        expect(container.textContent).toContain('RPN 96');
    });

    it('renders VsmYamazumiView with SVG Lead Time Ladder and Touch/Wait/PCE/WIP metrics from backend keys', () => {
        const { container } = render(
            <VsmYamazumiView
                processName="Quote to Order"
                rawNodes={sampleNodes}
                stepOverlays={[
                    { node_id: 's2', recommended_tier: 'KEEP_MANUAL', va_classification: 'VA' },
                    {
                        node_id: 's3',
                        recommended_tier: 'AUTOMATE_DETERMINISTIC',
                        va_classification: 'NVA',
                        is_toc_bottleneck: true,
                    },
                ]}
                methodologies={{
                    vsm: {
                        process_cycle_efficiency_pct: 4.1,
                        rolled_complete_accurate_pct: 86.8,
                        wip_littles_law_units: 3.47,
                    },
                }}
            />
        );
        expect(container.querySelector('svg[aria-label="VSM Lead Time Timeline Ladder"]')).toBeTruthy();
        expect(container.textContent).toContain('Touch');
        expect(container.textContent).toContain('Wait');
        expect(container.textContent).toContain('Lead Time');
        expect(container.textContent).toContain('PCE: 4.1%');
        expect(container.textContent).toContain('WIP (Little): 3.47');
        expect(container.textContent).toContain('Yamazumi');
    });

    it('renders AsIsToBeCompareView auto-pairing via lineage and classifying Eliminated/Optimized/Added nodes', () => {
        const asIs = {
            id: 'proc-as-is',
            name: 'Order Intake (As-Is)',
            status: 'as_is',
            graph_nodes: sampleNodes,
            graph_edges: sampleEdges,
            last_analysis: {
                vsm_summary: {
                    total_process_time_min: 47,
                    total_wait_time_min: 105,
                    critical_path_lead_time_min: 152,
                    pce_pct: 30.9,
                },
                opi_p: { score: 42 },
            },
        };
        const toBe = {
            id: 'proc-to-be',
            name: 'Order Intake (To-Be Co-Designed)',
            status: 'to_be_designed',
            graph_nodes: [
                sampleNodes[0],
                { ...sampleNodes[1], duration_min: 5, wait_min: 5, automated: true },
                sampleNodes[3],
                {
                    id: 'ctrl_hitl',
                    name: 'HITL Exception Approval',
                    type: 'service',
                    role_lane: 'Supervisor',
                    duration_min: 2,
                    wait_min: 0,
                    automated: false,
                },
            ],
            graph_edges: [
                { source: 's1', target: 's2', edge_type: 'async_event' },
                { source: 's2', target: 's4', edge_type: 'data_flow' },
                { source: 's4', target: 'ctrl_hitl', edge_type: 'sync_call' },
            ],
            last_analysis: {
                vsm_summary: {
                    total_process_time_min: 11,
                    total_wait_time_min: 10,
                    critical_path_lead_time_min: 21,
                    pce_pct: 52.4,
                },
                opi_p: { score: 84 },
                lineage: { source_process_id: 'proc-as-is', source_process_name: 'Order Intake (As-Is)' },
            },
        };

        const { container } = render(
            <AsIsToBeCompareView currentProcessId={toBe.id} allProcesses={[asIs, toBe]} />
        );
        expect(container.textContent).toContain('152m → 21m (-86%)');
        expect(container.textContent).toContain('ELIMINATED (NVA)');
        expect(container.textContent).toContain('OPTIMIZED -83%');
        expect(container.textContent).toContain('NEW CONTROL');
        expect(container.textContent).toContain('Finance Manual ERP Entry');
        expect(container.textContent).toContain('HITL Exception Approval');
    });

    it('renders CHANGED badges, a delta strip and a live draft in AsIsToBeCompareView (pair locked)', () => {
        const asIs = {
            id: 'proc-as-is',
            name: 'Order Intake (As-Is)',
            status: 'as_is',
            volume_per_month: 100,
            hourly_rate: 30,
            graph_nodes: sampleNodes,
            graph_edges: sampleEdges,
        };
        const toBe = {
            id: 'proc-to-be',
            name: 'Order Intake (To-Be Optimized)',
            status: 'to_be_designed',
            source_process_id: 'proc-as-is',
            graph_nodes: sampleNodes,
            graph_edges: sampleEdges,
        };
        const draftToBe = {
            nodes: [
                { id: 's1', name: 'Customer Portal Request', type: 'external', role_lane: 'Customer', duration_min: 3, wait_min: 5 },
                { id: 's2', name: 'Sales Quote Triage', type: 'frontend', role_lane: 'Pricing Desk', duration_min: 18, wait_min: 40 },
                { id: 's4', name: 'PII Firewall & n8n Sync', type: 'service', role_lane: 'Privacy / Automation', duration_min: 1, wait_min: 0, automated: true },
            ],
            edges: [
                { source: 's1', target: 's2' },
                { source: 's2', target: 's4' },
            ],
        };
        const { container } = render(
            <AsIsToBeCompareView
                currentProcessId={toBe.id}
                allProcesses={[asIs, toBe]}
                draftToBe={draftToBe}
                pairLocked
            />
        );
        expect(container.querySelector('select')).toBeNull();
        expect(container.textContent).toContain('CHANGED: role_lane');
        expect(container.textContent).toContain('ELIMINATED (NVA)');
        expect(container.textContent).toContain('(draft)');
        // Touch 47m -> 22m: (22-47)/60 h * 100/mo * 12 * 30 = -15,000/yr labour cost
        expect(container.textContent).toContain('Touch: 47m → 22m (−25m)');
        expect(container.textContent).toMatch(/Annual labour cost: −15\D?000\/yr/);
    });

    it('renders SipocRaciView with 5 SIPOC columns, RACI matrix, and per-lane monthly hours', () => {
        const { container } = render(
            <SipocRaciView
                processName="Quote to Order"
                rawNodes={sampleNodes}
                rawEdges={sampleEdges}
                volumePerMonth={120}
            />
        );
        expect(container.textContent).toContain('Suppliers');
        expect(container.textContent).toContain('Inputs');
        expect(container.textContent).toContain('Process');
        expect(container.textContent).toContain('Outputs');
        expect(container.textContent).toContain('Customers');
        expect(container.textContent).toContain('RACI');
        expect(container.textContent).toContain('h/mo');
    });
});

describe('Phase 2B: Closed-Loop Roadmap Conflict Solver (runScenario verified)', () => {
    const audit = {
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        created_by: 'test',
        updated_by: 'test',
    };
    const program: Program = {
        id: 'prog-1' as ID,
        name: 'SME Transformation',
        description: 'Core roadmap',
        start_date: '2026-01-01',
        end_date: '2026-12-31',
        audit,
    };

    const initiatives: Initiative[] = [
        {
            id: 'init-a' as ID,
            program_id: 'prog-1' as ID,
            team_id: 'team-1' as ID,
            title: 'PII Firewall Setup',
            description: 'Foundation',
            start_date: '2026-02-01',
            end_date: '2026-03-01',
            status: 'in_progress',
            criticality: 'high',
            audit,
        },
        {
            id: 'init-b' as ID,
            program_id: 'prog-1' as ID,
            team_id: 'team-1' as ID,
            title: 'n8n Invoice Bot',
            description: 'Blocked by init-a and overlaps team-1',
            start_date: '2026-02-10',
            end_date: '2026-03-10',
            status: 'planned',
            criticality: 'high',
            audit,
        },
    ];

    const dependencies: Dependency[] = [
        {
            id: 'dep-1' as ID,
            source_initiative_id: 'init-a' as ID,
            target_initiative_id: 'init-b' as ID,
            dependency_type: 'blocks',
            notes: 'Firewall must precede bot',
            audit,
        },
    ];

    it('strictly verifies every proposed resolution plan through runScenario() and reduces conflicts to 0', () => {
        const baseline = detectConflicts(initiatives, dependencies, [program]);
        expect(baseline.length).toBeGreaterThanOrEqual(2);

        const plans = generateVerifiedResolutionPlans(initiatives, dependencies, [program], program);
        expect(plans.length).toBeGreaterThanOrEqual(1);

        for (const plan of plans) {
            expect(plan.conflictsAfter).toBeLessThan(plan.conflictsBefore);
            const recheck = runScenario(initiatives, dependencies, [program], plan.adjustments);
            expect(recheck.conflicts.length).toBe(plan.conflictsAfter);
        }

        expect(plans[0].conflictsAfter).toBe(0);
    });
});
