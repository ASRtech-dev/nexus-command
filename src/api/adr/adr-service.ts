// ============================================================
// Module 05 — ADR Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError } from '../../domain/shared/errors';
import { ADR, ADRComment, ADR_STATUSES, ADRStatus } from '../../domain/adr/entities';

const adrStore = new Store<ADR>('adrs');
const commentStore = new Store<ADRComment>('adr-comments');

export const ADRService = {
    getAll: () => adrStore.getAll(),
    getByProgram: (pId: ID) => adrStore.filter(a => a.program_id === pId),
    getById(id: ID) { const a = adrStore.getById(id); if (!a) throw new NotFoundError('ADR', id); return a; },

    create(data: { title: string; context: string; decision: string; consequences: string; program_id: ID; tags: string[]; review?: ADR['review'] }, actor: string) {
        validateRequired(data.title, 'title');
        if (data.review?.replaces && this.getById(data.review.replaces).program_id !== data.program_id) {
            throw new Error('The previous decision must belong to this program.');
        }
        return adrStore.create({
            id: generateId(), title: data.title.trim(), status: 'draft' as ADRStatus,
            context: data.context?.trim() || '', decision: data.decision?.trim() || '',
            consequences: data.consequences?.trim() || '', program_id: data.program_id,
            tags: data.tags || [], review: data.review, version: 1, audit: createAuditInfo(actor),
        });
    },

    update(id: ID, data: Partial<{ title: string; context: string; decision: string; consequences: string; status: string; tags: string[] }>, actor: string) {
        this.getById(id);
        if (data.status) validateEnum(data.status, ADR_STATUSES, 'status');
        return adrStore.update(id, prev => ({
            ...prev, title: data.title?.trim() || prev.title,
            context: data.context?.trim() ?? prev.context, decision: data.decision?.trim() ?? prev.decision,
            consequences: data.consequences?.trim() ?? prev.consequences,
            status: (data.status as ADRStatus) || prev.status, tags: data.tags || prev.tags,
            version: prev.version + 1, audit: updateAuditInfo(prev.audit, actor),
        }));
    },

    delete: (id: ID) => adrStore.delete(id),
};


export const ADRCommentService = {
    getByADR: (adrId: ID) => commentStore.filter(c => c.adr_id === adrId),

    create(data: { adr_id: ID; content: string }, actor: string) {
        validateRequired(data.content, 'content');
        return commentStore.create({
            id: generateId(), adr_id: data.adr_id, author: actor,
            content: data.content.trim(), timestamp: new Date().toISOString(),
        });
    },
};
