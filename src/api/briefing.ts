// ============================================================
// Nexus Command — Weekly & On-Demand Executive Briefing (WF-J1)
// ============================================================

import { getStoredToken } from './http-client';

export interface SuggestedSponsor {
    contact_id: string;
    full_name: string;
    title: string;
    stakeholder_role: string;
    email: string;
}

export interface LatestReportRef {
    id: string;
    title: string;
    report_type: string;
    snapshot_hash8: string;
    created_at: string;
}

export interface ExecutiveDigestMetrics {
    total_streams: number;
    mapped_streams: number;
    analysed_streams: number;
    to_be_streams: number;
    approved_streams: number;
    automated_streams: number;
    readiness_pct: number;
    annual_savings_eur: number;
    npv_3yr_eur: number;
    avg_opi_p: number | null;
    pending_reviews_count: number;
    overdue_reviews_count: number;
    sop_eligible_count: number;
    sop_acknowledged_count: number;
    sop_adoption_pct: number | null;
    sealed_reports_count: number;
    circuit_breakers_status: string;
    active_breakers_count: number;
}

/** Explicit report / process revision / gate a briefing was opened from. */
export interface BriefingContext {
    report_id: string | null;
    process_id: string | null;
    process_name: string | null;
    graph_revision: number | null;
    release_gate_id: string | null;
    release_gate_name: string | null;
}

export interface BriefingContextQuery {
    report_id?: string | null;
    process_id?: string | null;
    graph_revision?: number | null;
    release_gate_id?: string | null;
}

export interface ExecutiveBriefingPreview {
    client_id: string;
    company_name: string;
    generated_at: string;
    metrics: ExecutiveDigestMetrics;
    savings_basis: 'projected_estimate';
    context: BriefingContext;
    report_source: 'explicit' | 'latest' | 'none';
    highlights: string[];
    attention_items: string[];
    deterministic_narrative: string;
    latest_report: LatestReportRef | null;
    suggested_sponsors: SuggestedSponsor[];
}

export type BriefingDeliveryStatus = 'accepted_by_n8n' | 'accepted_by_smtp' | 'failed';

export interface BriefingDispatchResponse {
    dispatch_id: string;
    status: BriefingDeliveryStatus;
    n8n_forwarded: boolean;
    narrative_source: 'gemini_numeric_locked' | 'deterministic';
    narrative: string;
    detail: string;
    latest_report_id: string | null;
    context: BriefingContext;
}

export interface BriefingDispatchRecord {
    dispatch_id: string;
    created_at: string;
    mode: 'on_demand' | 'weekly';
    recipient_email: string;
    status: BriefingDeliveryStatus;
    detail: string;
    report_id: string | null;
    context: BriefingContext;
}

function contextParams(clientId: string | null | undefined, context: BriefingContextQuery = {}): string {
    const qs = new URLSearchParams();
    if (clientId) qs.set('client_id', clientId);
    for (const [key, value] of Object.entries(context)) {
        if (value !== null && value !== undefined && value !== '') qs.set(key, String(value));
    }
    const text = qs.toString();
    return text ? `?${text}` : '';
}

async function apiRequest<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = getStoredToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`/api/v1/briefings${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        referrerPolicy: 'no-referrer',
    });
    if (resp.status === 401 && token && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:unauthorized'));
    }
    const text = await resp.text();
    const data = text ? JSON.parse(text) : null;
    if (!resp.ok) {
        const detail = data && typeof data.detail === 'string' ? data.detail : `HTTP ${resp.status}`;
        throw new Error(detail);
    }
    return data as T;
}

export const briefingApi = {
    preview: (clientId?: string | null, context?: BriefingContextQuery) =>
        apiRequest<ExecutiveBriefingPreview>('GET', `/preview${contextParams(clientId, context)}`),
    dispatches: (clientId?: string | null) =>
        apiRequest<BriefingDispatchRecord[]>('GET', `/dispatches${contextParams(clientId)}`),
    dispatch: (payload: {
        client_id?: string | null;
        recipient_email: string;
        recipient_name: string;
        include_ai_narrative: boolean;
        custom_note?: string;
    } & BriefingContextQuery) => apiRequest<BriefingDispatchResponse>('POST', '/dispatch', payload),
};
