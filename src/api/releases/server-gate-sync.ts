import { releasesApi, type ServerReleaseCriterion, type ServerReleaseGate } from '../http-client';
import type { Release, ReleaseStatus } from '../../domain/releases/entities';
import { CriterionService, EvaluationService, ReleaseService } from './release-service';
import { companyStorageKey } from '../shared/company-storage';

const pending = new Map<string, Promise<ServerReleaseGate>>();

export async function syncServerGate(
    clientId: string, release: Release, options: { status?: ReleaseStatus; registerOnly?: boolean } = {},
) {
    if (release.origin && release.origin.companyId !== clientId) throw new Error('Invalid company scope.');
    const processId = release.origin?.processId ?? null;
    const evaluations = new Map(
        EvaluationService.getByRelease(release.id).map(item => [item.criterion_id, item]),
    );
    const criteria: ServerReleaseCriterion[] = CriterionService.getByRelease(release.id).map(item => ({
        id: item.id,
        name: item.name, category: item.category, description: item.description,
        required: item.required, result: evaluations.get(item.id)?.result ?? 'not_evaluated',
        evidence: evaluations.get(item.id)?.evidence ?? '',
    }));
    const inflightKey = clientId + ':' + release.id;
    const storageScope = companyStorageKey('releases');
    let binding = pending.get(inflightKey);
    if (!binding) {
        binding = (async () => {
            const existing = (await releasesApi.list({ client_id: clientId })).filter(row => row.client_id === clientId);
            const linked = existing.find(row => row.id === release.server_gate_id && row.process_id === processId
                && (!release.origin || row.version === release.version));
            if (linked) return linked;
            const candidates = existing.filter(row => row.process_id === processId
                && row.name === release.name && row.version === release.version);
            if (candidates.length > 1) throw new Error('Multiple server gates match this release.');
            return candidates[0] ?? await releasesApi.create({
                client_id: clientId, process_id: processId, name: release.name,
                version: release.version, is_mandatory: release.is_mandatory, criteria,
            });
        })().finally(() => pending.delete(inflightKey));
        pending.set(inflightKey, binding);
    }
    const gate = await binding;
    if (companyStorageKey('releases') !== storageScope) throw new Error('Company scope changed.');
    ReleaseService.bindServerGate(release.id, gate.id);
    if (options.registerOnly) return gate;
    return releasesApi.evaluate(gate.id, {
        criteria, status: options.status, is_mandatory: release.is_mandatory,
    });
}
