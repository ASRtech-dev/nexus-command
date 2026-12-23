import { useSearchParams } from 'react-router-dom';
import { ProgramService } from '../../../api/roadmap/program-team-service';
import { useAuth } from '../../../domain/auth/auth-context';
import { ALL_PROGRAMS, resolveActiveProgram, useProgram } from '../../../domain/program/program-context';
import type { ID } from '../../../domain/shared/types';

export function useFollowUpProgram() {
    const { company } = useAuth();
    const [params, setParams] = useSearchParams();
    const { selectedProgramId, setSelectedProgramId } = useProgram();
    const programs = ProgramService.getAll().filter(program =>
        !company || !program.client_id || program.client_id === company.id);
    const requestedProgram = params.get('program');
    const program = requestedProgram
        ? programs.find(item => item.id === requestedProgram)
        : resolveActiveProgram(programs, selectedProgramId);

    function selectProgram(id: string) {
        setSelectedProgramId(id ? id as ID : ALL_PROGRAMS);
        setParams(id ? { program: id } : {});
    }

    return { program, programs, params, selectProgram };
}
