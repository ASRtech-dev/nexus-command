// ============================================================
// Nexus Command — Shared Types
// Ref: README.md — Core Architectural Principles
// ============================================================

/** Branded UUID type for type safety across modules */
export type ID = string & { readonly __brand: unique symbol };

/** Generate a new unique ID */
export function generateId(): ID {
    return crypto.randomUUID() as ID;
}

/** Audit trail fields attached to every domain entity */
export interface AuditInfo {
    created_at: string;   // ISO 8601
    created_by: string;   // user identifier
    updated_at: string;   // ISO 8601
    updated_by: string;   // user identifier
}

/** Create a fresh AuditInfo for new entities */
export function createAuditInfo(actor: string): AuditInfo {
    const now = new Date().toISOString();
    return {
        created_at: now,
        created_by: actor,
        updated_at: now,
        updated_by: actor,
    };
}

/** Update an existing AuditInfo on modification */
export function updateAuditInfo(existing: AuditInfo, actor: string): AuditInfo {
    return {
        ...existing,
        updated_at: new Date().toISOString(),
        updated_by: actor,
    };
}

// ============================================================
// Base Program & Team Entities
// Ref: module-01, section 3.1 and 3.2
// ============================================================

export interface Program {
    id: ID;
    client_id?: string;
    name: string;
    description: string;
    department?: string;
    owner_name?: string;
    process_ids?: string[];
    start_date: string;  // ISO date
    end_date: string;    // ISO date
    audit: AuditInfo;
}

/**
 * Location-agnostic YYYY-MM-DD calendar date formatter (prevents UTC-midnight -1 day drift).
 * Uses native Temporal.PlainDate where supported with a zero-dependency calendar fallback.
 */
export function formatPlainDate(isoDate: string | undefined | null, locale?: string): string {
    if (!isoDate) return '—';
    const datePart = String(isoDate).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) {
        const parsed = new Date(isoDate);
        return Number.isNaN(parsed.getTime()) ? String(isoDate) : parsed.toLocaleDateString(locale);
    }
    const temporal = (globalThis as { Temporal?: { PlainDate?: { from: (s: string) => { toLocaleString: (loc?: string) => string } } } }).Temporal;
    if (temporal?.PlainDate) {
        try {
            return temporal.PlainDate.from(datePart).toLocaleString(locale);
        } catch {
            // Fall through to deterministic calendar formatter
        }
    }
    const [year, month, day] = datePart.split('-').map(Number);
    const utcNoon = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    return new Intl.DateTimeFormat(locale, { timeZone: 'UTC' }).format(utcNoon);
}

/** Return YYYY-MM-DD offset by N calendar days from today (using Temporal when available). */
export function offsetIsoDate(daysOffset = 0): string {
    const g = globalThis as unknown as {
        Temporal?: {
            Now: { plainDateISO: () => { add: (d: { days: number }) => { toString: () => string } } };
        };
    };
    if (g.Temporal?.Now?.plainDateISO) {
        try {
            return g.Temporal.Now.plainDateISO().add({ days: daysOffset }).toString();
        } catch {
            // fall through
        }
    }
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + daysOffset);
    return d.toISOString().slice(0, 10);
}

/** Format financial KPIs with currency symbol based on SME country code. */
export function formatCurrency(
    amount: number | undefined | null,
    country = 'ES',
    maximumFractionDigits = 0
): string {
    const safe = Number.isFinite(Number(amount)) ? Number(amount) : 0;
    const upper = (country || 'ES').toUpperCase();
    // Same rule as the backend SOW/PDF (automation.py): USD for US/MX, EUR otherwise (incl. GB).
    const currency = upper === 'US' || upper === 'MX' ? 'USD' : 'EUR';
    const locale = upper === 'US' ? 'en-US' : upper === 'DE' ? 'de-DE' : 'es-ES';
    return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        maximumFractionDigits,
    }).format(safe);
}

export interface Team {
    id: ID;
    name: string;
    program_id: ID;
    technical_area: string;
    capacity_notes: string;
    audit: AuditInfo;
}

export interface TeamMember {
    id: ID;
    team_id: ID;
    name: string;
    role: string;
    audit: AuditInfo;
}
