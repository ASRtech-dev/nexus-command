// ============================================================
// Domain — Initiative Comment Entity
// ============================================================

export interface InitiativeComment {
    id: string;
    initiative_id: string;
    content: string;
    author: string;
    timestamp: string; // ISO string
}
