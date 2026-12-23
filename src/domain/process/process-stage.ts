import type { components } from '../../api/generated/schema';

export type ProcessRecord = components['schemas']['ProcessResponse'];
export type ProcessTrack = 'as_is' | 'to_be';

export interface ProcessStageMeta {
    label: string;
    labelEs: string;
    description: string;
    descriptionEs: string;
    tone: string;
    track: ProcessTrack;
    swatch: string;
}

export const PROCESS_STAGES: Record<
    'catalog' | 'discovery' | 'as_is' | 'analyzing' | 'analysed' | 'to_be' | 'to_be_approved' | 'automation',
    ProcessStageMeta
> = {
    catalog: {
        label: 'Not documented yet',
        labelEs: 'Catálogo',
        description: 'Listed in the company catalog only. No evidence, process map or baseline metrics yet.',
        descriptionEs: 'Registrado en el catálogo de la empresa. Todavía no tiene mapa ni datos base.',
        tone: 'neutral',
        track: 'as_is',
        swatch: '#94a3b8',
    },
    discovery: {
        label: 'In discovery',
        labelEs: 'Discovery',
        description: 'Baseline metrics exist (volume or time); the current As-Is map is not captured yet.',
        descriptionEs: 'Tiene métricas base (volumen o tiempos), pendiente de capturar el mapa actual As-Is.',
        tone: 'discovery',
        track: 'as_is',
        swatch: '#38bdf8',
    },
    as_is: {
        label: 'Mapped',
        labelEs: 'As-Is mapeado',
        description: 'Current-state process map saved. Ready to run methodology analysis (OPI-P & ROI).',
        descriptionEs: 'Mapa del estado actual guardado. Listo para ejecutar el diagnóstico metodológico (OPI-P y ROI).',
        tone: 'as-is',
        track: 'as_is',
        swatch: '#0ea5e9',
    },
    analyzing: {
        label: 'In analysis',
        labelEs: 'En análisis',
        description: 'Registered and actively under diagnostic review.',
        descriptionEs: 'Registrado y actualmente bajo análisis diagnóstico.',
        tone: 'analyzing',
        track: 'as_is',
        swatch: '#60a5fa',
    },
    analysed: {
        label: 'Diagnosed',
        labelEs: 'Evaluado (OPI-P)',
        description: 'Diagnostic complete: OPI-P score, bottlenecks, and 17 methodologies calculated. Ready to design To-Be.',
        descriptionEs: 'Diagnóstico completo: puntuación OPI-P, cuellos de botella y 17 metodologías calculadas. Listo para diseñar el To-Be.',
        tone: 'analysed',
        track: 'as_is',
        swatch: '#818cf8',
    },
    to_be: {
        label: 'In design',
        labelEs: 'To-Be en modificación',
        description: 'Proposed future-state process under design or revision; not yet approved for rollout.',
        descriptionEs: 'Propuesta futura en diseño o modificación; todavía pendiente de aprobación formal.',
        tone: 'to-be-draft',
        track: 'to_be',
        swatch: '#f59e0b',
    },
    to_be_approved: {
        label: 'Approved',
        labelEs: 'To-Be aprobado',
        description: 'Current To-Be revision has been formally approved and is ready for SOP & implementation.',
        descriptionEs: 'La revisión actual del To-Be está aprobada formalmente y lista para SOP e implantación.',
        tone: 'to-be-approved',
        track: 'to_be',
        swatch: '#34d399',
    },
    automation: {
        label: 'Live · in use',
        labelEs: 'En uso',
        description: 'Rolled out: the team now works with this process. Its former As-Is is kept as history.',
        descriptionEs: 'Implantado: el equipo ya trabaja con este proceso. Su As-Is anterior queda como histórico.',
        tone: 'automated',
        track: 'to_be',
        swatch: '#2dd4bf',
    },
};

export type ProcessStage = keyof typeof PROCESS_STAGES;

export function getProcessDepartment(raw: string | null | undefined) {
    const label = raw?.trim() || 'Unassigned';
    return { key: label.toLowerCase(), label };
}

export function getProcessOpiScore(lastAnalysis: ProcessRecord['last_analysis']): number | null {
    const opi = lastAnalysis?.opi_p;
    if (typeof opi === 'number' && Number.isFinite(opi)) return opi;
    if (opi && typeof opi === 'object') {
        const score = 'score' in opi ? opi.score : 'total_score' in opi ? opi.total_score : undefined;
        if (typeof score === 'number' && Number.isFinite(score)) return score;
    }
    return null;
}

