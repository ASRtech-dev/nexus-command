// ============================================================
// Module 04 — Architecture Services (API Layer)
// ============================================================

import { Store } from '../shared/store';
import { ID, generateId, createAuditInfo, updateAuditInfo } from '../../domain/shared/types';
import { validateRequired, validateEnum } from '../../domain/shared/validation';
import { NotFoundError, ValidationError } from '../../domain/shared/errors';
import {
    ArchitecturalNode, DependencyEdge, ChangeEvent,
    NODE_TYPES, EDGE_TYPES, NodeType, EdgeType,
} from '../../domain/architecture/entities';

const nodeStore = new Store<ArchitecturalNode>('arch-nodes');
const edgeStore = new Store<DependencyEdge>('arch-edges');
const changeStore = new Store<ChangeEvent>('arch-changes');

export const ArchNodeService = {
    getAll: () => nodeStore.getAll(),
    getByProgram: (pId: ID) => nodeStore.filter(n => n.program_id === pId),
    getById(id: ID) { const n = nodeStore.getById(id); if (!n) throw new NotFoundError('Node', id); return n; },

    create(data: { name: string; type: string; description: string; owner_team_id: ID | null; program_id: ID; tags: string[]; critical?: boolean }, actor: string) {
        validateRequired(data.name, 'name');
        validateRequired(data.program_id, 'program_id');
        validateEnum(data.type, NODE_TYPES, 'type');
        const node = nodeStore.create({
            id: generateId(), name: data.name.trim(), type: data.type as NodeType,
            description: data.description?.trim() || '', owner_team_id: data.owner_team_id,
            program_id: data.program_id, tags: data.tags || [],
            critical: data.critical || false,
            audit: createAuditInfo(actor),
        });
        changeStore.create({ id: generateId(), node_id: node.id, program_id: node.program_id, change_type: 'added', description: `Node "${node.name}" created`, timestamp: new Date().toISOString(), actor });
        return node;
    },

    update(
        id: ID,
        data: Partial<{
            name: string;
            type: string;
            description: string;
            tags: string[];
            owner_team_id: ID | null;
            critical: boolean;
        }>,
        actor: string
    ) {
        this.getById(id);
        if (data.type) validateEnum(data.type, NODE_TYPES, 'type');
        const updated = nodeStore.update(id, prev => ({
            ...prev,
            name: data.name?.trim() || prev.name,
            type: (data.type as NodeType) || prev.type,
            description: data.description?.trim() ?? prev.description,
            tags: data.tags || prev.tags,
            owner_team_id: data.owner_team_id !== undefined ? data.owner_team_id : prev.owner_team_id,
            critical: data.critical !== undefined ? data.critical : prev.critical,
            audit: updateAuditInfo(prev.audit, actor),
        }));
        changeStore.create({ id: generateId(), node_id: id, program_id: updated.program_id, change_type: 'modified', description: `Node "${updated.name}" updated`, timestamp: new Date().toISOString(), actor });
        return updated;
    },

    delete(id: ID, actor: string) {
        const node = this.getById(id);
        // Cascade-delete attached edges so deleted nodes never leave dangling links
        const attachedEdges = edgeStore.filter(
            e => e.source_node_id === id || e.target_node_id === id
        );
        for (const edge of attachedEdges) {
            edgeStore.delete(edge.id);
        }
        changeStore.create({ id: generateId(), node_id: id, program_id: node.program_id, change_type: 'removed', description: `Node "${node.name}" removed`, timestamp: new Date().toISOString(), actor });
        return nodeStore.delete(id);
    },
};

export const ArchEdgeService = {
    getAll: () => edgeStore.getAll(),
    getByProgram: (pId: ID) => edgeStore.filter(e => e.program_id === pId),
    getTechnicalByProgram(pId: ID) {
        const edges = this.getByProgram(pId);
        const technical = edges.filter(edge => !edge.handoff);
        const key = (edge: DependencyEdge) => `${edge.source_node_id}:${edge.target_node_id}:${edge.edge_type}`;
        const knownConnections = new Set(technical.map(key));
        for (const edge of edges) {
            if (!edge.handoff?.confirmed || knownConnections.has(key(edge))) continue;
            technical.push(edge);
            knownConnections.add(key(edge));
        }
        return technical;
    },

    create(data: { source_node_id: ID; target_node_id: ID; edge_type: string; description: string; program_id: ID; handoff?: DependencyEdge['handoff'] }, actor: string) {
        validateRequired(data.source_node_id, 'source_node_id');
        validateRequired(data.target_node_id, 'target_node_id');
        validateEnum(data.edge_type, EDGE_TYPES, 'edge_type');
        if (data.source_node_id === data.target_node_id) {
            throw new ValidationError('Architecture edge cannot connect a node to itself (self-loop).');
        }
        const sourceNode = nodeStore.getById(data.source_node_id);
        const targetNode = nodeStore.getById(data.target_node_id);
        if (!sourceNode || !targetNode) {
            throw new ValidationError('Both source and target architecture nodes must exist.');
        }
        return edgeStore.create({
            id: generateId(), source_node_id: data.source_node_id, target_node_id: data.target_node_id,
            edge_type: data.edge_type as EdgeType, description: data.description?.trim() || '',
            program_id: data.program_id, handoff: data.handoff, audit: createAuditInfo(actor),
        });
    },

    confirmHandoff: (id: ID, actor: string) => edgeStore.update(id, edge =>
        edge.handoff && !edge.handoff.viaManual && !edge.handoff.confirmed
            ? { ...edge, handoff: { ...edge.handoff, confirmed: createAuditInfo(actor) }, audit: updateAuditInfo(edge.audit, actor) }
            : edge),
    delete: (id: ID) => edgeStore.delete(id),
};

export const ArchChangeService = {
    getAll: () => changeStore.getAll(),
    getByProgram: (pId: ID) => changeStore.filter(c => c.program_id === pId),
    getByNode: (nodeId: ID) => changeStore.filter(c => c.node_id === nodeId),
};
