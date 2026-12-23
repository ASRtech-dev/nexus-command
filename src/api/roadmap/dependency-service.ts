// ============================================================
// Module 01 — API: Dependency Service
// Ref: module-01, sections 4.2 and 7
// "Dependencies must form a directed graph"
// "Circular dependencies must be detected and rejected"
// "Dependency creation must trigger validation logic"
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import { Dependency, DEPENDENCY_TYPES, DependencyType } from '../../domain/roadmap/entities';
import { validateNoCycle } from '../../domain/roadmap/dependency-graph';

const dependencyStore = new Store<Dependency>('dependencies');

export const DependencyService = {
    getAll(): Dependency[] {
        return dependencyStore.getAll();
    },

    getByProgram(programId: ID, initiatives: { id: ID; program_id: ID }[]): Dependency[] {
        const programInitiativeIds = new Set(
            initiatives.filter(i => i.program_id === programId).map(i => i.id)
        );
        return dependencyStore.filter(
            d => programInitiativeIds.has(d.source_initiative_id) || programInitiativeIds.has(d.target_initiative_id)
        );
    },

    getById(id: ID): Dependency {
        const dep = dependencyStore.getById(id);
        if (!dep) throw new NotFoundError('Dependency', id);
        return dep;
    },

    getByInitiative(initiativeId: ID): Dependency[] {
        return dependencyStore.filter(
            d => d.source_initiative_id === initiativeId || d.target_initiative_id === initiativeId
        );
    },

    create(
        data: {
            source_initiative_id: ID;
            target_initiative_id: ID;
            dependency_type: string;
            notes: string;
        },
        actor: string
    ): Dependency {
        validateRequired(data.source_initiative_id, 'source_initiative_id');
        validateRequired(data.target_initiative_id, 'target_initiative_id');
        validateEnum(data.dependency_type, DEPENDENCY_TYPES, 'dependency_type');

        if (data.source_initiative_id === data.target_initiative_id) {
            throw new ValidationError('An initiative cannot depend on itself', 'target_initiative_id');
        }

        // Check for duplicate dependency
        const existing = dependencyStore.filter(
            d => d.source_initiative_id === data.source_initiative_id &&
                d.target_initiative_id === data.target_initiative_id
        );
        if (existing.length > 0) {
            throw new ValidationError(
                'This dependency already exists',
                'source_initiative_id'
            );
        }

        // Circular dependency detection — Ref: module-01, section 4.2
        validateNoCycle(
            dependencyStore.getAll(),
            data.source_initiative_id,
            data.target_initiative_id
        );

        const dependency: Dependency = {
            id: generateId(),
            source_initiative_id: data.source_initiative_id,
            target_initiative_id: data.target_initiative_id,
            dependency_type: data.dependency_type as DependencyType,
            notes: data.notes?.trim() || '',
            audit: createAuditInfo(actor),
        };
        return dependencyStore.create(dependency);
    },

    update(
        id: ID,
        data: Partial<{ dependency_type: string; notes: string }>,
        actor: string
    ): Dependency {
        this.getById(id);
        if (data.dependency_type) {
            validateEnum(data.dependency_type, DEPENDENCY_TYPES, 'dependency_type');
        }

        return dependencyStore.update(id, (prev) => ({
            ...prev,
            dependency_type: (data.dependency_type as DependencyType) || prev.dependency_type,
            notes: data.notes?.trim() ?? prev.notes,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete(id: ID): boolean {
        return dependencyStore.delete(id);
    },

    /** Delete all dependencies referencing a specific initiative */
    deleteByInitiative(initiativeId: ID): void {
        const deps = this.getByInitiative(initiativeId);
        for (const dep of deps) {
            dependencyStore.delete(dep.id);
        }
    },
};