/** Catalog entries have no evidence or map: they are not a documented As-Is yet. */
export function isUndocumentedProcess(process: ProcessRecord): boolean {
    return getProcessStage(process) === 'catalog';
}

/** Track used by filters and counts: catalog entries are counted apart, not as As-Is. */
export function getProcessFilterTrack(process: ProcessRecord): ProcessTrack | 'undocumented' {
    return isUndocumentedProcess(process) ? 'undocumented' : getProcessTrack(process);
}

/** Latest approved (or automated) To-Be derived from this As-Is, if any. */
export function getApprovedReplacement(
    process: ProcessRecord,
    all: readonly ProcessRecord[],
): ProcessRecord | undefined {
    return all
        .filter(p => p.source_process_id === process.id && p.id !== process.id)
        .filter(p => {
            const stage = getProcessStage(p);
            return stage === 'to_be_approved' || stage === 'automation';
        })
        .sort((a, b) => (b.approved_at ?? b.updated_at).localeCompare(a.approved_at ?? a.updated_at))[0];
}

export function getProcessTrack(process: ProcessRecord): ProcessTrack {
    if (
        process.status === 'to_be_designed' ||
        process.status === 'automated' ||
        Boolean(process.source_process_id)
    ) {
        return 'to_be';
    }
    return 'as_is';
}

export function getProcessStage(process: ProcessRecord): ProcessStage {
    const hasMap = Boolean(process.graph_nodes?.length);
    if (process.status === 'automated' || process.rolled_out_at) return 'automation';
    if (process.status === 'to_be_designed' && hasMap) {
        return process.approved_at ? 'to_be_approved' : 'to_be';
    }
    if (getProcessOpiScore(process.last_analysis) !== null) return 'analysed';
    if (process.status === 'analyzing') return 'analyzing';
    if (hasMap) return 'as_is';
    if (process.volume_per_month > 0 || process.avg_process_time_min > 0) return 'discovery';
    return 'catalog';
}

export function getProcessStageDisplay(process: ProcessRecord, language: string) {
    const stageKey = getProcessStage(process);
    const meta = PROCESS_STAGES[stageKey];
    const es = language === 'es';
    let label = es ? meta.labelEs : meta.label;
    if (stageKey === 'to_be' && (process.graph_revision ?? 1) > 1) {
        label = es
            ? `En modificación · Rev. ${process.graph_revision}`
            : `In modification · Rev. ${process.graph_revision}`;
    }
    const description = es ? meta.descriptionEs : meta.description;
    const track = getProcessTrack(process);
    return { stageKey, meta, label, description, track };
}

export type ProcessUsage = 'in_use' | 'replaced' | 'proposal' | 'approved_not_live' | 'undocumented';

export const PROCESS_USAGE: Record<ProcessUsage, { label: string; short: string; description: string }> = {
    in_use: {
        label: 'In use',
        short: 'IN USE',
        description: 'This is how the work is done now.',
    },
    replaced: {
        label: 'Replaced',
        short: 'REPLACED',
        description: 'No longer used: a new process went live in its place. Kept as history.',
    },
    proposal: {
        label: 'Proposal · not in use',
        short: 'PROPOSAL',
        description: 'A proposed way of working still being designed. Nobody works this way yet.',
    },
    approved_not_live: {
        label: 'Approved · not live yet',
        short: 'APPROVED · NOT LIVE',
        description: 'Approved, but not rolled out yet: the current process is still the one in use.',
    },
    undocumented: {
        label: 'Not documented',
        short: 'NOT DOCUMENTED',
        description: 'Listed in the catalog only: no evidence or process map yet.',
    },
};

/** Whether the team works with this process today. The single answer to "which one is active?". */
export function getProcessUsage(process: ProcessRecord): ProcessUsage {
    if (isUndocumentedProcess(process)) return 'undocumented';
    if (getProcessTrack(process) === 'as_is') return process.replaced_by_id ? 'replaced' : 'in_use';
    if (process.rolled_out_at || process.status === 'automated') return 'in_use';
    return process.approved_at ? 'approved_not_live' : 'proposal';
}
