import { useQuery } from '@tanstack/react-query';
import {
    CheckCircle2,
    ClipboardCheck,
    FileText,
    GitBranch,
    Gauge,
    Mail,
    PencilLine,
    Rocket,
    ShieldAlert,
    Sparkles,
    type LucideIcon,
} from 'lucide-react';
import { processHistoryApi, type ProcessHistoryItem } from '../../api/process-documents';

interface EventLook {
    label: string;
    icon: LucideIcon;
    tone: 'evidence' | 'map' | 'diagnosis' | 'design' | 'approval' | 'sop' | 'rollout' | 'warning';
}

const LOOKS: Record<string, EventLook> = {
    'discovery_document:ingested': { label: 'Source document added', icon: FileText, tone: 'evidence' },
    'business_process:evidence_linked': { label: 'Source linked to the process', icon: FileText, tone: 'evidence' },
    'business_process:created': { label: 'Process created', icon: GitBranch, tone: 'map' },
    'business_process:updated': { label: 'Process map or data updated', icon: PencilLine, tone: 'map' },
    'business_process:analyzed_networkx': { label: 'Map analysed (bottlenecks, critical path)', icon: GitBranch, tone: 'map' },
    'business_process:evaluated_17_methodologies': { label: 'Diagnosis run (OPI-P and ROI)', icon: Gauge, tone: 'diagnosis' },
    'business_process:optimized_from_as_is': { label: 'Target design created from the current process', icon: Sparkles, tone: 'design' },
    'business_process:generated_to_be': { label: 'Target design generated', icon: Sparkles, tone: 'design' },
    'business_process:applied_co_design_patch': { label: 'Design change applied', icon: PencilLine, tone: 'design' },
    'business_process:to_be_graph_revised': { label: 'Target design revised', icon: PencilLine, tone: 'design' },
    'business_process:as_is_draft_generated': { label: 'AI draft of the current map generated from evidence', icon: Sparkles, tone: 'map' },
    'business_process:as_is_graph_revised': { label: 'New version of the current map saved', icon: GitBranch, tone: 'map' },
    'business_process:as_is_validated': { label: 'Current map validated by an analyst', icon: CheckCircle2, tone: 'approval' },
    'business_process:approved': { label: 'Design approved', icon: CheckCircle2, tone: 'approval' },
    'business_process:rolled_out': { label: 'Go-live confirmed: this process is now in use', icon: Rocket, tone: 'rollout' },
    'business_process:replaced_by_rollout': { label: 'Replaced by a process that went live', icon: Rocket, tone: 'rollout' },
    'business_process:deployment_blocked_no_go': { label: 'Rollout blocked by release gate (No-Go)', icon: ShieldAlert, tone: 'warning' },
    'process_comparison:comparison_generated': { label: 'As-Is → To-Be dossier generated', icon: ClipboardCheck, tone: 'sop' },
    'process_sop:sop_generated': { label: 'SOP drafted', icon: ClipboardCheck, tone: 'sop' },
    'process_sop:sop_revised': { label: 'SOP edited (new version)', icon: PencilLine, tone: 'sop' },
    'process_sop:sop_approved': { label: 'SOP approved', icon: CheckCircle2, tone: 'approval' },
    'sop_distribution:sop_recorded': { label: 'SOP distribution prepared', icon: Mail, tone: 'rollout' },
    'sop_distribution:sop_dispatched': { label: 'SOP sent to the team', icon: Mail, tone: 'rollout' },
    'sop_distribution:delivery_delivered': { label: 'SOP email delivered', icon: Mail, tone: 'rollout' },
    'sop_distribution:sop_acknowledged': { label: 'Reading confirmed by a team member', icon: Rocket, tone: 'rollout' },
};

/** Plain-language label of a timeline event. */
export function historyLabel(item: ProcessHistoryItem): string {
    return lookFor(item).label;
}

function lookFor(item: ProcessHistoryItem): EventLook {
    return LOOKS[`${item.entity_type}:${item.action}`] ?? {
        label: item.action.replace(/_/g, ' '),
        icon: PencilLine,
        tone: 'map',
    };
}

function dayKey(iso: string) {
    const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function timeOf(iso: string) {
    const d = new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
    return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
}

export function ProcessHistoryPanel({ processId, processName }: { processId: string; processName: string }) {
    const history = useQuery({
        queryKey: ['process-history', processId],
        queryFn: () => processHistoryApi.list(processId),
        retry: false,
    });

    if (history.isPending) return <p role="status" className="process-history__empty">Loading history…</p>;
    if (history.isError) {
        return (
            <p role="alert" className="process-history__empty">
                History is unavailable.{' '}
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => { void history.refetch(); }}>
                    Retry
                </button>
            </p>
        );
    }
    const items = history.data ?? [];
    if (items.length === 0) {
        return <p className="process-history__empty">Nothing has been recorded for {processName} yet.</p>;
    }

    const groups: { day: string; items: ProcessHistoryItem[] }[] = [];
    for (const item of items) {
        const day = dayKey(item.at);
        const last = groups[groups.length - 1];
        if (last && last.day === day) last.items.push(item);
        else groups.push({ day, items: [item] });
    }

    return (
        <div className="process-history">
            <p className="process-history__intro">
                Every change is read from the append-only audit trail: nothing here can be edited or deleted.
            </p>
            {groups.map(group => (
                <section key={group.day} className="process-history__day">
                    <h4 className="process-history__day-title">{group.day}</h4>
                    <ol className="process-history__list">
                        {group.items.map(item => {
                            const look = lookFor(item);
                            const Icon = look.icon;
                            return (
                                <li key={item.id} className={`process-history__item process-history__item--${look.tone}`}>
                                    <span className="process-history__icon" aria-hidden="true"><Icon size={13} /></span>
                                    <div className="process-history__body">
                                        <div className="process-history__label">
                                            {look.label}
                                            {item.scope === 'as_is' && (
                                                <span className="process-history__scope" title="Recorded on the current process (As-Is) this design comes from">
                                                    As-Is
                                                </span>
                                            )}
                                        </div>
                                        <div className="process-history__meta tabular-nums">
                                            {timeOf(item.at)} · {item.actor}
                                            {item.detail ? ` · ${item.detail}` : ''}
                                        </div>
                                    </div>
                                </li>
                            );
                        })}
                    </ol>
                </section>
            ))}
        </div>
    );
}
