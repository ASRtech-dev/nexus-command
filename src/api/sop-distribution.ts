// ============================================================
// Nexus Command — Controlled SOP Distribution & Adoption (WF-K1 -> CB-6)
// Authenticated calls use session JWT; employee /sop-ack/:token uses only single-use token.
// ============================================================

import { getStoredToken } from './http-client';

export interface SopRecipientInput {
    contact_id?: string | null;
    name: string;
    email: string;
    role?: string;
}

export interface SopDistributionItem {
    id: string;
    process_id: string;
    sop_version: number;
    sop_document_number: string;
    sop_sha256: string;
    recipient_name: string;
    recipient_email: string;
    recipient_role: string;
    status: string;
    delivery_detail: string;
    acknowledged_at: string | null;
    acknowledged_by_name: string;
    acknowledgment_note: string;
    dispatched_by: string;
    created_at: string;
}

export interface SopDistributionSummary {
    process_id: string;
    total_sent: number;
    eligible_count: number;
    acknowledged_count: number;
    pending_count: number;
    adoption_pct: number | null;
    distributions: SopDistributionItem[];
}

export interface PublicSopAckView {
    distribution_id: string;
    document_number: string;
    sop_version: number;
    sop_sha256: string;
    company: string;
    process_name: string;
    department: string;
    recipient_name: string;
    recipient_role: string;
    sop_markdown: string;
    approved_by: string | null;
    approved_at: string | null;
    status: string;
    acknowledged_at: string | null;
    acknowledged_by_name: string;
    acknowledgment_note: string;
}

async function apiRequest<T>(method: string, url: string, body?: unknown, auth = true): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = auth ? getStoredToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        referrerPolicy: 'no-referrer',
    });
    if (resp.status === 401 && auth && token && typeof window !== 'undefined') {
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

export const sopDistributionApi = {
    list: (processId: string) =>
        apiRequest<SopDistributionSummary>('GET', `/api/v1/processes/${processId}/sop/distributions`),
    distribute: (
        processId: string,
        payload: { sop_version?: number; recipients: SopRecipientInput[]; note?: string }
    ) =>
        apiRequest<SopDistributionSummary>(
            'POST',
            `/api/v1/processes/${processId}/sop/distribute`,
            payload
        ),
};

export const publicSopAckApi = {
    open: (token: string) =>
        apiRequest<PublicSopAckView>(
            'GET',
            `/api/v1/sop-distributions/public/${encodeURIComponent(token)}`,
            undefined,
            false
        ),
    pdfUrl: (token: string) => `/api/v1/sop-distributions/public/${encodeURIComponent(token)}/pdf`,
    acknowledge: (token: string, payload: { typed_name: string; confirm: true; note?: string }) =>
        apiRequest<PublicSopAckView>(
            'POST',
            `/api/v1/sop-distributions/public/${encodeURIComponent(token)}/acknowledge`,
            payload,
            false
        ),
};
