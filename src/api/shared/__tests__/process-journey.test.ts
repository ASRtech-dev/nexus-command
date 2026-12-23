import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchEdgeService, ArchNodeService } from '../../architecture/architecture-service';
import { impactReadings } from '../../metrics/process-impact';
import { releasesApi, type ServerReleaseGate } from '../../http-client';
import { ReleaseService } from '../../releases/release-service';
import { syncServerGate } from '../../releases/server-gate-sync';
import { setCompanyStorageScope } from '../company-storage';
import { processTrace, traceHref } from '../process-trace';
import type { ID } from '../../../domain/shared/types';

const origin = { companyId: 'company-a', programId: 'program-a', processId: 'process-a', revision: 2 };

afterEach(() => {
    setCompanyStorageScope(null);
    localStorage.clear();
    vi.restoreAllMocks();
});

describe('process revision trace and improvement outcomes', () => {
    it('uses an idempotent link per revision and isolates company records', () => {
        setCompanyStorageScope(origin.companyId);
        processTrace.record(origin, 'initiative', 'work-1', 'Prepare rollout');
        processTrace.record(origin, 'initiative', 'work-1', 'Prepare rollout');
        processTrace.record({ ...origin, revision: 3 }, 'initiative', 'work-1', 'Prepare rollout');

        const records = processTrace.forProcess(origin.companyId, origin.processId);
        expect(records).toHaveLength(2);
        expect(traceHref(records[0])).toBe(
            '/initiatives?record=work-1&program=program-a&process=process-a&revision=2',
        );

        setCompanyStorageScope('company-b');
        expect(processTrace.forProcess(origin.companyId, origin.processId)).toHaveLength(0);
    });

    it('keeps handoff evidence out of technical impact until confirmed and deduplicates verified revisions', () => {
        setCompanyStorageScope(origin.companyId);
        const programId = origin.programId as ID;
        const node = { type: 'service', program_id: programId, description: '', tags: [], owner_team_id: null };
        const source = ArchNodeService.create({ ...node, name: 'Email' }, 'Test');
        const target = ArchNodeService.create({ ...node, name: 'ERP' }, 'Test');
        const connection = { source_node_id: source.id, target_node_id: target.id, program_id: programId,
            edge_type: 'data_flow', description: 'Order handoff' };
        const manual = ArchEdgeService.create({
            ...connection, handoff: { viaManual: true, rework: false, count: 1 },
        }, 'Test');
        const direct = { ...connection, handoff: { viaManual: false, rework: false, count: 1 } };
        const r2 = ArchEdgeService.create(direct, 'Test');
        const r3 = ArchEdgeService.create(direct, 'Test');
        processTrace.record(origin, 'architecture-edge', r2.id, 'Email to ERP');

        expect(ArchEdgeService.getTechnicalByProgram(programId)).toEqual([]);
        ArchEdgeService.confirmHandoff(manual.id, 'Test');
        expect(ArchEdgeService.getTechnicalByProgram(programId)).toEqual([]);
        ArchEdgeService.confirmHandoff(r2.id, 'Test');
        ArchEdgeService.confirmHandoff(r3.id, 'Test');
        expect(ArchEdgeService.getTechnicalByProgram(programId).map(edge => edge.id)).toEqual([r2.id]);
        expect(ArchEdgeService.getByProgram(programId)).toHaveLength(3);
        expect(traceHref(processTrace.forProcess(origin.companyId, origin.processId)[0])).toBe(
            `/architecture?record=${r2.id}&program=program-a&process=process-a&revision=2&view=edges`,
        );
    });

    it('preserves independently observed, projected, and target lead time', () => {
        setCompanyStorageScope(origin.companyId);
        const reading = {
            origin, baseline: 90, projection: 30, target: 35, actual: 42,
            measuredOn: '2026-12-09', evidence: 'Sample of 20 completed orders', recordedBy: 'Test',
        };
        expect(() => impactReadings.record({ ...reading, actual: -10 })).toThrow();
        expect(() => impactReadings.record({ ...reading, evidence: ' ' })).toThrow();
        const saved = impactReadings.record(reading);
        expect(impactReadings.list(origin.companyId, origin.processId, 2)).toEqual([saved]);
        expect(impactReadings.list(origin.companyId, origin.processId, 3)).toEqual([]);
    });

    it('reuses the exact company and process gate without overwriting its evaluation on publish', async () => {
        setCompanyStorageScope(origin.companyId);
        const release = ReleaseService.create({
            name: 'Safety review', version: 'r2', target_date: '2026-12-20', description: '',
            program_id: origin.programId as ID, is_mandatory: true, origin,
        }, 'Test');
        const gate: ServerReleaseGate = {
            id: 'gate-a', client_id: origin.companyId, process_id: origin.processId,
            name: release.name, version: release.version, is_mandatory: true,
            status: 'ready', go_no_go_result: 'GO', criteria: [],
            updated_by: 'Test', created_at: '', updated_at: '',
        };
        vi.spyOn(releasesApi, 'list').mockResolvedValue([
            { ...gate, id: 'gate-b', client_id: 'company-b' },
            { ...gate, id: 'other-process', process_id: 'different-process' },
            gate,
        ]);
        const create = vi.spyOn(releasesApi, 'create');
        const evaluate = vi.spyOn(releasesApi, 'evaluate').mockRejectedValue(new Error('Server rejected'));
        await expect(syncServerGate(origin.companyId, release, { registerOnly: true })).resolves.toEqual(gate);
        expect(ReleaseService.getByProgram(origin.programId as ID)).toEqual([
            expect.objectContaining({ id: release.id, server_gate_id: gate.id }),
        ]);
        expect(create).not.toHaveBeenCalled();
        expect(evaluate).not.toHaveBeenCalled();
        await expect(syncServerGate(origin.companyId, release, { status: 'released' })).rejects.toThrow('Server rejected');
        expect(evaluate).toHaveBeenCalledWith(gate.id, expect.objectContaining({ status: 'released' }));
    });
});
