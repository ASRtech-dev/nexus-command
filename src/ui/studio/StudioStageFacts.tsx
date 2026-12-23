import { useQuery } from '@tanstack/react-query';
import { processDocumentsApi, processHistoryApi, type ProcessHistoryItem } from '../../api/process-documents';
import {
    getProcessOpiScore,
    getProcessStage,
    PROCESS_STAGES,
    type ProcessRecord,
} from '../../domain/process/process-stage';
import { formatShortDateTime, MAP_SOURCE_LABEL, useMapVersions } from './CurrentMapVersions';
import type { StudioStage } from './StudioJourney';

type Tone = 'ok' | 'warn' | 'neutral';
interface Fact {
    label: string;
    value: string;
    tone?: Tone;
}

function count(history: ProcessHistoryItem[] | undefined, action: string, scope: 'this' | 'any' = 'this') {
    return (history ?? []).filter(item => item.action === action && (scope === 'any' || item.scope === 'this')).length;
}

function latest(history: ProcessHistoryItem[] | undefined, action: string) {
    return (history ?? []).find(item => item.action === action && item.scope === 'this');
}

/** Key figures for the stage on screen, shown inside the "What is" card. */
export function StudioStageFacts({ stage, process, companyId, linkedEvidenceCount, inheritedEvidenceCount }: {
    stage: StudioStage;
    process: ProcessRecord;
    companyId: string;
    linkedEvidenceCount: number | null;
    inheritedEvidenceCount: number;
}) {
    const revision = process.graph_revision ?? 1;
    const history = useQuery({
        queryKey: ['process-history', process.id],
        queryFn: () => processHistoryApi.list(process.id),
        retry: false,
    }).data;
    const versions = useMapVersions(
        stage === 'current_map' || stage === 'target' || stage === 'approval' ? process.id : null,
        revision,
    ).data;
    const sop = useQuery({
        queryKey: ['process-sop', companyId, process.id, revision],
        queryFn: () => processDocumentsApi.sop(process.id),
        enabled: (stage === 'sop' || stage === 'rollout') && (process.graph_nodes?.length ?? 0) > 0,
        retry: false,
    }).data;

    const facts: Fact[] = [];
    const current = versions?.find(v => v.is_current);
    const validated = versions?.find(v => v.approved_at);
    switch (stage) {
        case 'evidence': {
            const n = linkedEvidenceCount;
            facts.push({
                label: 'Linked to this process',
                value: n === null ? '…' : `${n} ${n === 1 ? 'document' : 'documents'}`,
                tone: n ? 'ok' : 'warn',
            });
            if (inheritedEvidenceCount > 0) {
                facts.push({ label: 'From its current process', value: `${inheritedEvidenceCount} inherited` });
            }
            const last = latest(history, 'evidence_linked');
            if (last) facts.push({ label: 'Last linked', value: formatShortDateTime(last.at) });
            break;
        }
        case 'current_map': {
            const steps = process.graph_nodes?.length ?? 0;
            facts.push({
                label: 'Saved map',
                value: steps ? `Rev. ${revision} · ${steps} steps` : 'Not created yet',
                tone: steps ? 'ok' : 'warn',
            });
            const fromEvidence = versions?.filter(v => (v.source === 'ai_draft' || v.source === 'evidence') && v.step_count > 0) ?? [];
            facts.push({
                label: 'Built from evidence',
                value: fromEvidence.length ? `Yes · ${fromEvidence.length} ${fromEvidence.length === 1 ? 'version' : 'versions'}` : 'No',
                tone: fromEvidence.length ? 'ok' : 'neutral',
            });
            facts.push({ label: 'AI drafts generated', value: String(count(history, 'as_is_draft_generated')) });
            facts.push({
                label: 'Validated by an analyst',
                value: validated
                    ? `Rev. ${validated.revision}${validated.is_current ? ' (current)' : ' (older)'} · ${validated.approved_by}`
                    : 'Not yet',
                tone: validated?.is_current ? 'ok' : 'warn',
            });
            if (current && current.source !== 'created') {
                facts.push({ label: 'Last change', value: `${MAP_SOURCE_LABEL[current.source] ?? current.source} · ${formatShortDateTime(current.created_at)}` });
            }
            break;
        }
        case 'diagnosis': {
            const runs = count(history, 'evaluated_17_methodologies');
            const last = latest(history, 'evaluated_17_methodologies');
            const opi = getProcessOpiScore(process.last_analysis);
            facts.push({ label: 'Diagnosis runs', value: String(runs), tone: runs ? 'ok' : 'warn' });
            if (last) facts.push({ label: 'Last run', value: formatShortDateTime(last.at) });
            facts.push({ label: 'OPI-P health score', value: opi === null ? 'Not measured' : `${Math.round(opi)} / 100` });
            break;
        }
        case 'target': {
            const isTarget = process.status === 'to_be_designed' || process.status === 'automated' || Boolean(process.source_process_id);
            if (!isTarget) {
                facts.push({ label: 'Target design', value: 'Not created yet', tone: 'warn' });
                break;
            }
            facts.push({ label: 'Current revision', value: `Rev. ${revision} · ${process.graph_nodes?.length ?? 0} steps` });
            facts.push({ label: 'Saved revisions', value: String(versions?.length ?? revision) });
            facts.push({
                label: 'Approval',
                value: current?.approved_at ? `Approved · ${current.approved_by}` : 'Waiting for approval',
                tone: current?.approved_at ? 'ok' : 'warn',
            });
            break;
        }
        case 'approval': {
            facts.push({
                label: `Revision ${revision}`,
                value: current?.approved_at
                    ? `Approved by ${current.approved_by} · ${formatShortDateTime(current.approved_at)}`
                    : 'Waiting for approval',
                tone: current?.approved_at ? 'ok' : 'warn',
            });
            const earlier = versions?.filter(v => !v.is_current && v.approved_at).length ?? 0;
            if (earlier) facts.push({ label: 'Earlier approved revisions', value: String(earlier) });
            facts.push({ label: 'Status', value: 'Approved ≠ implemented' });
            break;
        }
        case 'sop': {
            const latestSop = sop?.versions?.[0];
            facts.push({
                label: 'SOP',
                value: latestSop
                    ? `v${latestSop.version} · ${latestSop.stale ? 'outdated (map changed)' : latestSop.approved_at ? 'approved' : 'draft'}`
                    : 'Not written yet',
                tone: latestSop?.approved_at && !latestSop.stale ? 'ok' : 'warn',
            });
            facts.push({ label: 'Sent to the team', value: String(count(history, 'sop_dispatched')) });
            facts.push({ label: 'Reading confirmed', value: String(count(history, 'sop_acknowledged')) });
            break;
        }
        case 'rollout': {
            const meta = PROCESS_STAGES[getProcessStage(process)];
            facts.push({ label: 'Process stage', value: meta.label });
            const latestSop = sop?.versions?.[0];
            facts.push({
                label: 'SOP',
                value: latestSop?.approved_at && !latestSop.stale ? `v${latestSop.version} approved` : 'Not approved yet',
                tone: latestSop?.approved_at && !latestSop.stale ? 'ok' : 'warn',
            });
            facts.push({ label: 'Reading confirmed', value: String(count(history, 'sop_acknowledged')) });
            const blocked = count(history, 'deployment_blocked_no_go');
            if (blocked) facts.push({ label: 'Release gate No-Go', value: String(blocked), tone: 'warn' });
            break;
        }
    }

    return (
        <dl className="studio-stage-facts" aria-label="Stage status">
            {facts.map(fact => (
                <div key={fact.label} className={`studio-stage-facts__item studio-stage-facts__item--${fact.tone ?? 'neutral'}`}>
                    <dt>{fact.label}</dt>
                    <dd className="tabular-nums">{fact.value}</dd>
                </div>
            ))}
        </dl>
    );
}
