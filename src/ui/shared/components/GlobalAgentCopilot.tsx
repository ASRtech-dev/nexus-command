// ============================================================
// Nexus Command — Global Agentic AI Copilot (Tool Trace + HITL)
// Dockable Deep Ocean Workspace · Visible RAG Citations & PII Proof
// Available across all modules; optionally routes via n8n WF-D1
// ============================================================

import React, { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
    Bot,
    X,
    PanelRight,
    Minimize2,
    Copy,
    Check,
    ShieldCheck,
    BookOpen,
    Hand,
    Send,
} from 'lucide-react';
import { copilotApi, type CopilotAgentReply, type CopilotProposedAction } from '../../../api/http-client';
import { useUIStore } from '../../../domain/ui/ui-store';
import { useTranslation } from '../../../i18n/I18nContext';
import { MarkdownRenderer } from './MarkdownRenderer';
import { useConfirm } from './ConfirmDialog';

interface CopilotTurn {
    id: string;
    prompt: string;
    reply: CopilotAgentReply;
}

export function GlobalAgentCopilot() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const confirmAction = useConfirm();
    const { t, language } = useTranslation();
    const { activeClientId, activeProcessId, setActiveProcessId, setReportsMode } = useUIStore();

    const [open, setOpen] = useState(false);
    const [docked, setDocked] = useState(false);
    const [prompt, setPrompt] = useState('');
    const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
    const [scopedHistory, setScopedHistory] = useState<{
        scope: string;
        turns: CopilotTurn[];
    }>({ scope: '', turns: [] });
    const [scopedExecSummary, setScopedExecSummary] = useState<{
        scope: string;
        summary: string;
        isWarning: boolean;
    } | null>(null);

    const scopeKey = `${activeClientId ?? ''}:${activeProcessId ?? ''}`;
    const scopeRef = useRef(scopeKey);
    const scrollRef = useRef<HTMLDivElement | null>(null);

    useEffect(() => {
        scopeRef.current = scopeKey;
    }, [scopeKey]);

    const turns = scopedHistory.scope === scopeKey ? scopedHistory.turns : [];
    const lastExecSummary = scopedExecSummary?.scope === scopeKey ? scopedExecSummary : null;

    // Resolve friendly context names from existing React Query cache without extra API calls
    const cachedClients = queryClient.getQueryData<Array<{ id: string; name: string }>>(['crm', 'clients']) ?? [];
    const cachedProcesses =
        queryClient.getQueryData<Array<{ id: string; name: string }>>(['crm', 'processes', activeClientId]) ??
        queryClient.getQueryData<Array<{ id: string; name: string }>>(['crm', 'processes', 'all']) ??
        [];
    const resolvedClientName = activeClientId
        ? cachedClients.find(c => c.id === activeClientId)?.name ?? null
        : null;
    const resolvedProcessName = activeProcessId
        ? cachedProcesses.find(p => p.id === activeProcessId)?.name ?? null
        : null;

    const contextLabel = resolvedProcessName
        ? `${resolvedClientName ? `${resolvedClientName} › ` : ''}${resolvedProcessName}`
        : resolvedClientName
          ? `${resolvedClientName} (Account)`
          : activeProcessId
            ? 'Process Context Active'
            : 'Portfolio Context';

    useEffect(() => {
        if (scrollRef.current && turns.length > 0) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [turns.length]);

    const queryMutation = useMutation({
        mutationFn: ({
            q,
            clientId,
            processId,
            viaWfD1,
        }: {
            q: string;
            clientId: string | null;
            processId: string | null;
            viaWfD1: boolean;
            scope: string;
        }) => copilotApi.query(q, clientId, processId, viaWfD1),
        onSuccess: (res, vars) => {
            if (vars.scope !== scopeRef.current) return;
            setScopedHistory(prev => ({
                scope: vars.scope,
                turns: [
                    ...(prev.scope === vars.scope ? prev.turns : []),
                    { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, prompt: vars.q, reply: res },
                ],
            }));
            setScopedExecSummary(null);
            setPrompt('');
            setOpen(true);
        },
        onError: err => {
            toast.error(err instanceof Error ? err.message : 'Agent Copilot unreachable');
        },
    });

    const executeMutation = useMutation({
        mutationFn: (action: CopilotProposedAction) => {
            const n8nKey =
                typeof sessionStorage !== 'undefined'
                    ? sessionStorage.getItem('nexus_n8n_api_key') || ''
                    : '';
            return copilotApi.executeAction(action.tool, action.params, n8nKey);
        },
        onSuccess: res => {
            const isWarning = res.status !== 'executed';
            setScopedExecSummary({ scope: scopeRef.current, summary: res.summary, isWarning });
            if (isWarning) {
                toast.warning(res.summary);
            } else {
                toast.success(res.summary);
            }
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            queryClient.invalidateQueries({ queryKey: ['automation', 'breakers'] });
            queryClient.invalidateQueries({ queryKey: ['reports', 'sealed'] });
            if (res.tool === 'optimize_process' && typeof res.result.to_be_process_id === 'string') {
                setActiveProcessId(res.result.to_be_process_id);
                navigate('/studio');
            } else if (res.tool === 'seal_roi_report') {
                setReportsMode('sealed');
                navigate('/reports');
            }
        },
        onError: err => {
            toast.error(err instanceof Error ? err.message : 'HITL action failed');
        },
    });

    const handleApproveAction = async (action: CopilotProposedAction) => {
        const isHighImpact =
            action.tool === 'seal_roi_report' ||
            action.tool === 'deploy_n8n_draft' ||
            action.tool === 'dispatch_war_room';
        const confirmed = await confirmAction({
            title: `Confirm HITL Action: ${action.label}`,
            message: `${action.description}${
                action.tool === 'seal_roi_report'
                    ? ' This permanently seals a SHA-256 append-only record in PostgreSQL.'
                    : ''
            }`,
            confirmLabel: 'Confirm & Execute',
            destructive: isHighImpact,
        });
        if (!confirmed) return;
        executeMutation.mutate(action);
    };

    const triggerCopilotQuery = (q: string) => {
        queryMutation.mutate({
            q,
            clientId: activeClientId,
            processId: activeProcessId,
            viaWfD1: true,
            scope: scopeKey,
        });
    };

    const handleSubmit = (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = prompt.trim();
        if (trimmed.length < 2) return;
        triggerCopilotQuery(trimmed);
    };

    const handleCopyMarkdown = async (turnId: string, text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedTurnId(turnId);
            setTimeout(() => setCopiedTurnId(prev => (prev === turnId ? null : prev)), 1800);
        } catch {
            toast.error('Clipboard access unavailable');
        }
    };

    return (
        <>
            {/* Floating Toggle Pill */}
            {!(open && docked) && (
                <button
                    type="button"
                    onClick={() => setOpen(prev => !prev)}
                    aria-expanded={open}
                    aria-controls="nexus-global-agent-drawer"
                    aria-label={open ? 'Close AI Agent' : 'Nexus AI Agent (HITL)'}
                    className="copilot-fab"
                >
                    {open ? <X size={15} aria-hidden="true" /> : <Bot size={15} color="var(--color-accent-primary)" aria-hidden="true" />}
                    <span>{open ? 'Close AI Agent' : 'Nexus AI Agent (HITL)'}</span>
                </button>
            )}

            {/* Agentic Drawer / Docked Side Workspace */}
            {open && (
                <section
                    id="nexus-global-agent-drawer"
                    aria-label="Nexus AI Agent Copilot"
                    className={`copilot-panel ${docked ? 'copilot-panel--docked' : ''}`}
                >
                    {/* Header */}
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '12px 14px',
                            background: 'var(--color-bg-tertiary)',
                            borderBottom: '1px solid var(--color-border)',
                            flexWrap: 'wrap',
                        }}
                    >
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <Bot size={16} color="var(--color-accent-primary)" style={{ flexShrink: 0 }} aria-hidden="true" />
                            <strong style={{ fontSize: '13.5px', whiteSpace: 'nowrap' }}>Nexus AI Copilot</strong>
                            <span
                                className="badge badge--primary"
                                style={{
                                    fontSize: '10px',
                                    maxWidth: '210px',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                }}
                                title={contextLabel}
                            >
                                {contextLabel}
                            </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                style={{ padding: '4px 7px' }}
                                onClick={() => setDocked(prev => !prev)}
                                title={docked ? 'Switch to floating popover' : 'Dock full-height side panel'}
                                aria-label={docked ? 'Undock AI Copilot' : 'Dock AI Copilot'}
                            >
                                {docked ? <Minimize2 size={13} /> : <PanelRight size={13} />}
                            </button>
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                style={{ padding: '4px 7px' }}
                                onClick={() => setOpen(false)}
                                aria-label="Close AI Copilot"
                            >
                                <X size={13} />
                            </button>
                        </div>
                    </div>

                    {/* Quick 1-Click Consulting Chips */}
                    <div
                        style={{
                            display: 'flex',
                            gap: '6px',
                            flexWrap: 'wrap',
                            padding: '10px 14px 4px',
                        }}
                    >
                        {[
                            { label: t('dashboard.chip_bottlenecks'), q: t('dashboard.chip_bottlenecks_prompt') },
                            { label: t('dashboard.chip_roi'), q: t('dashboard.chip_roi_prompt') },
                            { label: '⚡ Optimize & Draft n8n', q: 'Optimize this process As-Is to To-Be and prepare a safe n8n workflow draft' },
                        ].map(chip => (
                            <button
                                key={chip.label}
                                type="button"
                                className="btn btn--secondary btn--sm"
                                style={{ fontSize: '11px', padding: '3px 10px', borderRadius: '999px' }}
                                disabled={queryMutation.isPending}
                                onClick={() => triggerCopilotQuery(chip.q)}
                            >
                                {chip.label}
                            </button>
                        ))}
                    </div>

                    {/* Conversation Thread */}
                    <div
                        ref={scrollRef}
                        style={{
                            flex: 1,
                            overflowY: 'auto',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '12px',
                            padding: '10px 14px',
                        }}
                    >
                        {turns.length === 0 && !queryMutation.isPending && (
                            <div
                                className="text-xs text-muted"
                                style={{
                                    padding: '14px',
                                    background: 'var(--color-bg-tertiary)',
                                    borderRadius: 'var(--radius-md)',
                                    border: '1px solid var(--color-border-subtle)',
                                    lineHeight: 1.6,
                                }}
                            >
                                Ask about bottlenecks, ROI / 3Y NPV, discovery citations, or workflow drafts. Outbound prompts pass through the local 4-layer pseudonymization shield, and every proposed action requires your explicit HITL approval.
                            </div>
                        )}

                        {turns.map(turn => {
                            const { reply } = turn;
                            const piiEntries = Object.entries(reply.pii_redacted_counts ?? {}).filter(([, v]) => Number(v) > 0);
                            const piiTotal = piiEntries.reduce((sum, [, v]) => sum + Number(v), 0);
                            const isFallback = reply.mode.toLowerCase().includes('deterministic') || reply.mode.toLowerCase().includes('fallback');
                            const isInventory = reply.mode === 'rag_inventory';

                            return (
                                <React.Fragment key={turn.id}>
                                    {/* User Question Bubble */}
                                    <div className="copilot-msg--user">{turn.prompt}</div>

                                    {/* Structured AI Answer Card */}
                                    <div className="copilot-msg--ai">
                                        {/* Trust & Provenance Header */}
                                        <div
                                            style={{
                                                display: 'flex',
                                                justifyContent: 'space-between',
                                                alignItems: 'center',
                                                gap: '6px',
                                                flexWrap: 'wrap',
                                                paddingBottom: '8px',
                                                borderBottom: '1px solid var(--color-border-subtle)',
                                            }}
                                        >
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                                                <span className={`badge ${isFallback ? 'badge--warning' : 'badge--primary'}`} style={{ fontSize: '10px' }}>
                                                    {isInventory
                                                        ? (language === 'es' ? 'Datos del índice' : 'Knowledge index')
                                                        : isFallback
                                                            ? (language === 'es' ? 'Resumen de evidencia' : 'Evidence summary')
                                                            : 'Copilot'}
                                                </span>
                                                {!isInventory && <span
                                                    className="badge badge--success"
                                                    style={{ fontSize: '10px', gap: '4px' }}
                                                    title={
                                                        piiEntries.length > 0
                                                            ? piiEntries.map(([k, v]) => `${k}: ${v}`).join(' · ')
                                                            : 'No PII entities detected in prompt'
                                                    }
                                                >
                                                    <ShieldCheck size={11} aria-hidden="true" />
                                                    {piiTotal} PII shielded
                                                    {piiEntries.length > 0 && ` (${piiEntries.map(([k, v]) => `${k}:${v}`).join(', ')})`}
                                                </span>}
                                            </div>

                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                style={{ padding: '2px 7px', fontSize: '10.5px' }}
                                                onClick={() => void handleCopyMarkdown(turn.id, reply.answer_markdown)}
                                            >
                                                {copiedTurnId === turn.id ? <Check size={11} /> : <Copy size={11} />}
                                                {copiedTurnId === turn.id ? 'Copied' : 'Copy'}
                                            </button>
                                        </div>

                                        {/* Grounded Answer */}
                                        <MarkdownRenderer
                                            content={reply.answer_markdown}
                                            theme="dark"
                                            className="markdown-renderer--compact"
                                        />

                                        {/* Grounding chips: [S#] markers validated server-side against retrieved sources */}
                                        {reply.citations.length > 0 && (
                                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', fontSize: '10px' }}>
                                                {(reply.grounding?.cited_source_ids ?? []).length > 0 ? (
                                                    <>
                                                        <span className="text-muted">Grounded in</span>
                                                        {(reply.grounding?.cited_source_ids ?? []).map(sid => {
                                                            const src = reply.citations.find(c => c.source_id === sid);
                                                            return (
                                                                <span
                                                                    key={sid}
                                                                    className="badge badge--primary"
                                                                    style={{ fontSize: '9.5px' }}
                                                                    title={src ? `${src.filename ?? ''} ${src.citation ?? ''}`.trim() : sid}
                                                                >
                                                                    {sid}
                                                                </span>
                                                            );
                                                        })}
                                                    </>
                                                ) : (
                                                    <span className="text-muted">No source markers in this answer — verify against the sources below.</span>
                                                )}
                                            </div>
                                        )}

                                        {/* Visible RAG Citations Panel (Surfacing Existing API Data) */}
                                        {reply.citations.length > 0 && (
                                            <details
                                                style={{
                                                    padding: '8px 10px',
                                                    background: 'rgba(6, 14, 24, 0.5)',
                                                    borderRadius: 'var(--radius-sm)',
                                                    border: '1px solid var(--color-border-subtle)',
                                                    fontSize: '11px',
                                                }}
                                            >
                                                <summary style={{ cursor: 'pointer', fontWeight: 700, color: 'var(--color-accent-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <BookOpen size={12} aria-hidden="true" />
                                                    {language === 'es' ? 'Fragmentos recuperados' : 'Retrieved fragments'} ({reply.citations.length})
                                                </summary>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' }}>
                                                    {reply.citations.map((cit, idx) => (
                                                        <div key={`${cit.filename ?? 'src'}-${idx}`} className="copilot-citation">
                                                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                                                                <strong style={{ color: 'var(--color-text-primary)' }}>
                                                                    {cit.source_id && (
                                                                        <span className="badge badge--primary" style={{ fontSize: '9.5px', marginRight: '4px' }}>
                                                                            {cit.source_id}
                                                                        </span>
                                                                    )}
                                                                    {cit.filename || 'Discovery Document'}
                                                                </strong>
                                                                <span className="badge badge--primary tabular-nums" style={{ fontSize: '9.5px' }}>
                                                                    {cit.citation ? `${cit.citation} · ` : ''}
                                                                    {typeof cit.similarity === 'number' ? `sim ${cit.similarity.toFixed(2)}` : 'grounded'}
                                                                </span>
                                                            </div>
                                                            {cit.excerpt && (
                                                                <div className="text-xs text-muted" style={{ marginTop: '4px', lineHeight: 1.45 }}>
                                                                    “{cit.excerpt}”
                                                                </div>
                                                            )}
                                                        </div>
                                                    ))}
                                                </div>
                                            </details>
                                        )}

                                        {/* Governed HITL Action Buttons */}
                                        {reply.proposed_actions.length > 0 && (
                                            <div
                                                style={{
                                                    padding: '10px',
                                                    background: 'rgba(0, 80, 141, 0.16)',
                                                    borderRadius: 'var(--radius-md)',
                                                    border: '1px solid rgba(140, 203, 233, 0.3)',
                                                }}
                                            >
                                                <div style={{ fontSize: '11px', fontWeight: 700, color: 'var(--color-accent-primary)', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                                    <Hand size={12} aria-hidden="true" />
                                                    Human-in-the-Loop (HITL) — Approve Action to Execute
                                                </div>
                                                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                                                    {reply.proposed_actions.map(action => (
                                                        <button
                                                            key={action.tool}
                                                            type="button"
                                                            className="btn btn--secondary btn--sm"
                                                            style={{
                                                                justifyContent: 'space-between',
                                                                textAlign: 'left',
                                                                width: '100%',
                                                                fontSize: '12px',
                                                            }}
                                                            disabled={executeMutation.isPending}
                                                            onClick={() => void handleApproveAction(action)}
                                                            title={action.description}
                                                        >
                                                            <span>{action.label}</span>
                                                            <span style={{ fontSize: '10.5px', color: 'var(--color-accent-primary)', fontWeight: 700 }}>
                                                                ▶ Approve
                                                            </span>
                                                        </button>
                                                    ))}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </React.Fragment>
                            );
                        })}

                        {queryMutation.isPending && (
                            <div
                                className="text-xs text-muted"
                                style={{
                                    padding: '10px 12px',
                                    background: 'var(--color-bg-tertiary)',
                                    borderRadius: 'var(--radius-md)',
                                    border: '1px solid var(--color-border-subtle)',
                                }}
                            >
                                {language === 'es' ? 'Consultando la evidencia...' : 'Checking the evidence...'}
                            </div>
                        )}

                        {lastExecSummary && (
                            <div
                                className={`alert ${lastExecSummary.isWarning ? 'alert--warning' : 'alert--success'}`}
                                style={{ marginBottom: 0, fontSize: '12px', fontWeight: 600 }}
                            >
                                {lastExecSummary.isWarning ? '⚠️' : '✅'} {lastExecSummary.summary}
                            </div>
                        )}
                    </div>

                    {/* Input Form */}
                    <form
                        onSubmit={handleSubmit}
                        style={{
                            display: 'flex',
                            gap: '8px',
                            padding: '10px 14px',
                            borderTop: '1px solid var(--color-border)',
                            background: 'var(--color-bg-tertiary)',
                        }}
                    >
                        <input
                            type="text"
                            className="form-input"
                            aria-label="Ask Nexus AI Copilot"
                            value={prompt}
                            onChange={e => setPrompt(e.target.value)}
                            placeholder={t('dashboard.ai_placeholder')}
                            style={{ flex: 1, fontSize: '12.5px', background: 'var(--color-bg-primary)' }}
                        />
                        <button
                            type="submit"
                            className="btn btn--primary btn--sm"
                            disabled={queryMutation.isPending || prompt.trim().length < 2}
                        >
                            <Send size={12} aria-hidden="true" />
                            {queryMutation.isPending ? '...' : t('dashboard.ai_button')}
                        </button>
                    </form>
                </section>
            )}
        </>
    );
}
