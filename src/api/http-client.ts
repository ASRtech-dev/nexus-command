// ============================================================
// Nexus Command — Typed Backend HTTP Client (FastAPI + OpenAPI)
// ============================================================

import createClient from 'openapi-fetch';
import type { components, paths } from './generated/schema';

export const JWT_STORAGE_KEY = 'nexus_jwt';

export function getStoredToken(): string | null {
    return typeof sessionStorage !== 'undefined' ? sessionStorage.getItem(JWT_STORAGE_KEY) : null;
}

export function setStoredToken(token: string | null): void {
    if (typeof sessionStorage === 'undefined') return;
    if (token) {
        sessionStorage.setItem(JWT_STORAGE_KEY, token);
    } else {
        sessionStorage.removeItem(JWT_STORAGE_KEY);
    }
}

export const apiClient = createClient<paths>({
    baseUrl: '',
});

apiClient.use({
    async onRequest({ request }) {
        const token = getStoredToken();
        if (token) {
            request.headers.set('Authorization', `Bearer ${token}`);
        }
        return request;
    },
    async onResponse({ request, response }) {
        if (
            response.status === 401 &&
            !request.url.includes('/api/v1/auth/login') &&
            Boolean(getStoredToken()) &&
            typeof window !== 'undefined'
        ) {
            window.dispatchEvent(new CustomEvent('nexus:unauthorized'));
        }
        return response;
    },
});

export function notifyIfUnauthorized(status: number): void {
    if (status === 401 && Boolean(getStoredToken()) && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('nexus:unauthorized'));
    }
}

export function extractErrorMessage(error: unknown, fallback: string): string {
    if (error && typeof error === 'object') {
        const errObj = error as Record<string, unknown>;
        if (typeof errObj.detail === 'string') return errObj.detail;
        if (Array.isArray(errObj.detail) && errObj.detail.length > 0) {
            return errObj.detail
                .map((item) => {
                    if (item && typeof item === 'object') {
                        const rec = item as { loc?: unknown[]; msg?: string };
                        const field = Array.isArray(rec.loc) ? String(rec.loc[rec.loc.length - 1] ?? '') : '';
                        return field ? `${field}: ${rec.msg ?? 'invalid'}` : (rec.msg ?? 'Validation error');
                    }
                    return String(item);
                })
                .join('; ');
        }
        if (typeof errObj.message === 'string') return errObj.message;
    }
    return fallback;
}

export const healthApi = {
    async getHealth() {
        const { data, error } = await apiClient.GET('/api/v1/health');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Backend unreachable'));
        return data;
    },
};

export type CompanyChoice = components['schemas']['CompanyChoice'];

export const authApi = {
    async companies(): Promise<CompanyChoice[]> {
        const { data, error } = await apiClient.GET('/api/v1/auth/companies');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Unable to load the company directory.'));
        return data;
    },
    async login(email: string, password: string, companyId?: string) {
        const { data, error, response } = await apiClient.POST('/api/v1/auth/login', {
            body: companyId ? { email, password, company_id: companyId } : { email, password },
        });
        if (error || !data) {
            const msg = extractErrorMessage(error, `Login failed (${response.status})`);
            const err = new Error(msg) as Error & { status?: number };
            err.status = response.status;
            throw err;
        }
        return data;
    },
    async me() {
        const { data, error } = await apiClient.GET('/api/v1/auth/me');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Session invalid'));
        return data;
    },
    async register(body: {
        email: string;
        full_name: string;
        password: string;
        role: 'admin' | 'consultant' | 'viewer';
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/auth/register', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `User registration failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            id: string;
            email: string;
            full_name: string;
            role: string;
            is_active: boolean;
        }>;
    },
};

