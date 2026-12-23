// ============================================================
// Nexus Command — To-Be workbench: the original As-Is stays visible (read-only) while the
// consultant edits the proposed To-Be. Modes: side-by-side | diff | editor only (compact As-Is).
// ============================================================

import React, { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiClient } from '../../api/http-client';
import { useAuth } from '../../domain/auth/auth-context';
import { findAsIsFor } from '../../domain/process/process-lineage';
import type { ToBeGraph } from '../../domain/process/to-be-graph';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { AsIsToBeCompareView, type ComparableProcessSummary } from '../shared/process-maps/AsIsToBeCompareView';
import type { ProcessAnalysisOverlay } from '../shared/process-maps/types';
import { ToBeEditor } from './ToBeEditor';

export interface WorkbenchProcess {
    id: string;
    name: string;
    status: string;
    source_process_id?: string | null;
    graph_revision?: number;
    volume_per_month?: number;
    hourly_rate?: number;
    graph_nodes?: unknown[];
    graph_edges?: unknown[];
    last_analysis?: Record<string, unknown> | null;
}

type Mode = 'side' | 'diff' | 'editor';

export function toComparable(p: WorkbenchProcess): ComparableProcessSummary {
    return {
        id: p.id,
        name: p.name,
        status: p.status,
        source_process_id: p.source_process_id ?? null,
        volume_per_month: p.volume_per_month,
        hourly_rate: p.hourly_rate,
        graph_nodes: (p.graph_nodes ?? []) as ComparableProcessSummary['graph_nodes'],
        graph_edges: (p.graph_edges ?? []) as ComparableProcessSummary['graph_edges'],
        last_analysis: (p.last_analysis ?? null) as ProcessAnalysisOverlay | null,
    };
}

const MODES: Array<{ id: Mode; label: string; es: string }> = [
    { id: 'editor', label: 'Editor only', es: 'Editar' },
    { id: 'diff', label: 'Diff', es: 'Comparar' },
    { id: 'side', label: 'Side-by-side', es: 'Lado a lado' },
];

