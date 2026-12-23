import { useQuery } from '@tanstack/react-query';
import {
    ArrowRight,
    ArrowUpRight,
    CheckCircle2,
    Circle,
    ClipboardCheck,
    FileSearch,
    Gauge,
    GitBranch,
    History,
    Link2,
    Lock,
    Plus,
    Rocket,
    ShieldCheck,
    TrendingDown,
    TrendingUp,
    type LucideIcon,
} from 'lucide-react';
import {
    processDocumentsApi,
    processHistoryApi,
    processRolloutApi,
    type ProcessHistoryItem,
} from '../../api/process-documents';
import { findAsIsFor, findLinkedToBe } from '../../domain/process/process-lineage';
import {
    getProcessOpiScore,
    getProcessTrack,
    getProcessUsage,
    PROCESS_USAGE,
    type ProcessRecord,
    type ProcessUsage,
} from '../../domain/process/process-stage';
import { formatShortDateTime } from './CurrentMapVersions';
import { historyLabel } from './ProcessHistoryPanel';
import { useJourneyStations, type Station, type StudioStage } from './StudioJourney';

const USAGE_LINE: Record<ProcessUsage, string> = {
    in_use: 'How the work is done now',
    replaced: 'No longer used · kept as history',
    proposal: 'Being designed · nobody works this way yet',
    approved_not_live: 'Approved · the team still works the old way',
    undocumented: 'Only listed in the catalog',
};

function parseIso(iso: string) {
    return new Date(iso.endsWith('Z') || iso.includes('+') ? iso : `${iso}Z`);
}

/** "3 h ago", "2 d ago": short enough for a tile. */
function ago(iso?: string | null): string {
    if (!iso) return '';
    const minutes = Math.max(0, Math.round((Date.now() - parseIso(iso).getTime()) / 60000));
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 48) return `${hours} h ago`;
    const days = Math.round(hours / 24);
    return days < 60 ? `${days} d ago` : formatShortDateTime(iso);
}

const latest = (items: ProcessHistoryItem[] | undefined, action: string) =>
    items?.find(item => item.action === action);
const countOf = (items: ProcessHistoryItem[] | undefined, action: string) =>
    items?.filter(item => item.action === action).length ?? 0;

interface Metric {
    label: string;
    title: string;
    unit: string;
    better: 'lower' | 'higher';
    read: (p: ProcessRecord) => number | null;
}

const METRICS: Metric[] = [
    { label: 'Steps', title: 'Steps in the process map', unit: '', better: 'lower', read: p => (p.graph_nodes?.length ? p.graph_nodes.length : null) },
    { label: 'Process time', title: 'Average hands-on time per case', unit: 'min', better: 'lower', read: p => (p.avg_process_time_min > 0 ? p.avg_process_time_min : null) },
    { label: 'Waiting time', title: 'Average waiting time per case', unit: 'min', better: 'lower', read: p => (p.avg_wait_time_min > 0 ? p.avg_wait_time_min : null) },
    { label: 'Error rate', title: 'Cases that need rework', unit: '%', better: 'lower', read: p => (p.error_rate_pct > 0 ? p.error_rate_pct : null) },
    {
        label: 'Work hours / month',
        title: 'Volume per month × process time',
        unit: 'h',
        better: 'lower',
        read: p => (p.volume_per_month > 0 && p.avg_process_time_min > 0 ? Math.round((p.volume_per_month * p.avg_process_time_min) / 60) : null),
    },
    { label: 'OPI-P', title: 'Process health score (0–100)', unit: '/100', better: 'higher', read: p => {
        const v = getProcessOpiScore(p.last_analysis);
        return v === null ? null : Math.round(v);
    } },
];

function fmt(v: number | null, unit: string): string {
    if (v === null) return '—';
    // Long waits read better in hours or days.
    if (unit === 'min' && v >= 2880) return `${Number((v / 1440).toFixed(1)).toLocaleString()} d`;
    if (unit === 'min' && v >= 120) return `${Number((v / 60).toFixed(1)).toLocaleString()} h`;
    return `${Number(v.toFixed(1)).toLocaleString()}${unit && unit !== '/100' ? ` ${unit}` : unit}`;
}

