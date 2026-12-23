import { useQuery } from '@tanstack/react-query';
import {
    ArrowRight,
    BarChart3,
    CheckCircle2,
    ClipboardCheck,
    FileSearch,
    Gauge,
    GitBranch,
    Link2,
    Paperclip,
    History,
    LayoutDashboard,
    Lock,
    Rocket,
    ShieldCheck,
    Sparkles,
    Wrench,
    type LucideIcon,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { processDocumentsApi } from '../../api/process-documents';
import { findAsIsFor, findLinkedToBe } from '../../domain/process/process-lineage';
import {
    getApprovedReplacement,
    getProcessOpiScore,
    getProcessStage,
    getProcessTrack,
    type ProcessRecord,
} from '../../domain/process/process-stage';
import './studio-journey.css';

export type StudioTab = 'overview' | 'discovery' | 'methodologies' | 'generator' | 'automation';

export type StationId = 'evidence' | 'current_map' | 'diagnosis' | 'target' | 'approval' | 'sop' | 'rollout' | 'measure';
/** A Studio screen: the overview plus every journey station except Measure (which opens Improvement Metrics). */
export type StudioStage = 'overview' | Exclude<StationId, 'measure'>;

export const STAGE_TAB: Record<StudioStage, StudioTab> = {
    overview: 'overview',
    evidence: 'discovery',
    current_map: 'discovery',
    diagnosis: 'methodologies',
    target: 'generator',
    approval: 'generator',
    sop: 'generator',
    rollout: 'automation',
};

export const DEFAULT_STAGE: Record<StudioTab, StudioStage> = {
    overview: 'overview',
    discovery: 'evidence',
    methodologies: 'diagnosis',
    generator: 'target',
    automation: 'rollout',
};
export type StationState = 'done' | 'todo' | 'locked';

export interface Station {
    id: StationId;
    label: string;
    hint: string;
    icon: LucideIcon;
    side: 'current' | 'target';
    tab: StudioTab | null;
    state: StationState;
    /** Process the station belongs to: the As-Is for current-side stations, the To-Be for target-side ones. */
    processId: string | null;
}

export interface StudioJourneyProps {
    companyId: string;
    process: ProcessRecord;
    processes: ProcessRecord[];
    stage: StudioStage;
    /** Open a process (or keep the current one when null) on a stage. */
    onNavigate: (processId: string | null, stage: StudioStage) => void;
    onOpenToolbox: () => void;
    onOpenHistory: () => void;
    onOpenLinkedWork: () => void;
}

const SOP_ANCHOR = 'studio-sop';

function useSopApproved(companyId: string, process: ProcessRecord | null) {
    const query = useQuery({
        queryKey: ['process-sop', companyId, process?.id, process?.graph_revision ?? 1],
        queryFn: () => processDocumentsApi.sop(process!.id),
        enabled: Boolean(process && (process.graph_nodes?.length ?? 0) > 0),
        retry: false,
    });
    const latest = query.data?.versions?.[0];
    return {
        exists: Boolean(latest),
        approved: Boolean(latest?.approved_at && !latest.stale),
    };
}

/** The journey stations of a process (and its As-Is / To-Be pair) with their done / to do / locked state. */
export function useJourneyStations(companyId: string, process: ProcessRecord, processes: ProcessRecord[]) {
    const isTarget = getProcessTrack(process) === 'to_be';
    const asIs = isTarget ? findAsIsFor(process, processes) : process;
    const toBe = isTarget ? process : asIs ? findLinkedToBe(asIs, processes) : null;
    const lifecycle = getProcessStage(process);
    const undocumented = lifecycle === 'catalog';

    const sopOwner = toBe ?? asIs ?? process;
    const sop = useSopApproved(companyId, sopOwner);

    const evidence = asIs?.evidence_count ?? process.evidence_count ?? 0;
    // For a To-Be the API count already includes the evidence of its source As-Is.
    const evidenceCount = process.evidence_count ?? 0;
    const hasMap = (asIs?.graph_nodes?.length ?? 0) > 0;
    const diagnosed = asIs ? getProcessOpiScore(asIs.last_analysis) !== null : false;
    const toBeStage = toBe ? getProcessStage(toBe) : null;
    const approved = toBeStage === 'to_be_approved' || toBeStage === 'automation';
    const automated = toBeStage === 'automation';
    const replacement = asIs ? getApprovedReplacement(asIs, processes) : undefined;

    const asIsId = asIs?.id ?? null;
    const toBeId = toBe?.id ?? null;
    const stations: Station[] = [
        { id: 'evidence', label: 'Evidence', hint: 'Interviews, emails, exports and procedures', icon: FileSearch, side: 'current', tab: 'discovery', state: evidence > 0 ? 'done' : 'todo', processId: asIsId },
        { id: 'current_map', label: 'Current map', hint: 'How the work is done today', icon: GitBranch, side: 'current', tab: 'discovery', state: hasMap ? 'done' : evidence > 0 ? 'todo' : 'locked', processId: asIsId },
        { id: 'diagnosis', label: 'Diagnosis', hint: 'Bottlenecks, waiting time and ROI', icon: Gauge, side: 'current', tab: 'methodologies', state: diagnosed ? 'done' : hasMap ? 'todo' : 'locked', processId: asIsId },
        { id: 'target', label: 'Target design', hint: 'The proposed way of working', icon: Sparkles, side: 'target', tab: 'generator', state: toBe ? 'done' : hasMap ? 'todo' : 'locked', processId: toBeId ?? asIsId },
        { id: 'approval', label: 'Approval', hint: 'A person signs off the design', icon: ShieldCheck, side: 'target', tab: 'generator', state: approved ? 'done' : toBe ? 'todo' : 'locked', processId: toBeId },
        { id: 'sop', label: toBe ? 'Target SOP' : 'Current SOP', hint: toBe ? 'Procedure for the new way of working' : 'Procedure for today’s process', icon: ClipboardCheck, side: toBe ? 'target' : 'current', tab: 'generator', state: sop.approved ? 'done' : hasMap ? 'todo' : 'locked', processId: sopOwner?.id ?? null },
        { id: 'rollout', label: 'Rollout', hint: 'Share the SOP, prepare automation and go live', icon: Rocket, side: 'target', tab: 'automation', state: automated ? 'done' : approved ? 'todo' : 'locked', processId: toBeId },
        { id: 'measure', label: 'Measure', hint: 'Compare real results with the projection', icon: BarChart3, side: 'target', tab: null, state: approved ? 'todo' : 'locked', processId: toBeId },
    ];
    return { stations, isTarget, asIs, toBe, approved, automated, replacement, undocumented, evidence, evidenceCount, asIsId, toBeId, sop };
}

export function StudioJourney({ companyId, process, processes, stage, onNavigate, onOpenToolbox, onOpenHistory, onOpenLinkedWork }: StudioJourneyProps) {
    const { stations, isTarget, toBe, approved, replacement, undocumented, evidenceCount, toBeId } = useJourneyStations(companyId, process, processes);

    const tabStations = new Set<StationId>(
        stations.filter(s => s.id === stage && (s.processId === process.id || s.processId === null)).map(s => s.id),
    );

    const next = stations.find(s => s.state === 'todo');
    const hereStations = stations.filter(s => tabStations.has(s.id));
    const notReadyHere = hereStations.length > 0 && hereStations.every(s => s.state === 'locked');
    const firstMissing = notReadyHere ? stations.find(s => s.state === 'todo') : undefined;
    const nextAction = undocumented
        ? { label: 'Add evidence to document this process', station: stations[0] }
        : next
          ? { label: nextActionLabel(next.id, Boolean(toBe)), station: next }
          : null;

    const go = (s: Station) => {
        if (s.id === 'measure') return;
        onNavigate(s.processId && s.processId !== process.id ? s.processId : null, s.id);
    };

    const kind = undocumented ? 'undocumented' : isTarget ? 'target' : 'current';
    const sentence = undocumented
        ? 'This process is only listed in the catalog. Nothing describes how it works yet: add the documents your team already has.'
        : isTarget
          ? approved
              ? 'This is the approved target design. It becomes the way of working once it is rolled out; until then the current process still applies.'
              : 'This is a proposed way of working. It is still being designed and is not in use until someone approves and rolls it out.'
          : replacement
            ? `This is how the work is done today. An approved change ("${replacement.name}") will replace it once it is rolled out.`
            : 'This is how the work is done today, documented from your team’s own evidence.';

    return (
        <section className={`studio-journey studio-journey--${kind}`} aria-label="Process journey">
            <div className="studio-journey__head">
                <div className="studio-journey__identity">
                    <span className={`studio-journey__kind studio-journey__kind--${kind}`}>
                        {kind === 'undocumented' ? 'Not documented' : kind === 'target' ? 'Target process · To-Be' : 'Current process · As-Is'}
                    </span>
                    {!undocumented && (
                        <button
                            type="button"
                            className="studio-journey__evidence"
                            title={isTarget ? 'Sources linked to this design or inherited from its current process' : 'Sources linked to this process'}
                            onClick={() => go(stations[0])}
                        >
                            <Paperclip size={12} aria-hidden="true" />
                            {evidenceCount} {evidenceCount === 1 ? 'source' : 'sources'}
                        </button>
                    )}
                    <p className="studio-journey__sentence">{sentence}</p>
                </div>
                <div className="studio-journey__actions">
                <button
                    type="button"
                    className={`btn btn--secondary btn--sm studio-journey__aux${stage === 'overview' ? ' studio-journey__aux--active' : ''}`}
                    aria-current={stage === 'overview' ? 'page' : undefined}
                    onClick={() => onNavigate(null, 'overview')}
                >
                    <LayoutDashboard size={14} aria-hidden="true" />
                    Overview
                </button>
                <button type="button" className="btn btn--secondary btn--sm studio-journey__aux" onClick={onOpenLinkedWork}>
                    <Link2 size={14} aria-hidden="true" />
                    Linked work
                </button>
                <button type="button" className="btn btn--secondary btn--sm studio-journey__aux" onClick={onOpenHistory}>
                    <History size={14} aria-hidden="true" />
                    History
                </button>
                <button type="button" className="btn btn--secondary btn--sm studio-journey__aux" onClick={onOpenToolbox}>
                    <Wrench size={14} aria-hidden="true" />
                    Toolbox
                </button>
                {nextAction && (
                    <button
                        type="button"
                        className="btn btn--primary btn--sm studio-journey__next"
                        onClick={() => go(nextAction.station)}
                    >
                        <span className="studio-journey__next-eyebrow">Next step</span>
                        <span>{nextAction.label}</span>
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                )}
                </div>
            </div>

            <ol className="studio-journey__rail">
                {stations.map((s, index) => {
                    const Icon = s.icon;
                    const here = tabStations.has(s.id);
                    const isNext = nextAction?.station.id === s.id;
                    const content = (
                        <>
                            <span className="studio-journey__dot" aria-hidden="true">
                                {s.state === 'done' ? <CheckCircle2 size={15} /> : <Icon size={14} />}
                            </span>
                            <span className="studio-journey__label">{s.label}</span>
                            <span className="studio-journey__hint">{s.hint}</span>
                            {here && <span className="studio-journey__here">You are here</span>}
                        </>
                    );
                    const className = [
                        'studio-journey__station',
                        `studio-journey__station--${s.side}`,
                        `studio-journey__station--${s.state}`,
                        here ? 'studio-journey__station--here' : '',
                        isNext ? 'studio-journey__station--next' : '',
                        index === 3 ? 'studio-journey__station--handoff' : '',
                    ].filter(Boolean).join(' ');
                    return (
                        <li key={s.id} className={className}>
                            {s.id === 'measure' ? (
                                s.state === 'locked' || !toBeId ? (
                                    <span className="studio-journey__button" aria-disabled="true" title="Available once a target design is approved">
                                        {content}
                                    </span>
                                ) : (
                                    <Link className="studio-journey__button" to={`/metrics?process=${toBeId}`}>
                                        {content}
                                    </Link>
                                )
                            ) : (
                                <button
                                    type="button"
                                    className="studio-journey__button"
                                    aria-current={here ? 'step' : undefined}
                                    title={s.state === 'locked' ? `${s.hint} · Not ready yet: complete the earlier stations first` : s.hint}
                                    onClick={() => go(s)}
                                >
                                    {content}
                                </button>
                            )}
                        </li>
                    );
                })}
            </ol>
            {undocumented && (
                <div className="studio-journey__empty" aria-label="How to document this process">
                    {[
                        { icon: FileSearch, title: 'Add what you already have', text: 'Interviews, emails, exports, work instructions or meeting notes. Personal data is pseudonymized before any AI step.' },
                        { icon: GitBranch, title: 'Review the current map', text: 'Nexus drafts the steps, times and volume from your evidence. You check them before anything is saved.' },
                        { icon: ShieldCheck, title: 'Then improve it', text: 'Diagnose bottlenecks, design the target process and get it approved by a person.' },
                    ].map((card, i) => {
                        const CardIcon = card.icon;
                        return (
                            <div key={card.title} className="studio-journey__empty-card">
                                <span className="studio-journey__empty-num" aria-hidden="true">{i + 1}</span>
                                <CardIcon size={22} aria-hidden="true" className="studio-journey__empty-icon" />
                                <strong>{card.title}</strong>
                                <span>{card.text}</span>
                            </div>
                        );
                    })}
                    <button type="button" className="btn btn--primary btn--sm studio-journey__empty-cta" onClick={() => go(stations[0])}>
                        Start with evidence <ArrowRight size={14} aria-hidden="true" />
                    </button>
                </div>
            )}
            {!undocumented && notReadyHere && firstMissing && (
                <div className="studio-journey__notice" role="note">
                    <Lock size={16} aria-hidden="true" />
                    <span>
                        <strong>This stage is not ready yet.</strong> You can look around, but it needs
                        {' '}<em>{firstMissing.label}</em> first.
                    </span>
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => go(firstMissing)}>
                        Go to {firstMissing.label} <ArrowRight size={13} aria-hidden="true" />
                    </button>
                </div>
            )}
            <div className="studio-journey__legend" aria-hidden="true">
                <span className="studio-journey__legend-item studio-journey__legend-item--current">Current process (As-Is)</span>
                <span className="studio-journey__legend-item studio-journey__legend-item--target">Target process (To-Be)</span>
            </div>
        </section>
    );
}

