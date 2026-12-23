// ============================================================
// Module 01 — Conflict Panel (Clean Lucide Icons, Deep Ocean)
// ============================================================

import React from 'react';
import { AlertCircle, AlertTriangle } from 'lucide-react';
import { Conflict, Initiative } from '../../domain/roadmap/entities';

interface Props {
    conflicts: Conflict[];
    initiatives: Initiative[];
}

/** Extract a short, scannable label from a conflict message */
function shortMessage(conflict: Conflict): string {
    const names = conflict.message.match(/"([^"]+)"/g);
    if (names && names.length >= 2) {
        const a = names[0].replace(/"/g, '');
        const b = names[1].replace(/"/g, '');
        if (conflict.type === 'blocking_violation') {
            return `"${a}" starts before blocker "${b}" ends`;
        }
        if (conflict.type === 'team_overlap') {
            return `"${a}" and "${b}" overlap in the same team`;
        }
        if (conflict.type === 'boundary_violation') {
            return `"${a}" extends beyond program boundaries`;
        }
    }
    return conflict.message.length > 120 ? conflict.message.slice(0, 117) + '…' : conflict.message;
}

export function ConflictPanel({ conflicts }: Props) {
    const errors = conflicts.filter(c => c.severity === 'error');
    const warnings = conflicts.filter(c => c.severity === 'warning');

    return (
        <div className="conflict-panel">
            {errors.length > 0 && (
                <div className="conflict-panel__section conflict-panel__section--error">
                    <div className="conflict-panel__header">
                        <AlertCircle size={15} color="#f87171" aria-hidden="true" />
                        <strong>{errors.length} Conflict{errors.length > 1 ? 's' : ''}</strong>
                    </div>
                    {errors.map((conflict, idx) => (
                        <div key={idx} className="conflict-panel__item conflict-panel__item--error">
                            <span className="conflict-panel__type">
                                {conflict.type === 'blocking_violation' ? 'Blocking' : 'Boundary'}
                            </span>
                            <span className="conflict-panel__msg">{shortMessage(conflict)}</span>
                        </div>
                    ))}
                </div>
            )}

            {warnings.length > 0 && (
                <div className="conflict-panel__section conflict-panel__section--warning">
                    <div className="conflict-panel__header">
                        <AlertTriangle size={15} color="#fbbf24" aria-hidden="true" />
                        <strong>{warnings.length} Warning{warnings.length > 1 ? 's' : ''}</strong>
                    </div>
                    {warnings.map((conflict, idx) => (
                        <div key={idx} className="conflict-panel__item conflict-panel__item--warning">
                            <span className="conflict-panel__type">Team Overlap</span>
                            <span className="conflict-panel__msg">{shortMessage(conflict)}</span>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