function ComparisonRow({ metric, asIs, toBe }: { metric: Metric; asIs: ProcessRecord | null; toBe: ProcessRecord | null }) {
    const a = asIs ? metric.read(asIs) : null;
    const b = toBe ? metric.read(toBe) : null;
    const max = Math.max(a ?? 0, b ?? 0) || 1;
    const change = a !== null && b !== null && a !== 0 ? ((b - a) / a) * 100 : null;
    const good = change !== null && (metric.better === 'lower' ? change < 0 : change > 0);
    return (
        <tr title={metric.title}>
            <th scope="row">{metric.label}</th>
            <td>
                <span className="studio-overview__bar studio-overview__bar--as-is" style={{ width: `${((a ?? 0) / max) * 100}%` }} />
                <span className="tabular-nums">{fmt(a, metric.unit)}</span>
            </td>
            <td>
                <span className="studio-overview__bar studio-overview__bar--to-be" style={{ width: `${((b ?? 0) / max) * 100}%` }} />
                <span className="tabular-nums">{fmt(b, metric.unit)}</span>
            </td>
            <td>
                {change !== null && Math.abs(change) >= 0.5 ? (
                    <span className={`studio-overview__delta studio-overview__delta--${good ? 'good' : 'bad'} tabular-nums`}>
                        {change > 0 ? <TrendingUp size={11} aria-hidden="true" /> : <TrendingDown size={11} aria-hidden="true" />}
                        {change > 0 ? '+' : ''}{Math.round(change)}%
                    </span>
                ) : change !== null ? <span className="studio-overview__delta">=</span> : null}
            </td>
        </tr>
    );
}

function ColumnHead({ process, current, side, onOpen }: { process: ProcessRecord | null; current: boolean; side: 'as-is' | 'to-be'; onOpen: () => void }) {
    const label = side === 'as-is' ? 'As-Is' : 'To-Be';
    if (!process) return <th scope="col" className="studio-overview__col studio-overview__col--empty">{label}<span>none yet</span></th>;
    const usage = getProcessUsage(process);
    return (
        <th scope="col" className={`studio-overview__col studio-overview__col--${side}`}>
            <span className="studio-overview__col-top">
                {label}
                <span className={`process-usage-pill process-usage-pill--${usage}`}>{PROCESS_USAGE[usage].short}</span>
            </span>
            {current ? (
                <span className="studio-overview__col-name" title={process.name}>{process.name}</span>
            ) : (
                <button type="button" className="studio-overview__col-name studio-overview__col-link" title={`Open ${process.name}`} onClick={onOpen}>
                    {process.name} <ArrowUpRight size={12} aria-hidden="true" />
                </button>
            )}
        </th>
    );
}

interface Milestone {
    station: Station;
    icon: LucideIcon;
    value: string;
    sub: string;
    title?: string;
}

