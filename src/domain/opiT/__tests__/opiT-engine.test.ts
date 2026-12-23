import { describe, it, expect } from 'vitest';
import { determineStatus, StatusMatrixInput } from '../opiT-engine';

function makeStatusInput(overrides: Partial<StatusMatrixInput> = {}): StatusMatrixInput {
    return {
        opiT: 90,
        dcs: 25,
        allMandatoryGatesCertified: true,
        hasProductionLaunch: true,
        hasConditionalLaunch: false,
        hasUnmitigatedHighRisk: false,
        hasActiveCB: false,
        ...overrides,
    };
}

describe('OPI-T Status Matrix Boundaries', () => {
    it('classifies < 60 as critical', () => {
        expect(determineStatus(makeStatusInput({ opiT: 59 })).status).toBe('critical');
    });

    it('classifies 60..74 as needs_attention', () => {
        expect(determineStatus(makeStatusInput({ opiT: 60 })).status).toBe('needs_attention');
        expect(determineStatus(makeStatusInput({ opiT: 74 })).status).toBe('needs_attention');
    });

    it('classifies exact boundary opiT === 75 as pending_launch (no fallback hole)', () => {
        const res = determineStatus(makeStatusInput({ opiT: 75 }));
        expect(res.status).toBe('pending_launch');
        expect(res.reason).not.toContain('could not be resolved');
    });

    it('classifies 85 as pending_launch when below >85 success threshold', () => {
        expect(determineStatus(makeStatusInput({ opiT: 85 })).status).toBe('pending_launch');
    });

    it('classifies > 85 with perfect DCS, certified gates, and launch as success', () => {
        expect(determineStatus(makeStatusInput({ opiT: 86 })).status).toBe('success');
    });

    it('forces pending_launch when no production launch exists even with high OPI-T', () => {
        expect(determineStatus(makeStatusInput({ opiT: 95, hasProductionLaunch: false })).status).toBe(
            'pending_launch'
        );
    });

    it('forces critical whenever any Circuit Breaker is active', () => {
        const res = determineStatus(
            makeStatusInput({
                opiT: 100,
                hasActiveCB: true,
            })
        );
        expect(res.status).toBe('critical');
    });
});
