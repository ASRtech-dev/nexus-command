import { Store } from '../shared/store';
import { generateId, type ID } from '../../domain/shared/types';
import type { ProcessOrigin } from '../../domain/process/process-origin';

interface ImpactReading {
    id: ID;
    origin: ProcessOrigin;
    baseline: number;
    projection: number;
    target: number;
    actual: number;
    measuredOn: string;
    evidence: string;
    recordedBy: string;
}

const readings = new Store<ImpactReading>('process-impact');

export const impactReadings = {
    record(reading: Omit<ImpactReading, 'id'>) {
        if (![reading.baseline, reading.projection, reading.target, reading.actual]
            .every(number => Number.isFinite(number) && number >= 0)) {
            throw new Error('Lead time must be a non-negative number of minutes.');
        }
        if (!reading.evidence.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(reading.measuredOn)) {
            throw new Error('A measurement date and source are required.');
        }
        return readings.create({ ...reading, id: generateId() });
    },
    list(companyId: string, processId?: string, revision?: number) {
        return readings.filter(reading => reading.origin.companyId === companyId
            && (!processId || reading.origin.processId === processId)
            && (revision === undefined || reading.origin.revision === revision))
            .sort((a, b) => b.measuredOn.localeCompare(a.measuredOn));
    },
};
