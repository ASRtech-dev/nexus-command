import { useId, useState } from 'react';
import { ChevronDown, ScanSearch, Search, ShieldCheck } from 'lucide-react';
import { useTranslation } from '../../i18n/I18nContext';
import { InfoPopover } from '../shared/components/InfoPopover';
import { PiiFirewallSandbox } from './PiiFirewallSandbox';
import './discovery-utility-tools.css';

export type UtilityTab = 'rag' | 'gap' | 'privacy';

interface RagHit {
    chunk_id: string;
    filename: string;
    citation: string;
    similarity: number;
    content: string;
}

interface GapHunterResult {
    client_id: string;
    process_id?: string | null;
    verification_mode: string;
    documents_analyzed: number;
    discarded_unanchored_quotes: number;
    contradictions: Array<{ topic: string; detail: string }>;
    missing_data_gaps: string[];
    followup_questions: Array<{ target_role: string; question: string; why_it_matters?: string }>;
}

interface DiscoveryUtilityToolsProps {
    clientId: string;
    clientName: string;
    clientBlocklist: string[];
    docsCount: number;
    ragQuery: string;
    onRagQueryChange: (value: string) => void;
    ragPending: boolean;
    ragHits?: RagHit[];
    onRunRagSearch: () => void;
    gapPending: boolean;
    gapResult?: GapHunterResult;
    /** Tool to open when the toolbox is shown. */
    initialTool?: UtilityTab | null;
    onRunGapHunter: () => void;
    /** Selected process: Gap Hunter then only compares the evidence linked to it. */
    processId?: string | null;
    processName?: string | null;
}