export function StudioOverview({
    companyId,
    process,
    processes,
    onNavigate,
    onOpenHistory,
    onOpenLinkedWork,
    onNewProcess,
}: {
    companyId: string;
    process: ProcessRecord;
    processes: ProcessRecord[];
    onNavigate: (processId: string | null, stage: StudioStage) => void;
    onOpenHistory: () => void;
    onOpenLinkedWork: () => void;
    /** Leaves this process as it is and starts a new As-Is from fresh evidence. */
    onNewProcess?: () => void;
}) {
    const { stations, asIs, toBe } = useJourneyStations(companyId, process, processes);
    const isTarget = getProcessTrack(process) === 'to_be';
    const usage = getProcessUsage(process);
    const sopOwner = toBe ?? asIs ?? process;
    // A To-Be timeline already includes the events of its source As-Is.
    const timelineOwner = toBe ?? process;
    const history = useQuery({
        queryKey: ['process-history', timelineOwner.id],
        queryFn: () => processHistoryApi.list(timelineOwner.id),
        retry: false,
    });
    const sop = useQuery({
        queryKey: ['process-sop', companyId, sopOwner.id, sopOwner.graph_revision ?? 1],
        queryFn: () => processDocumentsApi.sop(sopOwner.id),
        enabled: (sopOwner.graph_nodes?.length ?? 0) > 0,
        retry: false,
    });
    const rollout = useQuery({
        queryKey: ['process-rollout', toBe?.id, toBe?.graph_revision ?? 1],
        queryFn: () => processRolloutApi.status(toBe!.id),
        enabled: Boolean(toBe),
        retry: false,
    });
    const items = history.data;
    const open = (id: string | null, stage: StudioStage) => onNavigate(id && id !== process.id ? id : null, stage);
    const station = (id: string) => stations.find(s => s.id === id)!;

    const validated = latest(items, 'as_is_validated');
    const diagnosis = latest(items, 'evaluated_17_methodologies');
    const linked = latest(items, 'evidence_linked');
    const opi = asIs ? getProcessOpiScore(asIs.last_analysis) : null;
    const latestSop = sop.data?.versions?.[0];
    const sopApproved = Boolean(latestSop?.approved_at && !latestSop.stale);
    const reads = countOf(items, 'sop_acknowledged');
    const live = rollout.data?.rolled_out_at ?? toBe?.rolled_out_at ?? null;

    const milestones: Milestone[] = [
        {
            station: station('evidence'),
            icon: FileSearch,
            value: `${asIs?.evidence_count ?? 0} sources`,
            sub: linked ? `linked ${ago(linked.at)}` : 'none linked',
        },
        {
            station: station('current_map'),
            icon: GitBranch,
            value: asIs?.graph_nodes?.length ? `${asIs.graph_nodes.length} steps · Rev. ${asIs.graph_revision ?? 1}` : 'No map',
            sub: validated ? `validated ${ago(validated.at)}` : asIs?.graph_nodes?.length ? 'not validated' : '',
            title: validated ? `Validated by ${validated.actor}` : undefined,
        },
        {
            station: station('diagnosis'),
            icon: Gauge,
            value: opi !== null ? `OPI-P ${Math.round(opi)}` : 'Not run',
            sub: diagnosis ? `${countOf(items, 'evaluated_17_methodologies')} runs · ${ago(diagnosis.at)}` : '',
        },
        {
            station: station('approval'),
            icon: ShieldCheck,
            value: toBe?.approved_at ? `Rev. ${toBe.graph_revision ?? 1} approved` : toBe ? 'Pending' : 'No design',
            sub: toBe?.approved_at ? `${ago(toBe.approved_at)}` : '',
            title: toBe?.approved_by ? `Approved by ${toBe.approved_by}` : undefined,
        },
        {
            station: station('sop'),
            icon: ClipboardCheck,
            value: latestSop ? `v${latestSop.version} ${sopApproved ? 'approved' : latestSop.stale ? 'outdated' : 'draft'}` : 'Not written',
            sub: latestSop ? `${reads} read${reads === 1 ? '' : 's'} confirmed` : '',
        },
        {
            station: station('rollout'),
            icon: Rocket,
            value: live ? 'Live' : rollout.data?.eligible ? 'Ready' : toBe ? `${rollout.data?.blockers.length ?? '…'} blocker${rollout.data?.blockers.length === 1 ? '' : 's'}` : '—',
            sub: live ? `since ${ago(live)}` : rollout.data?.eligible ? 'confirm go-live' : '',
            title: rollout.data?.blockers.length ? rollout.data.blockers.join('\n') : undefined,
        },
    ];

    const done = stations.filter(s => s.state === 'done').length;
    const next = stations.find(s => s.state === 'todo');

    return (
        <div className="studio-overview">
            <section className={`card glass-panel studio-overview__hero studio-overview__hero--${usage}`} aria-label="Process status">
                <div className="studio-overview__hero-main">
                    <span className="studio-overview__eyebrow-row">
                        <span className="studio-overview__eyebrow">
                            {isTarget ? 'To-Be · target' : 'As-Is · current'} · {process.department?.trim() || 'Unassigned'}
                        </span>
                        {onNewProcess && (
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm studio-overview__new"
                                title="Upload or paste evidence to document another process. This one stays as it is."
                                onClick={onNewProcess}
                            >
                                <Plus size={13} aria-hidden="true" />
                                New process from evidence
                            </button>
                        )}
                    </span>
                    <h2 className="studio-overview__name" title={process.description ?? undefined}>{process.name}</h2>
                    <span className="studio-overview__usage">
                        <span className={`process-usage-pill process-usage-pill--${usage}`}>
                            {usage === 'in_use' && <span className="process-usage-pill__dot" aria-hidden="true" />}
                            {PROCESS_USAGE[usage].short}
                        </span>
                        {USAGE_LINE[usage]}
                    </span>
                </div>
                <div className="studio-overview__progress" aria-label={`${done} of ${stations.length} steps done`}>
                    <span className="studio-overview__progress-num tabular-nums">{done}<small>/{stations.length}</small></span>
                    <span className="studio-overview__progress-label">steps done</span>
                    <span className="studio-overview__segments" aria-hidden="true">
                        {stations.map(s => (
                            <span key={s.id} title={`${s.label}: ${s.state === 'done' ? 'done' : s.state === 'todo' ? 'to do' : 'not ready'}`} className={`studio-overview__segment studio-overview__segment--${s.state}`} />
                        ))}
                    </span>
                    {next && next.id !== 'measure' && (
                        <button type="button" className="btn btn--primary btn--sm" onClick={() => open(next.processId, next.id as StudioStage)}>
                            {next.label} <ArrowRight size={13} aria-hidden="true" />
                        </button>
                    )}
                </div>
            </section>

            <ol className="studio-overview__milestones" aria-label="Milestones">
                {milestones.map(m => {
                    const Icon = m.icon;
                    const StateIcon = m.station.state === 'done' ? CheckCircle2 : m.station.state === 'locked' ? Lock : Circle;
                    return (
                        <li key={m.station.id}>
                            <button
                                type="button"
                                className={`studio-overview__milestone studio-overview__milestone--${m.station.state} studio-overview__milestone--${m.station.side}`}
                                title={m.title ?? m.station.hint}
                                onClick={() => open(m.station.processId, m.station.id as StudioStage)}
                            >
                                <span className="studio-overview__milestone-head">
                                    <Icon size={13} aria-hidden="true" />
                                    {m.station.label}
                                    <StateIcon size={13} aria-hidden="true" className="studio-overview__milestone-state" />
                                </span>
                                <strong className="tabular-nums">{m.value}</strong>
                                <span className="studio-overview__milestone-sub">{m.sub || '\u00a0'}</span>
                            </button>
                        </li>
                    );
                })}
            </ol>

            <div className="studio-overview__grid">
                <section className="card glass-panel studio-overview__compare" aria-label="Before and after">
                    <table>
                        <thead>
                            <tr>
                                <th scope="col" className="studio-overview__col-metric">
                                    <span className="studio-overview__title">Before → after</span>
                                    <span className="studio-overview__muted">{(asIs ?? process).volume_per_month > 0 ? `${(asIs ?? process).volume_per_month.toLocaleString()} cases / month` : ''}</span>
                                </th>
                                <ColumnHead process={asIs} current={asIs?.id === process.id} side="as-is" onOpen={() => asIs && open(asIs.id, 'overview')} />
                                <ColumnHead process={toBe} current={toBe?.id === process.id} side="to-be" onOpen={() => toBe && open(toBe.id, 'overview')} />
                                <th scope="col" className="studio-overview__col-delta">Change</th>
                            </tr>
                        </thead>
                        <tbody>
                            {METRICS.map(metric => <ComparisonRow key={metric.label} metric={metric} asIs={asIs} toBe={toBe} />)}
                        </tbody>
                    </table>
                </section>

                <section className="card glass-panel studio-overview__activity" aria-label="Latest activity">
                    <div className="studio-overview__activity-head">
                        <span className="studio-overview__title">Activity</span>
                        <button type="button" className="studio-overview__icon-btn" title="Linked work" aria-label="Open linked work" onClick={onOpenLinkedWork}>
                            <Link2 size={14} aria-hidden="true" />
                        </button>
                        <button type="button" className="studio-overview__icon-btn" title="Full history" aria-label="Open full history" onClick={onOpenHistory}>
                            <History size={14} aria-hidden="true" />
                        </button>
                    </div>
                    {history.isPending ? (
                        <p role="status" className="studio-overview__muted">Loading…</p>
                    ) : history.isError ? (
                        <p className="studio-overview__muted">Unavailable right now.</p>
                    ) : items!.length === 0 ? (
                        <p className="studio-overview__muted">Nothing recorded yet.</p>
                    ) : (
                        <ul>
                            {items!.slice(0, 6).map(item => (
                                <li key={item.id} title={`${item.actor} · ${formatShortDateTime(item.at)}`}>
                                    <span className={`studio-overview__dot studio-overview__dot--${item.scope === 'as_is' || (!toBe && !isTarget) ? 'as-is' : 'to-be'}`} aria-hidden="true" />
                                    <span className="studio-overview__activity-text">{historyLabel(item)}</span>
                                    <span className="studio-overview__muted tabular-nums">{ago(item.at)}</span>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            </div>
        </div>
    );
}

/**
 * Strip under the journey that says which version you are looking at: the process in use, a proposal,
 * an approved design that is not live yet, or a replaced process kept as history.
 */
export function StudioProcessContext({
    process,
    processes,
    onOpen,
}: {
    process: ProcessRecord;
    processes: ProcessRecord[];
    onOpen: (processId: string) => void;
}) {
    const usage = getProcessUsage(process);
    if (usage === 'undocumented') return null;
    const isTarget = getProcessTrack(process) === 'to_be';
    const asIs = isTarget ? findAsIsFor(process, processes) : process;
    const toBe = isTarget ? process : asIs ? findLinkedToBe(asIs, processes) : null;
    const counterpart = isTarget ? asIs : (processes.find(p => p.id === process.replaced_by_id) ?? toBe);
    if (!counterpart && usage === 'in_use') return null;

    let text: string;
    if (isTarget) {
        text = usage === 'in_use'
            ? 'You are viewing the new process (To-Be). It is live: this is how the work is done now.'
            : usage === 'approved_not_live'
              ? 'You are viewing the new, approved design (To-Be). It is not live yet: the current process is still the one in use.'
              : 'You are viewing a proposal (To-Be). Nobody works this way yet.';
    } else {
        text = usage === 'replaced'
            ? 'You are viewing the former process (As-Is). It was replaced and is kept as history.'
            : counterpart?.approved_at || counterpart?.rolled_out_at
              ? 'You are viewing the current process (As-Is): how the work is done today. Its approved replacement is not live yet.'
              : 'You are viewing the current process (As-Is): how the work is done today. A proposal to change it is being designed.';
    }
    const counterpartUsage = counterpart ? getProcessUsage(counterpart) : null;
    return (
        <div className={`studio-process-context studio-process-context--${usage}`} role="note">
            <span className={`process-usage-pill process-usage-pill--${usage}`}>
                {isTarget ? 'TO-BE' : 'AS-IS'} · {PROCESS_USAGE[usage].short}
            </span>
            <span className="studio-process-context__text">{text}</span>
            {counterpart && counterpartUsage && (
                <button type="button" className="btn btn--secondary btn--sm" onClick={() => onOpen(counterpart.id)}>
                    Open {isTarget ? 'current' : usage === 'replaced' ? 'process in use' : 'target'}: {counterpart.name}
                    <span className={`process-usage-pill process-usage-pill--${counterpartUsage}`}>{PROCESS_USAGE[counterpartUsage].short}</span>
                </button>
            )}
        </div>
    );
}
