// ============================================================
// Nexus Command — Generic In-Memory Store
// Ref: README.md — Full auditability of all state changes
// ============================================================

import { ID } from '../../domain/shared/types';
import { companyStorageKey } from './company-storage';
import { queueWorkspaceSave, workspaceEpoch } from './workspace-sync';

/**
 * Generic in-memory store with localStorage persistence.
 * Each module gets its own store instance for loose coupling.
 */
export class Store<T extends { id: ID }> {
    private records: Map<ID, T> = new Map();
    private readonly baseKey: string;
    private loadedKey = '';
    private loadedEpoch = -1;

    constructor(storageKey: string) {
        this.baseKey = `nexus-cmd:${storageKey}`;
    }

    private get storageKey(): string {
        return companyStorageKey(this.baseKey);
    }

    private get items(): Map<ID, T> {
        const key = this.storageKey;
        const currentEpoch = workspaceEpoch();
        if (key !== this.loadedKey || currentEpoch !== this.loadedEpoch) {
            this.records = new Map();
            this.loadedKey = key;
            this.loadedEpoch = currentEpoch;
            this.loadFromStorage();
        }
        return this.records;
    }

    /** Get all items */
    getAll(): T[] {
        return Array.from(this.items.values());
    }

    /** Get item by ID */
    getById(id: ID): T | undefined {
        return this.items.get(id);
    }

    /** Create a new item */
    create(item: T): T {
        this.items.set(item.id, item);
        this.saveToStorage();
        return item;
    }

    /** Update an existing item */
    update(id: ID, updater: (existing: T) => T): T {
        const existing = this.items.get(id);
        if (!existing) {
            throw new Error(`Item with id '${id}' not found in store '${this.storageKey}'`);
        }
        const updated = updater(existing);
        this.items.set(id, updated);
        this.saveToStorage();
        return updated;
    }

    /** Delete an item by ID */
    delete(id: ID): boolean {
        const existed = this.items.delete(id);
        if (existed) {
            this.saveToStorage();
        }
        return existed;
    }

    /** Find items matching a predicate */
    filter(predicate: (item: T) => boolean): T[] {
        return this.getAll().filter(predicate);
    }

    /** Clear all items */
    clear(): void {
        this.items.clear();
        this.saveToStorage();
    }

    private saveToStorage(): void {
        try {
            const data = Array.from(this.items.entries());
            localStorage.setItem(this.storageKey, JSON.stringify(data));
            queueWorkspaceSave(this.storageKey, data);
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : 'Local storage write failed (quota exceeded or restricted).';
            console.warn(`[Nexus Store] Failed to persist "${this.storageKey}":`, message);
            if (typeof window !== 'undefined') {
                window.dispatchEvent(
                    new CustomEvent('nexus:storage-error', {
                        detail: { storageKey: this.storageKey, message },
                    })
                );
            }
        }
    }

    private loadFromStorage(): void {
        try {
            const raw = localStorage.getItem(this.storageKey);
            if (raw) {
                const data: [ID, T][] = JSON.parse(raw);
                this.records = new Map(data);
            }
        } catch {
            // Ignore parse errors; start fresh
        }
    }
}
