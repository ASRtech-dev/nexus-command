// ============================================================
// NEX-08: Append-Only Store for Executive Reports
// NEX-09: Compensation Record System
// NEX-13: Privilege Separation (application-level enforcement)
//
// SOP Ref: 04_Database_Immutability_Executive_Reports.md, §1, §4
// "Tables storing Executive Reports and OPI-T history operate
//  under a strict 'Append-Only' model."
// "UPDATE and DELETE operations are disabled at the database
//  level for these tables, regardless of user or admin privileges."
// ============================================================

import { ID, generateId } from '../../domain/shared/types';
import { companyStorageKey } from './company-storage';

/**
 * Append-Only Store: A strict immutable store that:
 * - ALLOWS: create (insert)
 * - REJECTS: update, delete
 * - SUPPORTS: compensation records (ledger-style corrections)
 *
 * Ref: SOP 04, §1
 */
export class AppendOnlyStore<T extends { id: ID }> {
    private records: Map<ID, T> = new Map();
    private readonly baseKey: string;
    private loadedKey = '';

    constructor(storageKey: string) {
        this.baseKey = `nexus-cmd:immutable:${storageKey}`;
    }

    private get storageKey(): string {
        return companyStorageKey(this.baseKey);
    }

    private get items(): Map<ID, T> {
        const key = this.storageKey;
        if (key !== this.loadedKey) {
            this.records = new Map();
            this.loadedKey = key;
            this.loadFromStorage();
        }
        return this.records;
    }

    /** Get all items (read-only) */
    getAll(): T[] {
        return Array.from(this.items.values());
    }

    /** Get item by ID (read-only) */
    getById(id: ID): T | undefined {
        return this.items.get(id);
    }

    /**
     * INSERT ONLY — Append a new record.
     * This is the only write operation allowed.
     * Ref: SOP 04, §1
     */
    create(item: T): T {
        this.items.set(item.id, item);
        this.saveToStorage();
        return item;
    }

    /**
     * UPDATE is PROHIBITED.
     * Ref: SOP 04, §1: "UPDATE operations are disabled at the database
     * level for these tables, regardless of user or administrator privileges."
     *
     * @throws Error — ALWAYS. This method exists to enforce the contract.
     */
    update(_id: ID, _updater: (existing: T) => T): never {
        throw new Error(
            `[IMMUTABILITY VIOLATION] UPDATE operation is prohibited on Append-Only store ` +
            `"${this.storageKey}". Ref: SOP 04, §1. ` +
            `Use compensation records for corrections.`
        );
    }

    /**
     * DELETE is PROHIBITED.
     * Ref: SOP 04, §1: "DELETE operations are disabled at the database
     * level for these tables, regardless of user or administrator privileges."
     *
     * @throws Error — ALWAYS. This method exists to enforce the contract.
     */
    delete(_id: ID): never {
        throw new Error(
            `[IMMUTABILITY VIOLATION] DELETE operation is prohibited on Append-Only store ` +
            `"${this.storageKey}". Ref: SOP 04, §1. ` +
            `Data in immutable tables cannot be removed.`
        );
    }

    /** Find items matching a predicate (read-only) */
    filter(predicate: (item: T) => boolean): T[] {
        return this.getAll().filter(predicate);
    }

    /** Count of all records */
    count(): number {
        return this.items.size;
    }

    // ---- Storage persistence ----

    private saveToStorage(): void {
        try {
            const data = Array.from(this.items.entries());
            localStorage.setItem(this.storageKey, JSON.stringify(data));
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : 'Immutable local storage write failed (quota exceeded or restricted).';
            console.warn(`[Nexus AppendOnlyStore] Failed to persist "${this.storageKey}":`, message);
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
