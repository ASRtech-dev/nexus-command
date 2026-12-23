import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, CheckCircle2, Rocket } from 'lucide-react';
import { Link } from 'react-router-dom';
import { processRolloutApi } from '../../api/process-documents';
import { useAuth } from '../../domain/auth/auth-context';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { formatShortDateTime } from './CurrentMapVersions';

/** Final Rollout step: a person confirms the To-Be is now how the team works (go-live). */
export function GoLiveCard({ processId, processName, revision }: { processId: string; processName: string; revision: number }) {
    const queryClient = useQueryClient();
    const confirm = useConfirm();
    const { currentUser } = useAuth();
    const canConfirm = currentUser.role === 'admin' || currentUser.role === 'consultant';
    const key = ['process-rollout', processId, revision];
    const status = useQuery({ queryKey: key, queryFn: () => processRolloutApi.status(processId), retry: false });
    const goLive = useMutation({
        mutationFn: () => processRolloutApi.confirm(processId, status.data!.revision, status.data!.graph_sha256),
        onSuccess: data => {
            queryClient.setQueryData(key, data);
            void queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            void queryClient.invalidateQueries({ queryKey: ['process-history'] });
        },
    });
    const data = status.data;

    async function confirmGoLive() {
        const ok = await confirm({
            title: 'Confirm go-live',
            message: `From now on the team works with "${processName}" (revision ${data?.revision}).${data?.replaces_name ? ` "${data.replaces_name}" becomes a replaced process, kept as history.` : ''} This is recorded in the audit trail and cannot be undone.`,
            confirmLabel: 'Confirm go-live',
        });
        if (ok) goLive.mutate();
    }

    return (
        <section className="card glass-panel discovery-step-card discovery-step-card--step3 go-live-card" aria-label="Step 3: Go live">
            <header className="discovery-step__header">
                <div className="discovery-step__heading-group">
                    <span className="discovery-step__number-pill discovery-step__number-pill--3" aria-hidden="true">3</span>
                    <div className="discovery-step__title-wrap">
                        <span className="discovery-step__eyebrow discovery-step__eyebrow--3">Step 3 of 3</span>
                        <h3 className="discovery-step__title">
                            <Rocket size={18} color="#fbbf24" aria-hidden="true" />
                            <span>Go live: make this the process in use</span>
                        </h3>
                    </div>
                </div>
            </header>
            <p className="discovery-step__guide discovery-step__guide--3">
                <strong>What you do here:</strong> once the team has the approved SOP and starts working the new way,
                confirm the go-live. The new process becomes <strong>In use</strong>
                {data?.replaces_name ? <> and <strong>{data.replaces_name}</strong> becomes <strong>Replaced</strong></> : null}.
                Then measure the real results.
            </p>

            {status.isPending ? (
                <p role="status" className="text-xs">Checking go-live readiness…</p>
            ) : status.isError || !data ? (
                <p role="alert" className="text-xs">
                    Go-live status is unavailable.{' '}
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => { void status.refetch(); }}>Retry</button>
                </p>
            ) : data.rolled_out_at ? (
                <div className="go-live-card__status go-live-card__status--ok" role="status">
                    <CheckCircle2 size={18} aria-hidden="true" />
                    <span>
                        <strong>Live since {formatShortDateTime(data.rolled_out_at)}</strong> · confirmed by {data.rolled_out_by}
                        {data.rolled_out_revision ? ` · revision ${data.rolled_out_revision}` : ''}. This is now the process in use.
                    </span>
                    <Link className="btn btn--primary btn--sm" to={`/metrics?process=${processId}`}>
                        Measure results <ArrowRight size={14} aria-hidden="true" />
                    </Link>
                </div>
            ) : (
                <div className={`go-live-card__status${data.eligible ? '' : ' go-live-card__status--blocked'}`} role="status">
                    {data.eligible ? (
                        <span><strong>Ready to go live.</strong> Revision {data.revision} is approved, its SOP is approved and no mandatory gate is in No-Go.</span>
                    ) : (
                        <div>
                            <strong><AlertTriangle size={14} aria-hidden="true" /> Not ready to go live yet:</strong>
                            <ul className="go-live-card__blockers">
                                {data.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}
                            </ul>
                        </div>
                    )}
                    {canConfirm && (
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={!data.eligible || goLive.isPending}
                            onClick={() => void confirmGoLive()}
                        >
                            <Rocket size={14} aria-hidden="true" /> Confirm go-live
                        </button>
                    )}
                    {goLive.isError && <span role="alert">Go-live failed: {goLive.error instanceof Error ? goLive.error.message : 'try again'}.</span>}
                </div>
            )}
        </section>
    );
}
