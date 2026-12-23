// ============================================================
// Nexus Command — Role-based review rounds (analyse → modify → validate → accept)
// Consultant calls use the session JWT; assignee calls use only the single-use link token.
// ============================================================

import { getStoredToken } from '../http-client';

export type ReviewTask = 'analyse' | 'modify' | 'validate' | 'accept';
export type ReviewDecision = 'approved' | 'changes_requested' | 'rejected' | 'signed_off';

export interface RoutedAssignment {
    contact_id: string;
    full_name: string;
    title: string;
    email: string;
    task_type: ReviewTask;
    task_label: string;
    sequence: number;
    rule: string;
}

export interface ReviewAssignment {
    id: string;
    round_id: string;
    report_id: string;
    process_id: string | null;
    contact_id: string;
    contact_name: string;
    contact_email: string;
    task_type: ReviewTask;
    task_label: string;
    sequence: number;
    status: string;
    delivery_detail: string;
    decision: ReviewDecision | null;
    decision_comment: string;
    decided_by_name: string;
    decided_at: string | null;
    cover_message: string;
    cover_source: string;
    due_at: string | null;
    created_at: string;
}

export interface DispatchResult {
    dispatched: ReviewAssignment[];
    waiting: ReviewAssignment[];
    detail: string;
}

export interface PublicReviewView {
    assignment_id: string;
    task_type: ReviewTask;
    task_label: string;
    allowed_decisions: ReviewDecision[];
    recipient_name: string;
    company: string;
    report_title: string;
    report_type: string;
    snapshot_hash: string;
    report_markdown: string;
    cover_message: string;
    status: string;
    decision: ReviewDecision | null;
    decided_at: string | null;
    due_at: string | null;
}

async function request<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = auth ? getStoredToken() : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    const resp = await fetch(`/api/v1/reviews${path}`, {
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

export const reviewApi = {
    previewRouting: (reportId: string) =>
        request<RoutedAssignment[]>('POST', '/routing/preview', { report_id: reportId }),
    createRound: (
        reportId: string,
        assignments: { contact_id: string; task_type: ReviewTask }[],
        dueInDays = 5,
    ) =>
        request<ReviewAssignment[]>('POST', '/rounds', {
            report_id: reportId,
            due_in_days: dueInDays,
            assignments,
        }),
    list: (reportId?: string) =>
        request<ReviewAssignment[]>(
            'GET',
            `/assignments${reportId ? `?report_id=${encodeURIComponent(reportId)}` : ''}`,
        ),
    draftCover: (assignmentId: string) =>
        request<ReviewAssignment>('POST', `/assignments/${assignmentId}/cover-draft`),
    saveCover: (assignmentId: string, coverMessage: string) =>
        request<ReviewAssignment>('PATCH', `/assignments/${assignmentId}`, {
            cover_message: coverMessage,
        }),
    dispatch: (roundId: string) => request<DispatchResult>('POST', `/rounds/${roundId}/dispatch`),
};

export const publicReviewApi = {
    open: (token: string) =>
        request<PublicReviewView>('GET', `/public/${encodeURIComponent(token)}`, undefined, false),
    pdfUrl: (token: string) => `/api/v1/reviews/public/${encodeURIComponent(token)}/pdf`,
    decide: (
        token: string,
        body: { decision: ReviewDecision; comment: string; typed_name: string; confirm: boolean },
    ) =>
        request<PublicReviewView>(
            'POST',
            `/public/${encodeURIComponent(token)}/decision`,
            body,
            false,
        ),
};

export const DECISION_LABELS: Record<ReviewDecision, string> = {
    approved: 'Approve',
    changes_requested: 'Request changes',
    rejected: 'Reject',
    signed_off: 'Sign off',
};

export const STATUS_LABELS: Record<string, string> = {
    draft: 'Waiting',
    queued_local: 'Queued (n8n offline)',
    dispatched: 'Sent to n8n',
    delivered: 'Email delivered',
    delivery_failed: 'Delivery failed',
    opened: 'Opened',
    decided: 'Decided',
    blocked: 'Blocked domain',
    superseded: 'Superseded',
    cancelled: 'Cancelled',
};
