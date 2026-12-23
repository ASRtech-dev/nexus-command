// ============================================================
// Nexus Command — Phase 3: AI Process Studio, 17 Methodologies,
// Multimodal Discovery RAG, Process Generator & Local n8n Hub
// ============================================================

import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { getProcessTrack } from '../../domain/process/process-stage';
import { useLocation, useNavigate } from 'react-router-dom';
import { deriveProcessArchitecture } from '../../domain/process/process-architecture';
import { normalizeGraph } from '../../domain/process/to-be-graph';
import { processTrace } from '../../api/shared/process-trace';
import { syncServerGate } from '../../api/releases/server-gate-sync';
import { ArchivedProcessRevision } from './ArchivedProcessRevision';
import { ProcessArchitectureView } from '../architecture/ProcessArchitectureView';
import { ProcessTracePanel } from './ProcessTracePanel';
import {
    AlertTriangle,
    ArrowRight,
    BarChart3,
    BookOpen,
    Boxes,
    Briefcase,
    Calculator,
    CheckCircle2,
    ChevronDown,
    ClipboardCheck,
    Code2,
    Copy,
    DollarSign,
    Download,
    ExternalLink,
    FileAudio,
    FileText,
    Flame,
    FlaskConical,
    FolderCheck,
    Gauge,
    GitBranch,
    History,
    Layers,
    Link2,
    Lock,
    MessageSquareText,
    Play,
    Send,
    ShieldAlert,
    ShieldCheck,
    SlidersHorizontal,
    Sparkles,
    Target,
    TrendingUp,
    UploadCloud,
    Wand2,
    Workflow,
    Wrench,
    X,
} from 'lucide-react';
import { StudioProcessPicker } from './StudioProcessPicker';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
    ResponsiveContainer,
    BarChart,
    Bar,
    XAxis,
    YAxis,
    Tooltip,
    CartesianGrid,
} from 'recharts';
import {
    automationApi,
    crmApi,
    ingestionApi,
    intelligenceApi,
    sealedReportsApi,
    type StepRedesignItem,
} from '../../api/http-client';
import { AsIsDraftPanel } from './AsIsDraftPanel';
import { StepRedesignTable } from './StepRedesignTable';
import { useUIStore } from '../../domain/ui/ui-store';
import { useProgram } from '../../domain/program/program-context';
import { useAuth } from '../../domain/auth/auth-context';
import { ProgramService, TeamService } from '../../api/roadmap/program-team-service';
import { InitiativeService } from '../../api/roadmap/initiative-service';
import { ArchNodeService, ArchEdgeService } from '../../api/architecture/architecture-service';
import { RiskService, MitigationService } from '../../api/risks/risk-service';
import { ReleaseService, CriterionService } from '../../api/releases/release-service';
import { CRITERION_CATEGORIES, type CriterionCategory } from '../../domain/releases/entities';
import { formatCurrency, offsetIsoDate, type ID } from '../../domain/shared/types';
import { useTranslation } from '../../i18n/I18nContext';
import { MarkdownRenderer } from '../shared/components/MarkdownRenderer';
import { useConfirm } from '../shared/components/ConfirmDialog';
import {
    ProcessFlowCanvas,
    type ProcessGraphNode,
    type ProcessGraphEdge,
    type ProcessMapExtraView,
} from './ProcessFlowCanvas';
import { ServiceBlueprintView } from '../shared/process-maps/ServiceBlueprintView';
import { VsmYamazumiView } from '../shared/process-maps/VsmYamazumiView';
import { AsIsToBeCompareView } from '../shared/process-maps/AsIsToBeCompareView';
import { ToBeWorkbench } from './ToBeWorkbench';
import { ProcessDocuments } from './ProcessDocuments';
import { findAsIsFor, findLinkedToBe } from '../../domain/process/process-lineage';
import { DEFAULT_STAGE, STAGE_TAB, StudioJourney, StudioJourneyIntake, STUDIO_SOP_ANCHOR, type StudioStage, type StudioTab } from './StudioJourney';
import { StudioOverview, StudioProcessContext } from './StudioOverview';
import { StudioStageFacts } from './StudioStageFacts';
import { CurrentMapVersions } from './CurrentMapVersions';
import { StudioStageIntro } from './StudioStageIntro';
import { ToBeApprovalCard } from './ToBeApprovalCard';
import { StudioSidePanel } from './StudioSidePanel';
import { ProcessHistoryPanel } from './ProcessHistoryPanel';
import type { UtilityTab } from './DiscoveryUtilityTools';
import { SipocRaciView } from '../shared/process-maps/SipocRaciView';
import type { MapEdgeItem, MapNodeItem, ProcessAnalysisOverlay } from '../shared/process-maps/types';
import { DiscoveryUtilityTools } from './DiscoveryUtilityTools';
import { ImplementationPanel } from './ImplementationPanel';
import { InfoPopover } from '../shared/components/InfoPopover';
import './discovery-workspace.css';
import './methodologies-panel.css';
import './to-be-workspace.css';


const TIER_COLORS: Record<string, string> = {
    ELIMINATE: '#ef4444',
    SIMPLIFY_STANDARDIZE: '#f59e0b',
    KEEP_MANUAL: '#94a3b8',
    HUMAN_IN_THE_LOOP: '#8b5cf6',
    AUTOMATE_DETERMINISTIC: '#10b981',
    AUTOMATE_AI_AGENT: '#06b6d4',
};

const QUADRANT_COLORS: Record<string, string> = {
    QUICK_WIN: '#10b981',
    STRATEGIC_BET: '#6366f1',
    FILL_IN: '#0ea5e9',
    DEFER_AVOID: '#94a3b8',
};

function triggerJsonDownload(data: unknown, filename: string) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}