function nextActionLabel(id: StationId, hasTarget: boolean): string {
    switch (id) {
        case 'evidence': return 'Add evidence';
        case 'current_map': return 'Build the current map';
        case 'diagnosis': return 'Run the diagnosis';
        case 'target': return 'Design the target process';
        case 'approval': return 'Review and approve the design';
        case 'sop': return hasTarget ? 'Prepare the target SOP' : 'Prepare the current SOP';
        case 'rollout': return 'Roll out the new process';
        case 'measure': return 'Measure the results';
    }
}

export const STUDIO_SOP_ANCHOR = SOP_ANCHOR;

const INTAKE_STATIONS: { label: string; hint: string; icon: LucideIcon; side: 'current' | 'target' }[] = [
    { label: 'Evidence', hint: 'Interviews, emails, exports and procedures', icon: FileSearch, side: 'current' },
    { label: 'Current map', hint: 'How the work is done today', icon: GitBranch, side: 'current' },
    { label: 'Diagnosis', hint: 'Bottlenecks, waiting time and ROI', icon: Gauge, side: 'current' },
    { label: 'Target design', hint: 'The proposed way of working', icon: Sparkles, side: 'target' },
    { label: 'Approval', hint: 'A person signs off the design', icon: ShieldCheck, side: 'target' },
    { label: 'SOP', hint: 'The written procedure', icon: ClipboardCheck, side: 'target' },
    { label: 'Rollout', hint: 'Share the SOP, prepare automation and go live', icon: Rocket, side: 'target' },
    { label: 'Measure', hint: 'Compare real results with the projection', icon: BarChart3, side: 'target' },
];

