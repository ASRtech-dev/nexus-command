// ============================================================
// Nexus Command — Global Program Selection Context
// Persists selectedProgramId across all modules via sessionStorage
// ============================================================

import React, { createContext, useContext, useState, ReactNode } from 'react';
import { ID, Program } from '../shared/types';
import { companyStorageKey } from '../../api/shared/company-storage';

export const ALL_PROGRAMS = '__all__';

export function resolveActiveProgram(programs: readonly Program[], selectedProgramId: ID | typeof ALL_PROGRAMS): Program | undefined {
    return programs.find(program => program.id === selectedProgramId)
        ?? (programs.length === 1 ? programs[0] : undefined);
}

interface ProgramContextType {
    selectedProgramId: ID | typeof ALL_PROGRAMS;
    setSelectedProgramId: (id: ID | typeof ALL_PROGRAMS) => void;
}

const SESSION_KEY = 'nexus_selected_program';

const ProgramContext = createContext<ProgramContextType>({
    selectedProgramId: ALL_PROGRAMS,
    setSelectedProgramId: () => { },
});

export function ProgramProvider({ children }: { children: ReactNode }) {
    const storageKey = companyStorageKey(SESSION_KEY);
    const [selectedProgramId, _setSelectedProgramId] = useState<ID | typeof ALL_PROGRAMS>(() => {
        const stored = sessionStorage.getItem(storageKey);
        if (!stored || stored === 'null' || stored === 'undefined') return ALL_PROGRAMS;
        return stored as ID | typeof ALL_PROGRAMS;
    });

    const setSelectedProgramId = (id: ID | typeof ALL_PROGRAMS) => {
        const safeId = !id || (id as string) === 'null' ? ALL_PROGRAMS : id;
        _setSelectedProgramId(safeId);
        sessionStorage.setItem(storageKey, safeId);
    };

    return (
        <ProgramContext.Provider value={{ selectedProgramId, setSelectedProgramId }}>
            {children}
        </ProgramContext.Provider>
    );
}

export function useProgram(): ProgramContextType {
    return useContext(ProgramContext);
}
