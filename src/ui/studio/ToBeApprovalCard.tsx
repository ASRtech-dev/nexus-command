import { useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ShieldCheck } from 'lucide-react';
import { apiClient } from '../../api/http-client';
import { useAuth } from '../../domain/auth/auth-context';
import { findAsIsFor } from '../../domain/process/process-lineage';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { AsIsToBeCompareView } from '../shared/process-maps/AsIsToBeCompareView';
import { toComparable, type WorkbenchProcess } from './ToBeWorkbench';

function formatWhen(iso?: string | null) {
    if (!iso) return '';
    const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
    return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Approval stage: review the saved To-Be revision against the As-Is and sign it off. */
export function ToBeApprovalCard({ process, allProcesses, onEditDesign }: {
    process: WorkbenchProcess;
    allProcesses: WorkbenchProcess[];
    onEditDesign: () => void;
}) {
    const queryClient = useQueryClient();
    const { company, authMode, currentUser } = useAuth();
    const confirmAction = useConfirm();
    const approvalAllowed = authMode === 'backend_jwt' && Boolean(company);
    const canApprove = currentUser.role === 'admin' || currentUser.role === 'consultant';
    // Same cache key as ToBeWorkbench so both views always agree.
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
            void queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            void queryClient.invalidateQueries({ queryKey: ['workspace-activity', company?.id] });
        },
        onError: () => { void approval.refetch(); },
    });
    const asIs = useMemo(() => findAsIsFor(process, allProcesses), [process, allProcesses]);
    const comparable = useMemo(
        () => (asIs ? [toComparable(asIs), toComparable(process)] : [toComparable(process)]),
        [asIs, process],
    );

    async function confirmApproval() {
        const accepted = await confirmAction({
            title: 'Approve To-Be revision',
            message: `${process.name} · Revision ${approval.data?.revision}. The current process stays in use until this design is rolled out.`,
            confirmLabel: 'Approve To-Be revision',
        });
        if (accepted) approve.mutate();
    }

    const revision = process.graph_revision ?? 1;
    const current = approval.data && approval.data.revision === revision ? approval.data : null;

    return (
        <section className="card glass-panel discovery-step-card discovery-step-card--step2 tobe-approval-stage" aria-label="Approve the target design">
            <header className="discovery-step__header">
                <div className="discovery-step__heading-group">
                    <div className="discovery-step__title-wrap">
                        <span className="discovery-step__eyebrow discovery-step__eyebrow--2">Revision {revision}</span>
                        <h3 className="discovery-step__title">
                            <ShieldCheck size={18} color="#6ee7b7" aria-hidden="true" />
                            <span>Sign off the target design</span>
                        </h3>
                    </div>
                </div>
            </header>

            {!approvalAllowed ? (
                <p className="text-muted text-xs">Approval needs a signed-in company session.</p>
            ) : approval.isPending ? (
                <p role="status" className="text-xs">Loading approval status…</p>
            ) : approval.isError ? (
                <p role="alert" className="text-xs">
                    Approval status is unavailable.{' '}
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => { void approval.refetch(); }}>Retry</button>
                </p>
            ) : current?.approved_at ? (
                <div className="tobe-approval-stage__status tobe-approval-stage__status--ok" role="status">
                    <CheckCircle2 size={18} aria-hidden="true" />
                    <div>
                        <strong>Approved by {current.approved_by}</strong>
                        <span>{formatWhen(current.approved_at)} · revision {current.revision}. Editing the design again creates a new revision that needs a new approval.</span>
                    </div>
                </div>
            ) : (
                <div className="tobe-approval-stage__status" role="status">
                    <div>
                        <strong>Waiting for approval</strong>
                        <span>Before approving, check the comparison below and the dossier: what changes, why, and the expected effect.</span>
                    </div>
                    <div className="tobe-approval-stage__actions">
                        <button type="button" className="btn btn--secondary btn--sm" onClick={onEditDesign}>Edit the design</button>
                        {canApprove && current && (
                            <button type="button" className="btn btn--primary btn--sm" disabled={approve.isPending} onClick={() => void confirmApproval()}>
                                Approve revision {current.revision}
                            </button>
                        )}
                    </div>
                    {!canApprove && <span className="text-muted text-xs">Only a consultant or admin can approve.</span>}
                    {approve.isError && <p role="alert">Approval failed. Review the saved revision.</p>}
                </div>
            )}

            {asIs ? (
                <AsIsToBeCompareView currentProcessId={process.id} allProcesses={comparable} draftToBe={null} pairLocked />
            ) : (
                <p className="text-muted text-xs" role="status">The original As-Is for this design could not be found, so there is nothing to compare with.</p>
            )}
        </section>
    );
}