/** Journey shown before a process is chosen: you start with evidence (a new process) or pick one. */
export function StudioJourneyIntake({ onChooseProcess, onStartWithEvidence }: { onChooseProcess: () => void; onStartWithEvidence?: () => void }) {
    return (
        <section className="studio-journey studio-journey--undocumented" aria-label="Process journey">
            <div className="studio-journey__head">
                <div className="studio-journey__identity">
                    <span className="studio-journey__kind studio-journey__kind--undocumented">No process selected</span>
                    <p className="studio-journey__sentence">
                        {onStartWithEvidence
                            ? 'Choose a process to see its overview: whether it is in use, its figures and its steps. Or start a new process from evidence.'
                            : 'Upload evidence below to create a new current process, or choose an existing process to continue its journey.'}
                    </p>
                </div>
                <div className="studio-journey__actions">
                    {onStartWithEvidence && (
                        <button type="button" className="btn btn--secondary btn--sm studio-journey__aux" onClick={onStartWithEvidence}>
                            <FileSearch size={14} aria-hidden="true" />
                            New process from evidence
                        </button>
                    )}
                    <button type="button" className="btn btn--primary btn--sm studio-journey__next" onClick={onChooseProcess}>
                        <span className="studio-journey__next-eyebrow">Next step</span>
                        <span>Choose a process</span>
                        <ArrowRight size={14} aria-hidden="true" />
                    </button>
                </div>
            </div>
            <ol className="studio-journey__rail">
                {INTAKE_STATIONS.map((s, index) => {
                    const Icon = s.icon;
                    const here = !onStartWithEvidence && index === 0;
                    return (
                        <li
                            key={s.label}
                            className={[
                                'studio-journey__station',
                                `studio-journey__station--${s.side}`,
                                here ? 'studio-journey__station--todo studio-journey__station--here' : 'studio-journey__station--locked',
                                index === 3 ? 'studio-journey__station--handoff' : '',
                            ].filter(Boolean).join(' ')}
                        >
                            <span className="studio-journey__button" aria-disabled={!here} title={here ? undefined : 'Choose a process first'}>
                                <span className="studio-journey__dot" aria-hidden="true"><Icon size={14} /></span>
                                <span className="studio-journey__label">{s.label}</span>
                                <span className="studio-journey__hint">{s.hint}</span>
                                {here && <span className="studio-journey__here">You are here</span>}
                            </span>
                        </li>
                    );
                })}
            </ol>
        </section>
    );
}
