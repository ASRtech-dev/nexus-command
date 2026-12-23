// ============================================================
// Module 07 — Communication Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError } from '../../domain/shared/errors';
import {
    StakeholderGroup, CommunicationTemplate, CommunicationEvent,
    AUDIENCE_TYPES, TEMPLATE_TYPES, AudienceType, TemplateType, DeliveryStatus,
    renderTemplate,
} from '../../domain/communication/entities';

const groupStore = new Store<StakeholderGroup>('stakeholder-groups');
const templateStore = new Store<CommunicationTemplate>('comm-templates');
const eventStore = new Store<CommunicationEvent>('comm-events');

export const StakeholderGroupService = {
    getAll: () => groupStore.getAll(),
    getByProgram: (pId: ID) => groupStore.filter(g => g.program_id === pId),
    getById(id: ID) { const g = groupStore.getById(id); if (!g) throw new NotFoundError('StakeholderGroup', id); return g; },

    create(data: { name: string; audience_type: string; members: string[]; program_id: ID }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.audience_type, AUDIENCE_TYPES, 'audience_type');
        return groupStore.create({
            id: generateId(), name: data.name.trim(), audience_type: data.audience_type as AudienceType,
            members: data.members || [], program_id: data.program_id, audit: createAuditInfo(actor),
        });
    },

    delete: (id: ID) => groupStore.delete(id),
};

export const CommTemplateService = {
    getAll: () => templateStore.getAll(),
    getByProgram: (pId: ID) => templateStore.filter(t => t.program_id === pId),
    getById(id: ID) { const t = templateStore.getById(id); if (!t) throw new NotFoundError('Template', id); return t; },

    create(data: { name: string; type: string; audience_type: string; subject_template: string; body_template: string; program_id: ID }, actor: string) {
        validateRequired(data.name, 'name');
        validateEnum(data.type, TEMPLATE_TYPES, 'type');
        validateEnum(data.audience_type, AUDIENCE_TYPES, 'audience_type');
        return templateStore.create({
            id: generateId(), name: data.name.trim(), type: data.type as TemplateType,
            audience_type: data.audience_type as AudienceType,
            subject_template: data.subject_template?.trim() || '', body_template: data.body_template?.trim() || '',
            program_id: data.program_id, audit: createAuditInfo(actor),
        });
    },

    delete: (id: ID) => templateStore.delete(id),
};

export const CommEventService = {
    getAll: () => eventStore.getAll(),
    getByProgram: (pId: ID) => eventStore.filter(e => e.program_id === pId),

    createMilestoneDraft(data: Pick<CommunicationEvent, 'subject' | 'body' | 'program_id' | 'stakeholder_group_id'>, actor: string) {
        validateRequired(data.subject, 'subject');
        validateRequired(data.body, 'body');
        if (StakeholderGroupService.getById(data.stakeholder_group_id).program_id !== data.program_id) {
            throw new Error('The audience must belong to this program.');
        }
        return eventStore.create({ ...data, id: generateId(), template_id: null, status: 'draft',
            sent_at: null, sent_by: actor, audit: createAuditInfo(actor) });
    },

    /** Generate communication from template + variables */
    generate(data: { template_id: ID; stakeholder_group_id: ID; variables: Record<string, string>; program_id: ID }, actor: string) {
        const template = CommTemplateService.getById(data.template_id);
        const subject = renderTemplate(template.subject_template, data.variables);
        const body = renderTemplate(template.body_template, data.variables);

        return eventStore.create({
            id: generateId(), template_id: data.template_id,
            stakeholder_group_id: data.stakeholder_group_id,
            subject, body, status: 'draft' as DeliveryStatus,
            sent_at: null, sent_by: actor, program_id: data.program_id,
            audit: createAuditInfo(actor),
        });
    },

    /** Record a send the user has confirmed occurred outside Nexus Command. */
    markSent(id: ID, actor: string) {
        return eventStore.update(id, prev => ({
            ...prev, status: 'sent' as DeliveryStatus, sent_at: new Date().toISOString(), sent_by: actor,
            audit: updateAuditInfo(prev.audit, actor),
        }));
    },
};
