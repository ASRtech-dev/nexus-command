// ============================================================
// API — Initiative Comment Service (localStorage-backed)
// Mirrors ADRCommentService pattern
// ============================================================

import { InitiativeComment } from '../../domain/roadmap/initiative-comment';
import { companyStorageKey } from '../shared/company-storage';

const KEY = 'nexus_initiative_comments';

function load(): InitiativeComment[] {
    try { return JSON.parse(localStorage.getItem(companyStorageKey(KEY)) || '[]'); }
    catch { return []; }
}

function save(items: InitiativeComment[]) {
    localStorage.setItem(companyStorageKey(KEY), JSON.stringify(items));
}

export const InitiativeCommentService = {
    getByInitiative(initiative_id: string): InitiativeComment[] {
        return load()
            .filter(c => c.initiative_id === initiative_id)
            .sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    },

    create(data: { initiative_id: string; content: string }, author: string): InitiativeComment {
        const comment: InitiativeComment = {
            id: crypto.randomUUID(),
            initiative_id: data.initiative_id,
            content: data.content.trim(),
            author,
            timestamp: new Date().toISOString(),
        };
        const all = load();
        all.push(comment);
        save(all);
        return comment;
    },
};