export const crmApi = {
    async listClients() {
        const { data, error } = await apiClient.GET('/api/v1/clients');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load clients'));
        return data;
    },
    async createClient(body: paths['/api/v1/clients']['post']['requestBody']['content']['application/json']) {
        const { data, error } = await apiClient.POST('/api/v1/clients', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to create client'));
        return data;
    },
    async updateClient(
        clientId: string,
        body: paths['/api/v1/clients/{client_id}']['patch']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.PATCH('/api/v1/clients/{client_id}', {
            params: { path: { client_id: clientId } },
            body,
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to update client'));
        return data;
    },
    async deleteClient(clientId: string) {
        const { error } = await apiClient.DELETE('/api/v1/clients/{client_id}', {
            params: { path: { client_id: clientId } },
        });
        if (error) throw new Error(extractErrorMessage(error, 'Failed to delete client'));
    },
    async listContacts(clientId: string) {
        const { data, error } = await apiClient.GET('/api/v1/clients/{client_id}/contacts', {
            params: { path: { client_id: clientId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load contacts'));
        return data;
    },
    async createContact(
        clientId: string,
        body: paths['/api/v1/clients/{client_id}/contacts']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/clients/{client_id}/contacts', {
            params: { path: { client_id: clientId } },
            body,
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to create contact'));
        return data;
    },
    async deleteContact(contactId: string) {
        const { error } = await apiClient.DELETE('/api/v1/contacts/{contact_id}', {
            params: { path: { contact_id: contactId } },
        });
        if (error) throw new Error(extractErrorMessage(error, 'Failed to delete contact'));
    },
    async listPrograms(clientId?: string) {
        const { data, error } = await apiClient.GET('/api/v1/programs', {
            params: { query: clientId ? { client_id: clientId } : {} },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load programs'));
        return data;
    },
    async createProgram(
        body: paths['/api/v1/programs']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/programs', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to create program'));
        return data;
    },
    async resetDemo() {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/clients/reset-demo', {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) throw new Error(`Reset demo failed (HTTP ${resp.status})`);
        return resp.json() as Promise<{ reset: boolean; status: string }>;
    },
    async listProcesses(clientId?: string) {
        const { data, error } = await apiClient.GET('/api/v1/processes', {
            params: { query: clientId ? { client_id: clientId } : {} },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load processes'));
        return data;
    },
    async createProcess(
        body: paths['/api/v1/processes']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/processes', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to create process'));
        return data;
    },
    /** Admin only; audited server-side. Used to undo a To-Be created by mistake. */
    async deleteProcess(processId: string) {
        const { error, response } = await apiClient.DELETE('/api/v1/processes/{process_id}', {
            params: { path: { process_id: processId } },
        });
        if (error || !response.ok) throw new Error(extractErrorMessage(error, 'Failed to delete process'));
    },
    async listProcessEvidence(processId: string) {
        const { data, error } = await apiClient.GET('/api/v1/processes/{process_id}/evidence', {
            params: { path: { process_id: processId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load linked process evidence'));
        return data;
    },
    async linkProcessEvidence(processId: string, documentId: string) {
        const { error } = await apiClient.PUT('/api/v1/processes/{process_id}/evidence/{document_id}', {
            params: { path: { process_id: processId, document_id: documentId } },
        });
        if (error) throw new Error(extractErrorMessage(error, 'Failed to link process evidence'));
    },
    async updateProcess(
        processId: string,
        body: paths['/api/v1/processes/{process_id}']['patch']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.PATCH('/api/v1/processes/{process_id}', {
            params: { path: { process_id: processId } },
            body,
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to update process'));
        return data;
    },
    async analyzeProcess(processId: string) {
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/analyze', {
            params: { path: { process_id: processId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'NetworkX analysis failed'));
        return data;
    },
    /** HITL To-Be edit: optimistic revision (409 stale / not To-Be, 422 { errors } graph issues). */
    async updateProcessGraph(processId: string, body: ProcessGraphUpdateBody) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/graph`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = (await resp.json().catch(() => null)) as { errors?: GraphValidationIssue[] } | null;
            throw new GraphSaveError(
                resp.status,
                extractErrorMessage(errJson, `Saving To-Be graph failed (HTTP ${resp.status})`),
                Array.isArray(errJson?.errors) ? errJson.errors : []
            );
        }
        return resp.json() as Promise<components['schemas']['ProcessResponse']>;
    },
    async listGraphRevisions(processId: string) {
        const { data, error } = await apiClient.GET('/api/v1/processes/{process_id}/graph-revisions', {
            params: { path: { process_id: processId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load To-Be revisions'));
        return data;
    },
};

export type ProcessGraphUpdateBody = components['schemas']['ProcessGraphUpdate'];
export type GraphRevisionItem = components['schemas']['GraphRevisionItem'];
export type BaselineComparison = components['schemas']['BaselineComparisonResponse'];
export interface GraphValidationIssue {
    code: string;
    node_id?: string;
    edge?: { source: string; target: string };
}

export class GraphSaveError extends Error {
    readonly status: number;
    readonly issues: GraphValidationIssue[];
    constructor(status: number, message: string, issues: GraphValidationIssue[]) {
        super(issues.length ? `${message}: ${issues.map(i => i.code).join(', ')}` : message);
        this.name = 'GraphSaveError';
        this.status = status;
        this.issues = issues;
    }
}

export const sealedReportsApi = {
    async list(clientId?: string) {
        const { data, error } = await apiClient.GET('/api/v1/reports', {
            params: { query: clientId ? { client_id: clientId } : {} },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load sealed reports'));
        return data;
    },
    async create(body: paths['/api/v1/reports']['post']['requestBody']['content']['application/json']) {
        const { data, error } = await apiClient.POST('/api/v1/reports', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to seal report'));
        return data;
    },
    /** Compose the Executive Process & ROI Dossier server-side (deterministic, no write). */
    async previewDossier(processId: string) {
        const { data, error } = await apiClient.POST('/api/v1/reports/dossier/preview', {
            body: { process_id: processId },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to compose the dossier'));
        return data;
    },
    /** Seal the dossier after explicit human confirmation; 409 if it changed since the preview. */
    async sealDossier(processId: string, previewDigest: string) {
        const { data, error } = await apiClient.POST('/api/v1/reports/dossier', {
            body: { process_id: processId, confirm: true, preview_digest: previewDigest },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to seal the dossier'));
        return data;
    },
    async verify(reportId: string) {
        const { data, error } = await apiClient.GET('/api/v1/reports/{report_id}/verify', {
            params: { path: { report_id: reportId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Integrity verification failed'));
        return data;
    },
    async compensate(
        reportId: string,
        body: paths['/api/v1/reports/{report_id}/compensate']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/reports/{report_id}/compensate', {
            params: { path: { report_id: reportId } },
            body,
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Compensation sealing failed'));
        return data;
    },
    async downloadPdf(reportId: string, fallbackFilename = 'nexus-sealed-report.pdf') {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/reports/${reportId}/pdf`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            throw new Error(`PDF export failed (HTTP ${resp.status})`);
        }
        const blob = await resp.blob();
        const disposition = resp.headers.get('content-disposition') || '';
        const match = disposition.match(/filename="([^"]+)"/);
        const filename = match ? match[1] : fallbackFilename;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
    },
    async listAuditEvents(limit = 50) {
        const { data, error } = await apiClient.GET('/api/v1/reports/audit-events', {
            params: { query: { limit } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load audit events'));
        return data;
    },
};

// ==================== PHASE 3: INGESTION, 17 METHODOLOGIES, COMPILERS, COPILOT & N8N ====================

export const ingestionApi = {
    async listDocuments(clientId?: string) {
        const { data, error } = await apiClient.GET('/api/v1/ingestion/documents', {
            params: { query: clientId ? { client_id: clientId } : {} },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load discovery documents'));
        return data;
    },
    async openDocument(doc: { id: string; filename: string; transcript_redacted?: string }): Promise<string> {
        const safeBase = doc.filename.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'document.txt';
        const fallbackName = /\.(txt|md|csv)$/i.test(safeBase)
            ? safeBase
            : `${safeBase.replace(/\.[^.]+$/, '')}-indexed.txt`;
        let blob: Blob | null = null;
        let filename = fallbackName;

        try {
            const token = getStoredToken();
            const resp = await fetch(`/api/v1/ingestion/documents/${doc.id}/download`, {
                headers: token ? { Authorization: `Bearer ${token}` } : {},
            });
            notifyIfUnauthorized(resp.status);
            if (resp.ok) {
                blob = await resp.blob();
                const disposition = resp.headers.get('content-disposition') || '';
                const match = disposition.match(/filename="([^"]+)"/);
                if (match?.[1]) filename = match[1];
            }
        } catch {
            // Fall back to local indexed text when server download route is unavailable
        }

        if (!blob) {
            if (!doc.transcript_redacted) {
                throw new Error('Document content is unavailable for download.');
            }
            blob = new Blob([doc.transcript_redacted], { type: 'text/plain;charset=utf-8' });
        }

        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return filename;
    },
    async upload(params: {
        clientId: string;
        file?: File | null;
        textContent?: string;
        filenameOverride?: string;
        useLlm?: boolean;
    }) {
        const fd = new FormData();
        fd.append('client_id', params.clientId);
        fd.append('use_llm', String(Boolean(params.useLlm)));
        if (params.filenameOverride) fd.append('filename_override', params.filenameOverride);
        if (params.file) {
            fd.append('file', params.file);
        } else if (params.textContent) {
            fd.append('text_content', params.textContent);
        }
        const token = getStoredToken();
        const resp = await fetch('/api/v1/ingestion/upload', {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
            body: fd,
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Upload failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<
            paths['/api/v1/ingestion/upload']['post']['responses']['201']['content']['application/json']
        >;
    },
    async search(query: string, clientId?: string, topK = 5) {
        const { data, error } = await apiClient.GET('/api/v1/ingestion/search', {
            params: { query: { q: query, client_id: clientId, top_k: topK } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'RAG search failed'));
        return data;
    },
    async reindex(clientId: string) {
        const { data, error } = await apiClient.POST('/api/v1/ingestion/reindex', {
            params: { query: { client_id: clientId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'RAG re-index failed'));
        return data;
    },
    async runGapHunter(clientId: string, useLlm = true, processId?: string | null) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/ingestion/gap-hunter', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ client_id: clientId, use_llm: useLlm, process_id: processId ?? null }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Gap Hunter failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            client_id: string;
            status: 'ok' | 'insufficient_evidence';
            verification_mode: string;
            documents_analyzed: number;
            contradictions: Array<{
                topic: string;
                detail: string;
                quote_a?: string;
                quote_b?: string;
                verified?: string;
            }>;
            missing_data_gaps: string[];
            followup_questions: Array<{
                target_role: string;
                question: string;
                why_it_matters?: string;
                supporting_quote?: string;
            }>;
            discarded_unanchored_quotes: number;
        }>;
    },
};

export const intelligenceApi = {
    /** Read-only deterministic To-Be vs. original As-Is deltas (no LLM, nothing persisted). */
    async baselineComparison(toBeProcessId: string) {
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/baseline-comparison', {
            params: { path: { process_id: toBeProcessId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Baseline comparison failed'));
        return data;
    },
    async catalog() {
        const { data, error } = await apiClient.GET('/api/v1/methodologies/catalog');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load methodology catalog'));
        return data;
    },
    async evaluateMethodologies(
        processId: string,
        opts?: { consultantHourlyCost?: number; scenarioMultiplier?: number }
    ) {
        const qs = new URLSearchParams();
        if (opts?.consultantHourlyCost !== undefined) {
            qs.set('consultant_hourly_cost', String(opts.consultantHourlyCost));
        }
        if (opts?.scenarioMultiplier !== undefined) {
            qs.set('scenario_multiplier', String(opts.scenarioMultiplier));
        }
        const suffix = qs.toString() ? `?${qs.toString()}` : '';
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/evaluate-methodologies${suffix}`, {
            method: 'POST',
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `17-methodology evaluation failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<
            paths['/api/v1/processes/{process_id}/evaluate-methodologies']['post']['responses']['200']['content']['application/json']
        >;
    },
    async generateProcess(
        body: paths['/api/v1/processes/generate']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/processes/generate', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Process generation failed'));
        return data;
    },
    async optimizeProcess(processId: string, opts?: { useLlm?: boolean }) {
        // useLlm defaults to true: Gemini proposes step rubrics, deterministic code decides tiers & money.
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/optimize', {
            params: { path: { process_id: processId } },
            body: { use_llm: opts?.useLlm !== false },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Process optimization failed'));
        return data;
    },
    async draftAsIsFromEvidence(processId: string, useLlm = true) {
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/as-is-draft', {
            params: { path: { process_id: processId } },
            body: { use_llm: useLlm },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'As-Is draft synthesis failed'));
        return data;
    },
    async compileNexus(processId: string) {
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/compile/nexus', {
            params: { path: { process_id: processId } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Nexus compilation failed'));
        return data;
    },
    async exportN8n(processId: string, deployToLocalN8n = false, n8nApiKey?: string) {
        const { data, error } = await apiClient.POST('/api/v1/processes/{process_id}/export/n8n', {
            params: { path: { process_id: processId } },
            headers: n8nApiKey?.trim() ? { 'X-N8N-API-Key': n8nApiKey.trim() } : undefined,
            body: { deploy_to_local_n8n: deployToLocalN8n },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'n8n export failed'));
        return data;
    },
    async exportBpmn(processId: string, format: 'xml' | 'mermaid') {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/export/bpmn?format=${format}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) throw new Error(`BPMN export failed (HTTP ${resp.status})`);
        return resp.text();
    },
    async getLatestRun(processId: string) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/latest-run`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (resp.status === 404) return null;
        if (!resp.ok) {
            throw new Error(`Failed to fetch latest run (HTTP ${resp.status})`);
        }
        return resp.json() as Promise<
            | {
                  run_id: string;
                  process_id: string;
                  client_id: string;
                  opi_p: Record<string, unknown>;
                  graph_analysis: Record<string, unknown>;
                  methodologies_executed: string[];
                  methodologies: Record<string, unknown>;
                  automation_recommendations: Record<string, unknown>;
                  created_at: string;
              }
            | null
        >;
    },
    async testN8nWebhook(processId: string, sampleText?: string, priority: 'normal' | 'urgent' = 'normal') {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/test-n8n-webhook`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                ...(sampleText ? { sample_text: sampleText } : {}),
                priority,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Webhook test failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            process_id: string;
            fired: boolean;
            webhook_url: string;
            http_status: number;
            response_excerpt: string;
            telemetry_event_id: string;
            detail: string;
        }>;
    },
    async generateExecutiveStory(params: {
        process_id: string;
        audience: 'ceo' | 'cfo' | 'operations';
        consultant_hourly_cost: number;
        scenario_multiplier: number;
        use_llm?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/intelligence/executive-story', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                ...params,
                use_llm: params.use_llm ?? true,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Executive story failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            process_id: string;
            audience: 'ceo' | 'cfo' | 'operations';
            title: string;
            content_markdown: string;
            verification_mode: string;
            numeric_lock_passed: boolean;
            llm_rejected: boolean;
            rejection_reasons: string[];
            kpi_snapshot: Record<string, unknown>;
        }>;
    },
    async runAdrCritic(params: {
        title: string;
        context: string;
        decision: string;
        consequences: string;
        tags: string[];
        nodes: Array<{ id: string; name: string; type: string; critical?: boolean; tags?: string[] }>;
        risks: Array<{ id: string; title: string; rpn: number; status: string }>;
        existing_adrs: Array<{ id: string; title: string; status: string }>;
        use_llm?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/intelligence/adr-critic', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ ...params, use_llm: params.use_llm ?? true }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `ADR Critic failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            verification_mode: string;
            verdict_summary: string;
            pre_mortem_scenarios: Array<{ failure_mode: string; trigger: string; mitigation: string }>;
            alternatives: Array<{ option: string; pros: string[]; cons: string[] }>;
            blind_spots: string[];
            referenced_nodes: Array<{ id: string; name: string }>;
            referenced_risk_ids: string[];
            referenced_adr_ids: string[];
            stripped_invalid_ids: string[];
        }>;
    },
    async simulateCoDesignPatch(
        processId: string,
        params?: { use_llm?: boolean; consultant_hourly_cost?: number }
    ) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/co-design-patch`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                use_llm: params?.use_llm ?? true,
                consultant_hourly_cost: params?.consultant_hourly_cost ?? 65,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Co-Design simulation failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            source_process_id: string;
            source_process_name: string;
            verification_mode: string;
            dag_valid: boolean;
            rationale: string;
            eliminated_node_ids: string[];
            automated_node_ids: string[];
            added_control_ids: string[];
            before_opi_p: number;
            after_opi_p: number;
            lead_time_before_min: number;
            lead_time_after_min: number;
            lead_time_reduction_pct: number;
            projected_annual_hard_savings: number;
            patched_nodes: Array<Record<string, unknown>>;
            patched_edges: Array<Record<string, unknown>>;
        }>;
    },
    async applyCoDesignPatch(
        processId: string,
        body: {
            patched_nodes: Array<Record<string, unknown>>;
            patched_edges: Array<Record<string, unknown>>;
            rationale: string;
        }
    ) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/apply-co-design-patch`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Apply To-Be patch failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            to_be_process_id: string;
            name: string;
            status: string;
            node_count: number;
        }>;
    },
    async runPfmeaAdvisor(params: {
        industry: string;
        tech_stack: string[];
        process_name: string;
        existing_risk_titles: string[];
        use_llm?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/intelligence/pfmea-advisor', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ ...params, use_llm: params.use_llm ?? true }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `PFMEA Advisor failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            verification_mode: string;
            industry: string;
            suggestions: Array<{
                title: string;
                description: string;
                category: 'technical' | 'operational' | 'security' | 'compliance' | 'integration';
                probability: number;
                impact: number;
                detectability: number;
                rpn: number;
                stack_component: string;
                mitigations: string[];
            }>;
        }>;
    },
    async runPreReleaseAudit(params: {
        gate_id?: string | null;
        gate_name: string;
        criteria: Array<{
            name: string;
            category?: string;
            required: boolean;
            result: string;
            evidence?: string;
        }>;
        use_llm?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/intelligence/pre-release-audit', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ ...params, use_llm: params.use_llm ?? true }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Pre-Release audit failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            gate_name: string;
            computed_verdict: 'GO' | 'CONDITIONAL' | 'NO_GO';
            can_auto_approve: boolean;
            verification_mode: string;
            blocking_criteria: string[];
            conditional_criteria: string[];
            evidence: Array<{ check: string; status: 'pass' | 'fail' | 'warn'; detail: string }>;
            remediation_summary: string;
        }>;
    },
};

export interface CopilotTraceStep {
    step: number;
    tool: string;
    status: string;
    detail: string;
}

export interface CopilotProposedAction {
    tool: 'evaluate_process' | 'optimize_process' | 'deploy_n8n_draft' | 'seal_roi_report' | 'dispatch_war_room';
    label: string;
    description: string;
    params: Record<string, unknown>;
}

export interface CopilotCitation {
    source_id?: string;
    chunk_id?: string;
    document_id?: string;
    filename?: string;
    citation?: string;
    similarity?: number;
    lexical_score?: number;
    hybrid_score?: number;
    excerpt?: string;
}

export interface CopilotGrounding {
    cited_source_ids?: string[];
    uncited?: boolean;
    invalid_markers_removed?: number;
    sources_available?: number;
}

export type AsIsDraftResponse = components['schemas']['AsIsDraftResponse'];
export type StepRedesignItem = components['schemas']['StepRedesignItem'];

export interface CopilotAgentReply {
    mode: string;
    answer_markdown: string;
    citations: CopilotCitation[];
    grounding?: CopilotGrounding;
    pii_redacted_counts: Record<string, number>;
    llm_audit_log_id: string | null;
    agent_trace: CopilotTraceStep[];
    proposed_actions: CopilotProposedAction[];
}

export const copilotApi = {
    async query(
        query: string,
        clientId?: string | null,
        processId?: string | null,
        useN8nAgent = false
    ): Promise<CopilotAgentReply> {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/copilot/query', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                query,
                client_id: clientId ?? null,
                process_id: processId ?? null,
                use_n8n_agent: useN8nAgent,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Copilot query failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<CopilotAgentReply>;
    },
    async executeAction(
        tool: CopilotProposedAction['tool'],
        params: Record<string, unknown>,
        n8nApiKey?: string
    ) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/copilot/execute-action', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(n8nApiKey?.trim() ? { 'X-N8N-API-Key': n8nApiKey.trim() } : {}),
            },
            body: JSON.stringify({ tool, params }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Agent action failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            tool: string;
            status: string;
            summary: string;
            result: Record<string, unknown>;
        }>;
    },
};

export const privacyApi = {
    async redact(body: { text: string; language?: string; client_blocklist?: string[]; persist_vault?: boolean }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/privacy/redact', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                text: body.text,
                language: body.language ?? 'auto',
                client_blocklist: body.client_blocklist ?? [],
                persist_vault: body.persist_vault ?? true,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `PII redact failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            redacted_text: string;
            vault_session_id: string | null;
            entity_counts: Record<string, number>;
            egress_guard_passed: boolean;
            processing_ms: number;
            languages_used: string[];
        }>;
    },
    async testGemini(body: {
        text: string;
        instruction?: string;
        client_blocklist?: string[];
        dry_run?: boolean;
        rehydrate_response?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/privacy/test-gemini', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                text: body.text,
                instruction:
                    body.instruction ??
                    'Summarize the operational bottleneck and preserve all anonymized placeholders exactly.',
                language: 'auto',
                client_blocklist: body.client_blocklist ?? [],
                dry_run: body.dry_run ?? true,
                rehydrate_response: body.rehydrate_response ?? true,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Firewall test failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            privacy_mode: string;
            model: string;
            vault_session_id: string | null;
            audit_log_id: string | null;
            egress_guard_passed: boolean;
            redacted_entity_counts: Record<string, number>;
            redacted_prompt_sent_to_gemini: string;
            gemini_raw_response: string;
            rehydrated_response: string;
            usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number; latency_ms: number };
        }>;
    },
    async listAuditLogs(limit = 20) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/privacy/audit-logs?limit=${limit}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            throw new Error(`Failed to load PII egress audit logs (HTTP ${resp.status})`);
        }
        return resp.json() as Promise<
            Array<{
                id: string;
                privacy_mode: string;
                provider: string;
                model: string;
                operation: string;
                status: string;
                redacted_entity_counts: Record<string, number>;
                total_tokens: number;
                latency_ms: number;
                payload_sha256: string;
                created_at: string;
            }>
        >;
    },
    async getMode() {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/privacy/mode', {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            throw new Error(`Failed to fetch privacy mode (HTTP ${resp.status})`);
        }
        return resp.json() as Promise<{
            privacy_mode: 'hybrid_pii_redacted' | 'local_only' | 'cloud_unredacted';
            can_toggle: boolean;
            detail: string;
        }>;
    },
    async setMode(privacy_mode: 'hybrid_pii_redacted' | 'local_only') {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/privacy/mode', {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ privacy_mode }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Privacy mode switch failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            privacy_mode: 'hybrid_pii_redacted' | 'local_only';
            can_toggle: boolean;
            detail: string;
        }>;
    },
};

export interface FactoryHistoryEvent {
    action: string;
    status: string;
    actor: string;
    graph_revision: number | null;
    workflow_id: string | null;
    reason: string | null;
    created_at: string;
}

export interface FactoryImplementationStatus {
    process_id: string;
    process_name: string;
    process_status: string;
    graph_revision: number;
    revision_approved: boolean;
    approved_by: string | null;
    approved_at: string | null;
    blocking_gates: Array<{ id: string; name: string }>;
    step_summary: {
        total_steps: number;
        automated_steps: number;
        hitl_steps: number;
        manual_steps: number;
    };
    latest_status: 'idle' | 'pending' | 'deployed' | 'blocked_no_go' | 'not_deployed' | 'queued_offline';
    latest_workflow_id: string | null;
    latest_reason: string | null;
    latest_revision: number | null;
    latest_actor: string | null;
    latest_at: string | null;
    history: FactoryHistoryEvent[];
}

export const automationApi = {
    async listWorkflows() {
        const { data, error } = await apiClient.GET('/api/v1/automation/workflows');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load n8n workflows'));
        return data;
    },
    async downloadWorkflowJson(workflowKey: string) {
        const { data, error } = await apiClient.GET('/api/v1/automation/workflows/{workflow_key}', {
            params: { path: { workflow_key: workflowKey } },
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to fetch workflow JSON'));
        return data;
    },
    async deployWorkflow(workflowKey: string, n8nApiKey?: unknown) {
        const keyStr = typeof n8nApiKey === 'string' ? n8nApiKey.trim() : '';
        const { data, error } = await apiClient.POST('/api/v1/automation/workflows/{workflow_key}/deploy', {
            params: { path: { workflow_key: workflowKey } },
            headers: keyStr ? { 'X-N8N-API-Key': keyStr } : undefined,
        });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Deploy request failed'));
        return data as { deployed: boolean; reason: string; n8n_workflow_id?: string | null };
    },
    async getCircuitBreakers() {
        const { data, error } = await apiClient.GET('/api/v1/automation/circuit-breakers');
        if (error || !data) throw new Error(extractErrorMessage(error, 'Failed to load circuit breakers'));
        return data;
    },
    async sendTelemetry(
        body: paths['/api/v1/automation/webhooks/telemetry']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/automation/webhooks/telemetry', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'Telemetry webhook failed'));
        return data;
    },
    async dispatchWarRoom(
        body: paths['/api/v1/automation/war-room/dispatch']['post']['requestBody']['content']['application/json']
    ) {
        const { data, error } = await apiClient.POST('/api/v1/automation/war-room/dispatch', { body });
        if (error || !data) throw new Error(extractErrorMessage(error, 'War-Room dispatch failed'));
        return data;
    },
    async triggerFactory(processId: string, n8nApiKey?: unknown, expectedRevision?: number) {
        const token = getStoredToken();
        const keyStr = typeof n8nApiKey === 'string' ? n8nApiKey.trim() : '';
        const resp = await fetch('/api/v1/automation/factory/trigger', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(keyStr ? { 'X-N8N-API-Key': keyStr } : {}),
            },
            body: JSON.stringify({ process_id: processId, expected_revision: expectedRevision }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Factory trigger failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            process_id: string;
            triggered: boolean;
            n8n_forwarded: boolean;
            detail: string;
        }>;
    },
    async getFactoryStatus(processId: string) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/automation/factory/status/${processId}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Factory status unavailable (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<FactoryImplementationStatus>;
    },
    async previewSow(params: {
        process_id: string;
        consultant_hourly_cost: number;
        scenario_multiplier: number;
        use_n8n_workflow?: boolean;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/automation/sow/preview', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                ...params,
                use_n8n_workflow: params.use_n8n_workflow ?? true,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `SOW preview failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            process_id: string;
            client_id: string;
            title: string;
            content_markdown: string;
            opi_snapshot: Record<string, unknown>;
            n8n_forwarded: boolean;
            llm_narrative_used: boolean;
            llm_rejected: boolean;
            rejection_reasons: string[];
            status: 'pending_review';
            detail: string;
        }>;
    },
    async dispatchSow(params: {
        process_id: string;
        consultant_hourly_cost: number;
        scenario_multiplier: number;
        use_n8n_workflow?: boolean;
        approved_markdown?: string;
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/automation/sow/dispatch', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({
                ...params,
                use_n8n_workflow: params.use_n8n_workflow ?? true,
            }),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `SOW dispatch failed (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<{
            report_id: string;
            snapshot_hash: string;
            n8n_forwarded: boolean;
            llm_narrative_used: boolean;
            llm_rejected: boolean;
            detail: string;
        }>;
    },
};

export interface ServerReleaseCriterion {
    id?: string;
    name: string;
    category: string;
    description?: string;
    required: boolean;
    result: 'pass' | 'fail' | 'partial' | 'not_evaluated';
    evidence?: string;
}

export interface ServerReleaseGate {
    id: string;
    client_id: string;
    process_id: string | null;
    name: string;
    version: string;
    is_mandatory: boolean;
    status: string;
    go_no_go_result: 'GO' | 'NO_GO' | 'CONDITIONAL';
    criteria: ServerReleaseCriterion[];
    updated_by: string;
    created_at: string;
    updated_at: string;
}

export const releasesApi = {
    async list(params?: { client_id?: string; process_id?: string }) {
        const token = getStoredToken();
        const qs = new URLSearchParams();
        if (params?.client_id) qs.set('client_id', params.client_id);
        if (params?.process_id) qs.set('process_id', params.process_id);
        const url = `/api/v1/releases${qs.toString() ? `?${qs.toString()}` : ''}`;
        const resp = await fetch(url, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            throw new Error(`Failed to load server release gates (HTTP ${resp.status})`);
        }
        return resp.json() as Promise<ServerReleaseGate[]>;
    },
    async create(body: {
        client_id: string;
        process_id?: string | null;
        name: string;
        version?: string;
        is_mandatory?: boolean;
        criteria: ServerReleaseCriterion[];
    }) {
        const token = getStoredToken();
        const resp = await fetch('/api/v1/releases', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Failed to create release gate (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<ServerReleaseGate>;
    },
    async evaluate(
        gateId: string,
        body: {
            criteria?: ServerReleaseCriterion[];
            status?: 'planning' | 'in_progress' | 'ready' | 'released' | 'cancelled';
            is_mandatory?: boolean;
        }
    ) {
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/releases/${gateId}/evaluate`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify(body),
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            const errJson = await resp.json().catch(() => null);
            throw new Error(extractErrorMessage(errJson, `Failed to evaluate release gate (HTTP ${resp.status})`));
        }
        return resp.json() as Promise<ServerReleaseGate>;
    },
};