export function ToBeWorkbench({ process, allProcesses, onGoToApproval }: {
    process: WorkbenchProcess;
    allProcesses: WorkbenchProcess[];
    /** When set, approval happens in its own stage: the bar links there instead of approving inline. */
    onGoToApproval?: () => void;
}) {
    const queryClient = useQueryClient();
    const { company, authMode, currentUser } = useAuth();
    const { language } = useTranslation();
    const confirmAction = useConfirm();
    // The canvas needs the full width to be legible; the comparison is one click away.
    const [mode, setMode] = useState<Mode>('editor');
    const [draft, setDraft] = useState<ToBeGraph | null>(null);
    const es = language === 'es';
    const approvalAllowed = authMode === 'backend_jwt' && Boolean(company);
    const canApprove = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const approvalKey = ['graph-approval', company?.id, process.id, process.graph_revision];
    const path = '/api/v1/processes/{process_id}/graph-approval';
    const approval = useQuery({
        queryKey: approvalKey,
        enabled: approvalAllowed,
        queryFn: async () => {
            const { data } = await apiClient.GET(path, { params: { path: { process_id: process.id } } });
            if (!data) throw new Error('Graph approval unavailable');
            return data;
        },
        retry: false,
    });
    const approve = useMutation({
        mutationFn: async () => {
            if (!approval.data) throw new Error('Graph approval unavailable');
            const { revision, graph_sha256 } = approval.data;
            const { data } = await apiClient.POST(path, {
                params: { path: { process_id: process.id } },
                body: { revision, graph_sha256, confirm: true },
            });
            if (!data) throw new Error('Graph approval failed');
            return data;
        },
        onSuccess: data => {
            queryClient.setQueryData(approvalKey, data);
            void queryClient.invalidateQueries({ queryKey: ['workspace-activity', company?.id] });
        },
        onError: () => { void approval.refetch(); },
    });
    const asIs = useMemo(() => findAsIsFor(process, allProcesses), [process, allProcesses]);
    const comparable = useMemo(
        () => (asIs ? [toComparable(asIs), toComparable(process)] : [toComparable(process)]),
        [asIs, process]
    );
    const laneSuggestions = useMemo(
        () =>
            [...new Set([...(asIs?.graph_nodes ?? []), ...(process.graph_nodes ?? [])].map(n => String((n as { role_lane?: string })?.role_lane ?? '')))].filter(Boolean),
        [asIs, process]
    );

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
        void queryClient.invalidateQueries({ queryKey: ['intelligence', 'latest-run', process.id] });
        void approval.refetch();
    };

    async function confirmApproval() {
        const label = es ? 'Aprobar revisión del To-Be' : 'Approve To-Be revision';
        const accepted = await confirmAction({
            title: label,
            message: `${process.name} · ${es ? 'Revisión' : 'Revision'} ${approval.data?.revision}`,
            confirmLabel: label,
        });
        if (accepted) approve.mutate();
    }

    const compare = asIs ? (
        <AsIsToBeCompareView currentProcessId={process.id} allProcesses={comparable} draftToBe={draft} pairLocked />
    ) : (
        <div className="card text-xs text-muted" role="status">
            The original As-Is for this To-Be could not be found (no lineage recorded). You can still edit the To-Be.
        </div>
    );
    const editor = (
        <ToBeEditor process={process} laneSuggestions={laneSuggestions} onSaved={refresh} onReload={refresh} onDraftChange={setDraft}
            canvasHeight={mode === 'side' ? 460 : 600} />
    );

    return (
        <section aria-label="To-Be workbench" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <span className="text-xs text-muted">
                    To-Be workbench{asIs ? ` — original As-Is: ${asIs.name}` : ''}
                </span>
                <div role="group" aria-label="Workbench view" style={{ display: 'flex', gap: 4 }}>
                    {MODES.map(m => (
                        <button
                            key={m.id}
                            type="button"
                            className={`btn btn--sm ${mode === m.id ? 'btn--primary' : 'btn--secondary'}`}
                            aria-pressed={mode === m.id}
                            onClick={() => setMode(m.id)}
                        >
                            {es ? m.es : m.label}
                        </button>
                    ))}
                </div>
            </div>

            {mode === 'editor' && asIs && (
                <div className="card text-xs" aria-label="Original As-Is (read-only)" style={{ padding: '8px 12px' }}>
                    <strong>{es ? 'As-Is original (solo lectura):' : 'Original As-Is (read-only):'}</strong>{' '}
                    {(asIs.graph_nodes ?? [])
                        .map(n => String((n as { name?: string })?.name ?? ''))
                        .filter(Boolean)
                        .join(' → ')}
                </div>
            )}
            {/* Stable tree: both panes stay mounted so an unsaved draft survives mode switches */}
            <div
                style={{
                    display: 'grid',
                    gridTemplateColumns: mode === 'side' ? 'repeat(auto-fit, minmax(min(100%, 480px), 1fr))' : '1fr',
                    gap: 12,
                    alignItems: 'start',
                }}
            >
                <div hidden={mode === 'editor'}>{compare}</div>
                <div hidden={mode === 'diff'}>{editor}</div>
            </div>
            {approvalAllowed && approval.data?.revision === (process.graph_revision ?? 1) && (
                <div className="card text-xs tobe-approval-bar">
                    <span>{es ? `Revisión ${approval.data.revision}: ` : `Revision ${approval.data.revision}: `}</span>
                    {approval.data.approved_at ? (
                        <span role="status" className="tobe-approval-bar__ok">✓ 
                            {es ? 'Revisión aprobada por' : 'Revision approved by'} {approval.data.approved_by}
                        </span>
                    ) : (
                        <span className="text-muted">
                            {draft
                                ? es ? 'guarda o descarta los cambios antes de aprobar.' : 'save or discard your changes before approving.'
                                : es ? 'pendiente de aprobación tras revisar el mapa y la comparación.' : 'awaiting approval after reviewing the map and comparison.'}
                        </span>
                    )}
                    {!approval.data.approved_at && onGoToApproval && (
                        <button className="btn btn--sm btn--primary" type="button"
                            disabled={Boolean(draft)}
                            onClick={onGoToApproval}
                        >
                            Review &amp; approve →
                        </button>
                    )}
                    {!approval.data.approved_at && canApprove && !onGoToApproval && (
                        <button className="btn btn--sm btn--primary" type="button"
                            disabled={Boolean(draft) || approve.isPending}
                            onClick={() => void confirmApproval()}
                        >
                            {es ? 'Aprobar revisión guardada' : 'Approve saved revision'}
                        </button>
                    )}
                    {approve.isError && <p role="alert">
                        {es ? 'No se pudo aprobar. Revisa la versión guardada.' : 'Approval failed. Review the saved revision.'}
                    </p>}
                </div>
            )}

        </section>
    );
}
