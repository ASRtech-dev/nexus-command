// ============================================================
// Nexus Command — Architecture of one process (As-Is or To-Be), derived live from its graph.
// Systems are the `system` of each step; hand-offs come from the step flow. Nothing is copied:
// on a To-Be, moving a step to another system edits the process itself and is saved as a new
// To-Be revision (PUT /processes/{id}/graph, audit trail), visible in AI Process Studio.
// The As-Is is the immutable baseline and is shown read-only.
// ============================================================

import '@xyflow/react/dist/style.css';
import React, { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactFlow, ReactFlowProvider, Background, Controls, Handle, MarkerType, Position, type Edge, type Node } from '@xyflow/react';
import dagre from 'dagre';
import { toast } from 'sonner';
import { crmApi, GraphSaveError } from '../../api/http-client';
import { useAuth } from '../../domain/auth/auth-context';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { findAsIsFor, findLinkedToBe } from '../../domain/process/process-lineage';
import { normalizeGraph, type ToBeGraph } from '../../domain/process/to-be-graph';
import {
    assignSystem,
    deriveProcessArchitecture,
    suggestedSystems,
    systemNames,
    type ArchComponent,
    type ArchComponentKind,
} from '../../domain/process/process-architecture';
import { describeGraphChanges, summarizeGraphChanges } from '../../domain/process/graph-change-log';
import { processHref } from '../../api/shared/process-trace';
import { toPayload } from '../../domain/process/graph-payload';

type ProcessRow = Awaited<ReturnType<typeof crmApi.listProcesses>>[number];

const KIND_STYLE: Record<ArchComponentKind, { color: string; icon: string }> = {
    system: { color: '#38bdf8', icon: '🖥' },
    human: { color: '#94a3b8', icon: '👤' },
    ai_agent: { color: '#06b6d4', icon: '🤖' },
    external: { color: '#f59e0b', icon: '🌐' },
    unassigned: { color: '#ef4444', icon: '❓' },
};

const W = 210;
const H = 70;

interface CompData extends Record<string, unknown> {
    comp: ArchComponent;
    es: boolean;
    droppable: boolean;
    onDropStep: (stepId: string, comp: ArchComponent) => void;
}