export function DiscoveryUtilityTools({
    clientId,
    clientName,
    clientBlocklist,
    docsCount,
    ragQuery,
    onRagQueryChange,
    ragPending,
    ragHits,
    onRunRagSearch,
    gapPending,
    gapResult,
    onRunGapHunter,
    initialTool,
    processId = null,
    processName = null,
}: DiscoveryUtilityToolsProps) {
    const { language } = useTranslation();
    const es = language === 'es';
    const [activeTool, setActiveTool] = useState<UtilityTab | null>(initialTool ?? null);
    const panelId = useId();

    const toggleTool = (tool: UtilityTab) => {
        setActiveTool(prev => (prev === tool ? null : tool));
    };

    const activeGapResult = gapResult
        && gapResult.client_id === clientId
        && (gapResult.process_id ?? null) === processId
        ? gapResult
        : undefined;

    return (
        <div className="discovery-tools" aria-label={es ? 'Herramientas auxiliares de Discovery' : 'Discovery utility tools'}>
            <div className="discovery-tools__bar">
                {/* 1. RAG Search */}
                <div className={`discovery-tool-tab ${activeTool === 'rag' ? 'discovery-tool-tab--active' : ''}`}>
                    <div className="discovery-tool-tab__left">
                        <button
                            type="button"
                            className="discovery-tool__toggle"
                            aria-expanded={activeTool === 'rag'}
                            aria-controls={panelId}
                            onClick={() => toggleTool('rag')}
                        >
                            <span className="discovery-tool__icon discovery-tool__icon--rag" aria-hidden="true">
                                <Search size={14} />
                            </span>
                            <span className="discovery-tool__title">RAG Search</span>
                            <span className="badge badge--neutral tabular-nums" style={{ fontSize: '10px' }}>{docsCount}</span>
                        </button>
                        <InfoPopover
                            label={es ? 'Ayuda sobre RAG Search' : 'Help for RAG Search'}
                            title="RAG Search"
                            body={es
                                ? 'Busca fragmentos relevantes en todos los documentos pseudonimizados de esta empresa con el índice configurado (vectorial pgvector + palabras clave). Si usas embeddings de un proveedor, la consulta se envía seudonimizada.'
                                : 'Searches relevant passages across this company’s pseudonymized documents with the configured index (pgvector embeddings + lexical match). If you use a provider’s embeddings, the query is sent pseudonymized.'}
                        />
                    </div>
                    <button
                        type="button"
                        className={`discovery-tool__chevron ${activeTool === 'rag' ? 'discovery-tool__chevron--open' : ''}`}
                        aria-label={activeTool === 'rag' ? 'Collapse RAG Search' : 'Expand RAG Search'}
                        aria-expanded={activeTool === 'rag'}
                        aria-controls={panelId}
                        onClick={() => toggleTool('rag')}
                    >
                        <ChevronDown size={14} aria-hidden="true" />
                    </button>
                </div>

                {/* 2. Gap Hunter */}
                <div className={`discovery-tool-tab ${activeTool === 'gap' ? 'discovery-tool-tab--active' : ''}`}>
                    <div className="discovery-tool-tab__left">
                        <button
                            type="button"
                            className="discovery-tool__toggle"
                            aria-expanded={activeTool === 'gap'}
                            aria-controls={panelId}
                            onClick={() => toggleTool('gap')}
                        >
                            <span className="discovery-tool__icon discovery-tool__icon--gap" aria-hidden="true">
                                <ScanSearch size={14} />
                            </span>
                            <span className="discovery-tool__title">Gap Hunter</span>
                        </button>
                        <InfoPopover
                            label={es ? 'Ayuda sobre Gap Hunter' : 'Help for Gap Hunter'}
                            title="Gap Hunter"
                            body={es
                                ? 'Cruza todos los documentos subidos de la empresa para detectar discrepancias ≥35% en volúmenes o tiempos, señalar qué métricas siguen con valores por defecto y sugerir preguntas por rol.'
                                : 'Cross-checks all uploaded company documents to flag ≥35% volume or time discrepancies, highlight metrics using default estimates, and suggest role-based follow-up questions.'}
                        />
                    </div>
                    <button
                        type="button"
                        className={`discovery-tool__chevron ${activeTool === 'gap' ? 'discovery-tool__chevron--open' : ''}`}
                        aria-label={activeTool === 'gap' ? 'Collapse Gap Hunter' : 'Expand Gap Hunter'}
                        aria-expanded={activeTool === 'gap'}
                        aria-controls={panelId}
                        onClick={() => toggleTool('gap')}
                    >
                        <ChevronDown size={14} aria-hidden="true" />
                    </button>
                </div>

                {/* 3. Privacy sandbox */}
                <div className={`discovery-tool-tab ${activeTool === 'privacy' ? 'discovery-tool-tab--active' : ''}`}>
                    <div className="discovery-tool-tab__left">
                        <button
                            type="button"
                            className="discovery-tool__toggle"
                            aria-expanded={activeTool === 'privacy'}
                            aria-controls={panelId}
                            onClick={() => toggleTool('privacy')}
                        >
                            <span className="discovery-tool__icon discovery-tool__icon--privacy" aria-hidden="true">
                                <ShieldCheck size={14} />
                            </span>
                            <span className="discovery-tool__title">Privacy sandbox</span>
                        </button>
                        <InfoPopover
                            align="end"
                            label={es ? 'Ayuda sobre Privacy sandbox' : 'Help for Privacy sandbox'}
                            title="Privacy sandbox"
                            body={es
                                ? 'Prueba de pseudonimización reversible y minimización de datos (RGPD Art. 4(5) / Art. 32). EgressGuard valida formatos estructurados y blocklist, no nombres libres arbitrarios. Con Dry-Run no sale nada a IA.'
                                : 'Proof of reversible pseudonymization and data minimization (GDPR Art. 4(5) / Art. 32). EgressGuard checks structured formats and blocklist, not arbitrary free-text names. With Dry-Run nothing leaves the server.'}
                        />
                    </div>
                    <button
                        type="button"
                        className={`discovery-tool__chevron ${activeTool === 'privacy' ? 'discovery-tool__chevron--open' : ''}`}
                        aria-label={activeTool === 'privacy' ? 'Collapse Privacy sandbox' : 'Expand Privacy sandbox'}
                        aria-expanded={activeTool === 'privacy'}
                        aria-controls={panelId}
                        onClick={() => toggleTool('privacy')}
                    >
                        <ChevronDown size={14} aria-hidden="true" />
                    </button>
                </div>
            </div>

            {activeTool === 'rag' && (
                <section id={panelId} className="discovery-tool__panel" aria-label="RAG Search">
                    <form
                        className="discovery-tool__search-row"
                        onSubmit={event => {
                            event.preventDefault();
                            if (ragQuery.trim().length >= 2) onRunRagSearch();
                        }}
                    >
                        <input
                            className="form-input"
                            value={ragQuery}
                            onChange={e => onRagQueryChange(e.target.value)}
                            placeholder={es
                                ? 'Buscar cuellos de botella, herramientas, citas o tiempos…'
                                : 'Search client bottlenecks, tools, SLA citations...'}
                        />
                        <button
                            type="submit"
                            className="btn btn--secondary btn--sm"
                            disabled={ragPending || ragQuery.trim().length < 2}
                        >
                            {ragPending ? (es ? 'Buscando…' : 'Searching…') : (es ? 'Buscar' : 'Search')}
                        </button>
                    </form>

                    {ragHits && (
                        <div className="discovery-tool__hits">
                            {ragHits.length === 0 ? (
                                <div className="text-xs text-muted">
                                    {es ? 'No se encontraron fragmentos coincidentes.' : 'No matching chunks found yet.'}
                                </div>
                            ) : (
                                ragHits.map(hit => (
                                    <div key={hit.chunk_id} className="discovery-tool__hit">
                                        <div className="discovery-tool__hit-head">
                                            <strong>{hit.filename} ({hit.citation})</strong>
                                            <span className="badge badge--informs">sim {hit.similarity}</span>
                                        </div>
                                        <div className="text-muted">{hit.content}</div>
                                    </div>
                                ))
                            )}
                        </div>
                    )}
                </section>
            )}

            {activeTool === 'gap' && (
                <section id={panelId} className="discovery-tool__panel" aria-label="Gap Hunter">
                    <div className="discovery-tool__gap-head">
                        <p className="text-xs text-muted" style={{ margin: 0 }}>
                            {es
                                ? 'Comprueba si hay cifras contradictorias entre áreas o datos base estimados antes de calcular el ROI.'
                                : 'Check for conflicting figures across teams or default baseline estimates before modeling ROI.'}
                            {' '}
                            <strong>
                                {processId
                                    ? es
                                        ? `Alcance: documentos vinculados a ${processName ?? 'este proceso'}.`
                                        : `Scope: documents linked to ${processName ?? 'this process'}.`
                                    : es
                                        ? 'Alcance: toda la empresa (selecciona un proceso para acotarlo).'
                                        : 'Scope: whole company (select a process to narrow it).'}
                            </strong>
                        </p>
                        <button
                            type="button"
                            className="btn btn--primary btn--sm"
                            disabled={!clientId || gapPending}
                            onClick={onRunGapHunter}
                        >
                            {gapPending
                                ? es ? 'Analizando…' : 'Analyzing…'
                                : es ? 'Ejecutar Gap Hunter' : 'Run Gap Hunter'}
                        </button>
                    </div>

                    {activeGapResult && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginTop: '12px' }}>
                            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                                <span className={`badge ${activeGapResult.verification_mode === 'gemini_quote_verified' ? 'badge--success' : 'badge--neutral'}`}>
                                    {activeGapResult.verification_mode === 'gemini_quote_verified'
                                        ? es ? 'Verificado por cita (IA)' : 'Quote-verified (AI)'
                                        : es ? 'Análisis determinista' : 'Deterministic check'}
                                </span>
                                <span className="text-xs text-muted">
                                    {activeGapResult.documents_analyzed} {es ? 'documento(s)' : 'document(s)'}
                                    {activeGapResult.discarded_unanchored_quotes > 0
                                        ? ` · ${activeGapResult.discarded_unanchored_quotes} ${es ? 'cita(s) no verificadas descartadas' : 'unanchored quote(s) discarded'}`
                                        : ''}
                                </span>
                            </div>

                            {activeGapResult.contradictions.length > 0 && (
                                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'rgba(239, 68, 68, 0.08)', border: '1px solid rgba(239, 68, 68, 0.3)' }}>
                                    <strong className="text-xs" style={{ color: '#f87171' }}>
                                        {es ? 'Contradicciones detectadas' : 'Contradictions detected'} ({activeGapResult.contradictions.length})
                                    </strong>
                                    {activeGapResult.contradictions.map((c, idx) => (
                                        <div key={idx} className="text-xs" style={{ marginTop: 6 }}>
                                            <strong>{c.topic}:</strong> {c.detail}
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="discovery-tool__gap-grid">
                                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}>
                                    <strong className="text-xs">
                                        {es ? 'Datos operativos faltantes' : 'Missing operational data'} ({activeGapResult.missing_data_gaps.length})
                                    </strong>
                                    <ul style={{ margin: '6px 0 0 16px', padding: 0, fontSize: 12 }}>
                                        {activeGapResult.missing_data_gaps.map((g, i) => (
                                            <li key={i} style={{ marginBottom: 4 }}>{g}</li>
                                        ))}
                                    </ul>
                                </div>
                                <div style={{ padding: '10px 12px', borderRadius: 'var(--radius-md)', background: 'var(--color-bg-tertiary)', border: '1px solid var(--color-border)' }}>
                                    <strong className="text-xs">
                                        {es ? 'Preguntas sugeridas por rol' : 'Suggested follow-up questions'} ({activeGapResult.followup_questions.length})
                                    </strong>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
                                        {activeGapResult.followup_questions.map((q, i) => (
                                            <div key={i} className="text-xs" style={{ paddingBottom: 6, borderBottom: '1px solid var(--color-border)' }}>
                                                <span className="badge badge--informs" style={{ fontSize: 9.5, marginRight: 6 }}>{q.target_role}</span>
                                                <strong>{q.question}</strong>
                                                {q.why_it_matters && <div className="text-muted" style={{ marginTop: 2 }}>{q.why_it_matters}</div>}
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        </div>
                    )}
                </section>
            )}

            {activeTool === 'privacy' && (
                <section id={panelId} className="discovery-tool__panel" aria-label="Privacy sandbox">
                    <PiiFirewallSandbox
                        key={clientId}
                        clientName={clientName}
                        clientBlocklist={clientBlocklist}
                    />
                </section>
            )}
        </div>
    );
}
