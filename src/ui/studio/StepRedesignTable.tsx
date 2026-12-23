// ============================================================
// Nexus Command — LLM step redesign vs. deterministic guardrail
// Gemini proposes an action per step; the deterministic 6-tier
// classifier decides the final tier and all money.
// ============================================================

import type { StepRedesignItem } from '../../api/http-client';

export interface StepRedesignTableProps {
    mode: string;
    steps: StepRedesignItem[];
}

const label = (tier: string | null | undefined) => (tier ? tier.replace(/_/g, ' ').toLowerCase() : '—');

export function StepRedesignTable({ mode, steps }: StepRedesignTableProps) {
    if (steps.length === 0) {
        return (
            <p className="text-xs text-muted" style={{ margin: 0 }}>
                Redesign mode: {mode === 'deterministic' ? 'deterministic classifier only (no AI proposals)' : mode}.
            </p>
        );
    }
    const agreed = steps.filter(s => s.agreed).length;
    return (
        <section aria-label="AI step redesign" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="text-xs" style={{ display: 'flex', gap: 'var(--space-md)', flexWrap: 'wrap' }}>
                <strong>🤖 AI step redesign</strong>
                <span className="text-muted">
                    Guardrail agreement {agreed}/{steps.length} · final tier and money come from the deterministic engine
                </span>
            </div>
            <div style={{ overflowX: 'auto' }}>
                <table className="data-table text-xs" style={{ width: '100%' }}>
                    <thead>
                        <tr>
                            <th>Step</th>
                            <th>AI proposal</th>
                            <th>Final tier</th>
                            <th>Rationale</th>
                        </tr>
                    </thead>
                    <tbody>
                        {steps.map(step => (
                            <tr key={step.node_id}>
                                <td><strong>{step.step_name}</strong></td>
                                <td>{label(step.llm_proposed_action)}</td>
                                <td>
                                    <span style={{ color: step.agreed ? '#10b981' : '#f59e0b', fontWeight: 700 }}>
                                        {label(step.final_tier)}
                                    </span>
                                    {!step.agreed && <div className="text-muted">guardrail override</div>}
                                </td>
                                <td className="text-muted">{step.rationale || '—'}</td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </section>
    );
}
