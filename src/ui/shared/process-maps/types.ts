// ============================================================
// Nexus Command — Shared Multi-View Process & Architecture Maps
// Unified Types & Deterministic Heuristics (Zero Extra Deps)
// ============================================================

export type LaneType = 'human' | 'system' | 'ai_agent' | 'external';
export type StageLayer = 'customer' | 'frontstage' | 'backstage' | 'support';
export type SwimlaneOrientation = 'H' | 'V';

export interface MapNodeItem {
    id: string;
    name: string;
    type?: string;
    role_lane?: string;
    actor_subject?: string;
    lane_type?: LaneType;
    stage_layer?: StageLayer;
    duration_min?: number;
    wait_min?: number;
    critical?: boolean;
    automated?: boolean;
    description?: string;
    tags?: string[];
    raci?: {
        R?: string;
        A?: string;
        C?: string[];
        I?: string[];
    };
}

export interface MapEdgeItem {
    id?: string;
    source: string;
    target: string;
    edge_type?: string;
    decision_condition?: string;
    is_rework?: boolean;
    description?: string;
}

export interface StepOverlayItem {
    node_id: string;
    step_name?: string;
    role_lane?: string;
    recommended_tier: string;
    is_toc_bottleneck?: boolean;
    va_classification?: string;
    annual_hard_savings?: number;
    payback_months?: number | null;
    implementation_hours?: number;
    quadrant?: string;
    rationale?: string;
    das_score?: number;
    ais_score?: number;
    rpn?: number;
}

export interface ProcessAnalysisOverlay {
    is_dag?: boolean;
    cycles?: string[][];
    handoff_count?: number;
    critical_path_nodes?: string[];
    critical_path_minutes?: number;
    spof_nodes?: Array<{
        node_id?: string;
        id?: string;
        name?: string;
        betweenness_centrality?: number;
        blast_radius_pct?: number;
    }>;
    blast_radius_by_node?: Record<
        string,
        | string[]
        | {
              impacted_nodes?: string[];
              impacted_count?: number;
              blast_radius_pct?: number;
          }
    >;
    vsm_summary?: {
        total_process_time_min?: number;
        total_wait_time_min?: number;
        lead_time_min?: number;
        critical_path_lead_time_min?: number;
        value_add_ratio_pct?: number;
        estimated_monthly_hours?: number;
    };
    lineage?: {
        source_process_id?: string;
        source_process_name?: string;
        eliminated_steps?: string[];
    };
}

export const TIER_COLORS: Record<string, string> = {
    ELIMINATE: '#ef4444',
    SIMPLIFY_STANDARDIZE: '#f59e0b',
    KEEP_MANUAL: '#94a3b8',
    HUMAN_IN_THE_LOOP: '#8b5cf6',
    AUTOMATE_DETERMINISTIC: '#10b981',
    AUTOMATE_AI_AGENT: '#06b6d4',
};

export const VA_BADGE_COLORS: Record<string, { bg: string; fg: string }> = {
    VA: { bg: 'rgba(16, 185, 129, 0.18)', fg: '#34d399' },
    BNVA: { bg: 'rgba(245, 158, 11, 0.18)', fg: '#fbbf24' },
    NVA: { bg: 'rgba(239, 68, 68, 0.2)', fg: '#f87171' },
};

export const NODE_TYPE_ICONS: Record<string, string> = {
    service: '⚙️',
    library: '📦',
    database: '🗄️',
    queue: '📨',
    external: '🌐',
    frontend: '🖥️',
};

export const LANE_TYPE_META: Record<LaneType, { icon: string; label: string; accent: string }> = {
    human: { icon: '👤', label: 'Human', accent: '#818cf8' },
    system: { icon: '⚙️', label: 'System', accent: '#10b981' },
    ai_agent: { icon: '🤖', label: 'AI Agent', accent: '#06b6d4' },
    external: { icon: '🌐', label: 'External', accent: '#f59e0b' },
};

export const LANE_BAND_PALETTE = [
    'rgba(99, 102, 241, 0.08)',
    'rgba(14, 165, 233, 0.08)',
    'rgba(16, 185, 129, 0.08)',
    'rgba(168, 85, 247, 0.08)',
    'rgba(245, 158, 11, 0.08)',
    'rgba(236, 72, 153, 0.08)',
];

export function inferLaneType(node: MapNodeItem): LaneType {
    if (node.lane_type) return node.lane_type;
    const text = `${node.role_lane || ''} ${node.name || ''} ${node.type || ''}`.toLowerCase();
    if (
        text.includes('ai') ||
        text.includes('gemini') ||
        text.includes('llm') ||
        text.includes('agent') ||
        text.includes('copilot') ||
        text.includes('bot')
    ) {
        return 'ai_agent';
    }
    if (
        node.type === 'external' ||
        text.includes('client') ||
        text.includes('customer') ||
        text.includes('cliente') ||
        text.includes('vendor') ||
        text.includes('external') ||
        text.includes('whatsapp')
    ) {
        return 'external';
    }
    if (
        node.automated ||
        node.type === 'database' ||
        node.type === 'queue' ||
        node.type === 'library' ||
        text.includes('n8n') ||
        text.includes('erp') ||
        text.includes('api') ||
        text.includes('privacy') ||
        text.includes('firewall') ||
        text.includes('system')
    ) {
        return 'system';
    }
    return 'human';
}

export function inferStageLayer(node: MapNodeItem): StageLayer {
    if (node.stage_layer) return node.stage_layer;
    const t = (node.type || '').toLowerCase();
    const text = `${node.role_lane || ''} ${node.name || ''}`.toLowerCase();
    if (
        t === 'external' ||
        text.includes('customer') ||
        text.includes('cliente') ||
        text.includes('intake') ||
        text.includes('webhook')
    ) {
        return 'customer';
    }
    if (
        t === 'frontend' ||
        text.includes('sales') ||
        text.includes('comercial') ||
        text.includes('support') ||
        text.includes('front') ||
        text.includes('portal') ||
        text.includes('atencion')
    ) {
        return 'frontstage';
    }
    if (
        t === 'database' ||
        t === 'library' ||
        text.includes('privacy') ||
        text.includes('vault') ||
        text.includes('pii') ||
        text.includes('erp') ||
        text.includes('infra') ||
        text.includes('storage')
    ) {
        return 'support';
    }
    return 'backstage';
}
