import { describe, it, expect, beforeEach } from 'vitest';
import { useUIStore } from '../ui-store';

describe('Zustand UI Store (Phase 2)', () => {
    beforeEach(() => {
        useUIStore.setState({
            activeClientId: null,
            activeProcessId: null,
            reportsMode: 'sealed',
        });
    });

    it('defaults reportsMode to sealed PostgreSQL reports and toggles cleanly', () => {
        expect(useUIStore.getState().reportsMode).toBe('sealed');
        useUIStore.getState().setReportsMode('local');
        expect(useUIStore.getState().reportsMode).toBe('local');
        useUIStore.getState().setReportsMode('sealed');
        expect(useUIStore.getState().reportsMode).toBe('sealed');
    });

    it('clears activeProcessId whenever activeClientId changes', () => {
        useUIStore.getState().setActiveClientId('client-1');
        useUIStore.getState().setActiveProcessId('proc-1');
        expect(useUIStore.getState().activeClientId).toBe('client-1');
        expect(useUIStore.getState().activeProcessId).toBe('proc-1');

        useUIStore.getState().setActiveClientId('client-2');
        expect(useUIStore.getState().activeClientId).toBe('client-2');
        expect(useUIStore.getState().activeProcessId).toBeNull();
    });
});
