import { ArrowRightCircle, CheckCircle2, Edit3, Paperclip } from 'lucide-react';
import { getProcessStageDisplay, getProcessUsage, PROCESS_USAGE, type ProcessRecord } from '../../../domain/process/process-stage';
import { useTranslation } from '../../../i18n/I18nContext';
import './process-stage-badge.css';

export function ProcessStageBadge({
    process,
    showTrack = true,
    showEvidence = false,
    replacedBy,
    replacedByName,
}: {
    process: ProcessRecord;
    showTrack?: boolean;
    /** Show the number of linked source documents (list views only). */
    showEvidence?: boolean;
    /** Approved To-Be that will replace this As-Is once implemented. */
    replacedBy?: ProcessRecord;
    /** Name of the To-Be that replaced this As-Is (for the tooltip). */
    replacedByName?: string;
}) {
    const { language } = useTranslation();
    const { stageKey, meta, label, description, track } = getProcessStageDisplay(process, language);
    const es = language === 'es';
    const undocumented = stageKey === 'catalog';
    const usage = getProcessUsage(process);
    const usageMeta = PROCESS_USAGE[usage];
    const trackLabel = undocumented ? 'NOT DOCUMENTED' : track === 'to_be' ? 'TO-BE' : 'AS-IS';
    const trackTone = undocumented ? 'undocumented' : track === 'to_be' ? 'to-be' : 'as-is';
    const trackTitle = undocumented
        ? es ? 'Solo figura en el catálogo: sin evidencias ni mapa.' : 'Listed in the catalog only: no evidence or process map yet.'
        : track === 'to_be'
          ? es ? 'Proceso futuro propuesto (To-Be)' : 'Target process (To-Be): the proposed way of working, not today\'s practice.'
          : es ? 'Proceso actual (As-Is)' : 'Current process (As-Is): how the work is done today.';

    return (
        <span className="process-badge-pair" title={description}>
            {!undocumented && (
                <span
                    className={`process-usage-pill process-usage-pill--${usage}`}
                    title={usage === 'replaced' && replacedByName ? `Replaced by "${replacedByName}". Kept as history.` : usageMeta.description}
                >
                    {usage === 'in_use' && <span className="process-usage-pill__dot" aria-hidden="true" />}
                    {usageMeta.short}
                </span>
            )}
            {showTrack && (
                <span
                    className={`process-track-pill process-track-pill--${trackTone}`}
                    title={trackTitle}
                >
                    {trackLabel}
                </span>
            )}
            {!undocumented && <span className={`process-stage-pill process-stage-pill--${meta.tone}`}>
                {stageKey === 'to_be_approved' ? (
                    <CheckCircle2 size={11} aria-hidden="true" />
                ) : stageKey === 'to_be' ? (
                    <Edit3 size={10} aria-hidden="true" />
                ) : (
                    <span className="process-stage-pill__dot" aria-hidden="true" />
                )}
                <span>{label}</span>
            </span>}
            {replacedBy && track === 'as_is' && usage === 'in_use' && (
                <span
                    className="process-change-pill"
                    title={`Approved To-Be "${replacedBy.name}" will replace this process once it goes live. Until then, this is still how the work is done today.`}
                >
                    <ArrowRightCircle size={10} aria-hidden="true" />
                    Change approved · not live
                </span>
            )}
            {showEvidence && !undocumented && (
                <span
                    className="process-evidence-pill tabular-nums"
                    title={`${process.evidence_count ?? 0} source document${process.evidence_count === 1 ? '' : 's'} linked`}
                    aria-label={`${process.evidence_count ?? 0} sources`}
                >
                    <Paperclip size={10} aria-hidden="true" />
                    {process.evidence_count ?? 0}
                </span>
            )}
        </span>
    );
}
