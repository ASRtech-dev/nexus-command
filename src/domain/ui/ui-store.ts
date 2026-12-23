import { create } from 'zustand';

interface UIState {
    activeClientId: string | null;
    lockedCompanyId: string | null;
    setCompanySession: (id: string | null) => void;
    setActiveClientId: (id: string | null) => void;
    activeProcessId: string | null;
    setActiveProcessId: (id: string | null) => void;
    reportsMode: 'sealed' | 'local';
    setReportsMode: (mode: 'sealed' | 'local') => void;
}

export const useUIStore = create<UIState>(set => ({
    activeClientId: null,
    lockedCompanyId: null,
    setCompanySession: id => set(state => ({
        lockedCompanyId: id,
        activeClientId: id,
        activeProcessId: id && state.lockedCompanyId === id ? state.activeProcessId : null,
        reportsMode: id && state.lockedCompanyId === id ? state.reportsMode : 'sealed',
    })),
    setActiveClientId: id => set(state => state.lockedCompanyId && id !== state.lockedCompanyId
        ? state
        : { activeClientId: id, activeProcessId: state.activeClientId === id ? state.activeProcessId : null }),
    activeProcessId: null,
    setActiveProcessId: id => set({ activeProcessId: id }),
    reportsMode: 'sealed',
    setReportsMode: mode => set({ reportsMode: mode }),
}));
