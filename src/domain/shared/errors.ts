// ============================================================
// Nexus Command — Error Handling Conventions
// Ref: README.md — Core Architectural Principles
// ============================================================

export class DomainError extends Error {
    public readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = 'DomainError';
        this.code = code;
    }
}

export class ValidationError extends DomainError {
    public readonly field?: string;

    constructor(message: string, field?: string) {
        super('VALIDATION_ERROR', message);
        this.name = 'ValidationError';
        this.field = field;
    }
}

export class NotFoundError extends DomainError {
    public readonly entityType: string;
    public readonly entityId: string;

    constructor(entityType: string, entityId: string) {
        super('NOT_FOUND', `${entityType} with id '${entityId}' not found`);
        this.name = 'NotFoundError';
        this.entityType = entityType;
        this.entityId = entityId;
    }
}

export class ConflictError extends DomainError {
    constructor(message: string) {
        super('CONFLICT', message);
        this.name = 'ConflictError';
    }
}

export class CircularDependencyError extends DomainError {
    public readonly cycle: string[];

    constructor(cycle: string[]) {
        super('CIRCULAR_DEPENDENCY', `Circular dependency detected: ${cycle.join(' → ')}`);
        this.name = 'CircularDependencyError';
        this.cycle = cycle;
    }
}
