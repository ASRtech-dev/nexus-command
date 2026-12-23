// ============================================================
// Module 01 — API: Initiative Service
// Ref: module-01, sections 4.1 and 7
// "Users must be able to create, edit, and delete initiatives"
// "Initiatives must be assignable to exactly one team"
// "Date ranges must be validated (start < end)"
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateDateRange, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import { Initiative, INITIATIVE_STATUSES, CRITICALITY_LEVELS, InitiativeStatus, Criticality } from '../../domain/roadmap/entities';
import {
    mapToSopState,
    isValidTransition,
    enforceDeliveryValidation,
    checkSequentialBlocking,
} from '../../domain/execution/execution-rules';
import { DependencyService } from './dependency-service';

const initiativeStore = new Store<Initiative>('initiatives');

export const InitiativeService = {
    getAll(): Initiative[] {
        return initiativeStore.getAll();
    },

    getByProgram(programId: ID): Initiative[] {
        return initiativeStore.filter(i => i.program_id === programId);
    },

    getByTeam(teamId: ID): Initiative[] {
        return initiativeStore.filter(i => i.team_id === teamId);
    },

    getById(id: ID): Initiative {
        const initiative = initiativeStore.getById(id);
        if (!initiative) throw new NotFoundError('Initiative', id);
        return initiative;
    },

    create(
        data: {
            title: string;
            description: string;
            team_id: ID;
            program_id: ID;
            start_date: string;
            end_date: string;
            status: string;
            criticality: string;
            validation_url?: string;
            source_mitigation_id?: ID;
        },
        actor: string
    ): Initiative {
        validateRequired(data.title, 'title');
        validateRequired(data.team_id, 'team_id');
        validateRequired(data.program_id, 'program_id');
        validateDateRange(data.start_date, data.end_date, 'Initiative');
        validateEnum(data.status, INITIATIVE_STATUSES, 'status');
        validateEnum(data.criticality, CRITICALITY_LEVELS, 'criticality');

        if (data.source_mitigation_id && this.getByProgram(data.program_id)
            .some(initiative => initiative.source_mitigation_id === data.source_mitigation_id)) {
            throw new ValidationError('This mitigation already has an initiative.');
        }

        const initiative: Initiative = {
            id: generateId(),
            title: data.title.trim(),
            description: data.description?.trim() || '',
            team_id: data.team_id,
            program_id: data.program_id,
            start_date: data.start_date,
            end_date: data.end_date,
            status: data.status as InitiativeStatus,
            criticality: data.criticality as Criticality,
            validation_url: data.validation_url?.trim() || undefined,
            source_mitigation_id: data.source_mitigation_id,
            audit: createAuditInfo(actor),
        };
        return initiativeStore.create(initiative);
    },

    update(
        id: ID,
        data: Partial<{
            title: string;
            description: string;
            team_id: ID;
            start_date: string;
            end_date: string;
            status: string;
            criticality: string;
            validation_url?: string;
        }>,
        actor: string
    ): Initiative {
        const existing = this.getById(id);

        const startDate = data.start_date || existing.start_date;
        const endDate = data.end_date || existing.end_date;
        validateDateRange(startDate, endDate, 'Initiative');

        if (data.status) validateEnum(data.status, INITIATIVE_STATUSES, 'status');
        if (data.criticality) validateEnum(data.criticality, CRITICALITY_LEVELS, 'criticality');

        const nextStatus = (data.status as InitiativeStatus) || existing.status;
        const nextValidationUrl =
            data.validation_url !== undefined
                ? data.validation_url.trim() || undefined
                : existing.validation_url;

        // Enforce SOP 02 state machine, sequential predecessor blocking & delivery validation URL
        if (nextStatus !== existing.status) {
            const fromSop = mapToSopState(existing.status);
            const toSop = mapToSopState(nextStatus);
            if (!isValidTransition(fromSop, toSop)) {
                throw new ValidationError(
                    `[SOP 02 VIOLATION] Invalid state transition: "${existing.status}" → "${nextStatus}". ` +
                    `Valid flow: planned → in_progress ↔ blocked, in_progress → completed (terminal).`
                );
            }

            if (nextStatus === 'in_progress' || nextStatus === 'completed') {
                const blocking = checkSequentialBlocking(
                    existing,
                    initiativeStore.getAll(),
                    DependencyService.getAll()
                );
                if (blocking.isBlocked) {
                    throw new ValidationError(
                        `[SOP 02 VIOLATION] "${existing.title}" is sequentially blocked until predecessor(s) reach Delivered: ${blocking.blockingPredecessors.join(', ')}.`
                    );
                }
            }

            if (nextStatus === 'completed') {
                enforceDeliveryValidation({ ...existing, status: nextStatus }, nextValidationUrl);
                if (!nextValidationUrl || !/^https?:\/\/\S+/i.test(nextValidationUrl)) {
                    throw new ValidationError(
                        `[SOP 02 VIOLATION] Delivery validation URL must be a valid http(s):// link.`
                    );
                }
            }
        }

        return initiativeStore.update(id, (prev) => ({
            ...prev,
            title: data.title?.trim() || prev.title,
            description: data.description?.trim() ?? prev.description,
            team_id: data.team_id || prev.team_id,
            start_date: startDate,
            end_date: endDate,
            status: nextStatus,
            criticality: (data.criticality as Criticality) || prev.criticality,
            validation_url: nextValidationUrl,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete(id: ID): boolean {
        return initiativeStore.delete(id);
    },
};
