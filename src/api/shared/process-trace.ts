import { Store } from './store';
import type { ProcessOrigin } from '../../domain/process/process-origin';
import type { ID } from '../../domain/shared/types';

export const traceRoutes = {
    initiative: '/initiatives',
    architecture: '/architecture',
    'architecture-edge': '/architecture',
    decision: '/adr',
    risk: '/risks',
    gate: '/releases',
    report: '/reports',
    draft: '/studio',
    communication: '/communication',
    impact: '/metrics',
} as const;

export type TraceKind = keyof typeof traceRoutes;

interface ProcessLink {
    id: ID;
    origin: ProcessOrigin;
    kind: TraceKind;
    recordId: string;
    label: string;
    sourceKey?: string;
}

const links = new Store<ProcessLink>('process-links');

export const processTrace = {
    record(origin: ProcessOrigin, kind: TraceKind, recordId: string, label: string, sourceKey?: string) {
        const id = [origin.companyId, origin.processId, origin.revision, kind, recordId].join(':') as ID;
        links.create({ id, origin, kind, recordId, label, sourceKey });
    },
    forProcess(companyId: string, processId: string): ProcessLink[] {
        return links.filter(link => link.origin.companyId === companyId && link.origin.processId === processId);
    },
    forRevision(origin: ProcessOrigin): ProcessLink[] {
        return links.filter(link => link.origin.companyId === origin.companyId
            && link.origin.programId === origin.programId && link.origin.processId === origin.processId
            && link.origin.revision === origin.revision);
    },
    forRecord(companyId: string, kind: TraceKind, recordId: string): ProcessLink[] {
        return links.filter(link => link.origin.companyId === companyId && link.kind === kind && link.recordId === recordId);
    },
};

export function processHref(origin: ProcessOrigin, tab?: 'automation') {
    const query = new URLSearchParams({ process: origin.processId, revision: String(origin.revision) });
    if (tab) query.set('tab', tab);
    return '/studio?' + query;
}

export function traceHref(link: ProcessLink) {
    if (link.kind === 'draft') return processHref(link.origin, 'automation');
    const params = new URLSearchParams({
        record: link.recordId, program: link.origin.programId, process: link.origin.processId,
        revision: String(link.origin.revision),
    });
    if (link.kind === 'architecture-edge') params.set('view', 'edges');
    return traceRoutes[link.kind] + '?' + params;
}


export function followUpHref(path: '/risks' | '/releases' | '/metrics' | '/communication', origin: ProcessOrigin) {
    return path + '?' + new URLSearchParams({
        program: origin.programId, process: origin.processId, revision: String(origin.revision),
    });
}


/** Executive briefing for a process revision or gate, keeping the explicit report it was traced to. */
export function briefingHref(origin: ProcessOrigin, gateId?: string) {
    const params = new URLSearchParams({
        program: origin.programId, process: origin.processId, revision: String(origin.revision),
    });
    const report = processTrace.forRevision(origin).find(link => link.kind === 'report');
    if (report) params.set('record', report.recordId);
    if (gateId) params.set('gate', gateId);
    return '/reports?' + params;
}
