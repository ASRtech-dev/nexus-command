// ============================================================
// Nexus Command — HITL To-Be editor
// Edits a draft of the proposed To-Be (never the As-Is). Saving creates a server revision
// (PUT /processes/{id}/graph: optimistic lock + change note + audit event). All figures are
// recomputed deterministically by the backend; nothing here calls an LLM.
// ============================================================

import React, { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import {
    crmApi,
    GraphSaveError,
    intelligenceApi,
    type BaselineComparison,
    type GraphRevisionItem,
} from '../../api/http-client';
import {
    LEAN_ACTIONS,
    applyLeanAction,
    graphWarnings,
    insertStepAfter,
    isLeanAction,
    moveStep,
    nextStepId,
    normalizeGraph,
    removeStepWithSplice,
    validateGraph,
    type GraphIssue,
    type ToBeGraph,
    type ToBeNode,
} from '../../domain/process/to-be-graph';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { useTranslation } from '../../i18n/I18nContext';
import { describeGraphChanges, reconstructVersions, summarizeGraphChanges } from '../../domain/process/graph-change-log';
import { systemNames } from '../../domain/process/process-architecture';
import { ToBeCanvasEditor } from './ToBeCanvasEditor';
import { canvasSupported } from './canvas-support';
import { toPayload } from '../../domain/process/graph-payload';

export interface EditableToBeProcess {
    id: string;
    name: string;
    status: string;
    graph_revision?: number;
    graph_nodes?: unknown[];
    graph_edges?: unknown[];
}

interface DraftState {
    base: ToBeGraph;
    draft: ToBeGraph;
    revision: number;
    past: ToBeGraph[];
    future: ToBeGraph[];
}

type DraftAction =
    | { type: 'reset'; graph: ToBeGraph; revision: number }
    | { type: 'replace'; graph: ToBeGraph }
    | { type: 'patchNode'; id: string; patch: Partial<ToBeNode> }
    | { type: 'leanAction'; id: string; action: ToBeNode['lean_action'] }
    | { type: 'remove'; id: string }
    | { type: 'insertAfter'; afterId: string | null }
    | { type: 'move'; id: string; direction: -1 | 1 }
    | { type: 'addEdge'; source: string; target: string }
    | { type: 'removeEdge'; index: number }
    | { type: 'undo' }
    | { type: 'redo' };

const HISTORY_LIMIT = 100;

/** Undo/redo wrapper: every edit that changes the draft is recorded (session only). */
function draftReducer(state: DraftState, action: DraftAction): DraftState {
    if (action.type === 'undo') {
        const prev = state.past[state.past.length - 1];
        if (!prev) return state;
        return { ...state, draft: prev, past: state.past.slice(0, -1), future: [state.draft, ...state.future] };
    }
    if (action.type === 'redo') {
        const [next, ...rest] = state.future;
        if (!next) return state;
        return { ...state, draft: next, past: [...state.past, state.draft], future: rest };
    }
    if (action.type === 'reset') return editReducer(state, action);
    const after = editReducer(state, action);
    if (after.draft === state.draft) return after;
    return { ...after, past: [...state.past, state.draft].slice(-HISTORY_LIMIT), future: [] };
}

function editReducer(state: DraftState, action: DraftAction): DraftState {
    const g = state.draft;
    switch (action.type) {
        case 'reset':
            return { base: action.graph, draft: action.graph, revision: action.revision, past: [], future: [] };
        case 'replace':
            return { ...state, draft: action.graph };
        case 'patchNode':
            return { ...state, draft: { ...g, nodes: g.nodes.map(n => (n.id === action.id ? { ...n, ...action.patch } : n)) } };
        case 'leanAction':
            return {
                ...state,
                draft: { ...g, nodes: g.nodes.map(n => (n.id === action.id ? applyLeanAction(n, action.action) : n)) },
            };
        case 'remove':
            return { ...state, draft: removeStepWithSplice(g, action.id) };
        case 'insertAfter': {
            const anchor = g.nodes.find(n => n.id === action.afterId) ?? g.nodes[g.nodes.length - 1];
            const node: ToBeNode = {
                id: nextStepId(g),
                name: 'New step',
                type: 'service',
                role_lane: anchor?.role_lane ?? 'Operations',
                duration_min: 1,
                wait_min: 0,
                automated: false,
            };
            return { ...state, draft: insertStepAfter(g, action.afterId, node) };
        }
        case 'move':
            return { ...state, draft: moveStep(g, action.id, action.direction) };
        case 'addEdge':
            return { ...state, draft: { ...g, edges: [...g.edges, { source: action.source, target: action.target, edge_type: 'async_event' }] } };
        case 'removeEdge':
            return { ...state, draft: { ...g, edges: g.edges.filter((_, i) => i !== action.index) } };
        default:
            return state;
    }
}

const ISSUE_TEXT: Record<GraphIssue['code'], string> = {
    too_few_steps: 'A To-Be needs at least 2 steps.',
    too_many_steps: 'A To-Be can have at most 150 steps.',
    missing_node_id: 'A step has no id.',
    duplicate_node_id: 'Duplicate step id.',
    empty_name: 'Step name is required.',
    empty_lane: 'Lane is required.',
    negative_time: 'Times must be zero or positive.',
    dangling_edge: 'Connection points to a missing step.',
    self_loop: 'A step cannot connect to itself.',
    duplicate_edge: 'Duplicate connection.',
    cycle: 'The flow contains a loop (cycle).',
};

const DRAFT_KEY = (processId: string) => `nexus-cmd:tobe-draft:${processId}`;
const STORED_HISTORY = 30;

interface StoredDraft {
    revision: number;
    base: ToBeGraph;
    draft: ToBeGraph;
    past: ToBeGraph[];
    future: ToBeGraph[];
}

function readStoredDraft(processId: string): StoredDraft | null {
    try {
        const raw = sessionStorage.getItem(DRAFT_KEY(processId));
        return raw ? (JSON.parse(raw) as StoredDraft) : null;
    } catch {
        return null;
    }
}

function writeStoredDraft(processId: string, state: DraftState | null) {
    try {
        if (!state) sessionStorage.removeItem(DRAFT_KEY(processId));
        else {
            const stored: StoredDraft = {
                revision: state.revision,
                base: state.base,
                draft: state.draft,
                past: state.past.slice(-STORED_HISTORY),
                future: state.future.slice(0, STORED_HISTORY),
            };
            sessionStorage.setItem(DRAFT_KEY(processId), JSON.stringify(stored));
        }
    } catch {
        /* storage full or unavailable: the draft simply is not kept */
    }
}

function money(v: number | null | undefined): string {
    return typeof v === 'number' ? v.toLocaleString(undefined, { maximumFractionDigits: 0 }) : '—';
}

export function ToBeEditor({
    process,
    laneSuggestions = [],
    onSaved,
    onReload,
    onDraftChange,
    canvasHeight = 460,
}: {
    canvasHeight?: number;
    process: EditableToBeProcess;
    laneSuggestions?: string[];
    onSaved?: (updated: unknown) => void;
    onReload?: () => void;
    onDraftChange?: (draft: ToBeGraph | null) => void;
}) {
    const confirmAction = useConfirm();
    const revision = process.graph_revision ?? 1;
    // Content key: refetches that return an identical graph must not wipe the user's draft.
    const graphKey = useMemo(
        () => JSON.stringify([process.graph_nodes ?? [], process.graph_edges ?? []]),
        [process.graph_nodes, process.graph_edges]
    );
    const [state, dispatch] = useReducer(draftReducer, undefined, () => {
        const g = normalizeGraph(process.graph_nodes, process.graph_edges);
        // An unsaved draft (with its undo history) survives tab switches and reloads in this
        // browser tab, but only on top of the exact revision it was started from.
        const stored = readStoredDraft(process.id);
        if (stored && stored.revision === revision && JSON.stringify(stored.base) === JSON.stringify(g)) {
            return { base: g, draft: stored.draft, revision, past: stored.past, future: stored.future };
        }
        return { base: g, draft: g, revision, past: [], future: [] };
    });
    const { language } = useTranslation();
    const es = language === 'es';
    const L = (esText: string, enText: string) => (es ? esText : enText);
    const [view, setView] = useState<'canvas' | 'table'>(canvasSupported ? 'canvas' : 'table');
    const [openVersion, setOpenVersion] = useState<number | null>(null);
    const [changeNote, setChangeNote] = useState('');
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<{ message: string; stale: boolean } | null>(null);
    const [serverIssues, setServerIssues] = useState<GraphIssue[]>([]);
    const [revisions, setRevisions] = useState<GraphRevisionItem[]>([]);
    const [analysis, setAnalysis] = useState<{ opi: number | null; comparison: BaselineComparison | null } | null>(null);
    const [analysisError, setAnalysisError] = useState<string | null>(null);
    const [analyzing, setAnalyzing] = useState(false);
    const [edgeSource, setEdgeSource] = useState('');
    const [edgeTarget, setEdgeTarget] = useState('');

    const dirty = useMemo(() => JSON.stringify(state.draft) !== JSON.stringify(state.base), [state.draft, state.base]);
    const dirtyRef = useRef(dirty);
    useEffect(() => {
        dirtyRef.current = dirty;
    }, [dirty]);
    const reloadRequestedRef = useRef(false);
    const lastProcessIdRef = useRef(process.id);

    // Adopt the server graph as the new base when the process/revision/content changes, unless
    // the user has unsaved edits (they get a 409 + "Reload latest" instead of silent data loss).
    useEffect(() => {
        const switched = lastProcessIdRef.current !== process.id;
        lastProcessIdRef.current = process.id;
        if (dirtyRef.current && !switched && !reloadRequestedRef.current) return;
        reloadRequestedRef.current = false;
        const [nodes, edges] = JSON.parse(graphKey) as [unknown[], unknown[]];
        dispatch({ type: 'reset', graph: normalizeGraph(nodes, edges), revision });
        setSaveError(null);
        setServerIssues([]);
    }, [process.id, revision, graphKey]);

    const handleReload = () => {
        reloadRequestedRef.current = true;
        onReload?.();
    };

    useEffect(() => {
        onDraftChange?.(dirty ? state.draft : null);
    }, [dirty, state.draft, onDraftChange]);

    useEffect(() => {
        writeStoredDraft(process.id, dirty || state.past.length ? state : null);
    }, [process.id, dirty, state]);

    const loadRevisions = useCallback(() => {
        crmApi
            .listGraphRevisions(process.id)
            .then(setRevisions)
            .catch(() => setRevisions([]));
    }, [process.id]);
    useEffect(() => {
        loadRevisions();
    }, [loadRevisions, revision]);

    const issues = useMemo(() => validateGraph(state.draft), [state.draft]);
    const warnings = useMemo(() => graphWarnings(state.draft), [state.draft]);
    const issuesByNode = useMemo(() => {
        const map = new Map<string, string[]>();
        for (const i of [...issues, ...serverIssues]) {
            if (!i.node_id) continue;
            map.set(i.node_id, [...(map.get(i.node_id) ?? []), ISSUE_TEXT[i.code] ?? i.code]);
        }
        return map;
    }, [issues, serverIssues]);
    const lanes = useMemo(
        () => [...new Set([...laneSuggestions, ...state.draft.nodes.map(n => n.role_lane)].filter(Boolean))].sort(),
        [laneSuggestions, state.draft.nodes]
    );
    const nameById = useMemo(() => new Map(state.draft.nodes.map(n => [n.id, n.name])), [state.draft.nodes]);
    const pendingChanges = useMemo(() => (dirty ? describeGraphChanges(state.base, state.draft, es) : []), [dirty, state.base, state.draft, es]);
    const autoNote = useMemo(() => summarizeGraphChanges(pendingChanges, es), [pendingChanges, es]);
    const effectiveNote = changeNote.trim() || (dirty ? autoNote : '');
    const noteOk = effectiveNote.length >= 3 && effectiveNote.length <= 500;
    const canSave = dirty && issues.length === 0 && noteOk && !saving;
    const saveBlocker = saving
        ? null
        : !dirty
          ? L('No hay cambios que guardar', 'No changes to save')
          : issues.length
            ? L(`Corrige ${issues.length} error(es) del mapa`, `Fix ${issues.length} map error(s)`)
            : !noteOk
              ? L('La nota debe tener entre 3 y 500 caracteres', 'The note must be 3-500 characters')
              : null;
    const systems = useMemo(() => systemNames(state.base, state.draft), [state.base, state.draft]);
    const versions = useMemo(() => reconstructVersions(state.base, state.revision, revisions), [state.base, state.revision, revisions]);
    const revisionMeta = useMemo(() => new Map(revisions.map(r => [r.revision, r])), [revisions]);

    useEffect(() => {
        if (!dirty) return;
        const warn = (e: BeforeUnloadEvent) => {
            e.preventDefault();
        };
        window.addEventListener('beforeunload', warn);
        return () => window.removeEventListener('beforeunload', warn);
    }, [dirty]);

    // Shortcuts work while the focus is inside the editor or nowhere in particular (after a
    // click on the canvas the focus stays on <body>); other page fields keep their own Ctrl+Z.
    const sectionRef = useRef<HTMLElement | null>(null);
    const keysRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => keysRef.current(e);
        document.addEventListener('keydown', onKey);
        return () => document.removeEventListener('keydown', onKey);
    }, []);
    const handleKeys = (e: KeyboardEvent) => {
        const mod = e.ctrlKey || e.metaKey;
        if (!mod || e.defaultPrevented) return;
        const target = e.target as HTMLElement;
        const inEditor = sectionRef.current?.contains(target) ?? false;
        if (!inEditor && target !== document.body) return;
        const key = e.key.toLowerCase();
        const inField = target.closest('input, textarea, select');
        if (key === 's') {
            e.preventDefault();
            void handleSave();
        } else if (!inField && key === 'z' && !e.shiftKey) {
            e.preventDefault();
            dispatch({ type: 'undo' });
        } else if (!inField && (key === 'y' || (key === 'z' && e.shiftKey))) {
            e.preventDefault();
            dispatch({ type: 'redo' });
        }
    };
    const datalistId = `tobe-lanes-${process.id}`;

    const handleDelete = async (node: ToBeNode) => {
        const ok = await confirmAction({
            title: 'Remove step from To-Be?',
            message: `“${node.name}” will be removed from the draft and its predecessors reconnected to its successors. The As-Is is not affected. Nothing is saved until you save a revision.`,
            confirmLabel: 'Remove step',
            destructive: true,
        });
        if (ok) dispatch({ type: 'remove', id: node.id });
    };

    const handleSave = async () => {
        if (!canSave) return;
        const ok = await confirmAction({
            title: `Save To-Be revision ${state.revision + 1}?`,
            message: `The edited To-Be will be re-analysed deterministically and recorded in the audit trail with your note: “${effectiveNote}”. The original As-Is stays unchanged.`,
            confirmLabel: 'Save revision',
            destructive: false,
        });
        if (!ok) return;
        await persist(state.draft, effectiveNote);
    };

    /** Undo the last saved change: save the previous version again as a new revision. */
    const handleUndoLastSave = async () => {
        const previous = versions.find(v => v.revision === state.revision - 1);
        if (!previous || dirty || saving) return;
        const ok = await confirmAction({
            title: L(`¿Deshacer la revisión r${state.revision}?`, `Undo revision r${state.revision}?`),
            message: L(
                `El To-Be vuelve a como estaba en r${previous.revision}. Se guarda como r${state.revision + 1}; el historial se conserva completo.`,
                `The To-Be goes back to r${previous.revision}. It is saved as r${state.revision + 1}; the full history is kept.`
            ),
            confirmLabel: L('Deshacer revisión', 'Undo revision'),
            destructive: false,
        });
        if (!ok) return;
        await persist(previous.graph, L(`Deshacer r${state.revision}: vuelta a r${previous.revision}`, `Undo r${state.revision}: back to r${previous.revision}`));
    };

    const persist = async (graph: ToBeGraph, note: string) => {
        setSaving(true);
        setSaveError(null);
        setServerIssues([]);
        try {
            const updated = await crmApi.updateProcessGraph(process.id, {
                expected_revision: state.revision,
                change_note: note,
                ...toPayload(graph),
            });
            setChangeNote('');
            setAnalysis(null);
            const next = normalizeGraph(updated.graph_nodes, updated.graph_edges);
            dispatch({ type: 'reset', graph: next, revision: updated.graph_revision });
            onSaved?.(updated);
        } catch (err) {
            if (err instanceof GraphSaveError) {
                setServerIssues(err.issues.filter((i): i is GraphIssue => i.code in ISSUE_TEXT));
                setSaveError({ message: err.message, stale: err.status === 409 });
            } else {
                setSaveError({ message: err instanceof Error ? err.message : 'Save failed', stale: false });
            }
        } finally {
            setSaving(false);
        }
    };

    const handleDiscard = async () => {
        const ok = await confirmAction({
            title: 'Discard unsaved To-Be changes?',
            message: 'The draft returns to the last saved revision.',
            confirmLabel: 'Discard changes',
            destructive: true,
        });
        if (ok) dispatch({ type: 'reset', graph: state.base, revision: state.revision });
    };

    const handleRestore = async (version: { revision: number; graph: ToBeGraph }) => {
        const ok = await confirmAction({
            title: L(`¿Cargar la versión r${version.revision} en el borrador?`, `Load version r${version.revision} into the draft?`),
            message: L(
                'Sustituye el borrador actual (puedes deshacer con Ctrl+Z). Al guardar se crea una revisión nueva: el historial nunca se reescribe.',
                'It replaces the current draft (Ctrl+Z undoes it). Saving creates a new revision: history is never rewritten.'
            ),
            confirmLabel: L('Cargar en el borrador', 'Load into draft'),
            destructive: false,
        });
        if (!ok) return;
        dispatch({ type: 'replace', graph: version.graph });
        setChangeNote(L(`Restauración de la versión r${version.revision}`, `Restore of version r${version.revision}`));
    };

    const handleRerun = async () => {
        setAnalyzing(true);
        setAnalysisError(null);
        try {
            const run = await intelligenceApi.evaluateMethodologies(process.id);
            let comparison: BaselineComparison | null = null;
            try {
                comparison = await intelligenceApi.baselineComparison(process.id);
            } catch (err) {
                setAnalysisError(err instanceof Error ? err.message : 'Baseline comparison unavailable');
            }
            const opi = (run.opi_p as { score?: number } | undefined)?.score;
            setAnalysis({ opi: typeof opi === 'number' ? opi : null, comparison });
        } catch (err) {
            setAnalysisError(err instanceof Error ? err.message : 'Analysis failed');
        } finally {
            setAnalyzing(false);
        }
    };

    useEffect(() => {
        keysRef.current = handleKeys;
    });

    const cell: React.CSSProperties = { padding: '4px 6px', verticalAlign: 'top' };
    const input: React.CSSProperties = { padding: '3px 6px', fontSize: 11.5 };

    return (
        <section ref={sectionRef} className="card" aria-label="To-Be editor" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <strong style={{ color: 'var(--color-text-primary)' }}>
                    ✎ Edit To-Be — revision {state.revision}
                    {dirty && (
                        <span className="badge badge--warning" style={{ marginLeft: 8 }} data-testid="tobe-dirty">
                            ● Unsaved changes
                        </span>
                    )}
                </strong>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {canvasSupported && (
                        <div role="group" aria-label={L('Modo de edición', 'Editing mode')} style={{ display: 'flex', gap: 2 }}>
                            {(['canvas', 'table'] as const).map(v => (
                                <button key={v} type="button" aria-pressed={view === v}
                                    className={`btn btn--sm ${view === v ? 'btn--primary' : 'btn--secondary'}`}
                                    onClick={() => setView(v)}>
                                    {v === 'canvas' ? L('🖱 Lienzo', '🖱 Canvas') : L('▦ Tabla', '▦ Table')}
                                </button>
                            ))}
                        </div>
                    )}
                    <button type="button" className="btn btn--secondary btn--sm" disabled={!state.past.length}
                        title="Ctrl+Z" onClick={() => dispatch({ type: 'undo' })}>
                        ↶ {L('Deshacer', 'Undo')}
                    </button>
                    <button type="button" className="btn btn--secondary btn--sm" disabled={!state.future.length}
                        title="Ctrl+Y" onClick={() => dispatch({ type: 'redo' })}>
                        ↷ {L('Rehacer', 'Redo')}
                    </button>
                    {!dirty && versions.some(v => v.revision === state.revision - 1) && (
                        <button type="button" className="btn btn--secondary btn--sm" disabled={saving}
                            title={L('Vuelve a la versión anterior guardada (crea una revisión nueva)', 'Go back to the previous saved version (creates a new revision)')}
                            onClick={() => void handleUndoLastSave()}>
                            ⟲ {L(`Deshacer guardado r${state.revision}`, `Undo saved r${state.revision}`)}
                        </button>
                    )}
                    {view === 'table' && (
                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => dispatch({ type: 'insertAfter', afterId: null })}>
                        + Step
                    </button>
                    )}
                    {dirty && (
                        <button type="button" className="btn btn--secondary btn--sm" onClick={handleDiscard}>
                            Discard
                        </button>
                    )}
                </div>
            </div>

            <datalist id={datalistId}>
                {lanes.map(l => (
                    <option key={l} value={l} />
                ))}
            </datalist>

            {view === 'canvas' && (
                <ToBeCanvasEditor
                    graph={state.draft}
                    onChange={graph => dispatch({ type: 'replace', graph })}
                    lanes={lanes}
                    systems={systems}
                    issuesByNode={issuesByNode}
                    height={canvasHeight}
                    reference={dirty ? state.base : null}
                    referenceLabel={L(`frente a la revisión ${state.revision} guardada`, `vs saved revision ${state.revision}`)}
                    es={es}
                />
            )}

            {view === 'table' && (<>
            <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11.5 }}>
                    <thead>
                        <tr className="text-xs text-muted" style={{ textAlign: 'left' }}>
                            <th style={cell}>#</th>
                            <th style={cell}>Step</th>
                            <th style={cell}>Lean action</th>
                            <th style={cell}>Lane</th>
                            <th style={cell}>System</th>
                            <th style={cell}>Touch (min)</th>
                            <th style={cell}>Wait (min)</th>
                            <th style={cell}>Actions</th>
                        </tr>
                    </thead>
                    <tbody>
                        {state.draft.nodes.map((n, idx) => {
                            const rowIssues = issuesByNode.get(n.id);
                            return (
                                <tr key={n.id} style={{ borderTop: '1px solid var(--color-border)' }} data-testid={`tobe-row-${n.id}`}>
                                    <td style={cell} className="text-xs text-muted">
                                        {idx + 1}
                                    </td>
                                    <td style={cell}>
                                        <input
                                            className="form-input"
                                            style={input}
                                            aria-label={`Step name ${idx + 1}`}
                                            value={n.name}
                                            maxLength={220}
                                            onChange={e => dispatch({ type: 'patchNode', id: n.id, patch: { name: e.target.value } })}
                                        />
                                        {rowIssues && (
                                            <div className="form-error" role="alert">
                                                {rowIssues.join(' ')}
                                            </div>
                                        )}
                                    </td>
                                    <td style={cell}>
                                        <select
                                            className="form-select"
                                            style={input}
                                            aria-label={`Lean action ${idx + 1}`}
                                            value={n.lean_action ?? ''}
                                            onChange={e =>
                                                dispatch({
                                                    type: 'leanAction',
                                                    id: n.id,
                                                    action: isLeanAction(e.target.value) ? e.target.value : undefined,
                                                })
                                            }
                                        >
                                            <option value="">Engine decides</option>
                                            {LEAN_ACTIONS.map(a => (
                                                <option key={a.value} value={a.value}>
                                                    {a.label}
                                                </option>
                                            ))}
                                        </select>
                                    </td>
                                    <td style={cell}>
                                        <input
                                            className="form-input"
                                            style={input}
                                            aria-label={`Lane ${idx + 1}`}
                                            list={datalistId}
                                            value={n.role_lane}
                                            maxLength={120}
                                            onChange={e => dispatch({ type: 'patchNode', id: n.id, patch: { role_lane: e.target.value } })}
                                        />
                                    </td>
                                    <td style={cell}>
                                        <input
                                            className="form-input"
                                            style={input}
                                            aria-label={`System ${idx + 1}`}
                                            value={n.system ?? ''}
                                            maxLength={120}
                                            onChange={e => dispatch({ type: 'patchNode', id: n.id, patch: { system: e.target.value || undefined } })}
                                        />
                                    </td>
                                    <td style={cell}>
                                        <input
                                            className="form-input"
                                            style={{ ...input, width: 72 }}
                                            type="number"
                                            min={0}
                                            step="0.5"
                                            aria-label={`Touch time ${idx + 1}`}
                                            value={n.duration_min}
                                            onChange={e => dispatch({ type: 'patchNode', id: n.id, patch: { duration_min: Number(e.target.value) } })}
                                        />
                                    </td>
                                    <td style={cell}>
                                        <input
                                            className="form-input"
                                            style={{ ...input, width: 72 }}
                                            type="number"
                                            min={0}
                                            step="0.5"
                                            aria-label={`Wait time ${idx + 1}`}
                                            value={n.wait_min}
                                            onChange={e => dispatch({ type: 'patchNode', id: n.id, patch: { wait_min: Number(e.target.value) } })}
                                        />
                                    </td>
                                    <td style={{ ...cell, whiteSpace: 'nowrap' }}>
                                        <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={`Move step ${idx + 1} up`} disabled={idx === 0} onClick={() => dispatch({ type: 'move', id: n.id, direction: -1 })}>
                                            ↑
                                        </button>
                                        <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={`Move step ${idx + 1} down`} disabled={idx === state.draft.nodes.length - 1} onClick={() => dispatch({ type: 'move', id: n.id, direction: 1 })}>
                                            ↓
                                        </button>
                                        <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={`Insert step after ${idx + 1}`} onClick={() => dispatch({ type: 'insertAfter', afterId: n.id })}>
                                            +
                                        </button>
                                        <button type="button" className="btn btn--danger btn--sm btn--icon" aria-label={`Delete step ${idx + 1}`} onClick={() => handleDelete(n)}>
                                            ✕
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>

            <details>
                <summary className="text-xs text-muted">Connections ({state.draft.edges.length})</summary>
                <ul style={{ listStyle: 'none', padding: 0, margin: '6px 0', display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {state.draft.edges.map((e, i) => (
                        <li key={`${e.source}-${e.target}-${i}`} className="text-xs" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                            <span>
                                {nameById.get(e.source) ?? `⚠ ${e.source}`} → {nameById.get(e.target) ?? `⚠ ${e.target}`}
                            </span>
                            <button type="button" className="btn btn--secondary btn--sm btn--icon" aria-label={`Remove connection ${i + 1}`} onClick={() => dispatch({ type: 'removeEdge', index: i })}>
                                ✕
                            </button>
                        </li>
                    ))}
                </ul>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                    <select className="form-select" style={{ ...input, width: 'auto' }} aria-label="Connection from" value={edgeSource} onChange={e => setEdgeSource(e.target.value)}>
                        <option value="">From…</option>
                        {state.draft.nodes.map(n => (
                            <option key={n.id} value={n.id}>
                                {n.name}
                            </option>
                        ))}
                    </select>
                    <select className="form-select" style={{ ...input, width: 'auto' }} aria-label="Connection to" value={edgeTarget} onChange={e => setEdgeTarget(e.target.value)}>
                        <option value="">To…</option>
                        {state.draft.nodes.map(n => (
                            <option key={n.id} value={n.id}>
                                {n.name}
                            </option>
                        ))}
                    </select>
                    <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        disabled={!edgeSource || !edgeTarget}
                        onClick={() => {
                            dispatch({ type: 'addEdge', source: edgeSource, target: edgeTarget });
                            setEdgeSource('');
                            setEdgeTarget('');
                        }}
                    >
                        Add connection
                    </button>
                </div>
            </details>
            </>)}

            {pendingChanges.length > 0 && (
                <details open={pendingChanges.length <= 6} data-testid="tobe-pending-changes">
                    <summary className="text-xs text-muted">
                        {L(`Cambios sin guardar (${pendingChanges.length})`, `Unsaved changes (${pendingChanges.length})`)}
                    </summary>
                    <ul className="text-xs" style={{ margin: '4px 0', paddingLeft: 18 }}>
                        {pendingChanges.map((c, i) => <li key={i}>{c.text}</li>)}
                    </ul>
                </details>
            )}

            {(issues.some(i => !i.node_id) || warnings.length > 0) && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {issues
                        .filter(i => !i.node_id)
                        .map((i, k) => (
                            <div key={`issue-${k}`} className="form-error" role="alert">
                                {ISSUE_TEXT[i.code]}
                                {i.edge ? ` (${i.edge.source} → ${i.edge.target})` : ''}
                            </div>
                        ))}
                    {warnings.map(w => (
                        <div key={w.node_id} className="badge badge--warning" role="status" style={{ whiteSpace: 'normal' }}>
                            ⚠ “{nameById.get(w.node_id)}” is an AI-agent step with no Human-in-the-loop checkpoint after it.
                        </div>
                    ))}
                </div>
            )}

            <div className="form-group" style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <label className="form-label" style={{ flex: '1 1 260px' }}>
                    {L('Nota del cambio (opcional: si la dejas vacía se usa el resumen automático)', 'Change note (optional: left empty, the automatic summary is used)')}
                    <input
                        className="form-input"
                        value={changeNote}
                        maxLength={500}
                        placeholder={dirty ? autoNote : 'Why does this To-Be change? e.g. keep manager approval manual'}
                        onChange={e => setChangeNote(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void handleSave(); } }}
                    />
                </label>
                <button type="button" className="btn btn--primary btn--sm" disabled={!canSave} title={saveBlocker ?? 'Ctrl+S'} onClick={handleSave}>
                    {saving ? 'Saving…' : 'Save revision'}
                </button>
                <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={dirty || analyzing}
                    title={dirty ? 'Save the revision first' : 'Re-run the 17 methodologies and As-Is deltas'}
                    onClick={handleRerun}
                >
                    {analyzing ? 'Analysing…' : 'Re-run analysis'}
                </button>
            </div>

            {saveBlocker && dirty && (
                <div className="text-xs text-muted" role="note">{saveBlocker}</div>
            )}

            {saveError && (
                <div className="form-error" role="alert" style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    {saveError.message}
                    {saveError.stale && onReload && (
                        <button type="button" className="btn btn--secondary btn--sm" onClick={handleReload}>
                            Reload latest
                        </button>
                    )}
                </div>
            )}

            {analysisError && (
                <div className="form-error" role="alert">
                    {analysisError}
                </div>
            )}
            {analysis && (
                <div data-testid="tobe-analysis" className="text-xs" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {analysis.opi !== null && <span className="badge badge--informs">OPI-P {analysis.opi}</span>}
                    {analysis.comparison && (
                        <>
                            <span className="badge badge--neutral">
                                Lead time {analysis.comparison.as_is.lead_time_min}m → {analysis.comparison.to_be.lead_time_min}m (
                                {analysis.comparison.deltas.lead_time_delta_pct}%)
                            </span>
                            <span className="badge badge--success">
                                Projected net savings {money(analysis.comparison.deltas.projection.net_annual_savings)}/yr
                            </span>
                            <span className="badge badge--primary">3Y NPV {money(analysis.comparison.deltas.projection.npv_3yr)}</span>
                            <span className="badge badge--neutral">
                                Payback{' '}
                                {analysis.comparison.deltas.projection.payback_months === null
                                    ? 'n/a'
                                    : `${analysis.comparison.deltas.projection.payback_months} mo`}
                            </span>
                            <span className="badge badge--neutral" title="Full model: all of the designed reduction realised">
                                Design ceiling {money(analysis.comparison.deltas.net_annual_savings)}/yr
                            </span>
                        </>
                    )}
                </div>
            )}

            {versions.length > 1 && (
                <details>
                    <summary className="text-xs text-muted">
                        {L(`Historial de versiones (${versions.length})`, `Version history (${versions.length})`)}
                    </summary>
                    <ol style={{ listStyle: 'none', padding: 0, margin: '6px 0', display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="tobe-versions">
                        {versions.map((v, idx) => {
                            const meta = revisionMeta.get(v.revision);
                            const older = versions[idx + 1];
                            const changes = older && older.revision === v.revision - 1 ? describeGraphChanges(older.graph, v.graph, es) : null;
                            const isCurrent = v.revision === state.revision;
                            return (
                                <li key={v.revision} className="text-xs" style={{ borderLeft: `3px solid ${isCurrent ? 'var(--color-accent-primary)' : 'var(--color-border)'}`, paddingLeft: 8 }}>
                                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                                        <span className="badge badge--neutral">r{v.revision}</span>
                                        {isCurrent && <span className="badge badge--informs">{L('actual', 'current')}</span>}
                                        <span>{meta?.change_note ?? (v.revision === 1 ? L('Versión inicial', 'Initial version') : '')}</span>
                                        {meta && (
                                            <span className="text-muted">
                                                {meta.actor} · {new Date(meta.created_at).toLocaleString()}
                                            </span>
                                        )}
                                        {changes && (
                                            <button type="button" className="btn btn--secondary btn--sm" aria-expanded={openVersion === v.revision}
                                                onClick={() => setOpenVersion(openVersion === v.revision ? null : v.revision)}>
                                                {L(`Ver cambios (${changes.length})`, `Show changes (${changes.length})`)}
                                            </button>
                                        )}
                                        {!isCurrent && (
                                            <button type="button" className="btn btn--secondary btn--sm" onClick={() => handleRestore(v)}>
                                                {L(`Volver a r${v.revision}`, `Go back to r${v.revision}`)}
                                            </button>
                                        )}
                                    </div>
                                    {changes && openVersion === v.revision && (
                                        <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
                                            {changes.length ? changes.map((c, i) => <li key={i}>{c.text}</li>) : <li>{L('Sin cambios de estructura', 'No structural changes')}</li>}
                                        </ul>
                                    )}
                                </li>
                            );
                        })}
                    </ol>
                </details>
            )}
        </section>
    );
}