export function ProcessStudioPage() {
    const navigate = useNavigate();
    const { t, language } = useTranslation();
    const { currentUser, authMode } = useAuth();
    const confirmAction = useConfirm();
    const { setSelectedProgramId } = useProgram();
    const queryClient = useQueryClient();
    const { activeClientId, lockedCompanyId, setActiveClientId, activeProcessId, setActiveProcessId, setReportsMode } = useUIStore();
    const { state, search, key: locationKey } = useLocation();
    const commercialMode = authMode === 'backend_jwt' && currentUser.role === 'admin'
        && new URLSearchParams(search).get('commercial') === '1';
    const [tab, setTabState] = useState<StudioTab>(() => {
        if (state?.studioTab === 'discovery' || state?.studioTab === 'methodologies' || state?.studioTab === 'generator') return state.studioTab;
        // Studio opens on the overview of the selected process.
        return 'overview';
    });
    // Each journey station is its own screen; several stations share one tab (e.g. design, approval, SOP).
    const [stageView, setStageView] = useState<StudioStage | null>(null);
    const setTab = useCallback((next: StudioTab) => {
        setStageView(null);
        setTabState(next);
    }, []);
    const openStage = useCallback((next: StudioStage) => {
        setTabState(STAGE_TAB[next]);
        setStageView(next);
    }, []);
    const stage: StudioStage = stageView && STAGE_TAB[stageView] === tab ? stageView : DEFAULT_STAGE[tab];
    // Back/Continue buttons sit at the end of a stage: show the next stage from its top.
    const continueTo = useCallback((next: StudioStage) => {
        openStage(next);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }, [openStage]);
    const [banner, setBanner] = useState<string | null>(null);
    // Files uploaded while starting a new process: the only ones shown until it is created.
    const [newProcessDocIds, setNewProcessDocIds] = useState<string[]>([]);
    // Discovery tab state
    const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
    // Several files are ingested one after another: n of total while it runs.
    const [ingestProgress, setIngestProgress] = useState<{ done: number; total: number } | null>(null);
    const [pasteNotes, setPasteNotes] = useState('');
    const [useLlmIngest, setUseLlmIngest] = useState(true);
    const [ragQuery, setRagQuery] = useState('');
    const [diagTool, setDiagTool] = useState<'catalog' | 'storyteller' | 'math' | null>(null);
    const [toBeTool, setToBeTool] = useState<'diagrams' | 'governance' | 'n8n' | null>(null);
    const [publishSystems, setPublishSystems] = useState(false);
    const [publishRisks, setPublishRisks] = useState(false);
    const [publishGate, setPublishGate] = useState(false);
    const [publishingGovernance, setPublishingGovernance] = useState(false);
    const [mapScope, setMapScope] = useState<'active' | 'baseline'>('active');
    // Secondary content in a right-hand drawer: tools that never change the process, and its history.
    const [sidePanel, setSidePanel] = useState<'toolbox' | 'history' | 'linked' | null>(null);
    const [toolboxTool, setToolboxTool] = useState<UtilityTab | null>(null);
    // Anchor to scroll to after a journey station switches tab (e.g. the SOP section).
    const [pendingAnchor, setPendingAnchor] = useState<string | null>(null);
    useEffect(() => {
        if (!pendingAnchor) return;
        // The target section may render only after the process and its documents load: retry briefly,
        // then scroll once more after layout settles.
        let tries = 0;
        let settle: number | undefined;
        const timer = window.setInterval(() => {
            const el = document.getElementById(pendingAnchor);
            tries += 1;
            if (el || tries > 20) {
                window.clearInterval(timer);
                el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                settle = window.setTimeout(() => {
                    document.getElementById(pendingAnchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    setPendingAnchor(null);
                }, 700);
            }
        }, 150);
        return () => {
            window.clearInterval(timer);
            if (settle) window.clearTimeout(settle);
        };
    }, [pendingAnchor, tab, stage]);
    const [lastFactoryTrigger, setLastFactoryTrigger] = useState<{
        processId: string;
        forwarded: boolean;
        detail: string;
        requestedAt: string;
    } | null>(null);
    const [downloadingDraftJson, setDownloadingDraftJson] = useState(false);
    const [candidateNames, setCandidateNames] = useState<Record<string, string>>({});
    // CFO Sensitivity Controls (E3) + As-Is vs. To-Be Diff snapshot (E1)
    const [consultantRate, setConsultantRate] = useState<number>(65);
    const [scenarioMult, setScenarioMult] = useState<number>(1.0);
    const [lastOptimization, setLastOptimization] = useState<{
        toBeName: string;
        eliminatedSteps: string[];
        beforeOpiP: number;
        afterOpiP: number;
        leadTimeReductionPct: number;
        annualSavings: number;
        monthlyHours: number;
        mode: string;
        stepRedesign: StepRedesignItem[];
    } | null>(null);

    // Compiler preview state scoped by client:process so switching context never renders stale output
    const [compilerPreview, setCompilerPreview] = useState<{
        scopeKey: string;
        title: string;
        output: string;
    } | null>(null);

    // SOW Human Review Modal state (A2: pending_review before SHA-256 sealing)
    const sowDialogRef = useRef<HTMLDialogElement | null>(null);
    const sowTitleId = useId();
    const [sowEditMode, setSowEditMode] = useState(false);
    const [sowDraft, setSowDraft] = useState<{
        processId: string;
        title: string;
        contentMarkdown: string;
        llmNarrativeUsed: boolean;
        llmRejected: boolean;
        rejectionReasons: string[];
        detail: string;
    } | null>(null);

    const clientsQuery = useQuery({
        queryKey: ['crm', 'clients'],
        queryFn: () => crmApi.listClients(),
    });
    const clients = clientsQuery.data ?? [];
    // Shared company context (useUIStore). No silent fallback to clients[0]: without a valid active
    // company Studio asks the user to choose one before touching processes or documents.
    const selectedClient = clients.find(c => c.id === activeClientId) ?? null;
    const selectedClientId = selectedClient?.id ?? null;

    // Company context changed (Studio selector or any other screen): drop per-company drafts and
    // previews so nothing from the previous company leaks into the new one. Persisted data is untouched.
    // React "adjust state on change" pattern, no effect needed.
    const [draftsClientId, setDraftsClientId] = useState<string | null>(selectedClientId);
    if (draftsClientId !== selectedClientId) {
        setDraftsClientId(selectedClientId);
        setBanner(null);
        setSelectedFiles([]);
        setPasteNotes('');
        setRagQuery('');
        setCandidateNames({});
        setLastOptimization(null);
        setCompilerPreview(null);
        setSowDraft(null);
        setSowEditMode(false);
    }

    const processesQuery = useQuery({
        queryKey: ['crm', 'processes', selectedClientId],
        queryFn: () => crmApi.listProcesses(selectedClientId!),
        enabled: Boolean(selectedClientId),
    });
    const processes = (processesQuery.data ?? []).filter(process => process.client_id === selectedClientId);
    const linkedParams = new URLSearchParams(search);
    const linkedProcessId = linkedParams.get('process');
    const linkedRevision = Number(linkedParams.get('revision'));
    const linkedTab = new URLSearchParams(search).get('tab');
    const linkedProcess = processes.find(process => process.id === linkedProcessId);
    const requestedHistory = Boolean(linkedProcess && Number.isSafeInteger(linkedRevision)
        && linkedRevision > 0 && linkedRevision !== (linkedProcess.graph_revision ?? 1));
    const handledProcessLink = useRef<string | null>(null);
    const [resolvedProcessLink, setResolvedProcessLink] = useState<{ key: string; historical: boolean } | null>(null);
    useEffect(() => {
        if (!linkedProcessId || !linkedProcess || handledProcessLink.current === locationKey) return;
        handledProcessLink.current = locationKey;
        setResolvedProcessLink({ key: locationKey, historical: requestedHistory });
        setActiveProcessId(linkedProcessId);
        setTab(linkedTab === 'automation' ? 'automation' : 'generator');
    }, [linkedProcessId, linkedProcess, requestedHistory, linkedTab, locationKey, setActiveProcessId]);
    const selectedProcess =
        processes.find(p => p.id === activeProcessId) ?? (tab === 'discovery' || tab === 'overview' ? null : processes[0] ?? null);
    const selectedProcessId = selectedProcess?.id ?? null;

    const docsQuery = useQuery({
        queryKey: ['ingestion', 'documents', selectedClientId],
        queryFn: () => ingestionApi.listDocuments(selectedClientId!),
        enabled: Boolean(selectedClientId),
    });
    const toolboxDocsCount = (docsQuery.data ?? []).filter(doc => doc.client_id === selectedClientId).length;

    const processEvidenceKey = ['crm', 'process-evidence', selectedClientId, selectedProcessId];
    const processEvidenceQuery = useQuery({
        queryKey: processEvidenceKey,
        queryFn: () => crmApi.listProcessEvidence(selectedProcessId!),
        enabled: Boolean(selectedClientId && selectedProcessId),
        retry: false,
    });
    const linkedEvidence = processEvidenceQuery.data ?? [];

    // A To-Be inherits, read-only, the evidence linked to the As-Is it was derived from. Nothing is
    // copied: the As-Is links stay the single source, so later links there show up here too.
    const sourceAsIs = selectedProcess?.status === 'to_be_designed'
        ? findAsIsFor(selectedProcess, processes)
        : null;
    const inheritedEvidenceQuery = useQuery({
        queryKey: ['crm', 'process-evidence', selectedClientId, sourceAsIs?.id ?? null],
        queryFn: () => crmApi.listProcessEvidence(sourceAsIs!.id),
        enabled: Boolean(selectedClientId && sourceAsIs),
        retry: false,
    });
    const ownEvidenceIds = new Set(linkedEvidence.map(item => item.document_id));
    const inheritedEvidence = sourceAsIs
        ? (inheritedEvidenceQuery.data ?? []).filter(item => !ownEvidenceIds.has(item.document_id))
        : [];

    const catalogQuery = useQuery({
        queryKey: ['intelligence', 'catalog'],
        queryFn: () => intelligenceApi.catalog(),
    });

    const latestRunQuery = useQuery({
        queryKey: ['intelligence', 'latest-run', selectedProcessId],
        queryFn: () => intelligenceApi.getLatestRun(selectedProcessId!),
        enabled: Boolean(selectedProcessId),
        retry: 0,
    });

    const currentScopeKey = `${selectedClientId ?? ''}:${selectedProcessId ?? ''}`;
    const scopeRef = useRef({
        clientId: selectedClientId,
        processId: selectedProcessId,
        scopeKey: currentScopeKey,
    });
    useEffect(() => {
        scopeRef.current = {
            clientId: selectedClientId,
            processId: selectedProcessId,
            scopeKey: currentScopeKey,
        };
    }, [selectedClientId, selectedProcessId, currentScopeKey]);

    // ---- Mutations ----
    const uploadMutation = useMutation({
        mutationFn: ingestionApi.upload,
        onSuccess: (doc, vars) => {
            queryClient.invalidateQueries({ queryKey: ['ingestion', 'documents', vars.clientId] });
            if (vars.clientId !== scopeRef.current.clientId) return;
            const activePid = scopeRef.current.processId;
            if (activePid) {
                void crmApi
                    .linkProcessEvidence(activePid, doc.id)
                    .then(() => {
                        queryClient.invalidateQueries({
                            queryKey: ['crm', 'process-evidence', vars.clientId, activePid],
                        });
                    })
                    .catch(() => {
                        // Non-blocking: document stays available to link manually
                    });
            } else {
                setNewProcessDocIds(ids => (ids.includes(doc.id) ? ids : [...ids, doc.id]));
            }
            setSelectedFiles([]);
            setPasteNotes('');
            const piiCount = Object.values(doc.pii_entity_counts || {}).reduce((a, b) => a + b, 0);
            setBanner(
                doc.deduplicated
                    ? `Deduplicated "${doc.filename}" (SHA-256 already indexed).`
                    : `Ingested "${doc.filename}" (${doc.chunks_indexed} pgvector RAG chunks, ${piiCount} PII entities redacted locally).`
            );
        },
        onError: err => {
            const msg = err instanceof Error ? err.message : 'Ingestion failed';
            setBanner(msg);
            toast.error(msg);
        },
    });

    const ragSearchMutation = useMutation({
        mutationFn: (vars: { q: string; clientId: string }) => ingestionApi.search(vars.q, vars.clientId, 5),
        onError: err => toast.error(err instanceof Error ? err.message : 'Semantic RAG search failed'),
    });

    const gapHunterMutation = useMutation({
        mutationFn: (scope: { clientId: string; processId: string | null }) =>
            ingestionApi.runGapHunter(scope.clientId, useLlmIngest, scope.processId),
        onSuccess: res => {
            if (res.status === 'insufficient_evidence') {
                toast.info('Evidencia insuficiente — sube al menos un documento de discovery.');
            } else {
                toast.success(
                    `Gap Hunter analyzed ${res.documents_analyzed} artifact(s) (${res.contradictions.length} contradictions, ${res.followup_questions.length} follow-up questions).`
                );
            }
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Gap Hunter failed'),
    });

    const executiveStoryMutation = useMutation({
        mutationFn: (args: { processId: string; audience: 'ceo' | 'cfo' | 'operations' }) =>
            intelligenceApi.generateExecutiveStory({
                process_id: args.processId,
                audience: args.audience,
                consultant_hourly_cost: consultantRate,
                scenario_multiplier: scenarioMult,
                use_llm: true,
            }),
        onSuccess: res => {
            if (res.llm_rejected) {
                toast.warning('Numeric lock rejected LLM drift — deterministic brief shown.');
            } else {
                toast.success(`Generated ${res.audience.toUpperCase()} brief (${res.verification_mode}).`);
            }
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Executive Storyteller failed'),
    });

    const createFromDiscoveryMutation = useMutation({
        mutationFn: crmApi.createProcess,
        onSuccess: (created, vars) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes', vars.client_id] });
            queryClient.invalidateQueries({ queryKey: ['crm', 'process-evidence', vars.client_id, created.id] });
            if (vars.client_id !== scopeRef.current.clientId) return;
            // The other files uploaded for this new process are linked to it as well.
            const extra = newProcessDocIds.filter(id => id !== vars.source_document_id);
            setNewProcessDocIds([]);
            if (extra.length) {
                void Promise.allSettled(extra.map(id => crmApi.linkProcessEvidence(created.id, id))).then(() => {
                    queryClient.invalidateQueries({ queryKey: ['crm', 'process-evidence', vars.client_id, created.id] });
                });
            }
            setActiveProcessId(created.id);
            setTab('methodologies');
            setBanner(`Opened As-Is process "${created.name}" with its Discovery evidence.`);
        },
        onError: err => {
            const msg = err instanceof Error ? err.message : 'Failed to create process';
            setBanner(msg);
            toast.error(msg);
        },
    });

    const linkProcessEvidenceMutation = useMutation({
        mutationFn: ({ processId, documentId }: { processId: string; documentId: string; clientId: string }) =>
            crmApi.linkProcessEvidence(processId, documentId),
        onSuccess: (_, vars) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'process-evidence', vars.clientId, vars.processId] });
            if (vars.clientId === scopeRef.current.clientId && vars.processId === scopeRef.current.processId) {
                setBanner('Discovery evidence linked to this process.');
            }
        },
        onError: (error, vars) => {
            if (vars.clientId === scopeRef.current.clientId && vars.processId === scopeRef.current.processId) {
                setBanner(error instanceof Error ? error.message : 'Failed to link process evidence.');
            }
        },
    });

    const evaluateMutation = useMutation({
        mutationFn: (id: string) =>
            intelligenceApi.evaluateMethodologies(id, {
                consultantHourlyCost: consultantRate,
                scenarioMultiplier: scenarioMult,
            }),
        onSuccess: (res, processId) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            queryClient.invalidateQueries({ queryKey: ['intelligence', 'latest-run', processId] });
            if (processId !== scopeRef.current.processId) return;
            setBanner(
                `17 Methodologies evaluated: OPI-P = ${res.opi_p.score}/100 (${res.opi_p.status}) · Scenario ${scenarioMult}x @ ${consultantRate} €/h.`
            );
        },
        onError: err => {
            const msg = err instanceof Error ? err.message : 'Evaluation failed';
            setBanner(msg);
            toast.error(msg);
        },
    });

    const generateMutation = useMutation({
        mutationFn: intelligenceApi.generateProcess,
        onSuccess: (res, vars) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes', vars.client_id] });
            offerUndoCreation(res.process_id, res.name, scopeRef.current.processId);
            if (vars.client_id !== scopeRef.current.clientId) return;
            setActiveProcessId(res.process_id);
            setBanner(
                `Generated To-Be process "${res.name}" (${res.generation_mode}, ${res.graph_nodes.length} nodes, ${res.rag_citations.length} RAG citations).`
            );
        },
        onError: err => {
            const msg = err instanceof Error ? err.message : 'Generation failed';
            setBanner(msg);
            toast.error(msg);
        },
    });

    /**
     * Undo for actions that create a new To-Be (optimize, co-design, generate): for a short time
     * the creator can remove it again (admin only, audited) and return to where they were.
     */
    const offerUndoCreation = (createdId: string, createdName: string, returnToId: string | null) => {
        const es = language === 'es';
        if (currentUser.role !== 'admin') {
            toast.success(es ? `To-Be «${createdName}» creado.` : `To-Be "${createdName}" created.`);
            return;
        }
        toast.success(es ? `To-Be «${createdName}» creado.` : `To-Be "${createdName}" created.`, {
            duration: 15000,
            action: {
                label: es ? 'Deshacer' : 'Undo',
                onClick: () => {
                    void (async () => {
                        try {
                            await crmApi.deleteProcess(createdId);
                            await queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
                            setLastOptimization(null);
                            if (returnToId) setActiveProcessId(returnToId);
                            toast.success(es ? 'Creación deshecha.' : 'Creation undone.');
                        } catch (err) {
                            toast.error(err instanceof Error ? err.message : 'Undo failed');
                        }
                    })();
                },
            },
        });
    };

    const optimizeMutation = useMutation({
        mutationFn: (processId: string) => intelligenceApi.optimizeProcess(processId, { useLlm: true }),
        onSuccess: (res, sourceProcessId) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            queryClient.invalidateQueries({ queryKey: ['process-comparison'] });
            offerUndoCreation(res.to_be_process_id, res.to_be_name, sourceProcessId);
            if (sourceProcessId !== scopeRef.current.processId) return;
            setActiveProcessId(res.to_be_process_id);
            setLastOptimization({
                toBeName: res.to_be_name,
                eliminatedSteps: res.eliminated_steps,
                beforeOpiP: res.before_opi_p,
                afterOpiP: res.after_opi_p,
                leadTimeReductionPct: res.lead_time_reduction_pct,
                annualSavings: res.projected_annual_hard_savings,
                monthlyHours: res.projected_monthly_hours_saved,
                mode: res.mode ?? 'deterministic',
                stepRedesign: res.step_redesign ?? [],
            });
            setBanner(
                `Optimized to "${res.to_be_name}": OPI-P ${res.before_opi_p} → ${res.after_opi_p} | Lead Time -${res.lead_time_reduction_pct}% | Projected savings (conservative) ${res.projected_annual_hard_savings.toLocaleString()}/yr.`
            );
        },
        onError: err => {
            const msg = err instanceof Error ? err.message : 'Optimization failed';
            setBanner(msg);
            toast.error(msg);
        },
    });

    const testWebhookMutation = useMutation({
        mutationFn: (id: string) => intelligenceApi.testN8nWebhook(id),
        onSuccess: (res, processId) => {
            queryClient.invalidateQueries({ queryKey: ['automation', 'breakers'] });
            if (processId === scopeRef.current.processId) setBanner(res.detail);
            if (res.fired) {
                toast.success(`Draft webhook executed cleanly (HTTP ${res.http_status})!`);
            } else {
                toast.info(res.detail);
            }
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Webhook test failed'),
    });

    const triggerFactoryMutation = useMutation({
        mutationFn: ({ id, revision }: { id: string; revision: number }) =>
            automationApi.triggerFactory(id, undefined, revision),
        onSuccess: (res, { id }) => {
            void queryClient.invalidateQueries({ queryKey: ['automation', 'factory-status', id] });
            setLastFactoryTrigger({
                processId: id,
                forwarded: res.n8n_forwarded,
                detail: res.detail,
                requestedAt: new Date().toISOString(),
            });
            const text = res.n8n_forwarded
                ? (language === 'es' ? 'Solicitud de borrador recibida.' : 'Draft request received.')
                : (language === 'es'
                    ? 'La automatización no está disponible. Contacta con tu administrador.'
                    : 'Automation is unavailable. Contact your administrator.');
            if (id === scopeRef.current.processId) setBanner(text);
            if (res.n8n_forwarded) {
                toast.success(text);
            } else {
                toast.info(text);
            }
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Could not request the draft.'),
    });

    const sowPreviewMutation = useMutation({
        mutationFn: (id: string) =>
            automationApi.previewSow({
                process_id: id,
                consultant_hourly_cost: consultantRate,
                scenario_multiplier: scenarioMult,
                use_n8n_workflow: true,
            }),
        onSuccess: (res, processId) => {
            // A late preview for a process/company that is no longer active must not open the review gate.
            if (processId !== scopeRef.current.processId) return;
            setSowEditMode(false);
            setSowDraft({
                processId: res.process_id,
                title: res.title,
                contentMarkdown: res.content_markdown,
                llmNarrativeUsed: res.llm_narrative_used,
                llmRejected: res.llm_rejected,
                rejectionReasons: res.rejection_reasons,
                detail: res.detail,
            });
            if (res.llm_rejected) {
                toast.warning(res.detail);
            }
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'SOW preview failed'),
    });

    const sowMutation = useMutation({
        mutationFn: (args: { id: string; approvedMarkdown: string }) =>
            automationApi.dispatchSow({
                process_id: args.id,
                consultant_hourly_cost: consultantRate,
                scenario_multiplier: scenarioMult,
                use_n8n_workflow: false,
                approved_markdown: args.approvedMarkdown,
            }),
        onSuccess: (res, vars) => {
            // The SOW is sealed and persisted either way: refresh the reports list and notify.
            queryClient.invalidateQueries({ queryKey: ['reports', 'sealed'] });
            toast.success(res.detail);
            // Scope check BEFORE touching the visible dialog/draft: a late seal for a process that is
            // no longer active (e.g. company A after switching to B) must leave B's open draft intact.
            if (vars.id !== scopeRef.current.processId) return;
            if (sowDialogRef.current?.open) {
                sowDialogRef.current.close('sealed');
            }
            setSowDraft(null);
            setReportsMode('sealed');
            navigate('/reports');
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'SOW seal failed'),
    });

    const isSowDialogOpen = sowDraft !== null;
    useEffect(() => {
        const dialog = sowDialogRef.current;
        if (!dialog) return;
        if (!isSowDialogOpen) {
            // Draft discarded without sealing (e.g. company context changed): close the review gate.
            if (dialog.open) {
                if (typeof dialog.close === 'function') dialog.close();
                else dialog.removeAttribute('open');
            }
            return;
        }
        if (!dialog.open) {
            if (typeof dialog.showModal === 'function') {
                dialog.showModal();
            } else {
                dialog.setAttribute('open', '');
            }
        }
        const onClose = () => {
            dialog.returnValue = '';
            setSowDraft(null);
        };
        dialog.addEventListener('close', onClose, { once: true });
        return () => dialog.removeEventListener('close', onClose);
    }, [isSowDialogOpen]);

    const compilerTitle =
        compilerPreview?.scopeKey === currentScopeKey ? compilerPreview.title : null;
    const compilerOutput =
        compilerPreview?.scopeKey === currentScopeKey ? compilerPreview.output : null;

    const compileNexusMutation = useMutation({
        mutationFn: intelligenceApi.compileNexus,
        onSuccess: (data, processId) => {
            if (processId !== scopeRef.current.processId) return;
            setPublishSystems(false);
            setPublishRisks(false);
            setPublishGate(false);
            setCompilerPreview({
                scopeKey: scopeRef.current.scopeKey,
                title: 'Nexus Command Compiled DTOs (Nodes, Edges, ADR, PFMEA Risks, Release Gate)',
                output: JSON.stringify(data, null, 2),
            });
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Nexus DTO compilation failed'),
    });

    const exportN8nMutation = useMutation({
        mutationFn: ({ id, deploy }: { id: string; deploy: boolean }) =>
            intelligenceApi.exportN8n(id, deploy),
        onSuccess: (res, vars) => {
            if (vars.id !== scopeRef.current.processId) return;
            setCompilerPreview({
                scopeKey: scopeRef.current.scopeKey,
                title: `Allowlisted n8n Workflow Draft (active=false) — ${String(res.deployment.reason ?? '')}`,
                output: JSON.stringify(res.workflow_json, null, 2),
            });
            setBanner(String(res.deployment.reason ?? 'Compiled n8n workflow JSON.'));
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'n8n export failed'),
    });

    const exportBpmnMutation = useMutation({
        mutationFn: ({ id, format }: { id: string; format: 'xml' | 'mermaid' }) =>
            intelligenceApi.exportBpmn(id, format),
        onSuccess: (text, vars) => {
            if (vars.id !== scopeRef.current.processId) return;
            setCompilerPreview({
                scopeKey: scopeRef.current.scopeKey,
                title:
                    vars.format === 'xml'
                        ? 'BPMN 2.0 Standard XML Export'
                        : 'Mermaid Swimlane Diagram (Copy to Reports / Markdown)',
                output: text,
            });
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'BPMN/Mermaid export failed'),
    });

    const sealRoiReportMutation = useMutation({
        mutationFn: async () => {
            if (!selectedClient || !selectedProcess || !opiP || !methData || !roiSummary) {
                throw new Error('Run 17 Methodologies + ROI first.');
            }
            // The dossier is composed server-side from the persisted deterministic run
            // (no browser-side math); sealing re-checks the preview digest (409 if it changed).
            const preview = await sealedReportsApi.previewDossier(selectedProcess.id);
            if (preview.client_id !== selectedClient.id) {
                throw new Error('The dossier belongs to another company. Nothing was sealed.');
            }
            if (scopeRef.current.clientId !== selectedClient.id) throw new Error('The active company changed.');
            const { program } = ProgramService.ensureLinkedProgram(selectedClient, currentUser.name, selectedProcess.program_id);
            const origin = { companyId: selectedClient.id, processId: selectedProcess.id,
                revision: selectedProcess.graph_revision ?? 1, programId: program.id };
            const created = await sealedReportsApi.sealDossier(selectedProcess.id, preview.preview_digest);
            return { created, origin };
        },
        onSuccess: ({ created, origin }) => {
            queryClient.invalidateQueries({ queryKey: ['reports', 'sealed'] });
            toast.success(`Sealed SHA-256 Executive Report (${created.snapshot_hash.slice(0, 10)}…).`);
            if (created.client_id !== scopeRef.current.clientId) return;
            processTrace.record(origin, 'report', created.id, created.title);
            setReportsMode('sealed');
            navigate('/reports?record=' + encodeURIComponent(created.id));
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to seal ROI report'),
    });

    const simulateCoDesignMutation = useMutation({
        mutationFn: (processId: string) =>
            intelligenceApi.simulateCoDesignPatch(processId, {
                use_llm: true,
                consultant_hourly_cost: consultantRate,
            }),
        onSuccess: data => {
            toast.success(
                `Simulated To-Be Patch (${data.dag_valid ? 'DAG Valid ✓' : 'Cycle Warning'}) — OPI-P ${data.before_opi_p} → ${data.after_opi_p}`
            );
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Co-Design simulation failed'),
    });

    const applyCoDesignMutation = useMutation({
        mutationFn: (vars: {
            processId: string;
            patched_nodes: Array<Record<string, unknown>>;
            patched_edges: Array<Record<string, unknown>>;
            rationale: string;
        }) =>
            intelligenceApi.applyCoDesignPatch(vars.processId, {
                patched_nodes: vars.patched_nodes,
                patched_edges: vars.patched_edges,
                rationale: vars.rationale,
            }),
        onSuccess: (created, vars) => {
            queryClient.invalidateQueries({ queryKey: ['crm', 'processes'] });
            offerUndoCreation(created.to_be_process_id, created.name, vars.processId);
            if (vars.processId !== scopeRef.current.processId) return;
            setActiveProcessId(created.to_be_process_id);
            simulateCoDesignMutation.reset();
        },
        onError: err => toast.error(err instanceof Error ? err.message : 'Failed to apply To-Be patch'),
    });

    const resetStudioTransientMutations = () => {
        evaluateMutation.reset();
        ragSearchMutation.reset();
        compileNexusMutation.reset();
        exportN8nMutation.reset();
        exportBpmnMutation.reset();
        simulateCoDesignMutation.reset();
        setCompilerPreview(null);
        setLastOptimization(null);
    };

    // Open a process (or keep the current one) on a stage. Changes the content only: the view stays put.
    const navigateStudio = (processId: string | null, nextStage: StudioStage) => {
        if (processId && processId !== selectedProcessId) {
            resetStudioTransientMutations();
            setMapScope('active');
            setActiveProcessId(processId);
        }
        openStage(nextStage);
    };

    // Start a new As-Is from fresh evidence: the active process is left as it is, the evidence screen opens empty.
    const startNewProcess = () => {
        resetStudioTransientMutations();
        setMapScope('active');
        setSelectedFiles([]);
        setPasteNotes('');
        setNewProcessDocIds([]);
        setActiveProcessId(null);
        openStage('evidence');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const handleConvertQuickWinsToInitiatives = () => {
        if (!selectedClient || !selectedProcess || stepRecs.length === 0) return;
        const { program, defaultTeam } = ProgramService.ensureLinkedProgram(selectedClient, currentUser.name, selectedProcess.program_id);
        const origin = { companyId: selectedClient.id, programId: program.id, processId: selectedProcess.id,
            revision: selectedProcess.graph_revision ?? 1 };
        const actionable = stepRecs.filter(
            r => r.recommended_tier !== 'KEEP_MANUAL' && r.quadrant !== 'DEFER_AVOID'
        );
        const candidates =
            actionable.length > 0
                ? actionable
                : stepRecs.filter(r => r.recommended_tier !== 'KEEP_MANUAL');
        if (candidates.length === 0) {
            toast.info('All steps are marked KEEP_MANUAL.');
            return;
        }
        const existing = new Set(processTrace.forProcess(origin.companyId, origin.processId)
            .filter(link => link.kind === 'initiative' && link.origin.revision === origin.revision)
            .map(link => link.sourceKey));
        let createdCount = 0;
        let skippedCount = 0;
        candidates.forEach((r, idx) => {
            const title = `[${r.recommended_tier}] ${r.step_name}`;
            const stepKey = r.node_id || r.step_name;
            if (existing.has(stepKey)) {
                skippedCount++;
                return;
            }
            const start = offsetIsoDate(idx * 7);
            const durDays = r.tshirt_size === 'S' ? 14 : r.tshirt_size === 'M' ? 28 : 45;
            const end = offsetIsoDate(idx * 7 + durDays);
            const initiative = InitiativeService.create(
                {
                    title,
                    description: `${r.rationale} — Modeled savings: ${formatCurrency(r.annual_hard_savings, selectedClient.country)}/yr (Payback ${r.payback_months !== null ? `${r.payback_months}m` : 'N/A'}).`,
                    team_id: defaultTeam.id,
                    program_id: program.id,
                    start_date: start,
                    end_date: end,
                    status: 'planned',
                    criticality: r.is_toc_bottleneck || r.quadrant === 'QUICK_WIN' ? 'high' : 'medium',
                },
                currentUser.name
            );
            processTrace.record(origin, 'initiative', initiative.id, initiative.title, stepKey);
            existing.add(stepKey);
            createdCount++;
        });
        setSelectedProgramId(program.id);
        if (createdCount === 0 && skippedCount > 0) {
            toast.info(`All ${skippedCount} actionable initiatives already exist in "${program.name}".`);
        } else {
            toast.success(
                `Created ${createdCount} actionable initiative(s) in "${program.name}"${skippedCount > 0 ? ` (${skippedCount} existing skipped)` : ''}!`
            );
        }
        navigate('/roadmap?' + new URLSearchParams({ program: program.id, process: origin.processId }));
    };

    const handlePushCompiledNexusDtos = async () => {
        const dto = compileNexusMutation.data as
            | {
                  process_name?: string;
                  process_id?: string;
                  graph_revision?: number;
                  technical_risks?: Array<{
                      title: string;
                      category: string;
                      probability: number;
                      impact: number;
                      detectability: number;
                      mitigations?: string[];
                  }>;
                  release_gate?: {
                      name: string;
                      criteria?: Array<{ name?: string; category: string; description: string; required?: boolean; mandatory?: boolean }>;
                  };
              }
            | undefined;
        if (currentUser.role === 'viewer' || !selectedClient || !selectedProcess || dto?.process_id !== selectedProcess.id
            || publishingGovernance || (!publishSystems && !publishRisks && !publishGate)) return;
        if (dto.graph_revision !== (selectedProcess.graph_revision ?? 1)) {
            toast.error(language === 'es' ? 'Vuelve a generar el borrador para la revisión actual antes de publicarlo.' : 'Regenerate the draft for the current revision before publishing.');
            return;
        }
        const publishingScope = { ...scopeRef.current };
        const confirmed = await confirmAction({
            title: language === 'es' ? 'Publicar registros de gobernanza' : 'Publish governance records',
            message: language === 'es'
                ? 'Se vincularán los registros al proceso y a la revisión seleccionados.'
                : 'The records will be linked to the selected process and revision.',
            confirmLabel: language === 'es' ? 'Publicar' : 'Publish',
        });
        if (!confirmed || scopeRef.current.clientId !== publishingScope.clientId
            || scopeRef.current.processId !== publishingScope.processId
            || (queryClient.getQueryData<typeof processes>(['crm', 'processes', selectedClient.id])
                ?.find(process => process.id === selectedProcess.id)?.graph_revision ?? 1) !== dto.graph_revision) return;
        setPublishingGovernance(true);
        const actor = currentUser.name;
        const normalizeCategory = (raw: string): CriterionCategory => {
            const lower = (raw || '').trim().toLowerCase();
            if ((CRITERION_CATEGORIES as readonly string[]).includes(lower)) {
                return lower as CriterionCategory;
            }
            if (lower === 'monitoring' || lower === 'telemetry' || lower === 'ops') return 'infrastructure';
            if (lower === 'operations' || lower === 'signoff' || lower === 'governance') return 'approval';
            return 'documentation';
        };
        const normKey = (v: string) => v.trim().toLowerCase();

        try {
            const linkedProgram = ProgramService.getAll().find(entry =>
                entry.client_id === selectedClient.id && entry.process_ids?.includes(selectedProcess.id));
            const { program, defaultTeam } = ProgramService.ensureLinkedProgram(selectedClient, actor,
                selectedProcess.program_id ?? linkedProgram?.id);
            const origin = { companyId: selectedClient.id, programId: program.id,
                processId: selectedProcess.id, revision: selectedProcess.graph_revision ?? 1 };
            let createdCount = 0;
            let skippedCount = 0;

            const existingTeams = new Map(
                TeamService.getByProgram(program.id).map(tm => [normKey(tm.name), tm])
            );
            const resolveOwnerTeamId = (ownerName?: string): ID => {
                const label = (ownerName || '').trim();
                if (!label) return defaultTeam.id;
                const tKey = normKey(label);
                const found = existingTeams.get(tKey);
                if (found) return found.id;
                const createdTeam = TeamService.create(
                    {
                        name: label,
                        program_id: program.id,
                        technical_area: `Process Swimlane (${dto.process_name || 'Studio'})`,
                        capacity_notes: 'Auto-created from Process Studio Swimlane',
                    },
                    actor
                );
                existingTeams.set(tKey, createdTeam);
                return createdTeam.id;
            };

            const existingNodes = new Map(
                ArchNodeService.getByProgram(program.id).map(n => [normKey(n.name), n])
            );
            // Company system map = systems the process uses (never one node per step), so shared
            // systems (e.g. the ERP) dedupe across processes and steps stay in the process graph.
            const processArch = deriveProcessArchitecture(
                normalizeGraph(selectedProcess.graph_nodes, selectedProcess.graph_edges), language === 'es');
            const systemComps = publishSystems ? processArch.components.filter(c => c.kind === 'system') : [];
            const systemKeys = new Set(systemComps.map(c => c.key));
            const publishedNodes = systemComps.map(c => {
                const laneCount = new Map<string, number>();
                for (const st of c.steps) laneCount.set(st.role_lane, (laneCount.get(st.role_lane) ?? 0) + 1);
                const owner = [...laneCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
                return { id: c.key, name: c.label, type: 'service', owner_team: owner, critical: c.critical };
            });
            const publishedEdges = processArch.links.filter(l => systemKeys.has(l.source) && systemKeys.has(l.target));
            const idMap = new Map<string, ID>();
            for (const n of publishedNodes) {
                const key = normKey(n.name);
                const teamId = resolveOwnerTeamId(n.owner_team);
                const existing = existingNodes.get(key);
                if (existing) {
                    if (!existing.tags.includes(`process:${selectedProcess.id}`)) {
                        ArchNodeService.update(existing.id, { tags: [...existing.tags, `process:${selectedProcess.id}`] }, actor);
                    }
                    idMap.set(n.id, existing.id);
                    processTrace.record(origin, 'architecture', existing.id, existing.name);
                    skippedCount++;
                } else {
                    const createdNode = ArchNodeService.create(
                        {
                            name: n.name,
                            type: n.type,
                            description: `Compiled from ${dto.process_name || 'Process Studio'} (${n.owner_team || 'Ops'})`,
                            owner_team_id: teamId,
                            program_id: program.id,
                            tags: ['studio', `process:${selectedProcess.id}`, ...(n.owner_team ? [`lane:${n.owner_team}`] : [])],
                            critical: Boolean(n.critical),
                        },
                        actor
                    );
                    existingNodes.set(key, createdNode);
                    idMap.set(n.id, createdNode.id);
                    processTrace.record(origin, 'architecture', createdNode.id, createdNode.name);
                    createdCount++;
                }
            }

            const edgeIds = new Set<string>(ArchEdgeService.getByProgram(program.id).map(edge => edge.id));
            for (const handoff of publishedEdges) {
                const source = idMap.get(handoff.source);
                const target = idMap.get(handoff.target);
                if (!source || !target || source === target) continue;
                const label = `${ArchNodeService.getById(source).name} → ${ArchNodeService.getById(target).name}`;
                const sourceKey = `${source}:${target}`;
                if (processTrace.forProcess(origin.companyId, origin.processId).some(link =>
                    link.kind === 'architecture-edge' && link.origin.revision === origin.revision
                    && link.sourceKey === sourceKey && edgeIds.has(link.recordId))) {
                    skippedCount++;
                    continue;
                }
                const edge = ArchEdgeService.create({
                    source_node_id: source, target_node_id: target,
                    edge_type: 'data_flow', description: 'Handoff derived from the process map',
                    program_id: program.id,
                    handoff: { count: handoff.count, viaManual: handoff.viaManual, rework: handoff.rework },
                }, actor);
                edgeIds.add(edge.id);
                processTrace.record(origin, 'architecture-edge', edge.id, label, sourceKey);
                createdCount++;
            }

            const due30 = offsetIsoDate(30);
            const existingRisks = new Map(
                RiskService.getByProgram(program.id).map(r => [normKey(r.title), r])
            );
            for (const r of publishRisks ? dto.technical_risks ?? [] : []) {
                const rKey = normKey(r.title);
                let riskRow = existingRisks.get(rKey);
                if (riskRow) {
                    skippedCount++;
                } else {
                    riskRow = RiskService.create(
                        {
                            program_id: program.id,
                            title: r.title,
                            description: `Auto-generated PFMEA failure mode for ${dto.process_name || 'process'}.`,
                            probability: r.probability,
                            impact: r.impact,
                            detectability: r.detectability,
                            category: r.category || 'operational',
                            owner: actor,
                        },
                        actor
                    );
                    existingRisks.set(rKey, riskRow);
                    createdCount++;
                }
                processTrace.record(origin, 'risk', riskRow.id, riskRow.title);
                const existingMits = new Set(
                    MitigationService.getByRisk(riskRow.id).map(m => normKey(m.title))
                );
                for (const mit of r.mitigations ?? []) {
                    const mKey = normKey(mit);
                    if (existingMits.has(mKey)) {
                        skippedCount++;
                        continue;
                    }
                    MitigationService.create(
                        {
                            risk_id: riskRow.id,
                            title: mit,
                            description: 'Compiled Poka-Yoke / telemetry safeguard',
                            due_date: due30,
                            assignee: actor,
                        },
                        actor
                    );
                    existingMits.add(mKey);
                    createdCount++;
                }
            }

            if (publishGate && dto.release_gate) {
                const existingReleases = ReleaseService.getByProgram(program.id);
                let rel = existingReleases.find(x => x.origin?.processId === origin.processId
                    && x.origin.revision === origin.revision && x.name === dto.release_gate!.name);
                if (rel) {
                    skippedCount++;
                } else {
                    rel = ReleaseService.create(
                        {
                            name: dto.release_gate.name,
                            version: 'r' + origin.revision,
                            origin,
                            program_id: program.id,
                            target_date: due30,
                            description: `Go/No-Go gate for ${dto.process_name || 'automated workflow'}`,
                            is_mandatory: true,
                        },
                        actor
                    );
                    createdCount++;
                }
                const existingCriteria = new Set(
                    CriterionService.getByRelease(rel.id).map(c => normKey(c.name))
                );
                for (const c of dto.release_gate.criteria ?? []) {
                    const safeCategory = normalizeCategory(c.category);
                    const cName = c.name || `${safeCategory.toUpperCase()} Gate`;
                    const cKey = normKey(cName);
                    if (existingCriteria.has(cKey)) {
                        skippedCount++;
                        continue;
                    }
                    CriterionService.create(
                        {
                            release_id: rel.id,
                            name: cName,
                            category: safeCategory,
                            description: c.description,
                            required: Boolean(c.required ?? c.mandatory ?? true),
                        },
                        actor
                    );
                    existingCriteria.add(cKey);
                    createdCount++;
                }
                processTrace.record(origin, 'gate', rel.id, rel.name);
                await syncServerGate(selectedClient.id, rel, { registerOnly: true });
                void queryClient.invalidateQueries({ queryKey: ['release-gates', origin.companyId] });
                void queryClient.invalidateQueries({ queryKey: ['automation', 'factory-status', origin.processId] });
            }

            if (scopeRef.current.clientId !== origin.companyId) return;
            setSelectedProgramId(program.id);
            if (createdCount === 0 && skippedCount > 0) {
                toast.info(`All compiled governance artifacts already exist in "${program.name}" (${skippedCount} skipped).`);
            } else {
                toast.success(
                    `Synced ${createdCount} artifact(s) into "${program.name}"${skippedCount > 0 ? ` (${skippedCount} existing skipped)` : ''}!`
                );
            }
            setSelectedProgramId(program.id);
            navigate('/studio?' + new URLSearchParams({
                process: origin.processId, revision: String(origin.revision), view: 'published',
            }));
        } catch (err) {
            toast.error(err instanceof Error ? `Sync failed: ${err.message}` : 'Failed to sync compiled artifacts.');
        } finally {
            setPublishingGovernance(false);
        }
    };

    const handleUploadSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!selectedClientId) return;
        if (selectedFiles.length <= 1) {
            const file = selectedFiles[0] ?? null;
            uploadMutation.mutate({
                clientId: selectedClientId,
                file,
                textContent: file ? undefined : pasteNotes,
                filenameOverride: file ? file.name : 'discovery-interview-notes.txt',
                useLlm: useLlmIngest,
            });
            return;
        }
        // Several files: one request each, in turn, so every file gets its own pseudonymization and result.
        const clientId = selectedClientId;
        const files = selectedFiles;
        void (async () => {
            let ok = 0;
            setIngestProgress({ done: 0, total: files.length });
            for (const [i, file] of files.entries()) {
                if (scopeRef.current.clientId !== clientId) break;
                try {
                    await uploadMutation.mutateAsync({ clientId, file, filenameOverride: file.name, useLlm: useLlmIngest });
                    ok += 1;
                } catch {
                    // onError already reports this file; carry on with the rest.
                }
                setIngestProgress({ done: i + 1, total: files.length });
            }
            setIngestProgress(null);
            if (scopeRef.current.clientId !== clientId) return;
            const failed = files.length - ok;
            setBanner(`Ingested ${ok} of ${files.length} files${failed ? ` · ${failed} failed` : ''}. Each was pseudonymized locally before indexing.`);
            if (failed) toast.error(`${failed} of ${files.length} files could not be ingested.`);
        })();
    };

    const handleGenerateSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!selectedClientId) return;
        const fd = new FormData(e.currentTarget);
        generateMutation.mutate({
            client_id: selectedClientId,
            goal: String(fd.get('goal') || ''),
            department: String(fd.get('department') || 'Operations'),
            methodology: String(fd.get('methodology') || 'lean_six_sigma') as
                | 'lean_six_sigma'
                | 'bpmn_2_0'
                | 'sipoc'
                | 'bpr',
            volume_per_month: Number(fd.get('volume_per_month') || 250),
            require_pii_firewall: fd.get('require_pii_firewall') === 'on',
            hitl_required: fd.get('hitl_required') === 'on',
            use_llm: fd.get('use_llm') === 'on',
        });
    };

    const evalData =
        (evaluateMutation.variables === selectedProcessId ? evaluateMutation.data : undefined) ??
        latestRunQuery.data ??
        undefined;
    const opiP = evalData?.opi_p as
        | {
              score: number;
              status: string;
              quadrants: {
                  q1_flow_efficiency: number;
                  q2_quality_capability: number;
                  q3_bottleneck_health: number;
                  q4_telemetry_automation: number;
              };
          }
        | undefined;
    const methData = evalData?.methodologies as
        | {
              sigma_copq: { sigma_level: number; dpmo: number };
              pfmea: { max_rpn: number };
              bpr: { bpr_required: boolean };
              toc: { primary_bottleneck: { name: string } };
          }
        | undefined;
    const roiSummary = evalData?.automation_recommendations?.summary as
        | {
              total_monthly_hours_saved: number;
              total_annual_hard_savings: number;
              npv_3yr?: number;
              net_annual_savings?: number;
              total_implementation_cost: number;
              blended_payback_months: number | null;
              blended_year1_roi_pct: number;
              quick_wins_count: number;
              recommended_dominant_tier: string;
              projection?: {
                  capture_rate: number;
                  annual_hard_savings: number;
                  net_annual_savings: number;
                  npv_3yr: number;
                  payback_months: number | null;
              };
          }
        | undefined;
    const stepRecs = (evalData?.automation_recommendations?.step_recommendations ?? []) as Array<{
        node_id: string;
        step_name: string;
        role_lane: string;
        va_classification: string;
        is_toc_bottleneck: boolean;
        das_score: number;
        ais_score: number;
        recommended_tier: string;
        rationale: string;
        monthly_hours_saved: number;
        annual_hard_savings: number;
        implementation_cost?: number;
        tshirt_size: string;
        payback_months: number | null;
        year1_roi_pct: number;
        quadrant: string;
    }>;

    const pfmeaRpnByNode = new Map<string, number>();
    const rawPfmeaModes = (
        (evalData?.methodologies as { pfmea?: { failure_modes?: Array<{ node_id?: string; step?: string; rpn?: number }> } } | undefined)
            ?.pfmea?.failure_modes ?? []
    );
    for (const fm of rawPfmeaModes) {
        const key = fm.node_id || fm.step;
        if (key && fm.rpn !== undefined) {
            pfmeaRpnByNode.set(key, Math.max(pfmeaRpnByNode.get(key) ?? 0, Number(fm.rpn)));
        }
    }
    const enrichedStepOverlays = stepRecs.map(r => ({
        ...r,
        rpn: pfmeaRpnByNode.get(r.node_id) ?? pfmeaRpnByNode.get(r.step_name),
    }));

    const buildExtraViewsForProcess = (
        targetProc: (typeof processes)[number] | null,
        opts: { includeCompare: boolean; useActiveEval: boolean }
    ): ProcessMapExtraView[] => {
        if (!targetProc) return [];
        const normNodes: MapNodeItem[] = ((targetProc.graph_nodes ?? []) as ProcessGraphNode[]).map((n, i) => ({
            id: String(n.id || `step_${i}`),
            name: String(n.name || n.id || `Step ${i + 1}`),
            type: n.type || 'service',
            role_lane: n.role_lane || 'Operations',
            actor_subject: n.actor_subject,
            lane_type: n.lane_type,
            stage_layer: n.stage_layer,
            duration_min: n.duration_min ?? 0,
            wait_min: n.wait_min ?? 0,
            critical: Boolean(n.critical),
            automated: Boolean(n.automated),
        }));
        const normEdges: MapEdgeItem[] = ((targetProc.graph_edges ?? []) as ProcessGraphEdge[])
            .map((e, i) => ({
                id: `e_${i}`,
                source: String(e.source || e.source_node_id || ''),
                target: String(e.target || e.target_node_id || ''),
                edge_type: e.edge_type || 'data_flow',
                decision_condition: e.decision_condition,
                is_rework: Boolean(e.is_rework),
            }))
            .filter(e => e.source && e.target);
        const overlays = opts.useActiveEval ? enrichedStepOverlays : [];
        const methodologies = opts.useActiveEval
            ? ((evalData?.methodologies ?? null) as Record<string, unknown> | null)
            : null;

        const views: ProcessMapExtraView[] = [
            {
                id: 'blueprint',
                label: '🎭 Service Blueprint',
                render: () => (
                    <ServiceBlueprintView
                        processName={targetProc.name}
                        rawNodes={normNodes}
                        rawEdges={normEdges}
                        stepOverlays={overlays}
                    />
                ),
            },
            {
                id: 'vsm',
                label: '📊 VSM + Yamazumi',
                render: () => (
                    <VsmYamazumiView
                        processName={targetProc.name}
                        rawNodes={normNodes}
                        stepOverlays={overlays}
                        analysis={(targetProc.last_analysis ?? null) as ProcessAnalysisOverlay | null}
                        methodologies={methodologies}
                    />
                ),
            },
        ];

        if (opts.includeCompare) {
            views.push({
                id: 'compare',
                label: '🔀 As-Is vs To-Be',
                render: () => (
                    <AsIsToBeCompareView
                        currentProcessId={targetProc.id}
                        allProcesses={processes.map(p => ({
                            id: p.id,
                            name: p.name,
                            status: p.status,
                            source_process_id: p.source_process_id ?? null,
                            graph_nodes: ((p.graph_nodes ?? []) as ProcessGraphNode[]).map((n, i) => ({
                                id: String(n.id || `s_${i}`),
                                name: String(n.name || n.id || `Step ${i + 1}`),
                                role_lane: n.role_lane || 'Operations',
                                duration_min: n.duration_min ?? 0,
                                wait_min: n.wait_min ?? 0,
                                automated: Boolean(n.automated),
                            })),
                            graph_edges: ((p.graph_edges ?? []) as ProcessGraphEdge[]).map(e => ({
                                source: String(e.source || e.source_node_id || ''),
                                target: String(e.target || e.target_node_id || ''),
                            })),
                            last_analysis: (p.last_analysis ?? null) as ProcessAnalysisOverlay | null,
                        }))}
                    />
                ),
            });
        }

        views.push({
            id: 'sipoc',
            label: '🧩 SIPOC & RACI',
            render: () => (
                <SipocRaciView
                    processName={targetProc.name}
                    department={targetProc.department}
                    volumePerMonth={targetProc.volume_per_month}
                    rawNodes={normNodes}
                    rawEdges={normEdges}
                    methodologies={methodologies}
                />
            ),
        });

        return views;
    };

    const opiPChartData = opiP
        ? [
              { name: 'Q1 Flow', score: opiP.quadrants.q1_flow_efficiency },
              { name: 'Q2 Quality', score: opiP.quadrants.q2_quality_capability },
              { name: 'Q3 Bottleneck', score: opiP.quadrants.q3_bottleneck_health },
              { name: 'Q4 Telemetry', score: opiP.quadrants.q4_telemetry_automation },
          ]
        : [];

    const roiChartData = stepRecs.map(r => ({
        name: r.step_name.length > 18 ? `${r.step_name.slice(0, 16)}…` : r.step_name,
        savings: Math.round(r.annual_hard_savings),
        cost: Math.round(r.implementation_cost ?? 0),
    }));

    if (selectedClientId && linkedProcess && (resolvedProcessLink?.key === locationKey ? resolvedProcessLink.historical : requestedHistory)) {
        return <ArchivedProcessRevision companyId={selectedClientId} process={linkedProcess} revision={linkedRevision} />;
    }

    return (
        <div className="process-studio-page">
            <div
                className="page__header"
                style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    flexWrap: 'wrap',
                    gap: 'var(--space-md)',
                }}
            >
                <div>
                    <h2 className="page__title">{t('studio.title')}</h2>
                    <p className="page__subtitle">{t('studio.subtitle')}</p>
                </div>

                {/* Context Selectors */}
                <div className="studio-context-controls">
                    {!lockedCompanyId && <select
                        className="form-select"
                        aria-label="Company context"
                        style={{ width: 'auto', minWidth: '210px' }}
                        value={selectedClientId || ''}
                        onChange={e => {
                            resetStudioTransientMutations();
                            setMapScope('active');
                            setNewProcessDocIds([]);
                            setActiveClientId(e.target.value || null);
                        }}
                    >
                        <option value="" disabled>
                            🏢 Select a company…
                        </option>
                        {clients.map(c => (
                            <option key={c.id} value={c.id}>
                                🏢 {c.name}
                            </option>
                        ))}
                    </select>}
                    <StudioProcessPicker
                        key={selectedClientId ?? 'no-company'}
                        processes={processes}
                        selectedProcess={selectedProcess}
                        status={!selectedClientId ? 'no-company' : processesQuery.isError ? 'error' : processesQuery.isPending ? 'loading' : 'ready'}
                        emptyLabel={tab === 'discovery' ? 'New process from evidence' : undefined}
                        emptyMeta={tab === 'discovery' ? 'Optional · Select an existing process to link' : undefined}
                        onRetry={() => { void processesQuery.refetch(); }}
                        onNewProcess={selectedClientId ? startNewProcess : undefined}
                        onSelect={processId => {
                            if (processId !== selectedProcessId) {
                                resetStudioTransientMutations();
                                setMapScope('active');
                            }
                            setActiveProcessId(processId);
                        }}
                    />
                </div>
            </div>

            {banner && (
                <div
                    className="card"
                    style={{
                        marginBottom: 'var(--space-md)',
                        padding: '10px 16px',
                        borderColor: 'var(--color-accent-primary)',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        fontSize: 'var(--font-size-sm)',
                    }}
                >
                    <span>{banner}</span>
                    <button className="btn btn--secondary btn--sm" onClick={() => setBanner(null)}>
                        ✕
                    </button>
                </div>
            )}

            {/* Stage header: what this stage is for (with its key figures), then where you are in the journey */}
            {selectedClient && (selectedProcess || tab === 'discovery') && (
                <StudioStageIntro
                    stage={stage}
                    target={Boolean(selectedProcess && getProcessTrack(selectedProcess) === 'to_be')}
                    onOverview={selectedProcess ? () => openStage('overview') : undefined}
                    facts={selectedProcess && selectedClientId && stage !== 'overview' ? (
                        <StudioStageFacts
                            stage={stage}
                            process={selectedProcess}
                            companyId={selectedClientId}
                            linkedEvidenceCount={processEvidenceQuery.isSuccess ? linkedEvidence.length : null}
                            inheritedEvidenceCount={inheritedEvidence.length}
                        />
                    ) : undefined}
                />
            )}
            {selectedClientId && selectedProcess && (
                <StudioJourney
                    companyId={selectedClientId}
                    process={selectedProcess}
                    processes={processes}
                    stage={stage}
                    onOpenToolbox={() => { setToolboxTool(null); setSidePanel('toolbox'); }}
                    onOpenHistory={() => setSidePanel('history')}
                    onOpenLinkedWork={() => setSidePanel('linked')}
                    onNavigate={navigateStudio}
                />
            )}
            {selectedClientId && selectedProcess && stage !== 'overview' && (
                <StudioProcessContext
                    process={selectedProcess}
                    processes={processes}
                    onOpen={processId => navigateStudio(processId, 'overview')}
                />
            )}
            {selectedClient && !selectedProcess && (tab === 'discovery' || tab === 'overview') && (
                <StudioJourneyIntake
                    onChooseProcess={() => {
                        document.querySelector<HTMLButtonElement>('.studio-process-trigger')?.click();
                    }}
                    onStartWithEvidence={tab === 'overview' ? startNewProcess : undefined}
                />
            )}


            {selectedClient && (
                <StudioSidePanel
                    open={sidePanel === 'toolbox'}
                    title="Toolbox"
                    subtitle="Search the evidence, look for contradictions and test the privacy shield. These tools never change the process."
                    onClose={() => setSidePanel(null)}
                >
                <DiscoveryUtilityTools
                    initialTool={toolboxTool}
                    clientId={selectedClient.id}
                    clientName={selectedClient.name}
                    clientBlocklist={selectedClient.pii_blocklist}
                    docsCount={toolboxDocsCount}
                    ragQuery={ragQuery}
                    onRagQueryChange={setRagQuery}
                    ragPending={ragSearchMutation.isPending}
                    ragHits={
                        ragSearchMutation.data && ragSearchMutation.variables?.clientId === selectedClientId
                            ? ragSearchMutation.data.hits
                            : undefined
                    }
                    onRunRagSearch={() =>
                        selectedClientId &&
                        ragQuery.trim().length >= 2 &&
                        ragSearchMutation.mutate({ q: ragQuery.trim(), clientId: selectedClientId })
                    }
                    gapPending={gapHunterMutation.isPending}
                    gapResult={gapHunterMutation.data}
                    onRunGapHunter={() => selectedClientId && gapHunterMutation.mutate({
                        clientId: selectedClientId,
                        processId: selectedProcessId,
                    })}
                    processId={selectedProcessId}
                    processName={selectedProcess?.name ?? null}
                />
                </StudioSidePanel>
            )}
            {selectedProcess && selectedClientId && (
                <StudioSidePanel
                    open={sidePanel === 'linked'}
                    title="Linked work"
                    subtitle="Improvement plan items, decisions, risks and results connected to this process."
                    onClose={() => setSidePanel(null)}
                >
                    <ProcessTracePanel companyId={selectedClientId} processId={selectedProcess.id}
                        revision={selectedProcess.graph_revision ?? 1} processProgramId={selectedProcess.program_id}
                        published={linkedProcessId === selectedProcess.id && linkedParams.get('view') === 'published'} />
                </StudioSidePanel>
            )}
            {selectedProcess && (
                <StudioSidePanel
                    open={sidePanel === 'history'}
                    title="History"
                    subtitle={selectedProcess.name}
                    onClose={() => setSidePanel(null)}
                >
                    <ProcessHistoryPanel processId={selectedProcess.id} processName={selectedProcess.name} />
                </StudioSidePanel>
            )}
            {clientsQuery.isError ? (
                <div className="empty-state">
                    <div className="empty-state__icon">🔌</div>
                    <div className="empty-state__title">FastAPI Backend Unreachable</div>
                    <div className="empty-state__text">
                        Ensure Docker Compose is running so AI Process Studio can connect to PostgreSQL + pgvector + FastAPI.
                    </div>
                </div>
            ) : !selectedClient ? (
                <div className="empty-state">
                    <div className="empty-state__icon">🏢</div>
                    <div className="empty-state__title">
                        {clientsQuery.isPending
                            ? 'Loading companies…'
                            : 'Select a company to work on its processes and documents'}
                    </div>
                    {!clientsQuery.isPending && (
                        <div className="empty-state__text">
                            Use the company selector above. Studio does not pick a company automatically.
                        </div>
                    )}
                </div>
            ) : (
                // Keyed by company: uncontrolled drafts (file input, generator form) reset on company change.
                <React.Fragment key={selectedClient.id}>
                    {tab === 'overview' && selectedProcess && selectedClientId && (
                        <StudioOverview
                            companyId={selectedClientId}
                            process={selectedProcess}
                            processes={processes}
                            onNavigate={navigateStudio}
                            onOpenHistory={() => setSidePanel('history')}
                            onOpenLinkedWork={() => setSidePanel('linked')}
                            onNewProcess={startNewProcess}
                        />
                    )}
                    {/* ==================== TAB 1: DISCOVERY & RAG ==================== */}
                    {tab === 'discovery' && (() => {
                        const es = language === 'es';
                        const companyDocs = (docsQuery.data ?? []).filter(doc => doc.client_id === selectedClientId);
                        const linkedDocIds = new Set(linkedEvidence.map(item => item.document_id));
                        const inheritedDocIds = new Set(inheritedEvidence.map(item => item.document_id));
                        // A new process shows only the files uploaded for it, never the company's other files.
                        const linkedDocs = selectedProcess
                            ? companyDocs.filter(doc => linkedDocIds.has(doc.id))
                            : companyDocs.filter(doc => newProcessDocIds.includes(doc.id));
                        const inheritedDocs = selectedProcess
                            ? companyDocs.filter(doc => inheritedDocIds.has(doc.id))
                            : [];
                        const unlinkedDocs = selectedProcess
                            ? companyDocs.filter(doc => !linkedDocIds.has(doc.id) && !inheritedDocIds.has(doc.id))
                            : [];

                        const renderDocCard = (doc: (typeof companyDocs)[number], inheritedFrom?: string) => {
                            const profile = doc.extracted_profile as {
                                extraction_mode?: string;
                                llm_fallback_reason?: string;
                                business_context_profile?: {
                                    field_provenance?: Record<string, string>;
                                };
                                as_is_process_candidate?: {
                                    name: string;
                                    department: string;
                                    volume_per_month: number;
                                    avg_process_time_min: number;
                                    avg_wait_time_min: number;
                                    error_rate_pct: number;
                                    hourly_rate: number;
                                    graph_nodes: Array<Record<string, unknown>>;
                                    graph_edges: Array<Record<string, unknown>>;
                                };
                            };
                            const candidate = profile?.as_is_process_candidate;
                            const defaultCount = Object.values(
                                profile?.business_context_profile?.field_provenance ?? {}
                            ).filter(v => v === 'default_estimate').length;
                            const piiEntries = Object.entries(doc.pii_entity_counts || {});
                            const piiTotal = piiEntries.reduce((acc, [, count]) => acc + Number(count || 0), 0);
                            const piiBreakdown = piiEntries.map(([k, v]) => `${k}: ${v}`).join(' · ');
                            const isLinked = Boolean(selectedProcess && linkedDocIds.has(doc.id));
                            const editedCandidateName = candidate ? (candidateNames[doc.id] ?? candidate.name) : '';

                            const renderPromoteForm = () => candidate && selectedClientId && (
                                <div className="discovery-doc-item__promote-body">
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label" htmlFor={`candidate-name-${doc.id}`}>
                                            As-Is process name
                                        </label>
                                        <input
                                            id={`candidate-name-${doc.id}`}
                                            type="text"
                                            className="form-input"
                                            value={editedCandidateName}
                                            onChange={e =>
                                                setCandidateNames(prev => ({
                                                    ...prev,
                                                    [doc.id]: e.target.value,
                                                }))
                                            }
                                            placeholder="Enter As-Is process name"
                                        />
                                    </div>
                                    <button
                                        type="button"
                                        className="btn btn--primary btn--sm"
                                        style={{ alignSelf: 'flex-start' }}
                                        disabled={createFromDiscoveryMutation.isPending || !editedCandidateName.trim()}
                                        onClick={() =>
                                            createFromDiscoveryMutation.mutate({
                                                client_id: selectedClientId,
                                                source_document_id: doc.id,
                                                name: editedCandidateName.trim(),
                                                department: candidate.department,
                                                description: 'Created from Discovery evidence',
                                                status: 'as_is',
                                                volume_per_month: candidate.volume_per_month,
                                                avg_process_time_min: candidate.avg_process_time_min,
                                                avg_wait_time_min: candidate.avg_wait_time_min,
                                                error_rate_pct: candidate.error_rate_pct,
                                                hourly_rate: candidate.hourly_rate,
                                                automation_tier: 'unclassified',
                                                graph_nodes: candidate.graph_nodes,
                                                graph_edges: candidate.graph_edges,
                                            })
                                        }
                                    >
                                        ＋ Create As-Is Process from Evidence
                                    </button>
                                </div>
                            );

                            return (
                                <article
                                    key={doc.id}
                                    className={`discovery-doc-item ${isLinked ? 'discovery-doc-item--linked' : ''}`}
                                >
                                    <div className="discovery-doc-item__top">
                                        <div className="discovery-doc-item__identity">
                                            <span className="discovery-doc-item__icon" aria-hidden="true">
                                                {doc.source_type === 'audio'
                                                    ? <FileAudio size={16} />
                                                    : <FileText size={16} />}
                                            </span>
                                            <div className="discovery-doc-item__meta">
                                                <span className="discovery-doc-item__filename">{doc.filename}</span>
                                                <div className="discovery-doc-item__pills">
                                                    <span className="badge badge--neutral" style={{ fontSize: '10px', textTransform: 'uppercase' }}>
                                                        {doc.source_type}
                                                    </span>
                                                    <span className="badge badge--success" style={{ fontSize: '10px' }}>
                                                        {es ? 'Indexado en RAG' : 'Indexed in RAG'}
                                                    </span>
                                                    {profile?.extraction_mode && (
                                                        <span className="badge badge--informs" style={{ fontSize: '10px' }}>
                                                            {profile.extraction_mode === 'gemini_pii_redacted'
                                                                ? 'AI PII-Safe'
                                                                : es ? 'Determinista' : 'Deterministic'}
                                                        </span>
                                                    )}
                                                    {piiTotal > 0 && (
                                                        <span
                                                            className="badge badge--informs"
                                                            style={{ fontSize: '10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                                            title={piiBreakdown}
                                                        >
                                                            <ShieldCheck size={11} aria-hidden="true" />
                                                            {es ? `${piiTotal} PII pseudonim.` : `${piiTotal} PII shielded`}
                                                        </span>
                                                    )}
                                                    {profile?.llm_fallback_reason && (() => {
                                                        const reason = profile.llm_fallback_reason;
                                                        const label =
                                                            reason === 'gemini_upstream_unavailable'
                                                                ? (es ? 'IA ocupada (503) — determinista' : 'AI busy (503) — deterministic')
                                                                : reason === 'gemini_upstream_rate_limit'
                                                                    ? (es ? 'Límite IA (429) — determinista' : 'AI rate limit (429)')
                                                                    : reason === 'gemini_timeout'
                                                                        ? (es ? 'Tiempo agotado en IA' : 'AI timeout')
                                                                        : `Fallback (${reason})`;
                                                        return (
                                                            <span
                                                                className="badge badge--warning"
                                                                style={{ fontSize: '10px' }}
                                                                title={es
                                                                    ? `El enriquecimiento con IA cayó al extractor local (${reason}). Puedes volver a subir el archivo para reintentarlo sin duplicarlo.`
                                                                    : `AI enrichment fell back to local extractor (${reason}). Re-upload the file to retry without duplicating it.`}
                                                            >
                                                                {label}
                                                            </span>
                                                        );
                                                    })()}
                                                    {defaultCount > 0 && (
                                                        <span
                                                            className="badge badge--neutral"
                                                            style={{ fontSize: '10px' }}
                                                            title="Some process baselines were not stated in the transcript and use default estimates — review before ROI."
                                                        >
                                                            {defaultCount} {es ? 'estimado(s)' : 'default(s)'}
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="discovery-doc-item__actions">
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--sm"
                                                title={es
                                                    ? 'Descargar y abrir el documento indexado con la aplicación por defecto del sistema'
                                                    : 'Download and open the indexed document with your default OS app'}
                                                onClick={() => {
                                                    void ingestionApi
                                                        .openDocument(doc)
                                                        .then(name => toast.success(
                                                            es ? `Archivo listo para abrir: ${name}` : `Opened/downloaded: ${name}`
                                                        ))
                                                        .catch(err => toast.error(
                                                            err instanceof Error ? err.message : 'Unable to open document'
                                                        ));
                                                }}
                                            >
                                                <ExternalLink size={13} aria-hidden="true" />
                                                <span>{es ? 'Abrir' : 'Open'}</span>
                                            </button>

                                            {selectedProcess && selectedClientId && (
                                                inheritedFrom ? (
                                                    <span className="discovery-doc-item__inherited-pill">
                                                        <History size={12} aria-hidden="true" />
                                                        <span>{es ? `Del As-Is: ${inheritedFrom}` : `From As-Is: ${inheritedFrom}`}</span>
                                                    </span>
                                                ) : isLinked ? (
                                                    <span className="discovery-doc-item__linked-pill">
                                                        <CheckCircle2 size={12} aria-hidden="true" />
                                                        <span>Linked to {selectedProcess.name}</span>
                                                    </span>
                                                ) : (
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={linkProcessEvidenceMutation.isPending || !processEvidenceQuery.isSuccess}
                                                        onClick={() => linkProcessEvidenceMutation.mutate({
                                                            clientId: selectedClientId,
                                                            processId: selectedProcess.id,
                                                            documentId: doc.id,
                                                        })}
                                                    >
                                                        <Link2 size={13} aria-hidden="true" />
                                                        <span>Link to {selectedProcess.name}</span>
                                                    </button>
                                                )
                                            )}
                                        </div>
                                    </div>

                                    {candidate && selectedClientId && !inheritedFrom && (
                                        <div className="discovery-doc-item__promote">
                                            {!selectedProcess ? (
                                                renderPromoteForm()
                                            ) : (
                                                <details>
                                                    <summary className="discovery-doc-item__promote-summary">
                                                        {es
                                                            ? 'Crear un nuevo proceso As-Is a partir de este documento'
                                                            : 'Create a new As-Is process from this document'}
                                                    </summary>
                                                    {renderPromoteForm()}
                                                </details>
                                            )}
                                        </div>
                                    )}
                                </article>
                            );
                        };

                        return (
                            <div className="discovery-layout">
                                {stage === 'evidence' && (<>
                                {/* Primary 2-Column Flow: Step 1 (Ingest) -> Step 2 (Indexed) */}
                                <div className="discovery-primary-grid">
                                    {/* STEP 1: Ingest company documentation */}
                                    <section className="card glass-panel discovery-step-card discovery-step-card--step1" aria-label={es ? 'Paso 1: Ingestar documentación' : 'Step 1: Ingest documentation'}>
                                        <header className="discovery-step__header">
                                            <div className="discovery-step__heading-group">
                                                <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">1</span>
                                                <div className="discovery-step__title-wrap">
                                                    <span className="discovery-step__eyebrow discovery-step__eyebrow--1">
                                                        {es ? 'Paso 1 de 2' : 'Step 1 of 2'}
                                                    </span>
                                                    <h3 className="discovery-step__title">
                                                        <UploadCloud size={18} color="#7dd3fc" aria-hidden="true" />
                                                        <span>{es ? 'Ingestar documentación de la empresa' : 'Ingest company documentation'}</span>
                                                    </h3>
                                                </div>
                                            </div>
                                        </header>

                                        <p className="discovery-step__guide discovery-step__guide--1">
                                            {es ? (
                                                <>
                                                    <strong>Qué haces aquí:</strong> sube entrevistas, audios, PDFs, DOCX o pega notas sobre cómo trabaja hoy tu equipo. Nexus <strong>pseudonimiza los datos sensibles en local</strong> y los indexa en el conocimiento de la empresa antes de cualquier uso con IA.
                                                </>
                                            ) : (
                                                <>
                                                    <strong>What you do here:</strong> upload interviews, audio, PDFs, DOCX, or paste notes describing how your team works today. Nexus <strong>pseudonymizes sensitive data locally</strong> and indexes it into your company knowledge base before any AI processing.
                                                </>
                                            )}
                                        </p>

                                        <form onSubmit={handleUploadSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                                            <div>
                                                <label className={`discovery-dropzone ${selectedFiles.length ? 'discovery-dropzone--selected' : ''}`}>
                                                    <input
                                                        type="file"
                                                        className="discovery-dropzone__input"
                                                        accept=".mp3,.wav,.m4a,.ogg,.pdf,.docx,.txt,.md,.eml,.csv"
                                                        multiple
                                                        onChange={e => {
                                                            setSelectedFiles(Array.from(e.target.files ?? []));
                                                            // Allow picking the same files again after clearing them.
                                                            e.target.value = '';
                                                        }}
                                                    />
                                                    <span className="discovery-dropzone__info">
                                                        <span className="discovery-dropzone__icon" aria-hidden="true">
                                                            <UploadCloud size={17} />
                                                        </span>
                                                        <span className="discovery-dropzone__text">
                                                            <span className="discovery-dropzone__name">
                                                                {selectedFiles.length === 1
                                                                    ? selectedFiles[0].name
                                                                    : selectedFiles.length > 1
                                                                        ? es ? `${selectedFiles.length} archivos seleccionados` : `${selectedFiles.length} files selected`
                                                                        : es ? 'Seleccionar archivos de documentación…' : 'Choose documentation files…'}
                                                            </span>
                                                            <span className="discovery-dropzone__formats" title={selectedFiles.length > 1 ? selectedFiles.map(f => f.name).join('\n') : undefined}>
                                                                {selectedFiles.length > 1
                                                                    ? selectedFiles.map(f => f.name).join(' · ')
                                                                    : es
                                                                        ? 'Puedes elegir varios · PDF, DOCX, TXT, MD, CSV, EML, MP3, WAV, M4A, OGG'
                                                                        : 'You can pick several · PDF, DOCX, TXT, MD, CSV, EML, MP3, WAV, M4A, OGG'}
                                                            </span>
                                                        </span>
                                                    </span>
                                                    {selectedFiles.length ? (
                                                        <button
                                                            type="button"
                                                            className="header__icon-btn"
                                                            style={{ width: '26px', height: '26px' }}
                                                            aria-label={es ? 'Quitar archivos seleccionados' : 'Clear selected files'}
                                                            onClick={event => {
                                                                event.preventDefault();
                                                                event.stopPropagation();
                                                                setSelectedFiles([]);
                                                            }}
                                                        >
                                                            <X size={14} aria-hidden="true" />
                                                        </button>
                                                    ) : (
                                                        <span className="btn btn--secondary btn--sm" style={{ pointerEvents: 'none' }}>
                                                            {es ? 'Explorar' : 'Browse'}
                                                        </span>
                                                    )}
                                                </label>
                                            </div>

                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px', gap: '8px' }}>
                                                    <label className="form-label" style={{ margin: 0 }}>
                                                        {es ? 'O pegar transcripción / notas de proceso' : 'Or paste interview transcript / process notes'}
                                                    </label>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        style={{ fontSize: '11px', padding: '2px 8px' }}
                                                        onClick={() => {
                                                            setSelectedFiles([]);
                                                            setPasteNotes(
                                                                `Entrevista con Carlos Mendoza (carlos@ferremax-pyme.example, DNI 12.345.678-Z, Tel +34 612 345 678, IBAN ES91 2100 0418 4502 0005 1332).\nCada mes recibimos 320 facturas por Email y WhatsApp. Copiar datos de forma manual a Excel y luego a Odoo tarda 45 minutos por lote con errores, duplicados y retrasos de 2 horas esperando aprobacion financiera.`
                                                            );
                                                        }}
                                                    >
                                                        {es ? 'Cargar ejemplo' : 'Load sample'}
                                                    </button>
                                                </div>
                                                <textarea
                                                    className="form-textarea"
                                                    rows={4}
                                                    value={pasteNotes}
                                                    onChange={e => setPasteNotes(e.target.value)}
                                                    placeholder="e.g. Recibimos 250 facturas por Email y perdemos 45 minutos copiando datos manual en Excel con errores..."
                                                    disabled={selectedFiles.length > 0}
                                                />
                                            </div>

                                            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
                                                <input
                                                    type="checkbox"
                                                    checked={useLlmIngest}
                                                    onChange={e => setUseLlmIngest(e.target.checked)}
                                                />
                                                <span>
                                                    {es
                                                        ? 'Enriquecer extracción con IA (siempre tras pseudonimización local)'
                                                        : 'Enrich extraction with AI (strictly after local pseudonymization)'}
                                                </span>
                                            </label>

                                            <button
                                                type="submit"
                                                className="btn btn--primary btn--full"
                                                disabled={uploadMutation.isPending || ingestProgress !== null || (!selectedFiles.length && !pasteNotes.trim())}
                                            >
                                                {ingestProgress
                                                    ? es
                                                        ? `Pseudonimizando e indexando ${Math.min(ingestProgress.done + 1, ingestProgress.total)} de ${ingestProgress.total}…`
                                                        : `Pseudonymizing & indexing ${Math.min(ingestProgress.done + 1, ingestProgress.total)} of ${ingestProgress.total}…`
                                                    : uploadMutation.isPending
                                                        ? es ? 'Pseudonimizando e indexando en RAG…' : 'Pseudonymizing & indexing RAG…'
                                                        : selectedFiles.length > 1
                                                            ? es ? `Ingestar e indexar ${selectedFiles.length} archivos` : `Ingest & index ${selectedFiles.length} files`
                                                            : es ? 'Ingestar e indexar documentación' : 'Ingest & index documentation'}
                                            </button>
                                        </form>
                                    </section>

                                    {/* STEP 2: Process-relevant indexed documentation */}
                                    <section
                                        className="card glass-panel discovery-step-card discovery-step-card--step2"
                                        aria-label={
                                            selectedProcess
                                                ? es ? 'Paso 2: Documentación del proceso' : 'Step 2: Process documentation'
                                                : es ? 'Paso 2: Documentación indexada' : 'Step 2: Indexed documentation'
                                        }
                                    >
                                        <header className="discovery-step__header">
                                            <div className="discovery-step__heading-group">
                                                <span className="discovery-step__number-pill discovery-step__number-pill--2" aria-hidden="true">2</span>
                                                <div className="discovery-step__title-wrap">
                                                    <span className="discovery-step__eyebrow discovery-step__eyebrow--2">
                                                        {es ? 'Paso 2 de 2' : 'Step 2 of 2'}
                                                    </span>
                                                    <h3 className="discovery-step__title">
                                                        <FolderCheck size={18} color="#6ee7b7" aria-hidden="true" />
                                                        <span>
                                                            {selectedProcess
                                                                ? es
                                                                    ? `Documentación del proceso (${linkedDocs.length + inheritedDocs.length})`
                                                                    : `Process documentation (${linkedDocs.length + inheritedDocs.length})`
                                                                : es
                                                                    ? `Evidencia del nuevo proceso (${linkedDocs.length})`
                                                                    : `Evidence for the new process (${linkedDocs.length})`}
                                                        </span>
                                                    </h3>
                                                </div>
                                            </div>
                                        </header>

                                        <p className="discovery-step__guide discovery-step__guide--2">
                                            {selectedProcess ? (
                                                es ? (
                                                    <>
                                                        <strong>Qué revisas aquí:</strong> solo los archivos vinculados a <strong>{selectedProcess.name}</strong> (lo que subas en el Paso 1 se vincula automáticamente). Pulsa <strong>Abrir</strong> para consultarlo en tu aplicación del sistema. Para buscar en el resto de la documentación de la empresa, usa el <strong>Copilot</strong>.
                                                    </>
                                                ) : (
                                                    <>
                                                        <strong>What you review here:</strong> only the files linked to <strong>{selectedProcess.name}</strong> (uploads in Step 1 link automatically). Click <strong>Open</strong> to view a file in your default OS app. To search across the rest of your company’s RAG, use the <strong>Copilot</strong>.
                                                    </>
                                                )
                                            ) : es ? (
                                                <>
                                                    <strong>Qué revisas aquí:</strong> solo los archivos que acabas de subir en el Paso 1. Pon nombre al proceso y créalo como As-Is.
                                                </>
                                            ) : (
                                                <>
                                                    <strong>What you review here:</strong> only the files you just uploaded in Step 1. Name the process and create it as an As-Is.
                                                </>
                                            )}
                                        </p>

                                        {(selectedProcess ? companyDocs.length : linkedDocs.length) === 0 ? (
                                            <div className="empty-state" style={{ padding: 'var(--space-lg)' }}>
                                                {selectedProcess
                                                    ? es
                                                        ? 'Todavía no hay archivos indexados. Sube un documento o pega notas en el Paso 1.'
                                                        : 'No indexed documents yet. Upload a file or paste notes in Step 1.'
                                                    : es
                                                        ? 'Sube un archivo o pega notas en el Paso 1. Aparecerá aquí para crear el nuevo proceso.'
                                                        : 'Upload a file or paste notes in Step 1. It shows here so you can create the new process.'}
                                            </div>
                                        ) : (
                                            <>
                                                {linkedDocs.length === 0 && inheritedDocs.length === 0 ? (
                                                    <div className="empty-state" style={{ padding: 'var(--space-md)' }}>
                                                        {selectedProcess
                                                            ? es
                                                                ? `Todavía no hay archivos vinculados a ${selectedProcess.name}. Sube documentación en el Paso 1 o vincula uno de los archivos ya indexados abajo.`
                                                                : `No files linked to ${selectedProcess.name} yet. Upload documentation in Step 1 or link an existing company file below.`
                                                            : es
                                                                ? 'Todavía no hay archivos indexados.'
                                                                : 'No indexed documents yet.'}
                                                    </div>
                                                ) : linkedDocs.length > 0 ? (
                                                    <div className="discovery-doc-list">
                                                        {linkedDocs.map(doc => renderDocCard(doc))}
                                                    </div>
                                                ) : null}

                                                {sourceAsIs && inheritedDocs.length > 0 && (
                                                    <div
                                                        className="discovery-inherited"
                                                        role="group"
                                                        aria-label={es ? 'Documentación heredada del As-Is' : 'Documentation inherited from the As-Is'}
                                                    >
                                                        <p className="discovery-inherited__head">
                                                            <History size={14} aria-hidden="true" />
                                                            <span>
                                                                {es
                                                                    ? `Heredada del As-Is · ${sourceAsIs.name} (${inheritedDocs.length})`
                                                                    : `Inherited from As-Is · ${sourceAsIs.name} (${inheritedDocs.length})`}
                                                            </span>
                                                        </p>
                                                        <p className="discovery-inherited__note">
                                                            {es
                                                                ? 'Evidencia del proceso actual en la que se basa este To-Be. Se gestiona en el As-Is y aquí es de solo lectura.'
                                                                : 'Current-state evidence this To-Be is based on. It is managed on the As-Is and read-only here.'}
                                                        </p>
                                                        <div className="discovery-doc-list">
                                                            {inheritedDocs.map(doc => renderDocCard(doc, sourceAsIs.name))}
                                                        </div>
                                                    </div>
                                                )}

                                                {selectedProcess && unlinkedDocs.length > 0 && (
                                                    <details
                                                        key={`${selectedProcess.id}:${linkedDocs.length + inheritedDocs.length === 0 ? 'empty' : 'linked'}`}
                                                        className="discovery-unlinked-drawer"
                                                        open={linkedDocs.length + inheritedDocs.length === 0 ? true : undefined}
                                                    >
                                                        <summary className="discovery-unlinked-drawer__summary">
                                                            {es
                                                                ? `Vincular otro archivo existente de la empresa (${unlinkedDocs.length})`
                                                                : `Link another existing company file (${unlinkedDocs.length})`}
                                                        </summary>
                                                        <div className="discovery-doc-list discovery-unlinked-drawer__list">
                                                            {unlinkedDocs.map(doc => renderDocCard(doc))}
                                                        </div>
                                                    </details>
                                                )}
                                            </>
                                        )}
                                    </section>
                                </div>


                                {/* Secondary tools live in the Studio toolbox drawer; quick launchers here */}
                                <div className="studio-toolbox-launcher" aria-label="Toolbox shortcuts">
                                    <span className="studio-toolbox-launcher__label">
                                        <Wrench size={14} aria-hidden="true" /> Toolbox
                                    </span>
                                    <span className="studio-toolbox-launcher__hint">Tools that check your evidence without changing the process</span>
                                    {([['rag', 'RAG Search'], ['gap', 'Gap Hunter'], ['privacy', 'Privacy sandbox']] as const).map(([id, label]) => (
                                        <button
                                            key={id}
                                            type="button"
                                            className="btn btn--secondary btn--sm"
                                            aria-label={`Open ${label} in the toolbox`}
                                            onClick={() => { setToolboxTool(id); setSidePanel('toolbox'); }}
                                        >
                                            {label}
                                        </button>
                                    ))}
                                </div>
                                {selectedProcess && (
                                    <div className="studio-stage-nav">
                                        <button type="button" className="btn btn--primary btn--sm" onClick={() => continueTo('current_map')}>
                                            Continue to Current map <ArrowRight size={14} aria-hidden="true" />
                                        </button>
                                    </div>
                                )}
                                </>)}

                                {stage === 'current_map' && selectedProcess && (<>
                                    {/* Step 1: synthesize the As-Is map from all linked evidence */}
                                    <AsIsDraftPanel
                                        key={selectedProcess.id}
                                        processId={selectedProcess.id}
                                        processName={selectedProcess.name}
                                        linkedEvidenceCount={linkedEvidence.length}
                                    />
                                    {/* Step 2: the saved current map */}
                                    <section className="card glass-panel discovery-step-card discovery-step-card--step1" aria-label="Saved current map">
                                        <header className="discovery-step__header">
                                            <div className="discovery-step__heading-group">
                                                <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">2</span>
                                                <div className="discovery-step__title-wrap">
                                                    <span className="discovery-step__eyebrow discovery-step__eyebrow--1">Step 2 of 2</span>
                                                    <h3 className="discovery-step__title">
                                                        <GitBranch size={18} color="#7dd3fc" aria-hidden="true" />
                                                        <span>Saved map versions</span>
                                                    </h3>
                                                </div>
                                            </div>
                                        </header>
                                        <CurrentMapVersions
                                            processId={selectedProcess.id}
                                            processName={selectedProcess.name}
                                            revision={selectedProcess.graph_revision ?? 1}
                                            renderMap={version => (
                                                <ProcessFlowCanvas
                                                    key={`${selectedProcess.id}-${version.revision}`}
                                                    processName={selectedProcess.name}
                                                    status={selectedProcess.status}
                                                    rawNodes={version.nodes as ProcessGraphNode[]}
                                                    rawEdges={version.edges as ProcessGraphEdge[]}
                                                    stepOverlays={version.is_current ? enrichedStepOverlays : []}
                                                    lastAnalysis={version.is_current ? (selectedProcess.last_analysis ?? null) as Record<string, unknown> | null : null}
                                                    extraViews={version.is_current ? buildExtraViewsForProcess(selectedProcess, { includeCompare: false, useActiveEval: true }) : undefined}
                                                    groupFlowViews
                                                />
                                            )}
                                        />
                                    </section>
                                    <div className="studio-stage-nav">
                                        <button type="button" className="btn btn--secondary btn--sm" onClick={() => continueTo('evidence')}>
                                            Back to Evidence
                                        </button>
                                        <button type="button" className="btn btn--primary btn--sm" disabled={!selectedProcess.graph_nodes?.length} onClick={() => continueTo('diagnosis')}>
                                            Continue to Diagnosis <ArrowRight size={14} aria-hidden="true" />
                                        </button>
                                    </div>
                                </>)}
                            </div>
                        );
                    })()}

                    {/* ==================== TAB 2: PROCESS DIAGNOSIS & ROI ==================== */}
                    {tab === 'methodologies' && (() => {
                        const es = language === 'es';
                        const toggleDiagTool = (tool: 'catalog' | 'storyteller' | 'math') =>
                            setDiagTool(prev => (prev === tool ? null : tool));

                        return (
                        <div className="meth-layout">
                            {/* Primary 2-Column Step Flow: Step 1 (Configure & Calculate) -> Step 2 (Review & Continue) */}
                            <div className="meth-steps-grid">
                                {/* STEP 1 OF 2: Configure & Run */}
                                <section
                                    className="card glass-panel discovery-step-card discovery-step-card--step1"
                                    aria-label={es ? 'Paso 1: Configurar y ejecutar diagnóstico' : 'Step 1: Configure & run diagnosis'}
                                >
                                    <header className="discovery-step__header">
                                        <div className="discovery-step__heading-group">
                                            <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">1</span>
                                            <div className="discovery-step__title-wrap">
                                                <span className="discovery-step__eyebrow discovery-step__eyebrow--1">
                                                    {es ? 'Paso 1 de 2' : 'Step 1 of 2'}
                                                </span>
                                                <h3 className="discovery-step__title">
                                                    <SlidersHorizontal size={18} color="#7dd3fc" aria-hidden="true" />
                                                    <span>{es ? 'Configurar y calcular diagnóstico' : 'Configure & run diagnosis'}</span>
                                                </h3>
                                            </div>
                                        </div>
                                    </header>

                                    <p className="discovery-step__guide discovery-step__guide--1">
                                        {es ? (
                                            <>
                                                <strong>Qué haces aquí:</strong> ajusta el coste/hora del equipo que construye la automatización y el escenario de volumen, luego ejecuta el motor determinista para calcular <strong>OPI-P</strong>, cuellos de botella y <strong>ROI a 3 años</strong>.
                                            </>
                                        ) : (
                                            <>
                                                <strong>What you do here:</strong> adjust the hourly cost of the team that builds the automation and the volume scenario, then run the deterministic engine to calculate <strong>OPI-P</strong>, bottlenecks, and <strong>3-year ROI</strong>.
                                            </>
                                        )}
                                    </p>

                                    <div className="meth-inputs-grid">
                                        <label className="meth-field">
                                            <span className="meth-field__label">
                                                {es ? 'Coste/hora de construcción (€/h)' : 'Build cost per hour (€/h)'}
                                            </span>
                                            <input
                                                type="number"
                                                min={20}
                                                max={300}
                                                step={5}
                                                className="form-input"
                                                value={consultantRate}
                                                onChange={e => setConsultantRate(Math.max(10, Number(e.target.value) || 65))}
                                            />
                                            {selectedProcess?.hourly_rate != null && (
                                                <span className="text-xs text-muted">
                                                    {es
                                                        ? `Coste/hora del personal del proceso: ${selectedProcess.hourly_rate} €/h (dato del proceso)`
                                                        : `Process staff cost per hour: ${selectedProcess.hourly_rate} €/h (from the process)`}
                                                </span>
                                            )}
                                        </label>

                                        <label className="meth-field">
                                            <span className="meth-field__label">
                                                {es ? 'Escenario de volumen' : 'Volume scenario'}
                                            </span>
                                            <select
                                                className="form-select"
                                                aria-label="CFO Volume Scenario"
                                                value={String(scenarioMult)}
                                                onChange={e => setScenarioMult(Number(e.target.value))}
                                            >
                                                <option value="0.7">Conservative (0.7×)</option>
                                                <option value="1">Base Case (1.0×)</option>
                                                <option value="1.25">Optimistic (1.25×)</option>
                                            </select>
                                        </label>
                                    </div>

                                    <div className="meth-step-footer">
                                        <button
                                            type="button"
                                            className={`btn btn--full ${evalData ? 'btn--secondary' : 'btn--primary'}`}
                                            disabled={!selectedProcessId || evaluateMutation.isPending}
                                            onClick={() => selectedProcessId && evaluateMutation.mutate(selectedProcessId)}
                                        >
                                            <span className="meth-btn-content">
                                                <Calculator size={15} aria-hidden="true" />
                                                <span>
                                                    {evaluateMutation.isPending
                                                        ? 'Running all 17 Methodologies...'
                                                        : 'Run 17 Methodologies + OPI-P + ROI'}
                                                </span>
                                            </span>
                                        </button>
                                    </div>
                                </section>

                                {/* STEP 2 OF 2: Review Results, Continue to To-Be & Optional Extras */}
                                <section
                                    className="card glass-panel discovery-step-card discovery-step-card--step2"
                                    aria-label={es ? 'Paso 2: Revisar y pasar a To-Be' : 'Step 2: Review & continue to To-Be'}
                                >
                                    <header className="discovery-step__header">
                                        <div className="discovery-step__heading-group">
                                            <span className="discovery-step__number-pill discovery-step__number-pill--2" aria-hidden="true">2</span>
                                            <div className="discovery-step__title-wrap">
                                                <span className="discovery-step__eyebrow discovery-step__eyebrow--2">
                                                    {es ? 'Paso 2 de 2' : 'Step 2 of 2'}
                                                </span>
                                                <h3 className="discovery-step__title">
                                                    <CheckCircle2 size={18} color="#6ee7b7" aria-hidden="true" />
                                                    <span>{es ? 'Revisar y pasar al diseño To-Be' : 'Review & move to To-Be design'}</span>
                                                </h3>
                                            </div>
                                        </div>

                                        {evalData && opiP ? (
                                            <span className="meth-status-pill meth-status-pill--ready">
                                                <CheckCircle2 size={12} aria-hidden="true" />
                                                <span>OPI-P {opiP.score}/100</span>
                                            </span>
                                        ) : (
                                            <span className="meth-status-pill meth-status-pill--pending">
                                                {es ? 'Pendiente Paso 1' : 'Run Step 1 first'}
                                            </span>
                                        )}
                                    </header>

                                    <p className="discovery-step__guide discovery-step__guide--2">
                                        {es ? (
                                            <>
                                                <strong>Qué haces aquí:</strong> analiza las métricas y el plan por paso de abajo para decidir qué eliminar, simplificar o automatizar. Cuando estés listo, pasa al <strong>diseño To-Be</strong>.
                                            </>
                                        ) : (
                                            <>
                                                <strong>What you do here:</strong> inspect the metrics and step action plan below to decide what to eliminate, simplify, or automate. When ready, continue to your <strong>To-Be design</strong>.
                                            </>
                                        )}
                                    </p>

                                    <div className="meth-step-footer">
                                        <button
                                            type="button"
                                            className="btn btn--primary btn--full"
                                            disabled={!evalData}
                                            onClick={() => setTab('generator')}
                                        >
                                            <span className="meth-btn-content">
                                                <span>Continue to To-Be Design</span>
                                                <ArrowRight size={15} aria-hidden="true" />
                                            </span>
                                        </button>

                                        {evalData && (
                                            <div className="meth-extras-panel">
                                                <span className="meth-extras-panel__title">
                                                    {es ? 'Extras opcionales · No obligatorios para continuar' : 'Optional extras · Not required to continue'}
                                                </span>
                                                <div className="meth-extras-list">
                                                    <span className="meth-extra-chip">
                                                        <button
                                                            type="button"
                                                            className="btn btn--secondary btn--sm"
                                                            onClick={handleConvertQuickWinsToInitiatives}
                                                        >
                                                            <span className="meth-btn-content">
                                                                <Target size={13} color="#7dd3fc" aria-hidden="true" />
                                                                <span>Quick Wins → Initiatives</span>
                                                            </span>
                                                        </button>
                                                        <InfoPopover
                                                            align="end"
                                                            label={es ? 'Ayuda sobre Quick Wins a Iniciativas' : 'Help for Quick Wins to Initiatives'}
                                                            title={es ? 'Extra · Enviar Quick Wins a Iniciativas' : 'Extra · Send Quick Wins to Initiatives'}
                                                            body={es
                                                                ? 'Acción opcional (no necesaria para pasar a To-Be). Convierte automáticamente los pasos clasificados como Quick Win en tareas del módulo de Iniciativas y Roadmaps.'
                                                                : 'Optional extra (not needed to move to To-Be). Turns steps classified as Quick Wins into trackable items in your Initiatives & Roadmaps module.'}
                                                        />
                                                    </span>

                                                    <span className="meth-extra-chip">
                                                        <button
                                                            type="button"
                                                            className="btn btn--secondary btn--sm"
                                                            disabled={sealRoiReportMutation.isPending}
                                                            onClick={async () => {
                                                                const ok = await confirmAction({
                                                                    title: 'Seal Forensic ROI Snapshot (SOP 04)?',
                                                                    message: `Company: ${selectedClient?.name ?? 'Active company'} · Process: ${selectedProcess?.name ?? 'Active process'} (OPI-P ${opiP?.score ?? '—'}/100, Rate ${consultantRate} €/h). This locks an immutable SHA-256 document snapshot for review and audit. Sealing this report does not approve the pilot, activate ERP automation, or grant a Go/No-Go release decision.`,
                                                                    confirmLabel: 'Seal Document Snapshot (SHA-256)',
                                                                });
                                                                if (ok) sealRoiReportMutation.mutate();
                                                            }}
                                                        >
                                                            <span className="meth-btn-content">
                                                                <Lock size={13} color="#6ee7b7" aria-hidden="true" />
                                                                <span>Seal ROI Audit PDF</span>
                                                            </span>
                                                        </button>
                                                        <InfoPopover
                                                            align="end"
                                                            label={es ? 'Ayuda sobre Sellar ROI Audit PDF' : 'Help for Seal ROI Audit PDF'}
                                                            title={es ? 'Extra · Sellar informe de diagnóstico (SOP 04)' : 'Extra · Seal diagnostic snapshot (SOP 04)'}
                                                            body={es
                                                                ? 'Acción opcional de auditoría. Guarda una copia inmutable con huella SHA-256 y PDF en Exec Reports para compartir o enviar a revisión. No aprueba el piloto ni activa automatizaciones.'
                                                                : 'Optional audit action. Locks an immutable SHA-256 snapshot and PDF in Exec Reports for sharing or review. Does not approve pilots or activate automation.'}
                                                        />
                                                    </span>

                                                    {commercialMode && (
                                                        <span className="meth-extra-chip">
                                                            <button
                                                                type="button"
                                                                className="btn btn--secondary btn--sm"
                                                                disabled={!selectedProcessId || sowPreviewMutation.isPending}
                                                                onClick={() => selectedProcessId && sowPreviewMutation.mutate(selectedProcessId)}
                                                            >
                                                                <span className="meth-btn-content">
                                                                    <FileText size={13} color="#c7d2fe" aria-hidden="true" />
                                                                    <span>
                                                                        {sowPreviewMutation.isPending
                                                                            ? 'Drafting & Verifying SOW...'
                                                                            : 'Draft & Review Commercial SOW'}
                                                                    </span>
                                                                </span>
                                                            </button>
                                                            <InfoPopover
                                                                align="end"
                                                                label={es ? 'Ayuda sobre SOW comercial' : 'Help for Commercial SOW'}
                                                                title={es ? 'Extra · Propuesta SOW externa' : 'Extra · External Commercial SOW'}
                                                                body={es
                                                                    ? 'Opción reservada a administradores para encargos externos. Redacta un SOW con candado numérico que requiere revisión humana antes de sellarse.'
                                                                    : 'Admin-only option for external engagements. Drafts a numeric-locked SOW requiring human review before sealing.'}
                                                            />
                                                        </span>
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                </section>
                            </div>

                            {evalData && opiP && methData && roiSummary && (
                                <>
                                    {/* Top KPI Strip: OPI-P + Hard Savings + Sigma/RPN + BPR/TOC */}
                                    <div className="meth-kpi-grid">
                                        <div className="card glass-panel meth-kpi-card meth-kpi-card--sky">
                                            <div className="meth-kpi-card__head">
                                                <span className="meth-kpi-card__label">
                                                    <span className="meth-kpi-card__icon meth-kpi-card__icon--sky" aria-hidden="true">
                                                        <Gauge size={13} />
                                                    </span>
                                                    <span>OPI-P Process Index</span>
                                                </span>
                                                <InfoPopover
                                                    label={es ? 'Concepto de OPI-P' : 'OPI-P concept'}
                                                    title={es ? '¿Qué es OPI-P (0–100)?' : 'What is OPI-P (0–100)?'}
                                                    body={es
                                                        ? 'Índice global de salud del proceso (0 a 100). Suma 4 cuadrantes de 0 a 25 puntos: Q1 Eficiencia de flujo (trabajo vs. espera), Q2 Calidad y errores, Q3 Salud de cuellos de botella y Q4 Madurez digital/automatización. ≥75 Saludable · 50–74 Mejorable · <50 Crítico.'
                                                        : 'Overall process health index (0–100), summing 4 quadrants of 0–25 pts: Q1 Flow Efficiency (work vs. wait), Q2 Quality & Capability, Q3 Bottleneck Health, and Q4 Digital/Automation Readiness. ≥75 Healthy · 50–74 Moderate · <50 Critical.'}
                                                />
                                            </div>
                                            <div className="meth-kpi-card__value" style={{ color: opiP.score >= 75 ? '#34d399' : opiP.score >= 50 ? '#fbbf24' : '#f87171' }}>
                                                {opiP.score} / 100
                                            </div>
                                            <div className="meth-kpi-card__meta">
                                                Q1:{opiP.quadrants.q1_flow_efficiency} · Q2:{opiP.quadrants.q2_quality_capability} · Q3:{opiP.quadrants.q3_bottleneck_health} · Q4:{opiP.quadrants.q4_telemetry_automation}
                                            </div>
                                        </div>

                                        <div className="card glass-panel meth-kpi-card meth-kpi-card--emerald">
                                            <div className="meth-kpi-card__head">
                                                <span className="meth-kpi-card__label">
                                                    <span className="meth-kpi-card__icon meth-kpi-card__icon--emerald" aria-hidden="true">
                                                        <TrendingUp size={13} />
                                                    </span>
                                                    <span>{es ? 'Ahorro neto proyectado' : 'Projected net savings'}</span>
                                                </span>
                                                <InfoPopover
                                                    label={es ? 'Concepto de Ahorro Anual, Payback y VAN' : 'Hard Savings, Payback & NPV concept'}
                                                    title={es ? 'Ahorro anual, Payback y VAN (3Y NPV)' : 'Annual Savings, Payback & 3Y NPV'}
                                                    body={es
                                                        ? 'El modelo estima el ahorro combinando horas liberadas + reducción de COPQ (Coste de Mala Calidad: rehacer errores y duplicados). La cifra principal es una proyección prudente: supone que se consigue la mitad del ahorro modelado y descuenta el mantenimiento completo; el techo es el modelo completo. Payback indica en cuántos meses se recupera el coste de implantación y 3Y NPV es el valor neto a 3 años al 10% de descuento.'
                                                        : 'The model estimates savings from released labor hours plus reduced COPQ (Cost of Poor Quality: rework and errors). The headline is a conservative projection: half of the modeled savings realised, full maintenance OPEX deducted; the ceiling is the full model. Payback is months to recover build cost and 3Y NPV is net present value over 3 years at a 10% discount rate.'}
                                                />
                                            </div>
                                            <div className="meth-kpi-card__value" style={{ color: '#34d399' }}>
                                                {roiSummary.projection
                                                    ? `${formatCurrency(roiSummary.projection.net_annual_savings, selectedClient?.country)}/yr`
                                                    : 'N/A'}
                                            </div>
                                            <div className="meth-kpi-card__meta">
                                                Payback {roiSummary.projection?.payback_months != null ? `${roiSummary.projection.payback_months}m` : 'N/A'} · 3Y NPV:{' '}
                                                <strong>{roiSummary.projection ? formatCurrency(roiSummary.projection.npv_3yr, selectedClient?.country) : 'N/A'}</strong>
                                            </div>
                                            <div className="meth-kpi-card__meta">
                                                {es ? 'Techo del diseño (modelo completo)' : 'Design ceiling (full model)'}: {formatCurrency(roiSummary.total_annual_hard_savings, selectedClient?.country)}/yr
                                            </div>
                                        </div>

                                        <div className="card glass-panel meth-kpi-card meth-kpi-card--indigo">
                                            <div className="meth-kpi-card__head">
                                                <span className="meth-kpi-card__label">
                                                    <span className="meth-kpi-card__icon meth-kpi-card__icon--indigo" aria-hidden="true">
                                                        <ShieldAlert size={13} />
                                                    </span>
                                                    <span>Sigma &amp; PFMEA RPN</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Concepto de Sigma, DPMO y PFMEA RPN' : 'Sigma, DPMO & PFMEA RPN concept'}
                                                    title={es ? 'Nivel Sigma, DPMO y Riesgo PFMEA (RPN)' : 'Sigma Level, DPMO & PFMEA Risk (RPN)'}
                                                    body={es
                                                        ? 'Nivel Sigma (σ) y DPMO (Defectos Por Millón de Oportunidades) miden la calidad y estabilidad del proceso: a mayor Sigma, menos errores. Max RPN (1–125) evalúa el peor riesgo operativo (Ocurrencia × Severidad × Detección); si es alto conviene añadir controles antes de automatizar.'
                                                        : 'Sigma Level (σ) and DPMO (Defects Per Million Opportunities) measure process quality and stability—higher Sigma means fewer errors. Max RPN (1–125) scores the highest failure risk (Occurrence × Severity × Detection); high RPN requires controls before automating.'}
                                                />
                                            </div>
                                            <div className="meth-kpi-card__value" style={{ color: '#a5b4fc' }}>
                                                {methData.sigma_copq.sigma_level}σ
                                            </div>
                                            <div className="meth-kpi-card__meta">
                                                DPMO: {methData.sigma_copq.dpmo.toLocaleString()} · Max RPN: {methData.pfmea.max_rpn}/125
                                            </div>
                                        </div>

                                        <div className={`card glass-panel meth-kpi-card ${methData.bpr.bpr_required ? 'meth-kpi-card--amber' : 'meth-kpi-card--emerald'}`}>
                                            <div className="meth-kpi-card__head">
                                                <span className="meth-kpi-card__label">
                                                    <span className={`meth-kpi-card__icon ${methData.bpr.bpr_required ? 'meth-kpi-card__icon--amber' : 'meth-kpi-card__icon--emerald'}`} aria-hidden="true">
                                                        {methData.bpr.bpr_required ? <AlertTriangle size={13} /> : <CheckCircle2 size={13} />}
                                                    </span>
                                                    <span>BPR Gate &amp; TOC</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Concepto de BPR Gate y Cuello de Botella TOC' : 'BPR Gate & TOC Bottleneck concept'}
                                                    title={es ? 'Puerta BPR y Cuello de Botella (TOC)' : 'BPR Gate & TOC Bottleneck'}
                                                    body={es
                                                        ? 'BPR Gate indica si el proceso necesita simplificarse o rediseñarse primero antes de automatizar (para evitar automatizar desperdicio). El cuello de botella TOC (Teoría de Restricciones) es el paso que frena el ritmo global: mejorarlo primero da el mayor impacto.'
                                                        : 'BPR Gate flags whether the process must be simplified/redesigned before automating (avoiding automating waste). The TOC Bottleneck (Theory of Constraints) is the step limiting overall throughput—fixing it first yields the highest impact.'}
                                                />
                                            </div>
                                            <div className="meth-kpi-card__verdict" style={{ color: methData.bpr.bpr_required ? '#fbbf24' : '#34d399' }}>
                                                {methData.bpr.bpr_required ? 'BPR Redesign First' : 'Ready for Lean + Automation'}
                                            </div>
                                            <div className="meth-kpi-card__meta">
                                                Constraint: <strong>{methData.toc.primary_bottleneck.name}</strong>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Executive Recharts Panels: OPI-P 4-Quadrants + Annual Savings vs Cost */}
                                    <div className="meth-charts-grid">
                                        <div className="card glass-panel meth-chart-card">
                                            <div className="meth-chart-head">
                                                <span className="meth-chart-title">
                                                    <BarChart3 size={16} color="#a5b4fc" aria-hidden="true" />
                                                    <span>OPI-P 4-Quadrant Score (0–25 pts each)</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Cómo leer los 4 cuadrantes OPI-P' : 'How to read OPI-P quadrants'}
                                                    title={es ? 'Desglose OPI-P por cuadrante' : 'OPI-P quadrant breakdown'}
                                                    body={es
                                                        ? 'Compara de un vistazo dónde pierde puntos el proceso: barras bajas en Flujo (esperas), Calidad (errores), Cuellos de botella o Automatización señalan exactamente qué priorizar en el diseño To-Be.'
                                                        : 'Shows at a glance where the process loses score: lower bars in Flow (waits), Quality (errors), Bottlenecks, or Automation show what to prioritize in To-Be.'}
                                                />
                                            </div>
                                            <div style={{ width: '100%', height: 200 }}>
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart data={opiPChartData}>
                                                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                                                        <XAxis dataKey="name" stroke="#94a3b8" fontSize={11} />
                                                        <YAxis domain={[0, 25]} stroke="#94a3b8" fontSize={11} />
                                                        <Tooltip contentStyle={{ background: '#04182c', border: '1px solid #334155', borderRadius: 8, color: '#f8fafc' }} />
                                                        <Bar dataKey="score" fill="#818cf8" radius={[6, 6, 0, 0]} />
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>

                                        <div className="card glass-panel meth-chart-card">
                                            <div className="meth-chart-head">
                                                <span className="meth-chart-title">
                                                    <TrendingUp size={16} color="#6ee7b7" aria-hidden="true" />
                                                    <span>{es ? 'Ahorro modelado frente a coste de construcción por paso' : 'Modeled savings vs. build cost by step'}</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Cómo leer Ahorro vs. Coste por paso' : 'How to read Savings vs. Cost'}
                                                    title={es ? 'Ahorro anual vs. coste de implantación' : 'Annual savings vs. implementation cost'}
                                                    body={es
                                                        ? 'Compara el ahorro anual estimado (verde) frente al coste puntual de implantación (ámbar) en cada paso. Cuando la barra verde supera ampliamente la ámbar, el retorno es rápido (Quick Win).'
                                                        : 'Compares estimated annual savings (green) against one-off build cost (amber) per step. Steps where green clearly exceeds amber deliver faster payback (Quick Wins).'}
                                                />
                                            </div>
                                            <div style={{ width: '100%', height: 200 }}>
                                                <ResponsiveContainer width="100%" height="100%">
                                                    <BarChart data={roiChartData}>
                                                        <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                                                        <XAxis dataKey="name" stroke="#94a3b8" fontSize={10} />
                                                        <YAxis stroke="#94a3b8" fontSize={11} />
                                                        <Tooltip contentStyle={{ background: '#04182c', border: '1px solid #334155', borderRadius: 8, color: '#f8fafc' }} />
                                                        <Bar dataKey="savings" name="Modeled annual savings" fill="#10b981" radius={[6, 6, 0, 0]} />
                                                        <Bar dataKey="cost" name="Impl. Cost" fill="#f59e0b" radius={[6, 6, 0, 0]} />
                                                    </BarChart>
                                                </ResponsiveContainer>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Step Action Plan (6-Tier Lean-First Recommendations) */}
                                    <section className="card glass-panel discovery-step-card discovery-step-card--step3">
                                        <header className="meth-plan-header">
                                            <div className="meth-plan-title">
                                                <Layers size={18} color="#c7d2fe" aria-hidden="true" />
                                                <h3 className="discovery-step__title">
                                                    {es ? 'Plan de acción por paso (6 niveles)' : 'Step Action Plan (6 Tiers)'}
                                                </h3>
                                                <InfoPopover
                                                    wide
                                                    label={es ? 'Guía de los 6 niveles de acción' : 'Guide to the 6 action tiers'}
                                                    title={es ? 'Los 6 niveles de decisión (Lean primero)' : 'The 6 Decision Tiers (Lean-first)'}
                                                    body={es
                                                        ? 'Nexus clasifica cada paso en orden estricto para no automatizar tareas innecesarias:'
                                                        : 'Nexus classifies every step in strict Lean-first order so waste is never automated:'}
                                                    items={[
                                                        { color: TIER_COLORS.ELIMINATE, label: '1. ELIMINATE', description: es ? 'Paso sin valor añadido (NVA): eliminar antes de automatizar.' : 'Non-value-add waste: remove rather than automate.' },
                                                        { color: TIER_COLORS.SIMPLIFY_STANDARDIZE, label: '2. SIMPLIFY_STANDARDIZE', description: es ? 'Estandarizar plantillas, reglas o controles antes de invertir.' : 'Standardize rules, inputs, or checklists first.' },
                                                        { color: TIER_COLORS.KEEP_MANUAL, label: '3. KEEP_MANUAL', description: es ? 'Mejor mantenerlo humano (bajo volumen, juicio o trato cercano).' : 'Keep manual (low volume, judgment, or relationship work).' },
                                                        { color: TIER_COLORS.HUMAN_IN_THE_LOOP, label: '4. HUMAN_IN_THE_LOOP', description: es ? 'Asistido por software/IA, pero con aprobación humana obligatoria.' : 'Software/AI-assisted with mandatory human approval.' },
                                                        { color: TIER_COLORS.AUTOMATE_DETERMINISTIC, label: '5. AUTOMATE_DETERMINISTIC', description: es ? 'Reglas claras y repetitivas: automatizar con integraciones/workflows.' : 'Rule-based repetitive work: automate deterministically.' },
                                                        { color: TIER_COLORS.AUTOMATE_AI_AGENT, label: '6. AUTOMATE_AI_AGENT', description: es ? 'Requiere interpretar texto/documentos no estructurados con control.' : 'Unstructured documents/text suited to governed AI agents.' },
                                                    ]}
                                                />
                                            </div>
                                        </header>

                                        <p className="discovery-step__guide discovery-step__guide--3">
                                            {es ? (
                                                <>
                                                    Clasifica cada paso del proceso actual en uno de <strong>6 niveles</strong>, priorizando siempre <strong>eliminar o simplificar antes de automatizar</strong>. Sirve para decidir qué cambiar en el diseño <strong>To-Be</strong> y detectar qué mejoras tienen mayor impacto con menor esfuerzo (<strong>Quick Wins</strong>).
                                                </>
                                            ) : (
                                                <>
                                                    Classifies each step into <strong>6 tiers</strong>, always prioritizing <strong>eliminating or simplifying before automating</strong>. Use it to decide what to change in your <strong>To-Be</strong> design and spot high-impact, low-effort <strong>Quick Wins</strong>.
                                                </>
                                            )}
                                        </p>

                                        <div className="table-wrapper" tabIndex={0} role="region" aria-label="6-Tier Automation Recommendations">
                                            <table className="data-table" style={{ width: '100%' }}>
                                                <thead>
                                                    <tr>
                                                        <th>Step / Lane</th>
                                                        <th>
                                                            <span className="meth-th-help">
                                                                VA
                                                                <InfoPopover
                                                                    label={es ? 'Qué es VA / BVA / NVA' : 'What is VA / BVA / NVA'}
                                                                    title={es ? 'Clasificación de valor (VA)' : 'Value-Add classification (VA)'}
                                                                    body={es
                                                                        ? 'VA: aporta valor directo al cliente · BVA/BNVA: necesario por negocio/normativa · NVA: desperdicio candidato a eliminar.'
                                                                        : 'VA: direct customer value · BVA/BNVA: business/compliance required · NVA: waste candidate for elimination.'}
                                                                />
                                                            </span>
                                                        </th>
                                                        <th>Recommended Tier</th>
                                                        <th>
                                                            <span className="meth-th-help">
                                                                DAS / AIS
                                                                <InfoPopover
                                                                    align="end"
                                                                    label={es ? 'Qué es DAS / AIS' : 'What is DAS / AIS'}
                                                                    title="DAS / AIS"
                                                                    body={es
                                                                        ? 'DAS (Deterministic Automation Score): viabilidad para automatizar por reglas. AIS (AI Suitability): idoneidad para asistencia de IA.'
                                                                        : 'DAS (Deterministic Automation Score): suitability for rule-based automation. AIS (AI Suitability): fit for governed AI assistance.'}
                                                                />
                                                            </span>
                                                        </th>
                                                        <th>{es ? 'Ahorro modelado / año' : 'Modeled savings / yr'}</th>
                                                        <th>Size / Payback</th>
                                                        <th>
                                                            <span className="meth-th-help">
                                                                Quadrant
                                                                <InfoPopover
                                                                    align="end"
                                                                    label={es ? 'Qué es Quadrant' : 'What is Quadrant'}
                                                                    title={es ? 'Matriz Impacto / Esfuerzo' : 'Impact / Effort Quadrant'}
                                                                    body={es
                                                                        ? 'QUICK_WIN: alto impacto y esfuerzo bajo (prioridad 1) · STRATEGIC_BET: alto impacto y mayor esfuerzo · FILL_IN: mejora táctica menor.'
                                                                        : 'QUICK_WIN: high impact, low effort (do first) · STRATEGIC_BET: high impact, higher effort · FILL_IN: smaller tactical improvement.'}
                                                                />
                                                            </span>
                                                        </th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {stepRecs.map(r => (
                                                        <tr key={r.node_id}>
                                                            <td>
                                                                <strong>{r.step_name}</strong>
                                                                {r.is_toc_bottleneck && (
                                                                    <span className="meth-bottleneck-tag">
                                                                        <Flame size={11} aria-hidden="true" />
                                                                        <span>{es ? 'Cuello de botella' : 'Bottleneck'}</span>
                                                                    </span>
                                                                )}
                                                                <div className="text-xs text-muted">{r.role_lane} — {r.rationale}</div>
                                                            </td>
                                                            <td><span className="badge badge--neutral">{r.va_classification}</span></td>
                                                            <td>
                                                                <span
                                                                    style={{
                                                                        fontSize: '10px',
                                                                        fontWeight: 700,
                                                                        padding: '3px 8px',
                                                                        borderRadius: '999px',
                                                                        background: `${TIER_COLORS[r.recommended_tier] || '#6366f1'}22`,
                                                                        color: TIER_COLORS[r.recommended_tier] || '#6366f1',
                                                                    }}
                                                                >
                                                                    {r.recommended_tier}
                                                                </span>
                                                            </td>
                                                            <td className="text-xs">{r.das_score} / {r.ais_score}</td>
                                                            <td><strong>{formatCurrency(r.annual_hard_savings, selectedClient?.country)}</strong></td>
                                                            <td className="text-xs">{r.tshirt_size} · {r.payback_months !== null ? `${r.payback_months}m` : 'N/A'}</td>
                                                            <td>
                                                                <span
                                                                    style={{
                                                                        fontSize: '10px',
                                                                        fontWeight: 700,
                                                                        padding: '2px 8px',
                                                                        borderRadius: '999px',
                                                                        background: `${QUADRANT_COLORS[r.quadrant] || '#94a3b8'}22`,
                                                                        color: QUADRANT_COLORS[r.quadrant] || '#94a3b8',
                                                                    }}
                                                                >
                                                                    {r.quadrant}
                                                                </span>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        </div>
                                    </section>
                                </>
                            )}

                            {/* Compact Horizontal Bottom Utility Bar (mirrors DiscoveryUtilityTools in Tab 1) */}
                            <section
                                className="discovery-tools"
                                aria-label={es ? 'Herramientas auxiliares de diagnóstico' : 'Auxiliary diagnosis tools'}
                            >
                                <div className="discovery-tools__bar">
                                    {/* Tab 1: 17 Methodologies Catalog */}
                                    <div className={`discovery-tool-tab ${diagTool === 'catalog' ? 'discovery-tool-tab--active' : ''}`}>
                                        <div className="discovery-tool-tab__left">
                                            <button
                                                type="button"
                                                className="discovery-tool__toggle"
                                                aria-expanded={diagTool === 'catalog'}
                                                onClick={() => toggleDiagTool('catalog')}
                                            >
                                                <span className="discovery-tool__icon discovery-tool__icon--rag" aria-hidden="true">
                                                    <BookOpen size={15} />
                                                </span>
                                                <span className="discovery-tool__title">
                                                    {es ? `17 Metodologías (${(catalogQuery.data ?? []).length})` : `17 Methodologies (${(catalogQuery.data ?? []).length})`}
                                                </span>
                                            </button>
                                            <InfoPopover
                                                label={es ? 'Qué son las 17 metodologías' : 'About the 17 methodologies'}
                                                title={es ? 'Catálogo de 17 metodologías' : '17-Methodology Catalog'}
                                                body={es
                                                    ? 'Consulta la lista completa de marcos Lean Six Sigma, TOC, PFMEA, BPR y ROI que se ejecutan de forma determinista en cada evaluación.'
                                                    : 'Browse the full list of Lean Six Sigma, TOC, PFMEA, BPR, and ROI frameworks executed deterministically on every run.'}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            className={`discovery-tool__chevron ${diagTool === 'catalog' ? 'discovery-tool__chevron--open' : ''}`}
                                            aria-label={diagTool === 'catalog' ? 'Collapse 17 Methodologies' : 'Expand 17 Methodologies'}
                                            aria-expanded={diagTool === 'catalog'}
                                            onClick={() => toggleDiagTool('catalog')}
                                        >
                                            <ChevronDown size={14} aria-hidden="true" />
                                        </button>
                                    </div>

                                    {/* Tab 2: Executive Briefs (Storyteller) */}
                                    <div className={`discovery-tool-tab ${diagTool === 'storyteller' ? 'discovery-tool-tab--active' : ''}`}>
                                        <div className="discovery-tool-tab__left">
                                            <button
                                                type="button"
                                                className="discovery-tool__toggle"
                                                aria-expanded={diagTool === 'storyteller'}
                                                onClick={() => toggleDiagTool('storyteller')}
                                            >
                                                <span className="discovery-tool__icon meth-tool-icon--indigo" aria-hidden="true">
                                                    <MessageSquareText size={15} />
                                                </span>
                                                <span className="discovery-tool__title">
                                                    {es ? 'Resúmenes ejecutivos' : 'Executive Briefs'}
                                                </span>
                                            </button>
                                            <InfoPopover
                                                wide
                                                label={es ? 'Ayuda sobre Resúmenes ejecutivos' : 'Help for Executive Briefs'}
                                                title={es ? 'Extra · Resúmenes internos por audiencia' : 'Extra · Audience-tailored internal briefs'}
                                                body={es
                                                    ? 'Herramienta opcional de comunicación interna (no modifica el proceso). Redacta resúmenes listos para copiar con candado numérico estricto:'
                                                    : 'Optional internal communication tool (never modifies process data). Drafts copy-ready briefs strictly locked to the calculated numbers:'}
                                                items={[
                                                    { label: 'Brief CEO', description: es ? 'Visión ejecutiva: impacto estratégico, salud OPI-P y decisión recomendada.' : 'Executive brief: strategic impact, OPI-P health, and recommended decision.' },
                                                    { label: 'Case CFO', description: es ? 'Caso financiero: ahorro anual, Payback, VAN a 3 años y supuestos.' : 'Financial case: annual savings, payback, 3-year NPV, and assumptions.' },
                                                    { label: 'Playbook Equipo', description: es ? 'Guía práctica para operaciones: cuellos de botella, cambios y controles.' : 'Operations playbook: bottlenecks, step changes, and operational controls.' },
                                                ]}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            className={`discovery-tool__chevron ${diagTool === 'storyteller' ? 'discovery-tool__chevron--open' : ''}`}
                                            aria-label={diagTool === 'storyteller' ? 'Collapse Executive Briefs' : 'Expand Executive Briefs'}
                                            aria-expanded={diagTool === 'storyteller'}
                                            onClick={() => toggleDiagTool('storyteller')}
                                        >
                                            <ChevronDown size={14} aria-hidden="true" />
                                        </button>
                                    </div>

                                    {/* Tab 3: Deterministic Math Audit JSON */}
                                    <div className={`discovery-tool-tab ${diagTool === 'math' ? 'discovery-tool-tab--active' : ''}`}>
                                        <div className="discovery-tool-tab__left">
                                            <button
                                                type="button"
                                                className="discovery-tool__toggle"
                                                aria-expanded={diagTool === 'math'}
                                                onClick={() => toggleDiagTool('math')}
                                            >
                                                <span className="discovery-tool__icon discovery-tool__icon--privacy" aria-hidden="true">
                                                    <Code2 size={15} />
                                                </span>
                                                <span className="discovery-tool__title">
                                                    {es ? 'Auditoría matemática JSON' : 'Math Audit JSON'}
                                                </span>
                                            </button>
                                            <InfoPopover
                                                align="end"
                                                label={es ? 'Qué es Auditoría matemática JSON' : 'About Math Audit JSON'}
                                                title={es ? 'Transparencia de fórmulas (0% LLM)' : 'Formula transparency (0% LLM)'}
                                                body={es
                                                    ? 'Inspecciona o copia el JSON exacto calculado en Python para verificar fórmulas (OPI-P, Takt, RPN, 3Y NPV) con total trazabilidad.'
                                                    : 'Inspect or copy the exact Python-computed JSON payload to audit every formula (OPI-P, Takt, RPN, 3Y NPV) with full traceability.'}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            className={`discovery-tool__chevron ${diagTool === 'math' ? 'discovery-tool__chevron--open' : ''}`}
                                            aria-label={diagTool === 'math' ? 'Collapse Math Audit JSON' : 'Expand Math Audit JSON'}
                                            aria-expanded={diagTool === 'math'}
                                            onClick={() => toggleDiagTool('math')}
                                        >
                                            <ChevronDown size={14} aria-hidden="true" />
                                        </button>
                                    </div>
                                </div>

                                {/* Expanded Utility Panel */}
                                {diagTool === 'catalog' && (
                                    <div className="meth-utility-panel">
                                        <p className="meth-utility-panel__subtitle">
                                            {es
                                                ? 'Todas estas metodologías se ejecutan en código determinista cada vez que pulsas el botón del Paso 1:'
                                                : 'All of these frameworks run in deterministic code whenever you run Step 1:'}
                                        </p>
                                        <div className="meth-catalog-grid">
                                            {(catalogQuery.data ?? []).map((m, i) => (
                                                <div key={m.slug} className="meth-catalog-item">
                                                    <span className="meth-catalog-item__name">
                                                        <span className="meth-catalog-item__idx">{i + 1}.</span>
                                                        {m.name}
                                                    </span>
                                                    <span className="badge badge--neutral" style={{ fontSize: '10px', flexShrink: 0 }}>
                                                        {m.cycle}
                                                    </span>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}

                                {diagTool === 'storyteller' && (
                                    <div className="meth-utility-panel">
                                        {!evalData ? (
                                            <p className="meth-utility-panel__subtitle">
                                                {es
                                                    ? 'Ejecuta primero el Paso 1 para habilitar los resúmenes ejecutivos con cifras verificadas.'
                                                    : 'Run Step 1 first to generate executive briefs locked to your verified diagnosis figures.'}
                                            </p>
                                        ) : (
                                            <>
                                                <p className="meth-utility-panel__subtitle">
                                                    {es
                                                        ? 'Elige a quién vas a presentar el diagnóstico para redactar un resumen en Markdown con las cifras bloqueadas (nunca inventa números ni sella informes):'
                                                        : 'Choose an internal audience to draft a copy-ready Markdown summary with locked deterministic figures (never invents numbers or seals reports):'}
                                                </p>
                                                <div className="meth-storyteller__buttons">
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId || executiveStoryMutation.isPending}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            executiveStoryMutation.mutate({ processId: selectedProcessId, audience: 'ceo' })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Briefcase size={13} color="#7dd3fc" aria-hidden="true" />
                                                            <span>Brief CEO</span>
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId || executiveStoryMutation.isPending}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            executiveStoryMutation.mutate({ processId: selectedProcessId, audience: 'cfo' })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <DollarSign size={13} color="#6ee7b7" aria-hidden="true" />
                                                            <span>Case CFO</span>
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId || executiveStoryMutation.isPending}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            executiveStoryMutation.mutate({ processId: selectedProcessId, audience: 'operations' })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Wrench size={13} color="#c7d2fe" aria-hidden="true" />
                                                            <span>Playbook Equipo</span>
                                                        </span>
                                                    </button>
                                                </div>

                                                {executiveStoryMutation.data && executiveStoryMutation.data.process_id === selectedProcessId && (
                                                    <div className="meth-storyteller__preview">
                                                        <div className="meth-storyteller__preview-bar">
                                                            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                                                                <span className={`badge ${executiveStoryMutation.data.verification_mode === 'gemini_numeric_verified' ? 'badge--success' : 'badge--neutral'}`}>
                                                                    {executiveStoryMutation.data.verification_mode === 'gemini_numeric_verified'
                                                                        ? 'Verified AI Draft (Numeric Lock)'
                                                                        : 'Deterministic Summary'}
                                                                </span>
                                                                {executiveStoryMutation.data.llm_rejected && (
                                                                    <span className="badge badge--warning">LLM Drift Rejected</span>
                                                                )}
                                                            </div>
                                                            <button
                                                                type="button"
                                                                className="btn btn--secondary btn--sm"
                                                                onClick={() => {
                                                                    navigator.clipboard?.writeText(executiveStoryMutation.data!.content_markdown);
                                                                    toast.success('Brief copied to clipboard.');
                                                                }}
                                                            >
                                                                <span className="meth-btn-content">
                                                                    <Copy size={13} aria-hidden="true" />
                                                                    <span>Copy Markdown</span>
                                                                </span>
                                                            </button>
                                                        </div>
                                                        <MarkdownRenderer content={executiveStoryMutation.data.content_markdown} />
                                                    </div>
                                                )}
                                            </>
                                        )}
                                    </div>
                                )}

                                {diagTool === 'math' && (
                                    <div className="meth-utility-panel">
                                        {!evalData ? (
                                            <p className="meth-utility-panel__subtitle">
                                                {es
                                                    ? 'Ejecuta primero el Paso 1 para inspeccionar el JSON determinista calculado en Python.'
                                                    : 'Run Step 1 first to inspect the deterministic Python JSON payload.'}
                                            </p>
                                        ) : (
                                            <>
                                                <div className="meth-utility-panel__head">
                                                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                                        <span className="badge badge--neutral">OPI-P = Q1+Q2+Q3+Q4 (0–100)</span>
                                                        <span className="badge badge--neutral">Takt = 10,560 / vol</span>
                                                        <span className="badge badge--neutral">RPN = O × S × D (1–125)</span>
                                                        <span className="badge badge--neutral">3Y NPV @ 10% Discount</span>
                                                        <span className="badge badge--neutral">6-Tier Lean-First Precedence</span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        onClick={() => {
                                                            navigator.clipboard?.writeText(
                                                                JSON.stringify(
                                                                    {
                                                                        opi_p: evalData.opi_p,
                                                                        methodologies: evalData.methodologies,
                                                                        automation_recommendations: evalData.automation_recommendations,
                                                                    },
                                                                    null,
                                                                    2
                                                                )
                                                            );
                                                            toast.success('Deterministic math JSON copied to clipboard.');
                                                        }}
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Copy size={13} aria-hidden="true" />
                                                            <span>Copy Math JSON</span>
                                                        </span>
                                                    </button>
                                                </div>
                                                <pre
                                                    role="region"
                                                    aria-label="Deterministic 17-Methodology and ROI JSON"
                                                    tabIndex={0}
                                                    className="meth-math-pre"
                                                >
                                                    {JSON.stringify(
                                                        {
                                                            opi_p: evalData.opi_p,
                                                            roi_summary: roiSummary,
                                                            methodologies_executed: evalData.methodologies_executed,
                                                            vsm: (evalData.methodologies as Record<string, unknown>)?.vsm,
                                                            sigma_copq: (evalData.methodologies as Record<string, unknown>)?.sigma_copq,
                                                            toc: (evalData.methodologies as Record<string, unknown>)?.toc,
                                                            bpr: (evalData.methodologies as Record<string, unknown>)?.bpr,
                                                        },
                                                        null,
                                                        2
                                                    )}
                                                </pre>
                                            </>
                                        )}
                                    </div>
                                )}
                            </section>
                        </div>
                        );
                    })()}

                    {/* ==================== TAB 3: TO-BE DESIGN & SOP ==================== */}
                    {tab === 'generator' && (() => {
                        const es = language === 'es';
                        const isToBe = selectedProcess?.status === 'to_be_designed';
                        const linkedToBe =
                            selectedProcess?.status === 'as_is' ? findLinkedToBe(selectedProcess, processes) : null;
                        const toggleToBeTool = (tool: 'diagrams' | 'governance' | 'n8n') =>
                            setToBeTool(prev => (prev === tool ? null : tool));

                        const renderCreationCards = (stepBase: 1 | 2) => (
                            <div className="tobe-steps-grid">
                                {/* Card A: Optimize or simulate from active process */}
                                <section
                                    className="card glass-panel discovery-step-card discovery-step-card--step1"
                                    aria-label={es ? 'Simular u optimizar propuesta To-Be' : 'Simulate or optimize To-Be proposal'}
                                >
                                    <header className="discovery-step__header">
                                        <div className="discovery-step__heading-group">
                                            <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">
                                                {stepBase}
                                            </span>
                                            <div className="discovery-step__title-wrap">
                                                <span className="discovery-step__eyebrow discovery-step__eyebrow--1">
                                                    {es ? `Paso ${stepBase} de 3` : `Step ${stepBase}`}
                                                </span>
                                                <h3 className="discovery-step__title">
                                                    <Wand2 size={18} color="#7dd3fc" aria-hidden="true" />
                                                    <span>
                                                        {es ? 'Optimizar o simular propuesta To-Be' : 'Optimize or simulate To-Be'}
                                                    </span>
                                                </h3>
                                            </div>
                                        </div>
                                    </header>

                                    <p className="discovery-step__guide discovery-step__guide--1">
                                        {es ? (
                                            <>
                                                <strong>Qué haces aquí:</strong> parte del proceso seleccionado (<strong>{selectedProcess?.name ?? '—'}</strong>) para previsualizar en memoria qué pasos eliminar o automatizar, o generar directamente un borrador <strong>To-Be</strong> basado en el diagnóstico.
                                            </>
                                        ) : (
                                            <>
                                                <strong>What you do here:</strong> start from the selected process (<strong>{selectedProcess?.name ?? '—'}</strong>) to preview which steps to eliminate or automate in memory, or generate a linked <strong>To-Be</strong> proposal directly from your diagnosis.
                                            </>
                                        )}
                                    </p>

                                    <div className="tobe-action-stack">
                                        <div className="tobe-action-option">
                                            <div className="tobe-action-option__head">
                                                <span className="tobe-action-option__title">
                                                    <FlaskConical size={14} color="#7dd3fc" aria-hidden="true" />
                                                    <span>{es ? 'Simular vista previa (sin guardar)' : 'Simulate preview (zero write)'}</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Ayuda sobre Simular vista previa To-Be' : 'Help for Simulate To-Be preview'}
                                                    title={es ? 'Simulación segura en memoria' : 'Safe in-memory simulation'}
                                                    body={es
                                                        ? 'Calcula el impacto en OPI-P, tiempos y ahorro eliminando desperdicios (NVA) y añadiendo controles PII/HITL sin modificar la base de datos. Nada se guarda hasta que pulses Aplicar.'
                                                        : 'Previews OPI-P, lead-time, and savings impact by removing NVA waste and splicing PII/HITL controls in memory. Nothing is saved until you click Apply.'}
                                                />
                                            </div>
                                            <p className="tobe-action-option__desc">
                                                {es
                                                    ? 'Comprueba el antes y después (DAG acíclico + OPI-P) antes de confirmar cambios.'
                                                    : 'Check the before/after delta (verified acyclic graph + OPI-P) before committing.'}
                                            </p>
                                            <button
                                                type="button"
                                                className="btn btn--primary btn--full"
                                                disabled={!selectedProcessId || simulateCoDesignMutation.isPending}
                                                onClick={() =>
                                                    selectedProcessId && simulateCoDesignMutation.mutate(selectedProcessId)
                                                }
                                            >
                                                <span className="meth-btn-content">
                                                    <FlaskConical size={14} aria-hidden="true" />
                                                    <span>
                                                        {simulateCoDesignMutation.isPending
                                                            ? es ? 'Simulando propuesta To-Be…' : 'Simulating To-Be preview…'
                                                            : es ? 'Simular propuesta To-Be (vista previa)' : 'Simulate To-Be Preview'}
                                                    </span>
                                                </span>
                                            </button>
                                        </div>

                                        <div className="tobe-action-option">
                                            <div className="tobe-action-option__head">
                                                <span className="tobe-action-option__title">
                                                    <Wand2 size={14} color="#6ee7b7" aria-hidden="true" />
                                                    <span>{es ? 'Optimizar As-Is → To-Be directo' : 'Auto-optimize As-Is → To-Be'}</span>
                                                </span>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Ayuda sobre Optimizar As-Is a To-Be' : 'Help for Auto-optimize As-Is to To-Be'}
                                                    title={es ? 'Generación directa de borrador To-Be' : 'Direct To-Be draft creation'}
                                                    body={es
                                                        ? 'Crea un nuevo proceso To-Be enlazado al As-Is actual aplicando el clasificador determinista de 6 niveles, manteniendo intacto el As-Is original.'
                                                        : 'Creates a new linked To-Be process from the current As-Is using the deterministic 6-tier classifier while leaving the original As-Is untouched.'}
                                                />
                                            </div>
                                            <p className="tobe-action-option__desc">
                                                {es
                                                    ? 'Crea una versión To-Be enlazada al proceso actual sin sobrescribir el As-Is.'
                                                    : 'Creates a linked To-Be version from the selected process without overwriting As-Is.'}
                                            </p>
                                            <button
                                                type="button"
                                                className="btn btn--secondary btn--full"
                                                disabled={!selectedProcessId || optimizeMutation.isPending}
                                                onClick={async () => {
                                                    if (!selectedProcessId) return;
                                                    const ok = await confirmAction({
                                                        title: es ? '¿Crear el To-Be optimizado?' : 'Create the optimized To-Be?',
                                                        message: es
                                                            ? 'Se crea un proceso To-Be nuevo a partir de este As-Is (el As-Is no cambia). Podrás deshacerlo unos segundos después desde el aviso.'
                                                            : 'A new To-Be process is created from this As-Is (the As-Is does not change). You can undo it for a few seconds from the notice.',
                                                        confirmLabel: es ? 'Crear To-Be' : 'Create To-Be',
                                                    });
                                                    if (ok) optimizeMutation.mutate(selectedProcessId);
                                                }}
                                            >
                                                <span className="meth-btn-content">
                                                    <Wand2 size={14} aria-hidden="true" />
                                                    <span>
                                                        {optimizeMutation.isPending
                                                            ? es ? 'Optimizando proceso…' : 'Optimizing process…'
                                                            : es ? 'Optimizar As-Is seleccionado → To-Be' : 'Optimize Selected As-Is → To-Be'}
                                                    </span>
                                                </span>
                                            </button>
                                        </div>
                                    </div>

                                    {simulateCoDesignMutation.data &&
                                        simulateCoDesignMutation.data.source_process_id === selectedProcessId && (
                                            <div className="tobe-sim-preview">
                                                <div className="tobe-sim-preview__bar">
                                                    <div className="tobe-sim-preview__badges">
                                                        <span
                                                            className={`badge ${
                                                                simulateCoDesignMutation.data.verification_mode === 'gemini_patch_verified'
                                                                    ? 'badge--success'
                                                                    : 'badge--neutral'
                                                            }`}
                                                        >
                                                            {simulateCoDesignMutation.data.verification_mode === 'gemini_patch_verified'
                                                                ? es ? 'Borrador IA verificado' : 'Verified AI Preview'
                                                                : es ? 'Cálculo determinista' : 'Deterministic Preview'}
                                                        </span>
                                                        <span
                                                            className={`badge ${
                                                                simulateCoDesignMutation.data.dag_valid ? 'badge--success' : 'badge--danger'
                                                            }`}
                                                        >
                                                            {simulateCoDesignMutation.data.dag_valid
                                                                ? es ? 'Flujo válido (sin ciclos)' : 'Valid acyclic flow'
                                                                : es ? 'Ciclo rechazado' : 'Cycle rejected'}
                                                        </span>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        className="btn btn--primary btn--sm"
                                                        disabled={!simulateCoDesignMutation.data.dag_valid || applyCoDesignMutation.isPending}
                                                        onClick={() => {
                                                            const d = simulateCoDesignMutation.data!;
                                                            applyCoDesignMutation.mutate({
                                                                processId: d.source_process_id,
                                                                patched_nodes: d.patched_nodes,
                                                                patched_edges: d.patched_edges,
                                                                rationale: d.rationale,
                                                            });
                                                        }}
                                                    >
                                                        <span className="meth-btn-content">
                                                            <CheckCircle2 size={13} aria-hidden="true" />
                                                            <span>
                                                                {applyCoDesignMutation.isPending
                                                                    ? es ? 'Guardando…' : 'Saving…'
                                                                    : es ? 'Aplicar propuesta To-Be (HITL)' : 'Apply Verified To-Be (HITL)'}
                                                            </span>
                                                        </span>
                                                    </button>
                                                </div>

                                                <p className="text-xs" style={{ margin: 0, color: 'var(--color-text-secondary)' }}>
                                                    {simulateCoDesignMutation.data.rationale}
                                                </p>

                                                <div className="tobe-sim-preview__grid">
                                                    <div className="tobe-sim-stat">
                                                        <div className="text-xs text-muted">OPI-P</div>
                                                        <div className="tobe-sim-stat__val" style={{ color: '#34d399' }}>
                                                            {simulateCoDesignMutation.data.before_opi_p} → {simulateCoDesignMutation.data.after_opi_p}
                                                        </div>
                                                    </div>
                                                    <div className="tobe-sim-stat">
                                                        <div className="text-xs text-muted">Lead Time</div>
                                                        <div className="tobe-sim-stat__val" style={{ color: '#7dd3fc' }}>
                                                            {simulateCoDesignMutation.data.lead_time_before_min}m → {simulateCoDesignMutation.data.lead_time_after_min}m (-{simulateCoDesignMutation.data.lead_time_reduction_pct}%)
                                                        </div>
                                                    </div>
                                                    <div className="tobe-sim-stat">
                                                        <div className="text-xs text-muted">{es ? 'Cambios en mapa' : 'Map changes'}</div>
                                                        <div className="text-xs" style={{ fontWeight: 700, marginTop: 4 }}>
                                                            −{simulateCoDesignMutation.data.eliminated_node_ids.length} NVA · {simulateCoDesignMutation.data.automated_node_ids.length} Auto · +{simulateCoDesignMutation.data.added_control_ids.length} Control(s)
                                                        </div>
                                                    </div>
                                                    <div className="tobe-sim-stat">
                                                        <div className="text-xs text-muted">{es ? 'Ahorro anual proyectado (prudente)' : 'Projected annual savings (conservative)'}</div>
                                                        <div className="tobe-sim-stat__val" style={{ color: '#34d399' }}>
                                                            {formatCurrency(simulateCoDesignMutation.data.projected_annual_hard_savings, selectedClient?.country)}/yr
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        )}
                                </section>

                                {/* Card B: Design a brand-new To-Be from scratch (optional) */}
                                {renderDesignFromScratchCard(stepBase + 1)}
                            </div>
                        );

                        function renderDesignFromScratchCard(stepNum: number | null) {
                            return (
                                <section
                                    className="card glass-panel discovery-step-card discovery-step-card--step2"
                                    aria-label={es ? 'Diseñar nuevo To-Be desde cero' : 'Design new To-Be from scratch'}
                                >
                                    <header className="discovery-step__header">
                                        <div className="discovery-step__heading-group">
                                            {stepNum !== null && (
                                                <span className="discovery-step__number-pill discovery-step__number-pill--2" aria-hidden="true">
                                                    {stepNum}
                                                </span>
                                            )}
                                            <div className="discovery-step__title-wrap">
                                                <span className="discovery-step__eyebrow discovery-step__eyebrow--2">
                                                    {stepNum !== null
                                                        ? es ? `Paso ${stepNum} de 3 · Opcional` : `Step ${stepNum} · Optional`
                                                        : es ? 'Nuevo proceso independiente · Opcional' : 'Independent new process · Optional'}
                                                </span>
                                                <h3 className="discovery-step__title">
                                                    <Sparkles size={18} color="#6ee7b7" aria-hidden="true" />
                                                    <span>
                                                        {es ? 'Diseñar un nuevo To-Be desde cero' : 'Design a new To-Be from scratch'}
                                                    </span>
                                                </h3>
                                            </div>
                                        </div>
                                    </header>

                                    <p className="discovery-step__guide discovery-step__guide--2">
                                        {es ? (
                                            <>
                                                <strong>Cuándo usarlo:</strong> solo si quieres crear un <strong>proceso completamente nuevo</strong> a partir de un objetivo de negocio, en lugar de editar el proceso actual.
                                            </>
                                        ) : (
                                            <>
                                                <strong>When to use:</strong> only when you want to design a <strong>brand-new process</strong> from a business objective instead of editing the active process.
                                            </>
                                        )}
                                    </p>

                                    <form onSubmit={handleGenerateSubmit} className="tobe-form">
                                        <div className="form-group" style={{ marginBottom: 0 }}>
                                            <label className="form-label">
                                                {es ? 'Objetivo de negocio / meta del proceso *' : 'Business objective / process goal *'}
                                            </label>
                                            <textarea
                                                className="form-textarea"
                                                name="goal"
                                                required
                                                minLength={8}
                                                rows={3}
                                                placeholder={
                                                    es
                                                        ? 'Ej.: Automatizar la recepción de pedidos B2B desde correo al ERP con revisión humana de excepciones y pseudonimización PII...'
                                                        : 'e.g. Streamline B2B quote-to-order intake from Email into ERP with local PII pseudonymization and supervisor approval...'
                                                }
                                            />
                                        </div>

                                        <div className="tobe-form__row">
                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <label className="form-label">{es ? 'Departamento' : 'Department'}</label>
                                                <input className="form-input" name="department" defaultValue="Operations" />
                                            </div>
                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <label className="form-label">{es ? 'Metodología' : 'Methodology'}</label>
                                                <select className="form-select" name="methodology" defaultValue="lean_six_sigma">
                                                    <option value="lean_six_sigma">Lean Six Sigma (DMAIC/DMADV)</option>
                                                    <option value="bpmn_2_0">BPMN 2.0 Swimlanes</option>
                                                    <option value="sipoc">SIPOC</option>
                                                    <option value="bpr">BPR Clean-Sheet Redesign</option>
                                                </select>
                                            </div>
                                            <div className="form-group" style={{ marginBottom: 0 }}>
                                                <label className="form-label">{es ? 'Volumen / mes' : 'Monthly volume'}</label>
                                                <input className="form-input" name="volume_per_month" type="number" defaultValue="250" />
                                            </div>
                                        </div>

                                        <div className="tobe-form__checks">
                                            <label className="tobe-form__check">
                                                <input type="checkbox" name="require_pii_firewall" defaultChecked />
                                                <span>{es ? 'Escudo PII obligatorio' : 'Mandatory PII guard'}</span>
                                            </label>
                                            <label className="tobe-form__check">
                                                <input type="checkbox" name="hitl_required" defaultChecked />
                                                <span>{es ? 'Aprobación humana (HITL)' : 'Human approval gate'}</span>
                                            </label>
                                            <label className="tobe-form__check">
                                                <input type="checkbox" name="use_llm" defaultChecked />
                                                <span>{es ? 'Usar IA (tras pseudonimización)' : 'Use AI (post-pseudonymization)'}</span>
                                            </label>
                                        </div>

                                        <div className="meth-step-footer">
                                            <button type="submit" className="btn btn--secondary btn--full" disabled={generateMutation.isPending}>
                                                <span className="meth-btn-content">
                                                    <Sparkles size={14} aria-hidden="true" />
                                                    <span>
                                                        {generateMutation.isPending
                                                            ? es ? 'Generando nuevo To-Be…' : 'Generating new To-Be…'
                                                            : es ? 'Generar nuevo proceso To-Be' : 'Generate New To-Be Process'}
                                                    </span>
                                                </span>
                                            </button>
                                        </div>
                                    </form>
                                </section>
                            );
                        }

                        const baselineAsIs = selectedProcess ? findAsIsFor(selectedProcess, processes) : null;
                        const showingBaselineMap = Boolean(isToBe && baselineAsIs && mapScope === 'baseline');
                        const activeMapProcess = showingBaselineMap ? baselineAsIs : selectedProcess;
                        // Avoid duplicating the As-Is vs To-Be comparator inside ProcessFlowCanvas when
                        // ToBeWorkbench already renders the live-synced comparator in Step 1.
                        const tab3ExtraViews = buildExtraViewsForProcess(activeMapProcess, {
                            includeCompare: !isToBe,
                            useActiveEval: !showingBaselineMap,
                        });

                        const systemsAndHandoffs = selectedProcess && (
                            <details className="card">
                                <summary>{es ? 'Sistemas y traspasos' : 'Systems and handoffs'}</summary>
                                <ProcessArchitectureView key={selectedProcess.id} studioProcessId={selectedProcess.id} />
                            </details>
                        );

                        const renderToBeFlowSteps = () => (
                            <>
                                {/* STEP 1 OF 3 (To-Be): Dedicated Live Comparison + Editor & Approval */}
                                {selectedProcess && (
                                    <section
                                        className="card glass-panel discovery-step-card discovery-step-card--step1"
                                        aria-label="Step 1: Compare and edit the target design"
                                    >
                                        <header className="discovery-step__header">
                                            <div className="discovery-step__heading-group">
                                                <span className="discovery-step__number-pill discovery-step__number-pill--1" aria-hidden="true">1</span>
                                                <div className="discovery-step__title-wrap">
                                                    <span className="discovery-step__eyebrow discovery-step__eyebrow--1">
                                                        Step 1 of 2
                                                    </span>
                                                    <h3 className="discovery-step__title">
                                                        <SlidersHorizontal size={18} color="#7dd3fc" aria-hidden="true" />
                                                        <span>Compare &amp; edit the target design</span>
                                                    </h3>
                                                </div>
                                            </div>
                                        </header>

                                        <p className="discovery-step__guide discovery-step__guide--1">
                                            {es ? (
                                                <>
                                                    <strong>Qué haces aquí:</strong> edita el <strong>To-Be</strong> con el ratón (clic derecho sobre un paso = opciones, Ctrl+Z deshace), guarda la revisión y apruébala al final. «Comparar» muestra el As-Is original al lado.
                                                </>
                                            ) : (
                                                <>
                                                    <strong>What you do here:</strong> edit the <strong>To-Be</strong> with the mouse (right-click a step for options, Ctrl+Z undoes) and save the revision. "Diff" shows the original As-Is next to it. Approval happens in the next stage.
                                                </>
                                            )}
                                        </p>

                                        <ToBeWorkbench process={selectedProcess} allProcesses={processes} onGoToApproval={() => openStage('approval')} />
                                    </section>
                                )}

                                {/* STEP 3 OF 3 (To-Be): Unified Visual Process Map (with 1-click As-Is toggle) & Move to Implementation */}
                                {selectedProcess && activeMapProcess && (
                                    <section
                                        className="card glass-panel discovery-step-card discovery-step-card--step3"
                                        aria-label="Step 2: More map views"
                                    >
                                        <header className="discovery-step__header">
                                            <div className="discovery-step__heading-group">
                                                <span className="discovery-step__number-pill discovery-step__number-pill--3" aria-hidden="true">3</span>
                                                <div className="discovery-step__title-wrap">
                                                    <span className="discovery-step__eyebrow discovery-step__eyebrow--3">
                                                        Step 2 of 2
                                                    </span>
                                                    <h3 className="discovery-step__title">
                                                        <Layers size={18} color="#c7d2fe" aria-hidden="true" />
                                                        <span>More map views</span>
                                                    </h3>
                                                </div>
                                            </div>

                                            <div className="tobe-map-controls">
                                                {baselineAsIs && (
                                                    <div
                                                        className="segmented-control"
                                                        style={{ padding: '2px' }}
                                                        role="group"
                                                        aria-label={es ? 'Elegir mapa a visualizar' : 'Choose map to view'}
                                                    >
                                                        <button
                                                            type="button"
                                                            className={`segmented-control__btn ${!showingBaselineMap ? 'segmented-control__btn--active' : ''}`}
                                                            style={{ padding: '4px 10px', fontSize: '11.5px' }}
                                                            aria-pressed={!showingBaselineMap}
                                                            onClick={() => setMapScope('active')}
                                                        >
                                                            {es
                                                                ? `To-Be actual (Rev. ${selectedProcess.graph_revision ?? 1})`
                                                                : `Current To-Be (Rev. ${selectedProcess.graph_revision ?? 1})`}
                                                        </button>
                                                        <button
                                                            type="button"
                                                            className={`segmented-control__btn ${showingBaselineMap ? 'segmented-control__btn--active' : ''}`}
                                                            style={{ padding: '4px 10px', fontSize: '11.5px' }}
                                                            aria-pressed={showingBaselineMap}
                                                            onClick={() => setMapScope('baseline')}
                                                        >
                                                            {es ? 'As-Is original' : 'Original As-Is'}
                                                        </button>
                                                    </div>
                                                )}

                                                <button
                                                    type="button"
                                                    className="btn btn--primary btn--sm"
                                                    onClick={() => openStage('approval')}
                                                >
                                                    <span className="meth-btn-content">
                                                        <span>Continue to Approval</span>
                                                        <ArrowRight size={14} aria-hidden="true" />
                                                    </span>
                                                </button>
                                            </div>
                                        </header>

                                        <details className="tobe-more-views">
                                            <summary className="tobe-more-views__summary">
                                                {es
                                                    ? 'Ver el mapa en otras vistas: carriles, Service Blueprint, VSM + Yamazumi, SIPOC/RACI…'
                                                    : 'See the map in other views: swimlanes, Service Blueprint, VSM + Yamazumi, SIPOC/RACI…'}
                                            </summary>
                                        <p className="discovery-step__guide discovery-step__guide--3">
                                            {es ? (
                                                <>
                                                    <strong>Qué revisas aquí:</strong> explora el mapa visual del <strong>To-Be</strong> (Swimlanes, Service Blueprint, VSM + Yamazumi, SIPOC/RACI) o cambia en 1 clic al <strong>As-Is original</strong> para consultarlo sin perder tus cambios. Cuando esté listo, avanza a <strong>4. Implantación</strong>.
                                                </>
                                            ) : (
                                                <>
                                                    <strong>What you review here:</strong> inspect the visual <strong>To-Be</strong> map across Swimlanes, Service Blueprint, VSM + Yamazumi, and SIPOC/RACI—or switch in 1 click to the <strong>Original As-Is</strong> map without leaving your To-Be. When ready, continue to <strong>Approval</strong>.
                                                </>
                                            )}
                                        </p>

                                        {showingBaselineMap && baselineAsIs && (
                                            <div className="tobe-map-baseline-strip" role="status">
                                                <span>
                                                    {es ? 'Viendo el mapa del As-Is original:' : 'Viewing original As-Is map:'}{' '}
                                                    <strong>{baselineAsIs.name}</strong>{' '}
                                                    ({es ? 'solo lectura · sigues editando tu To-Be arriba' : 'read-only · your To-Be edits remain active above'})
                                                </span>
                                                <div className="tobe-map-baseline-strip__actions">
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        onClick={() => setMapScope('active')}
                                                    >
                                                        {es ? 'Volver al mapa To-Be' : 'Back to To-Be map'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        onClick={() => {
                                                            setMapScope('active');
                                                            setActiveProcessId(baselineAsIs.id);
                                                        }}
                                                    >
                                                        {es ? 'Abrir proceso As-Is →' : 'Open As-Is process →'}
                                                    </button>
                                                </div>
                                            </div>
                                        )}

                                        <ProcessFlowCanvas
                                            key={activeMapProcess.id}
                                            processName={activeMapProcess.name}
                                            status={activeMapProcess.status}
                                            rawNodes={(activeMapProcess.graph_nodes ?? []) as ProcessGraphNode[]}
                                            rawEdges={(activeMapProcess.graph_edges ?? []) as ProcessGraphEdge[]}
                                            stepOverlays={showingBaselineMap ? [] : enrichedStepOverlays}
                                            lastAnalysis={(activeMapProcess.last_analysis ?? null) as Record<string, unknown> | null}
                                            extraViews={tab3ExtraViews}
                                            groupFlowViews
                                        />
                                        </details>
                                    </section>
                                )}

                                {/* Discreet collapsed disclosure ONLY for creating a brand-new To-Be from scratch
                                    (prevents chained To-Be-of-a-To-Be clones; edits happen via revisions in Step 1). */}
                                <details className="tobe-more-drawer">
                                    <summary className="tobe-more-drawer__summary">
                                        <span className="tobe-more-drawer__summary-left">
                                            <Sparkles size={15} color="#7dd3fc" aria-hidden="true" />
                                            <span>
                                                {es
                                                    ? 'Diseñar un nuevo proceso To-Be independiente desde cero (opcional)'
                                                    : 'Design a new standalone To-Be process from scratch (optional)'}
                                            </span>
                                        </span>
                                        <ChevronDown size={15} aria-hidden="true" />
                                    </summary>
                                    <div className="tobe-more-drawer__body">
                                        {renderDesignFromScratchCard(null)}
                                    </div>
                                </details>
                            </>
                        );

                        const renderAsIsWorkspaceSection = () => (
                            <section
                                className="card glass-panel discovery-step-card discovery-step-card--step3"
                                aria-label="Current SOP"
                            >
                                <header className="discovery-step__header">
                                    <div className="discovery-step__heading-group">
                                        <div className="discovery-step__title-wrap">
                                            <span className="discovery-step__eyebrow discovery-step__eyebrow--3">
                                                Current process (As-Is) · how the work is done today
                                            </span>
                                            <h3 className="discovery-step__title">
                                                <ClipboardCheck size={18} color="#c7d2fe" aria-hidden="true" />
                                                <span>Current SOP</span>
                                            </h3>
                                        </div>
                                    </div>
                                </header>

                                <p className="discovery-step__guide discovery-step__guide--3">
                                    {es ? (
                                        <>
                                            <strong>Qué revisas aquí:</strong> consulta el <strong>SOP</strong> del proceso activo y su mapa de flujo interactivo en cualquiera de las 7 vistas. Cuando generes o abras un <strong>To-Be</strong> arriba, se habilitará el editor comparativo y el Dossier.
                                        </>
                                    ) : (
                                        <>
                                            <strong>What you do here:</strong> generate, edit and approve the <strong>procedure for how the work is done today</strong>, built from the saved current map. Use it to standardize today’s practice even before any redesign.
                                        </>
                                    )}
                                </p>

                                <div className="tobe-workspace-stack">
                                    <div id={STUDIO_SOP_ANCHOR} className="studio-sop-anchor" />
                                    {selectedProcess && selectedClientId && (
                                        <ProcessDocuments
                                            key={selectedProcess.id}
                                            companyId={selectedClientId}
                                            processId={selectedProcess.id}
                                            revision={selectedProcess.graph_revision ?? 1}
                                            canWrite={currentUser.role === 'admin' || currentUser.role === 'consultant'}
                                            linkedToBe={false}
                                            processName={selectedProcess.name}
                                            department={selectedProcess.department}
                                            part="sop"
                                            defaultExpanded
                                        />
                                    )}

                                </div>
                            </section>
                        );

                        const canWriteDocs = currentUser.role === 'admin' || currentUser.role === 'consultant';
                        const renderApprovalStage = () => selectedProcess && (
                            <>
                                <ToBeApprovalCard
                                    key={selectedProcess.id}
                                    process={selectedProcess}
                                    allProcesses={processes}
                                    onEditDesign={() => openStage('target')}
                                />
                                {selectedClientId && baselineAsIs && (
                                    <section className="card glass-panel discovery-step-card discovery-step-card--step2" aria-label="As-Is to To-Be dossier">
                                        <p className="discovery-step__guide discovery-step__guide--2">
                                            <strong>The business case:</strong> the dossier explains what changes from the current process, why, and the expected effect. Read it before you approve.
                                        </p>
                                        <ProcessDocuments
                                            key={selectedProcess.id}
                                            companyId={selectedClientId}
                                            processId={selectedProcess.id}
                                            revision={selectedProcess.graph_revision ?? 1}
                                            canWrite={canWriteDocs}
                                            linkedToBe
                                            processName={selectedProcess.name}
                                            department={selectedProcess.department}
                                            baselineName={baselineAsIs.name}
                                            part="dossier"
                                        />
                                    </section>
                                )}
                                <div className="studio-stage-nav">
                                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => continueTo('target')}>Back to Target design</button>
                                    <button type="button" className="btn btn--primary btn--sm" onClick={() => continueTo('sop')}>
                                        Continue to Target SOP <ArrowRight size={14} aria-hidden="true" />
                                    </button>
                                </div>
                            </>
                        );
                        const renderTargetSopStage = () => selectedProcess && selectedClientId && (
                            <>
                                <section className="card glass-panel discovery-step-card discovery-step-card--step2" aria-label="Target SOP">
                                    <p className="discovery-step__guide discovery-step__guide--2">
                                        <strong>What you do here:</strong> generate the <strong>procedure for the new way of working</strong> from the target map, edit and approve it, download the controlled <strong>ISO 9001 PDF</strong> and send it to the team.
                                    </p>
                                    <div className="tobe-workspace-stack">
                                        <div id={STUDIO_SOP_ANCHOR} className="studio-sop-anchor" />
                                        <ProcessDocuments
                                            key={selectedProcess.id}
                                            companyId={selectedClientId}
                                            processId={selectedProcess.id}
                                            revision={selectedProcess.graph_revision ?? 1}
                                            canWrite={canWriteDocs}
                                            linkedToBe={Boolean(baselineAsIs)}
                                            processName={selectedProcess.name}
                                            department={selectedProcess.department}
                                            baselineName={baselineAsIs?.name}
                                            part="sop"
                                            defaultExpanded
                                        />
                                    </div>
                                </section>
                                <div className="studio-stage-nav">
                                    <button type="button" className="btn btn--secondary btn--sm" onClick={() => continueTo('approval')}>Back to Approval</button>
                                    <button type="button" className="btn btn--primary btn--sm" onClick={() => continueTo('rollout')}>
                                        Continue to Rollout <ArrowRight size={14} aria-hidden="true" />
                                    </button>
                                </div>
                            </>
                        );

                        return (
                            <div className="tobe-layout">
                                

                                {/* Linked To-Be quick-switch banner when inspecting an As-Is that already has a To-Be */}
                                {stage === 'target' && linkedToBe && (
                                    <div className="tobe-linked-banner">
                                        <div className="tobe-linked-banner__left">
                                            <span className="tobe-linked-banner__icon" aria-hidden="true">
                                                <GitBranch size={16} />
                                            </span>
                                            <div className="tobe-linked-banner__text">
                                                {es ? (
                                                    <>
                                                        Este proceso As-Is ya tiene una propuesta To-Be vinculada: <strong>{linkedToBe.name}</strong>.
                                                    </>
                                                ) : (
                                                    <>
                                                        This As-Is process already has a linked To-Be proposal: <strong>{linkedToBe.name}</strong>.
                                                    </>
                                                )}
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            className="btn btn--primary btn--sm"
                                            onClick={() => setActiveProcessId(linkedToBe.id)}
                                        >
                                            <span className="meth-btn-content">
                                                <span>{es ? 'Abrir To-Be vinculado' : 'Edit linked To-Be'}</span>
                                                <ArrowRight size={14} aria-hidden="true" />
                                            </span>
                                        </button>
                                    </div>
                                )}

                                {/* Executive Before vs. After Diff Banner (after optimization) */}
                                {stage === 'target' && lastOptimization && (
                                    <section className="card glass-panel tobe-diff-banner" aria-label="Before vs. After Diff">
                                        <div className="tobe-diff-banner__head">
                                            <span className="tobe-diff-banner__title">
                                                <TrendingUp size={16} aria-hidden="true" />
                                                <span>
                                                    {es ? 'Comparativa Antes vs. Después' : 'Executive Before vs. After Diff'} — {lastOptimization.toBeName}
                                                </span>
                                            </span>
                                            <button
                                                type="button"
                                                className="header__icon-btn"
                                                style={{ width: '26px', height: '26px' }}
                                                aria-label={es ? 'Cerrar comparativa' : 'Dismiss diff summary'}
                                                onClick={() => setLastOptimization(null)}
                                            >
                                                <X size={14} aria-hidden="true" />
                                            </button>
                                        </div>
                                        <div className="tobe-diff-metrics">
                                            <div className="tobe-diff-metric">
                                                <div className="text-xs text-muted">OPI-P (Before → After)</div>
                                                <div className="tobe-diff-metric__val" style={{ color: '#34d399' }}>
                                                    {lastOptimization.beforeOpiP} → {lastOptimization.afterOpiP}{' '}
                                                    <span style={{ fontSize: '0.78rem' }}>
                                                        (+{(lastOptimization.afterOpiP - lastOptimization.beforeOpiP).toFixed(1)})
                                                    </span>
                                                </div>
                                            </div>
                                            <div className="tobe-diff-metric">
                                                <div className="text-xs text-muted">Lead Time Reduction</div>
                                                <div className="tobe-diff-metric__val" style={{ color: '#7dd3fc' }}>
                                                    -{lastOptimization.leadTimeReductionPct}%
                                                </div>
                                            </div>
                                            <div className="tobe-diff-metric">
                                                <div className="text-xs text-muted">{es ? 'Ahorro anual proyectado (prudente)' : 'Projected annual savings (conservative)'}</div>
                                                <div className="tobe-diff-metric__val" style={{ color: '#34d399' }}>
                                                    {formatCurrency(lastOptimization.annualSavings, selectedClient?.country)}/yr
                                                </div>
                                                <div className="text-xs text-muted">{lastOptimization.monthlyHours} hrs/mo unlocked</div>
                                            </div>
                                            <div className="tobe-diff-metric">
                                                <div className="text-xs text-muted">Eliminated NVA Waste Steps</div>
                                                <div className="text-xs" style={{ fontWeight: 700, marginTop: '3px', color: 'var(--color-text-primary)' }}>
                                                    {lastOptimization.eliminatedSteps.length > 0
                                                        ? lastOptimization.eliminatedSteps.join(', ')
                                                        : 'Optimized cycle & wait times across critical path'}
                                                </div>
                                            </div>
                                        </div>
                                        <StepRedesignTable mode={lastOptimization.mode} steps={lastOptimization.stepRedesign} />
                                    </section>
                                )}

                                {/* Adaptive Flow Order:
                                    - On To-Be: Step 1 Edit/Approve -> Step 2 Dossier & SOP -> Step 3 Visual Map (deduplicated) + collapsed Create/Simulate drawer.
                                    - On As-Is: Step 1 Simulate/Optimize + Step 2 Design New -> Step 3 Current Map & SOP. */}
                                {isToBe ? (
                                    stage === 'approval' ? renderApprovalStage()
                                        : stage === 'sop' ? renderTargetSopStage()
                                            : renderToBeFlowSteps()
                                ) : stage === 'sop' ? (
                                    renderAsIsWorkspaceSection()
                                ) : (
                                    renderCreationCards(1)
                                )}

                                {stage === 'target' && systemsAndHandoffs}

                                {/* Compact Horizontal Bottom Utility Bar: Technical Exports & Compilers (design stage only) */}
                                {stage === 'target' && (
                                <section
                                    className="discovery-tools"
                                    aria-label={es ? 'Exportaciones técnicas y compiladores' : 'Technical exports & compilers'}
                                >
                                    <div className="discovery-tools__bar">
                                        {/* Tool 1: Diagrams (Mermaid & BPMN 2.0 XML) */}
                                        <div className={`discovery-tool-tab ${toBeTool === 'diagrams' ? 'discovery-tool-tab--active' : ''}`}>
                                            <div className="discovery-tool-tab__left">
                                                <button
                                                    type="button"
                                                    className="discovery-tool__toggle"
                                                    aria-expanded={toBeTool === 'diagrams'}
                                                    onClick={() => toggleToBeTool('diagrams')}
                                                >
                                                    <span className="discovery-tool__icon discovery-tool__icon--rag" aria-hidden="true">
                                                        <GitBranch size={15} />
                                                    </span>
                                                    <span className="discovery-tool__title">
                                                        {es ? 'Diagramas (Mermaid / BPMN)' : 'Diagrams (Mermaid / BPMN)'}
                                                    </span>
                                                </button>
                                                <InfoPopover
                                                    label={es ? 'Qué son las exportaciones Mermaid y BPMN' : 'About Mermaid & BPMN exports'}
                                                    title={es ? 'Exportación estándar de diagramas' : 'Standard diagram exports'}
                                                    body={es
                                                        ? 'Herramienta técnica opcional. Exporta el proceso activo a código Mermaid (para wikis/Markdown) o estándar BPMN 2.0 XML (para herramientas externas de modelado).'
                                                        : 'Optional technical export. Compiles the active process deterministically to Mermaid syntax (wikis/docs) or BPMN 2.0 XML (external modeling suites).'}
                                                />
                                            </div>
                                            <button
                                                type="button"
                                                className={`discovery-tool__chevron ${toBeTool === 'diagrams' ? 'discovery-tool__chevron--open' : ''}`}
                                                aria-label={toBeTool === 'diagrams' ? 'Collapse Diagrams' : 'Expand Diagrams'}
                                                aria-expanded={toBeTool === 'diagrams'}
                                                onClick={() => toggleToBeTool('diagrams')}
                                            >
                                                <ChevronDown size={14} aria-hidden="true" />
                                            </button>
                                        </div>

                                        {/* Tool 2: Architecture & Governance Sync */}
                                        <div className={`discovery-tool-tab ${toBeTool === 'governance' ? 'discovery-tool-tab--active' : ''}`}>
                                            <div className="discovery-tool-tab__left">
                                                <button
                                                    type="button"
                                                    className="discovery-tool__toggle"
                                                    aria-expanded={toBeTool === 'governance'}
                                                    onClick={() => toggleToBeTool('governance')}
                                                >
                                                    <span className="discovery-tool__icon meth-tool-icon--indigo" aria-hidden="true">
                                                        <Boxes size={15} />
                                                    </span>
                                                    <span className="discovery-tool__title">
                                                        {es ? 'Sincronizar Arquitectura' : 'Architecture & ADR Sync'}
                                                    </span>
                                                </button>
                                                <InfoPopover
                                                    label={es ? 'Qué es Sincronizar Arquitectura' : 'About Architecture & ADR Sync'}
                                                    title={es ? 'Compilador de gobernanza Nexus' : 'Nexus Governance Compiler'}
                                                    body={es
                                                        ? 'Traduce el proceso activo en nodos de Arquitectura, Riesgos (PFMEA) y borradores de decisión (ADR) para enviarlos a los módulos de gobernanza.'
                                                        : 'Compiles the active process into Architecture nodes, PFMEA Risks, and ADR drafts ready to push into your governance modules.'}
                                                />
                                            </div>
                                            <button
                                                type="button"
                                                className={`discovery-tool__chevron ${toBeTool === 'governance' ? 'discovery-tool__chevron--open' : ''}`}
                                                aria-label={toBeTool === 'governance' ? 'Collapse Architecture Sync' : 'Expand Architecture Sync'}
                                                aria-expanded={toBeTool === 'governance'}
                                                onClick={() => toggleToBeTool('governance')}
                                            >
                                                <ChevronDown size={14} aria-hidden="true" />
                                            </button>
                                        </div>

                                        {/* Tool 3: n8n Automation Export (Advanced) */}
                                        <div className={`discovery-tool-tab ${toBeTool === 'n8n' ? 'discovery-tool-tab--active' : ''}`}>
                                            <div className="discovery-tool-tab__left">
                                                <button
                                                    type="button"
                                                    className="discovery-tool__toggle"
                                                    aria-expanded={toBeTool === 'n8n'}
                                                    onClick={() => toggleToBeTool('n8n')}
                                                >
                                                    <span className="discovery-tool__icon discovery-tool__icon--privacy" aria-hidden="true">
                                                        <Workflow size={15} />
                                                    </span>
                                                    <span className="discovery-tool__title">
                                                        {es ? 'Exportación n8n (Avanzado)' : 'n8n Export (Advanced)'}
                                                    </span>
                                                </button>
                                                <InfoPopover
                                                    align="end"
                                                    label={es ? 'Qué es la exportación n8n' : 'About n8n export'}
                                                    title={es ? 'Borradores de automatización n8n' : 'Draft n8n automation export'}
                                                    body={es
                                                        ? 'Solo para equipos técnicos. Compila un borrador JSON de n8n siempre desactivado (active: false), sin llamadas directas a LLM, para revisión previa antes de pasar a producción.'
                                                        : 'For technical teams. Compiles an inactive (active: false) allowlisted n8n draft JSON with zero direct LLM nodes for review prior to production.'}
                                                />
                                            </div>
                                            <button
                                                type="button"
                                                className={`discovery-tool__chevron ${toBeTool === 'n8n' ? 'discovery-tool__chevron--open' : ''}`}
                                                aria-label={toBeTool === 'n8n' ? 'Collapse n8n Export' : 'Expand n8n Export'}
                                                aria-expanded={toBeTool === 'n8n'}
                                                onClick={() => toggleToBeTool('n8n')}
                                            >
                                                <ChevronDown size={14} aria-hidden="true" />
                                            </button>
                                        </div>
                                    </div>

                                    {toBeTool && (
                                        <div className="meth-utility-panel">
                                            <div className="meth-utility-panel__head">
                                                <p className="meth-utility-panel__subtitle">
                                                    {es ? 'Proceso activo:' : 'Active process:'}{' '}
                                                    <strong style={{ color: 'var(--color-text-primary)' }}>
                                                        {selectedProcess?.name ?? (es ? 'Ninguno seleccionado' : 'None selected')}
                                                    </strong>
                                                </p>
                                            </div>

                                            {toBeTool === 'diagrams' && (
                                                <div className="tobe-export-actions">
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            exportBpmnMutation.mutate({ id: selectedProcessId, format: 'mermaid' })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <GitBranch size={13} color="#7dd3fc" aria-hidden="true" />
                                                            <span>Export Mermaid</span>
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            exportBpmnMutation.mutate({ id: selectedProcessId, format: 'xml' })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Code2 size={13} color="#c7d2fe" aria-hidden="true" />
                                                            <span>Export BPMN 2.0 XML</span>
                                                        </span>
                                                    </button>
                                                </div>
                                            )}

                                            {toBeTool === 'governance' && (
                                                <div className="tobe-export-actions">
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId || currentUser.role === 'viewer'}
                                                        onClick={() => selectedProcessId && compileNexusMutation.mutate(selectedProcessId)}
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Boxes size={13} color="#c7d2fe" aria-hidden="true" />
                                                            <span>Compile Nexus DTOs</span>
                                                        </span>
                                                    </button>
                                                    {Boolean(compileNexusMutation.data) && compilerTitle?.startsWith('Nexus Command') && (
                                                        <fieldset className="tobe-governance-selection" disabled={publishingGovernance}>
                                                            <legend>{es ? 'Registros que se publicarán' : 'Records to publish'}</legend>
                                                            <label className="tobe-governance-selection__option"><input type="checkbox" checked={publishSystems}
                                                                onChange={event => setPublishSystems(event.target.checked)} />
                                                                {es ? 'Sistemas y traspasos pendientes de validar' : 'Systems and handoffs for review'}
                                                            </label>
                                                            <label className="tobe-governance-selection__option"><input type="checkbox" checked={publishRisks}
                                                                onChange={event => setPublishRisks(event.target.checked)} />
                                                                {es ? 'Riesgos y mitigaciones propuestos' : 'Proposed risks and mitigations'}
                                                            </label>
                                                            <label className="tobe-governance-selection__option"><input type="checkbox" checked={publishGate}
                                                                onChange={event => setPublishGate(event.target.checked)} />
                                                                {es ? 'Release Gate para esta revisión' : 'Release Gate for this revision'}
                                                            </label>
                                                            <button type="button" className="btn btn--primary btn--sm"
                                                                disabled={!publishSystems && !publishRisks && !publishGate}
                                                                onClick={() => void handlePushCompiledNexusDtos()}>
                                                                <Send size={13} aria-hidden="true" />
                                                                {es ? 'Publicar selección' : 'Publish selection'}
                                                            </button>
                                                        </fieldset>
                                                    )}
                                                </div>
                                            )}

                                            {toBeTool === 'n8n' && (
                                                <div className="tobe-export-actions">
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            exportN8nMutation.mutate({ id: selectedProcessId, deploy: false })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Workflow size={13} color="#6ee7b7" aria-hidden="true" />
                                                            <span>Compile n8n Draft JSON</span>
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--primary btn--sm"
                                                        disabled={!selectedProcessId}
                                                        onClick={() =>
                                                            selectedProcessId &&
                                                            exportN8nMutation.mutate({ id: selectedProcessId, deploy: true })
                                                        }
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Send size={13} aria-hidden="true" />
                                                            <span>Deploy to Local n8n</span>
                                                        </span>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className="btn btn--secondary btn--sm"
                                                        disabled={!selectedProcessId || testWebhookMutation.isPending}
                                                        onClick={() => selectedProcessId && testWebhookMutation.mutate(selectedProcessId)}
                                                    >
                                                        <span className="meth-btn-content">
                                                            <Play size={13} color="#7dd3fc" aria-hidden="true" />
                                                            <span>{testWebhookMutation.isPending ? 'Firing…' : 'Test-Fire Draft Webhook'}</span>
                                                        </span>
                                                    </button>
                                                </div>
                                            )}

                                            {compilerOutput && (
                                                <div className="tobe-export-output">
                                                    <div className="tobe-export-output__bar">
                                                        <strong className="text-xs">{compilerTitle}</strong>
                                                        <div style={{ display: 'flex', gap: '6px' }}>
                                                            {exportN8nMutation.data && compilerTitle?.startsWith('Allowlisted n8n') && (
                                                                <button
                                                                    type="button"
                                                                    className="btn btn--secondary btn--sm"
                                                                    onClick={() =>
                                                                        triggerJsonDownload(
                                                                            exportN8nMutation.data.workflow_json,
                                                                            `nexus-draft-${selectedProcessId?.slice(0, 8)}.json`
                                                                        )
                                                                    }
                                                                >
                                                                    <span className="meth-btn-content">
                                                                        <Download size={13} aria-hidden="true" />
                                                                        <span>Download JSON</span>
                                                                    </span>
                                                                </button>
                                                            )}
                                                        </div>
                                                    </div>
                                                    <pre
                                                        role="region"
                                                        aria-label="Compiler Output"
                                                        tabIndex={0}
                                                        className="tobe-export-pre"
                                                    >
                                                        <code>{compilerOutput}</code>
                                                    </pre>
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </section>
                                )}
                            </div>
                        );
                    })()}

                    {tab === 'automation' && (
                        <ImplementationPanel
                            companyId={selectedClient.id}
                            process={selectedProcess}
                            canWrite={currentUser.role === 'admin' || currentUser.role === 'consultant'}
                            triggerPending={triggerFactoryMutation.isPending}
                            lastTriggerOutcome={lastFactoryTrigger}
                            downloadingJson={downloadingDraftJson}
                            onPrepareDraft={() => {
                                if (!selectedProcess) return;
                                triggerFactoryMutation.mutate({
                                    id: selectedProcess.id,
                                    revision: selectedProcess.graph_revision ?? 1,
                                });
                            }}
                            onDownloadDraftJson={() => {
                                if (!selectedProcess) return;
                                setDownloadingDraftJson(true);
                                void intelligenceApi
                                    .exportN8n(selectedProcess.id, false)
                                    .then(res => {
                                        triggerJsonDownload(
                                            res.workflow_json,
                                            `nexus-draft-${selectedProcess.id.slice(0, 8)}.json`
                                        );
                                        toast.success(
                                            language === 'es'
                                                ? 'JSON del borrador descargado (active: false).'
                                                : 'Draft JSON downloaded (active: false).'
                                        );
                                    })
                                    .catch(err => {
                                        toast.error(
                                            err instanceof Error ? err.message : 'Unable to download draft JSON'
                                        );
                                    })
                                    .finally(() => setDownloadingDraftJson(false));
                            }}
                            onGoToDesign={() => setTab('generator')}
                        />
                    )}
                </React.Fragment>
            )}

            {/* Native <dialog> Human Review Gate before sealing SOW with SHA-256 (A2) */}
            <dialog
                ref={sowDialogRef}
                className="nexus-sow-dialog"
                aria-labelledby={sowTitleId}
            >
                {sowDraft && (
                    <>
                        <div
                            style={{
                                padding: 'var(--space-md) var(--space-lg)',
                                borderBottom: '1px solid var(--color-border)',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                gap: '12px',
                                flexWrap: 'wrap',
                            }}
                        >
                            <div>
                                <h1 id={sowTitleId} className="nexus-confirm-dialog__title">
                                    📑 Review Document Before Sealing (SOP 04)
                                </h1>
                                <div className="text-xs text-muted" style={{ marginTop: '4px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                                    {selectedClient?.name && (
                                        <>
                                            <span>{selectedClient.name}</span>
                                            <span aria-hidden="true">·</span>
                                        </>
                                    )}
                                    <span>{sowDraft.title}</span>
                                </div>
                            </div>
                            <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                                <span
                                    className={`badge ${
                                        sowDraft.llmRejected
                                            ? 'badge--warning'
                                            : sowDraft.llmNarrativeUsed
                                              ? 'badge--success'
                                              : 'badge--neutral'
                                    }`}
                                >
                                    {sowDraft.llmRejected
                                        ? '⚠ LLM Rejected — Deterministic Math Only'
                                        : sowDraft.llmNarrativeUsed
                                          ? '✅ Numeric Lock Verified'
                                          : '📐 100% Deterministic Python SOW'}
                                </span>
                                <button
                                    type="button"
                                    className="btn btn--secondary btn--sm"
                                    onClick={() => setSowEditMode(v => !v)}
                                >
                                    {sowEditMode ? '👁 Preview' : '✏️ Edit Markdown'}
                                </button>
                            </div>
                        </div>

                        <div className="nexus-sow-dialog__content">
                            <div
                                className="text-xs"
                                style={{
                                    padding: '10px 12px',
                                    borderRadius: 'var(--radius-sm)',
                                    marginBottom: 'var(--space-sm)',
                                    background: 'var(--color-info-bg)',
                                    border: '1px solid var(--color-border-subtle)',
                                    borderInlineStart: '3px solid var(--color-accent-primary)',
                                    color: 'var(--color-text-secondary)',
                                }}
                            >
                                <strong style={{ color: 'var(--color-text-primary)' }}>Document review only:</strong>{' '}
                                sealing locks an immutable SHA-256 snapshot for {selectedClient?.name ?? 'this company'}. Pilot sign-off (business approval) and Go/No-Go release readiness are recorded separately; ERP automation remains inactive.
                            </div>
                            <div
                                className="text-xs"
                                style={{
                                    padding: '8px 12px',
                                    borderRadius: 'var(--radius-sm)',
                                    marginBottom: 'var(--space-md)',
                                    background: sowDraft.llmRejected
                                        ? 'rgba(251, 191, 36, 0.12)'
                                        : 'rgba(16, 185, 129, 0.10)',
                                    border: `1px solid ${sowDraft.llmRejected ? 'rgba(251, 191, 36, 0.4)' : 'rgba(16, 185, 129, 0.35)'}`,
                                }}
                            >
                                <strong>Verification Status:</strong> {sowDraft.detail}
                                {sowDraft.rejectionReasons.length > 0 && (
                                    <div style={{ marginTop: '4px', color: '#fbbf24' }}>
                                        Blocked tokens: {sowDraft.rejectionReasons.join(', ')}
                                    </div>
                                )}
                            </div>

                            {sowEditMode ? (
                                <textarea
                                    className="form-textarea"
                                    rows={18}
                                    aria-label="Edit SOW Markdown before sealing"
                                    style={{ fontFamily: 'monospace', fontSize: '12px', width: '100%' }}
                                    value={sowDraft.contentMarkdown}
                                    onChange={e =>
                                        setSowDraft(prev =>
                                            prev ? { ...prev, contentMarkdown: e.target.value } : null
                                        )
                                    }
                                />
                            ) : (
                                <div
                                    style={{
                                        padding: 'var(--space-md)',
                                        borderRadius: 'var(--radius-md)',
                                        background: 'var(--color-bg-tertiary)',
                                        border: '1px solid var(--color-border)',
                                    }}
                                >
                                    <MarkdownRenderer content={sowDraft.contentMarkdown} />
                                </div>
                            )}
                        </div>

                        <form
                            method="dialog"
                            style={{
                                padding: 'var(--space-md) var(--space-lg)',
                                borderTop: '1px solid var(--color-border)',
                                display: 'flex',
                                justifyContent: 'flex-end',
                                gap: '10px',
                            }}
                        >
                            <button
                                type="submit"
                                value="cancel"
                                className="btn btn--secondary btn--sm"
                                autoFocus
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                className="btn btn--primary btn--sm"
                                disabled={sowMutation.isPending || !sowDraft.contentMarkdown.trim()}
                                onClick={() =>
                                    sowMutation.mutate({
                                        id: sowDraft.processId,
                                        approvedMarkdown: sowDraft.contentMarkdown,
                                    })
                                }
                            >
                                {sowMutation.isPending
                                    ? 'Sealing SHA-256...'
                                    : '🔐 Confirm Review & Seal SHA-256'}
                            </button>
                        </form>
                    </>
                )}
            </dialog>
        </div>
    );
}
