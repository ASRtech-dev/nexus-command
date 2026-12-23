// ============================================================
// Nexus Command — Shared Validation Rules
// Ref: module-01, section 4.1 — Date ranges must be validated
// ============================================================

import { ValidationError } from './errors';

/** Validate that start_date is before end_date */
export function validateDateRange(startDate: string, endDate: string, context = 'Entity'): void {
    const start = new Date(startDate);
    const end = new Date(endDate);

    if (isNaN(start.getTime())) {
        throw new ValidationError(`${context}: start_date is not a valid date`, 'start_date');
    }
    if (isNaN(end.getTime())) {
        throw new ValidationError(`${context}: end_date is not a valid date`, 'end_date');
    }
    if (start >= end) {
        throw new ValidationError(`${context}: start_date must be before end_date`, 'start_date');
    }
}

/** Validate that a required string field is non-empty */
export function validateRequired(value: string | undefined | null, fieldName: string): void {
    if (!value || value.trim().length === 0) {
        throw new ValidationError(`${fieldName} is required`, fieldName);
    }
}

/** Validate enum membership */
export function validateEnum<T extends string>(value: string, allowed: readonly T[], fieldName: string): asserts value is T {
    if (!allowed.includes(value as T)) {
        throw new ValidationError(
            `${fieldName} must be one of: ${allowed.join(', ')}. Got: '${value}'`,
            fieldName
        );
    }
}
