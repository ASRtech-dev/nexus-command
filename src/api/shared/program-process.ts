import { processTrace } from './process-trace';
import type { Program } from '../../domain/shared/types';

export function isProgramProcess(
    program: Program,
    process: { id: string; client_id: string; program_id?: string | null },
    companyId: string,
): boolean {
    return process.client_id === companyId && (!program.client_id || program.client_id === companyId)
        && (process.program_id === program.id || Boolean(program.process_ids?.includes(process.id))
            || processTrace.forProcess(companyId, process.id).some(link => link.origin.programId === program.id));
}
