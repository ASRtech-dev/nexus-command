import type { components } from './generated/schema';
import { apiClient, extractErrorMessage, getStoredToken, notifyIfUnauthorized } from './http-client';

export type SopVersion = components['schemas']['SopVersion'];

async function documentResponse<T>(request: Promise<{
    data?: T;
    error?: unknown;
    response: Response;
}>) {
    const { data, error, response } = await request;
    if (!response.ok || data === undefined) {
        throw new Error(extractErrorMessage(error, `Process document request failed (HTTP ${response.status}).`));
    }
    return data;
}

function processPath(processId: string) {
    return { params: { path: { process_id: processId } } };
}

export const processDocumentsApi = {
    comparison: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/comparison-dossier', processPath(processId)),
    ),
    generateComparison: (processId: string) => documentResponse(
        apiClient.POST('/api/v1/processes/{process_id}/comparison-dossier', processPath(processId)),
    ),
    sop: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/sop', processPath(processId)),
    ),
    generateSop: (processId: string, expectedVersion: number) => documentResponse(
        apiClient.POST('/api/v1/processes/{process_id}/sop/generate', {
            ...processPath(processId),
            body: { expected_version: expectedVersion },
        }),
    ),
    editSop: (processId: string, expectedVersion: number, markdown: string, note: string) => documentResponse(
        apiClient.PUT('/api/v1/processes/{process_id}/sop', {
            ...processPath(processId),
            body: { expected_version: expectedVersion, markdown, change_note: note },
        }),
    ),
    approveSop: (processId: string, version: number) => documentResponse(
        apiClient.POST('/api/v1/processes/{process_id}/sop/approve', {
            ...processPath(processId),
            body: { expected_version: version, confirm: true },
        }),
    ),
    async fetchSopPdf(
        processId: string,
        version?: number,
        inline = false,
    ): Promise<{ blob: Blob; filename: string; sha256: string | null }> {
        const params = new URLSearchParams();
        if (version !== undefined) params.set('version', String(version));
        if (inline) params.set('inline', '1');
        const query = params.toString() ? `?${params.toString()}` : '';
        const token = getStoredToken();
        const resp = await fetch(`/api/v1/processes/${processId}/sop/pdf${query}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        notifyIfUnauthorized(resp.status);
        if (!resp.ok) {
            let detail = `SOP PDF export failed (HTTP ${resp.status})`;
            try {
                const payload = await resp.json();
                detail = extractErrorMessage(payload, detail);
            } catch {
                // Keep HTTP status message when response is not JSON
            }
            throw new Error(detail);
        }
        const blob = await resp.blob();
        const disposition = resp.headers.get('content-disposition') || '';
        const match = disposition.match(/filename="([^"]+)"/);
        const filename = match ? match[1] : `SOP-v${version ?? 1}.pdf`;
        return {
            blob,
            filename,
            sha256: resp.headers.get('x-sop-sha256'),
        };
    },
    async downloadSopPdf(processId: string, version?: number): Promise<string> {
        const { blob, filename } = await this.fetchSopPdf(processId, version, false);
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
};

export type ProcessHistoryItem = components['schemas']['ProcessHistoryItem'];

export const processHistoryApi = {
    list: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/history', processPath(processId)),
    ),
};

export type MapVersion = components['schemas']['MapVersion'];
export type MapValidation = components['schemas']['GraphApproval'];

export const processMapApi = {
    versions: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/map-versions', processPath(processId)),
    ),
    validation: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/map-validation', processPath(processId)),
    ),
    validate: (processId: string, revision: number, graphSha256: string) => documentResponse(
        apiClient.POST('/api/v1/processes/{process_id}/map-validation', {
            ...processPath(processId),
            body: { revision, graph_sha256: graphSha256, confirm: true },
        }),
    ),
};

export type RolloutStatus = components['schemas']['RolloutStatus'];

export const processRolloutApi = {
    status: (processId: string) => documentResponse(
        apiClient.GET('/api/v1/processes/{process_id}/rollout', processPath(processId)),
    ),
    confirm: (processId: string, revision: number, graphSha256: string) => documentResponse(
        apiClient.POST('/api/v1/processes/{process_id}/rollout', {
            ...processPath(processId),
            body: { revision, graph_sha256: graphSha256, confirm: true },
        }),
    ),
};
