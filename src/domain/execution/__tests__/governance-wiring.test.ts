import { describe, it, expect } from 'vitest';
import { enforceGoNoGo, enforceDeliveryValidation } from '../execution-rules';
import { getRiskHeatmap, TechnicalRisk } from '../../risks/entities';
import { Initiative } from '../../roadmap/entities';

describe('v3.0 Governance Wiring (NEX-23, NEX-27 & 5x5 Risk Heatmap)', () => {
    it('blocks deployment permanently on NO_GO and permits GO', () => {
        const noGo = enforceGoNoGo('NO_GO');
        expect(noGo.deploymentAllowed).toBe(false);
        expect(noGo.statusLock).toBe('critical');

        const go = enforceGoNoGo('GO');
        expect(go.deploymentAllowed).toBe(true);
        expect(go.statusLock).toBeNull();
    });

    it('enforces mandatory delivery validation URL when transitioning to delivered', () => {
        const init: Initiative = {
            id: 'init-1' as Initiative['id'],
            program_id: 'prog-1' as Initiative['program_id'],
            team_id: 'team-1' as Initiative['team_id'],
            title: 'Deploy PII Vault',
            description: '',
            start_date: '2026-01-01',
            end_date: '2026-02-01',
            status: 'completed',
            criticality: 'high',
            audit: { created_by: 'tester', created_at: new Date().toISOString(), updated_by: 'tester', updated_at: new Date().toISOString() },
        };

        expect(() => enforceDeliveryValidation(init, '')).toThrow(/SOP VIOLATION/);
        expect(() => enforceDeliveryValidation(init, 'https://localhost:5679/workflow/1')).not.toThrow();
    });

    it('groups technical risks accurately into 5x5 Probability x Impact heatmap cells', () => {
        const sample: TechnicalRisk[] = [
            {
                id: 'r1' as TechnicalRisk['id'],
                program_id: 'p1' as TechnicalRisk['program_id'],
                title: 'PII Leak Risk',
                description: '',
                category: 'Security',
                probability: 4,
                impact: 5,
                detectability: 4,
                risk_score: 80,
                status: 'identified',
                owner: 'Demo Admin',
                audit: { created_by: 'a', created_at: '', updated_by: 'a', updated_at: '' },
            },
            {
                id: 'r2' as TechnicalRisk['id'],
                program_id: 'p1' as TechnicalRisk['program_id'],
                title: 'API Timeout',
                description: '',
                category: 'Ops',
                probability: 4,
                impact: 5,
                detectability: 2,
                risk_score: 40,
                status: 'mitigating',
                owner: 'Demo Admin',
                audit: { created_by: 'a', created_at: '', updated_by: 'a', updated_at: '' },
            },
        ];

        const heatmap = getRiskHeatmap(sample);
        expect(heatmap.get('4-5')?.length).toBe(2);
        expect(heatmap.get('1-1')).toBeUndefined();
    });
});
