import { useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, GitBranch } from 'lucide-react';
import { processMapApi, type MapVersion } from '../../api/process-documents';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';

export function formatShortDateTime(iso?: string | null) {
    if (!iso) return '';
    const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export const MAP_SOURCE_LABEL: Record<string, string> = {
    created: 'First version',
    evidence: 'Created from evidence',
    ai_draft: 'Built from evidence (AI draft)',
    manual: 'Edited by hand',
    edit: 'Edited in the designer',
};

export function useMapVersions(processId: string | null, revision: number) {
    return useQuery({
        queryKey: ['process-map-versions', processId, revision],
        queryFn: () => processMapApi.versions(processId!),
        enabled: Boolean(processId),
        retry: false,
    });
}

/**
 * Saved versions of the current (As-Is) map: switch between them, see which one an analyst
 * validated last, and validate the current one.
 */
export function CurrentMapVersions({ processId, processName, revision, renderMap }: {
    processId: string;
    processName: string;
    revision: number;
    renderMap: (version: MapVersion) => ReactNode;
}) {
    const queryClient = useQueryClient();
    const { currentUser } = useAuth();
    const confirm = useConfirm();
    const versions = useMapVersions(processId, revision);
    // The choice resets when another process or a new revision is shown.
    const scopeKey = `${processId}:${revision}`;
    const [choice, setChoice] = useState<{ scope: string; revision: number | null }>({ scope: scopeKey, revision: null });
    const selected = choice.scope === scopeKey ? choice.revision : null;
    const setSelected = (rev: number | null) => setChoice({ scope: scopeKey, revision: rev });

    const validation = useQuery({
        queryKey: ['process-map-validation', processId, revision],
        queryFn: () => processMapApi.validation(processId),
        retry: false,
    });
    const validate = useMutation({
        mutationFn: () => processMapApi.validate(processId, validation.data!.revision, validation.data!.graph_sha256),
        onSuccess: data => {
            queryClient.setQueryData(['process-map-validation', processId, revision], data);
            void queryClient.invalidateQueries({ queryKey: ['process-map-versions', processId] });
            void queryClient.invalidateQueries({ queryKey: ['process-history', processId] });
        },
    });
    const canValidate = currentUser.role === 'admin' || currentUser.role === 'consultant';

    if (versions.isPending) return <p role="status" className="text-xs">Loading map versions…</p>;
    if (versions.isError) {
        return (
            <p role="alert" className="text-xs">
                Map versions are unavailable.{' '}
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => { void versions.refetch(); }}>Retry</button>
            </p>
        );
    }
    const list = (versions.data ?? []).filter(v => v.step_count > 0);
    if (list.length === 0) {
        return (
            <p className="discovery-step__guide discovery-step__guide--1">
                No map is saved yet. Build the draft above from the linked evidence, review the steps and apply it.
            </p>
        );
    }
    const latestValidated = list.find(v => v.approved_at);
    const shown = list.find(v => v.revision === selected) ?? list.find(v => v.is_current) ?? list[0];
    const current = list.find(v => v.is_current);

    async function confirmValidation() {
        const ok = await confirm({
            title: 'Validate the current map',
            message: `${processName} · revision ${current?.revision}. Confirm that this map matches how the work is done today. A later change creates a new version that needs validating again.`,
            confirmLabel: 'Validate map',
        });
        if (ok) validate.mutate();
    }

    return (
        <div className="map-versions">
            <div className="map-versions__bar" role="group" aria-label="Map versions">
                {list.map(v => (
                    <button
                        key={v.revision}
                        type="button"
                        className={`map-versions__chip${v.revision === shown.revision ? ' map-versions__chip--active' : ''}`}
                        aria-pressed={v.revision === shown.revision}
                        title={`${MAP_SOURCE_LABEL[v.source] ?? v.source}${v.actor ? ` · ${v.actor}` : ''}`}
                        onClick={() => setSelected(v.revision)}
                    >
                        <GitBranch size={12} aria-hidden="true" />
                        Rev. {v.revision}
                        <span className="map-versions__meta">{formatShortDateTime(v.created_at)} · {v.step_count} steps</span>
                        {v.is_current && <span className="map-versions__tag">Current</span>}
                        {latestValidated?.revision === v.revision && (
                            <span className="map-versions__tag map-versions__tag--ok">
                                <BadgeCheck size={11} aria-hidden="true" /> Latest validated
                            </span>
                        )}
                    </button>
                ))}
            </div>

            <div className={`map-versions__status${shown.approved_at ? ' map-versions__status--ok' : ''}`} role="status">
                <span>
                    <strong>Revision {shown.revision}</strong> · {MAP_SOURCE_LABEL[shown.source] ?? shown.source}
                    {shown.actor ? ` by ${shown.actor}` : ''}
                    {shown.approved_at
                        ? ` · validated by ${shown.approved_by} on ${formatShortDateTime(shown.approved_at)}`
                        : ' · not validated'}
                    {!shown.is_current && ' · older version (read-only)'}
                </span>
                {shown.is_current && !shown.approved_at && canValidate && validation.data && (
                    <button type="button" className="btn btn--primary btn--sm" disabled={validate.isPending} onClick={() => void confirmValidation()}>
                        <BadgeCheck size={14} aria-hidden="true" /> Validate this map
                    </button>
                )}
                {!shown.is_current && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => setSelected(null)}>
                        Back to current
                    </button>
                )}
                {validate.isError && <span role="alert">Validation failed: the map changed. Reload and review it again.</span>}
            </div>

            {renderMap(shown)}
        </div>
    );
}