function ComponentNode({ data, selected }: { data: CompData; selected?: boolean }) {
    const { comp, es, droppable, onDropStep } = data;
    const st = KIND_STYLE[comp.kind];
    const [over, setOver] = useState(false);
    return (
        <div
            onDragOver={e => {
                if (!droppable) return;
                e.preventDefault();
                setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={e => {
                setOver(false);
                const id = e.dataTransfer.getData('text/x-nexus-step');
                if (id) onDropStep(id, comp);
            }}
            style={{
                width: W,
                minHeight: H,
                padding: '8px 10px',
                borderRadius: 10,
                background: over ? '#1e293b' : '#131724',
                color: '#f8fafc',
                border: `1.6px ${comp.kind === 'system' ? 'solid' : 'dashed'} ${st.color}`,
                boxShadow: selected ? `0 0 0 2px ${st.color}` : '0 3px 10px rgba(0,0,0,.4)',
                fontSize: 11,
            }}
        >
            <Handle type="target" position={Position.Left} style={{ opacity: 0 }} />
            <div style={{ fontWeight: 700, fontSize: 12 }}>
                {st.icon} {comp.label} {comp.critical ? '⚠' : ''}
            </div>
            {comp.kind === 'system' && comp.inferred && (
                <div style={{ color: '#fbbf24', fontSize: 9.5 }}>{es ? 'inferido del nombre de los pasos' : 'inferred from step names'}</div>
            )}
            <div style={{ color: '#94a3b8', fontSize: 10, marginTop: 3 }}>
                {comp.steps.length} {es ? (comp.steps.length === 1 ? 'paso' : 'pasos') : comp.steps.length === 1 ? 'step' : 'steps'}
                {' · '}
                {comp.steps.filter(s => s.automated).length} {es ? 'automatizados' : 'automated'}
            </div>
            <Handle type="source" position={Position.Right} style={{ opacity: 0 }} />
        </div>
    );
}

const nodeTypes = { comp: ComponentNode };

function layout(ids: string[], links: Array<{ source: string; target: string }>) {
    const g = new dagre.graphlib.Graph();
    g.setGraph({ rankdir: 'LR', nodesep: 40, ranksep: 90 });
    g.setDefaultEdgeLabel(() => ({}));
    for (const id of ids) g.setNode(id, { width: W, height: H });
    for (const l of links) g.setEdge(l.source, l.target);
    dagre.layout(g);
    return Object.fromEntries(ids.map(id => [id, { x: g.node(id).x - W / 2, y: g.node(id).y - H / 2 }]));
}

export function ProcessArchitectureView({ studioProcessId }: { studioProcessId?: string } = {}) {
    const { company, currentUser } = useAuth();
    const { language } = useTranslation();
    const es = language === 'es';
    const L = (a: string, b: string) => (es ? a : b);
    const confirmAction = useConfirm();
    const queryClient = useQueryClient();
    const [params, setParams] = useSearchParams();
    const canWrite = currentUser.role === 'admin' || currentUser.role === 'consultant';

    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', company?.id],
        queryFn: () => crmApi.listProcesses(company!.id),
        enabled: Boolean(company?.id),
    });
    const processes: ProcessRow[] = useMemo(
        () => (processesQuery.data ?? []).filter(p => p.client_id === company?.id),
        [processesQuery.data, company?.id]
    );
    const asIsList = processes.filter(p => p.status !== 'to_be_designed');
    const toBeList = processes.filter(p => p.status === 'to_be_designed');

    const requested = params.get('process');
    const [choice, setChoice] = useState<{ scope: string | null; id: string } | null>(null);
    const selectionScope = studioProcessId ?? requested;
    const chosenId = choice && choice.scope === selectionScope ? choice.id : selectionScope;
    const process = processes.find(p => p.id === chosenId) ?? (studioProcessId ? null : toBeList[0] ?? processes[0] ?? null);
    const isToBe = process?.status === 'to_be_designed';
    const asIs = process && isToBe ? findAsIsFor(process, processes) : null;
    const linkedToBe = process && !isToBe ? findLinkedToBe(process, processes) : null;

    // Plain derivation (the React Compiler memoises it); cheap for <=150 steps.
    const baseGraph = process ? normalizeGraph(process.graph_nodes, process.graph_edges) : null;
    // A draft belongs to one process revision; switching process or a new revision drops it.
    const draftScope = `${process?.id}:${process?.graph_revision ?? 1}`;
    const [draftState, setDraftState] = useState<{ scope: string; graph: ToBeGraph; past: ToBeGraph[]; future: ToBeGraph[] } | null>(null);
    const live = draftState?.scope === draftScope ? draftState : null;
    const draft = live?.graph ?? null;
    /** Every change is undoable: the previous draft (or the saved graph) goes on the undo stack. */
    const setDraft = (graph: ToBeGraph | null) => {
        if (!graph) return setDraftState(null);
        const prev = live?.graph ?? baseGraph;
        setDraftState({ scope: draftScope, graph, past: prev ? [...(live?.past ?? []), prev] : [], future: [] });
    };
    const undo = () => {
        if (!live || !live.past.length) return;
        const prev = live.past[live.past.length - 1];
        setDraftState({ ...live, graph: prev, past: live.past.slice(0, -1), future: [live.graph, ...live.future] });
    };
    const redo = () => {
        if (!live || !live.future.length) return;
        const [next, ...rest] = live.future;
        setDraftState({ ...live, graph: next, past: [...live.past, live.graph], future: rest });
    };
    const [selectedKey, setSelectedKey] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [newSystemFor, setNewSystemFor] = useState<string | null>(null);
    const [newSystemText, setNewSystemText] = useState('');

    const graph = draft ?? baseGraph;
    const editable = Boolean(isToBe && canWrite);
    const arch = graph ? deriveProcessArchitecture(graph, es) : null;
    const systems = graph ? systemNames(graph, ...(asIs ? [normalizeGraph(asIs.graph_nodes, asIs.graph_edges)] : [])) : [];
    const suggestions = graph ? suggestedSystems(graph) : [];
    const applySuggestions = () => {
        if (!graph || !editable || !suggestions.length) return;
        let next = graph;
        for (const sug of suggestions) next = assignSystem(next, [sug.id], sug.system);
        setDraft(next);
    };
    const changes = draft && baseGraph ? describeGraphChanges(baseGraph, draft, es) : [];

    const moveStep = (stepId: string, system: string | null) => {
        if (!editable || !graph) return;
        setDraft(assignSystem(graph, [stepId], system));
    };
    const onDropStep = (stepId: string, comp: ArchComponent) => moveStep(stepId, comp.kind === 'system' ? comp.label : null);

    const save = async () => {
        if (!process || !draft || !baseGraph) return;
        const note = (L('Arquitectura: ', 'Architecture: ') + summarizeGraphChanges(changes, es)).slice(0, 500);
        const ok = await confirmAction({
            title: L(`¿Guardar la revisión ${(process.graph_revision ?? 1) + 1} del To-Be?`, `Save To-Be revision ${(process.graph_revision ?? 1) + 1}?`),
            message: L(
                `Se guardará en el proceso (AI Process Studio) con la nota: “${note}”. El As-Is no cambia.`,
                `It is saved on the process (AI Process Studio) with the note: “${note}”. The As-Is does not change.`
            ),
            confirmLabel: L('Guardar revisión', 'Save revision'),
        });
        if (!ok) return;
        setSaving(true);
        try {
            const before = baseGraph;
            const saved = await crmApi.updateProcessGraph(process.id, { expected_revision: process.graph_revision ?? 1, change_note: note, ...toPayload(draft) });
            const undoSave = async () => {
                try {
                    await crmApi.updateProcessGraph(process.id, {
                        expected_revision: saved.graph_revision,
                        change_note: L(`Deshacer r${saved.graph_revision}`, `Undo r${saved.graph_revision}`),
                        ...toPayload(before),
                    });
                    toast.success(L('Cambio deshecho (nueva revisión).', 'Change undone (new revision).'));
                } catch (err) {
                    toast.error(err instanceof Error ? err.message : 'Undo failed');
                }
                await queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            };
            toast.success(L('Arquitectura guardada como nueva revisión del To-Be.', 'Architecture saved as a new To-Be revision.'), {
                duration: 12000,
                action: { label: L('Deshacer', 'Undo'), onClick: () => void undoSave() },
            });
            setDraft(null);
            await queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
        } catch (err) {
            const stale = err instanceof GraphSaveError && err.status === 409;
            toast.error(stale ? L('El To-Be cambió mientras editabas. Recarga y repite el cambio.', 'The To-Be changed meanwhile. Reload and redo the change.') : err instanceof Error ? err.message : 'Save failed');
        } finally {
            setSaving(false);
        }
    };

    const flow = useMemo(() => {
        if (!arch) return { nodes: [] as Node[], edges: [] as Edge[] };
        const pos = layout(arch.components.map(c => c.key), arch.links);
        const nodes: Node[] = arch.components.map(c => ({
            id: c.key,
            type: 'comp',
            position: pos[c.key],
            selected: c.key === selectedKey,
            draggable: true,
            connectable: false,
            data: { comp: c, es, droppable: editable, onDropStep } satisfies CompData,
        }));
        const edges: Edge[] = arch.links.map(l => ({
            id: `${l.source}>${l.target}`,
            source: l.source,
            target: l.target,
            type: 'smoothstep',
            label: `${l.count}×${l.viaManual ? L(' vía manual', ' via manual') : ''}`,
            labelStyle: { fill: '#cbd5e1', fontSize: 10 },
            labelBgStyle: { fill: '#0b0f1a' },
            markerEnd: { type: MarkerType.ArrowClosed, color: '#64748b' },
            style: { stroke: l.rework ? '#f59e0b' : '#64748b', strokeDasharray: l.viaManual || l.rework ? '5 4' : undefined },
        }));
        return { nodes, edges };
        // onDropStep closes over graph; recompute with it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [arch, selectedKey, es, editable, graph]);

    if (!company) return null;
    if (processesQuery.isLoading) return <div className="card text-xs">{L('Cargando procesos…', 'Loading processes…')}</div>;
    if (!processes.length) {
        return (
            <div className="empty-state">
                <div className="empty-state__title">{L('Todavía no hay procesos', 'No processes yet')}</div>
                <div className="empty-state__text">
                    {L('Crea un As-Is en AI Process Studio y aquí verás los sistemas que usa.', 'Create an As-Is in AI Process Studio to see the systems it uses here.')}
                </div>
            </div>
        );
    }

    const selected = arch?.components.find(c => c.key === selectedKey) ?? null;
    const pick = (id: string) => {
        if (draft && !window.confirm(L('Hay cambios sin guardar. ¿Descartarlos?', 'Discard unsaved changes?'))) return;
        setChoice({ scope: selectionScope, id });
        if (!studioProcessId && params.has('process')) setParams({}, { replace: true });
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-sm)' }}>
            <div className="toolbar" style={{ flexWrap: 'wrap', gap: 'var(--space-sm)', alignItems: 'center' }}>
                {!studioProcessId && <label className="text-xs" style={{ fontWeight: 600 }}>
                    {L('Proceso', 'Process')}{' '}
                    <select className="form-select" style={{ width: 'auto', minWidth: 260, fontSize: 'var(--font-size-xs)' }}
                        value={process?.id ?? ''} onChange={e => pick(e.target.value)} aria-label={L('Proceso', 'Process')}>
                        <optgroup label={L('As-Is (situación actual)', 'As-Is (current state)')}>
                            {asIsList.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                        </optgroup>
                        <optgroup label={L('To-Be (propuesta)', 'To-Be (proposal)')}>
                            {toBeList.map(p => <option key={p.id} value={p.id}>{p.name} · r{p.graph_revision ?? 1}</option>)}
                        </optgroup>
                    </select>
                </label>}
                {process && (isToBe ? asIs : linkedToBe) && (
                    <div role="group" aria-label={L('Versión del proceso', 'Process version')} style={{ display: 'flex', gap: 2 }}>
                        <button type="button" className={`btn btn--sm ${!isToBe ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={!isToBe}
                            onClick={() => (isToBe ? pick(asIs!.id) : undefined)}>As-Is</button>
                        <button type="button" className={`btn btn--sm ${isToBe ? 'btn--primary' : 'btn--secondary'}`} aria-pressed={isToBe}
                            onClick={() => (!isToBe ? pick(linkedToBe!.id) : undefined)}>To-Be</button>
                    </div>
                )}
                <span className={`badge ${isToBe ? 'badge--informs' : 'badge--neutral'}`}>
                    {isToBe ? L(`To-Be · revisión ${process?.graph_revision ?? 1}`, `To-Be · revision ${process?.graph_revision ?? 1}`) : L('As-Is · solo lectura', 'As-Is · read-only')}
                </span>
                <div className="toolbar__spacer" />
                {process && !studioProcessId && (
                    <Link className="btn btn--secondary btn--sm" to={processHref({ companyId: company.id, programId: '', processId: process.id, revision: process.graph_revision ?? 1 })}>
                        {L('Abrir en AI Process Studio →', 'Open in AI Process Studio →')}
                    </Link>
                )}
            </div>

            <div className="card text-xs" role="note" style={{ padding: '8px 12px' }}>
                {isToBe
                    ? editable
                        ? L(
                              'La arquitectura sale de los pasos del proceso. Arrastra un paso de la lista de la derecha a otro sistema para cambiarlo; al guardar se crea una revisión del To-Be en AI Process Studio.',
                              'The architecture comes from the process steps. Drag a step from the list on the right onto another system to change it; saving creates a To-Be revision in AI Process Studio.'
                          )
                        : L('Solo lectura para tu rol.', 'Read-only for your role.')
                    : L(
                          'El As-Is muestra los sistemas de la línea base. Para reasignar un paso desde esta vista, abre su To-Be.',
                          'The As-Is shows the baseline systems. To reassign a step in this view, open its To-Be.'
                      )}
                {suggestions.length > 0 && (
                    <span style={{ marginLeft: 6 }}>
                        {L(
                            `${suggestions.length} sistema(s) se infieren del nombre del paso (p. ej. «(ERP)»).`,
                            `${suggestions.length} system(s) are inferred from step names (e.g. "(ERP)").`
                        )}{' '}
                        {editable && (
                            <button type="button" className="btn btn--secondary btn--sm" onClick={applySuggestions}>
                                {L('Confirmar sistemas sugeridos', 'Confirm suggested systems')}
                            </button>
                        )}
                    </span>
                )}
                {arch && arch.unassignedCount > 0 && (
                    <strong style={{ color: 'var(--color-danger)', marginLeft: 6 }}>
                        {L(`${arch.unassignedCount} paso(s) de sistema sin indicar qué sistema usan.`, `${arch.unassignedCount} system step(s) do not name their system.`)}
                    </strong>
                )}
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1fr) 290px', gap: 'var(--space-md)', alignItems: 'start' }}>
                <div style={{ height: 460, border: '1px solid var(--color-border)', borderRadius: 8, background: '#0b0f1a' }}>
                    <ReactFlowProvider>
                        <ReactFlow
                            key={`${process?.id}:${arch?.components.length}`}
                            nodes={flow.nodes}
                            edges={flow.edges}
                            nodeTypes={nodeTypes}
                            onNodeClick={(_, n) => setSelectedKey(n.id)}
                            onPaneClick={() => setSelectedKey(null)}
                            nodesConnectable={false}
                            fitView
                            fitViewOptions={{ padding: 0.2 }}
                            proOptions={{ hideAttribution: true }}
                        >
                            <Background color="#1e293b" gap={18} />
                            <Controls showInteractive={false} />
                        </ReactFlow>
                    </ReactFlowProvider>
                </div>

                <aside className="card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 460, overflowY: 'auto' }}>
                    <strong className="text-sm">
                        {selected ? `${KIND_STYLE[selected.kind].icon} ${selected.label}` : L('Pasos por sistema', 'Steps by system')}
                    </strong>
                    {(selected ? [selected] : arch?.components ?? []).map(c => (
                        <div key={c.key}>
                            {!selected && <div className="text-xs text-muted" style={{ marginTop: 4 }}>{KIND_STYLE[c.kind].icon} {c.label}</div>}
                            <ul style={{ listStyle: 'none', padding: 0, margin: '3px 0', display: 'flex', flexDirection: 'column', gap: 3 }}>
                                {c.steps.map(s => (
                                    <li key={s.id}
                                        draggable={editable}
                                        onDragStart={e => {
                                            e.dataTransfer.setData('text/x-nexus-step', s.id);
                                            e.dataTransfer.effectAllowed = 'move';
                                        }}
                                        className="text-xs"
                                        title={editable ? L('Arrastra a otro sistema', 'Drag onto another system') : undefined}
                                        style={{ border: '1px solid var(--color-border)', borderRadius: 6, padding: '4px 6px', cursor: editable ? 'grab' : 'default', background: 'var(--color-bg-secondary)' }}>
                                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}>
                                            <span>{editable ? '⠿ ' : ''}{s.name}{s.inferred && <em className="text-muted"> · {L('inferido', 'inferred')}</em>}</span>
                                            {s.automated && <span className="badge badge--success">auto</span>}
                                        </div>
                                        {editable && (
                                            newSystemFor === s.id ? (
                                                <form style={{ display: 'flex', gap: 4, marginTop: 3 }} onSubmit={e => {
                                                    e.preventDefault();
                                                    if (newSystemText.trim()) moveStep(s.id, newSystemText.trim());
                                                    setNewSystemFor(null);
                                                }}>
                                                    <input autoFocus className="form-input" style={{ padding: '2px 6px', fontSize: 11 }} maxLength={120}
                                                        aria-label={L('Nuevo sistema', 'New system')} value={newSystemText} onChange={e => setNewSystemText(e.target.value)} />
                                                    <button type="submit" className="btn btn--primary btn--sm">OK</button>
                                                </form>
                                            ) : (
                                                <select className="form-select" style={{ marginTop: 3, padding: '1px 4px', fontSize: 10.5 }}
                                                    aria-label={L(`Sistema de ${s.name}`, `System of ${s.name}`)}
                                                    value={c.kind === 'system' ? c.label : ''}
                                                    onChange={e => {
                                                        if (e.target.value === '__new__') { setNewSystemText(''); setNewSystemFor(s.id); return; }
                                                        moveStep(s.id, e.target.value || null);
                                                    }}>
                                                    <option value="">{L('Sin sistema', 'No system')}</option>
                                                    {systems.map(sys => <option key={sys} value={sys}>{sys}</option>)}
                                                    <option value="__new__">{L('＋ Nuevo sistema…', '＋ New system…')}</option>
                                                </select>
                                            )
                                        )}
                                    </li>
                                ))}
                            </ul>
                        </div>
                    ))}
                </aside>
            </div>

            {live && (
                <div className="card" style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <strong className="text-sm">{L(`Cambios sin guardar (${changes.length})`, `Unsaved changes (${changes.length})`)}</strong>
                    <ul className="text-xs" style={{ margin: 0, paddingLeft: 18 }}>
                        {changes.map((c, i) => <li key={i}>{c.text}</li>)}
                    </ul>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={!live?.past.length} onClick={undo}>↶ {L('Deshacer', 'Undo')}</button>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={!live?.future.length} onClick={redo}>↷ {L('Rehacer', 'Redo')}</button>
                        <button type="button" className="btn btn--primary btn--sm" disabled={saving || !changes.length} onClick={() => void save()}>
                            {saving ? L('Guardando…', 'Saving…') : L('Guardar como revisión del To-Be', 'Save as To-Be revision')}
                        </button>
                        <button type="button" className="btn btn--secondary btn--sm" disabled={saving} onClick={() => setDraft(null)}>
                            {L('Descartar', 'Discard')}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}
