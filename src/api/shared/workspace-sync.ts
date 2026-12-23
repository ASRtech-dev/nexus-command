// ============================================================
// Nexus Command — Server persistence for company workspace stores
// Governance module stores (programs, ADRs, risks, metrics, comms...) are
// mirrored to PostgreSQL (`workspace_documents`) per signed-in company.
// Append-only / immutable stores are never synced (SOP 04).
// ============================================================

import { getStoredToken } from '../http-client';

const STORE_PREFIX = 'nexus-cmd:';
const STORE_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const FLUSH_DELAY_MS = 500;

let syncCompanyId: string | null = null;
let epoch = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let inflight: { companyId: string; promise: Promise<void> } | null = null;
const pending = new Map<string, unknown[]>();

interface WorkspaceStoresResponse {
    company_id: string;
    stores: Record<string, { entries: unknown[] }>;
}

function isSyncableName(name: string): boolean {
    return STORE_NAME.test(name) && !name.startsWith('immutable');
}

function companySuffix(companyId: string): string {
    return `:company:${companyId}`;
}

/** Changes whenever server state was hydrated into localStorage; stores reload on change. */
export function workspaceEpoch(): number {
    return epoch;
}

async function putStore(name: string, entries: unknown[]): Promise<void> {
    const token = getStoredToken();
    if (!token) return;
    const response = await fetch(`/api/v1/workspace/stores/${name}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ entries }),
    });
    if (!response.ok) {
        throw new Error(`Workspace save failed for "${name}" (HTTP ${response.status}).`);
    }
}

export async function flushWorkspace(): Promise<void> {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    const batch = Array.from(pending.entries());
    pending.clear();
    await Promise.all(
        batch.map(([name, entries]) =>
            putStore(name, entries).catch(err => {
                console.warn('[Nexus Workspace]', err instanceof Error ? err.message : err);
                if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                        new CustomEvent('nexus:storage-error', {
                            detail: { storageKey: name, message: 'Server workspace save failed.' },
                        })
                    );
                }
            })
        )
    );
}

/** Called by Store after each local write; debounced PUT to the server. */
export function queueWorkspaceSave(storageKey: string, entries: unknown[]): void {
    if (!syncCompanyId || !storageKey.startsWith(STORE_PREFIX)) return;
    const suffix = companySuffix(syncCompanyId);
    if (!storageKey.endsWith(suffix)) return;
    const name = storageKey.slice(STORE_PREFIX.length, -suffix.length);
    if (!isSyncableName(name)) return;
    pending.set(name, entries);
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => void flushWorkspace(), FLUSH_DELAY_MS);
}

/**
 * Pull the company's stores from the server into localStorage. Stores the server
 * does not know yet but exist locally are pushed up, so no local work is lost.
 */
export function hydrateWorkspace(companyId: string): Promise<void> {
    // Single flight: concurrent callers (e.g. React StrictMode effects) share one load,
    // so a second load can never overwrite writes made after the first one.
    if (inflight?.companyId === companyId) return inflight.promise;
    const promise = loadWorkspace(companyId).finally(() => {
        if (inflight?.promise === promise) inflight = null;
    });
    inflight = { companyId, promise };
    return promise;
}

async function loadWorkspace(companyId: string): Promise<void> {
    await flushWorkspace();
    const token = getStoredToken();
    if (!token) return;
    const response = await fetch('/api/v1/workspace/stores', {
        headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error(`Workspace load failed (HTTP ${response.status}).`);
    const data = (await response.json()) as WorkspaceStoresResponse;
    if (data.company_id !== companyId) throw new Error('Workspace company mismatch.');

    const suffix = companySuffix(companyId);
    for (const [name, store] of Object.entries(data.stores)) {
        if (!isSyncableName(name)) continue;
        localStorage.setItem(`${STORE_PREFIX}${name}${suffix}`, JSON.stringify(store.entries));
    }

    syncCompanyId = companyId;
    for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key?.startsWith(STORE_PREFIX) || !key.endsWith(suffix)) continue;
        const name = key.slice(STORE_PREFIX.length, -suffix.length);
        if (!isSyncableName(name) || name in data.stores) continue;
        try {
            const entries = JSON.parse(localStorage.getItem(key) ?? '[]');
            if (Array.isArray(entries)) pending.set(name, entries);
        } catch {
            // Ignore corrupt local entries.
        }
    }
    epoch += 1;
    if (pending.size > 0) await flushWorkspace();
}

export async function stopWorkspaceSync(): Promise<void> {
    await flushWorkspace();
    syncCompanyId = null;
}
