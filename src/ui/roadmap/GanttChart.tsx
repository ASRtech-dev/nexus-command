// ============================================================
// Module 01 — Gantt Chart (Timeline Visualization)
// Ref: module-01-roadmaps-planning.md, section 4.3
// "Provide a timeline-based visualization (Gantt-style)"
// "Dependencies must be visually distinguishable"
// ============================================================

import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Program, Team, ID } from '../../domain/shared/types';
import { Initiative, Dependency, Conflict } from '../../domain/roadmap/entities';
import { ScenarioAdjustment } from '../../domain/roadmap/scenario-engine';

interface Props {
    program: Program;
    initiatives: Initiative[];
    dependencies: Dependency[];
    teams: Team[];
    conflicts: Conflict[];
    scenarioMode: boolean;
    onScenarioAdjust: (adj: ScenarioAdjustment) => void;
}

const TEAM_COLORS = [
    '#6366f1', '#06b6d4', '#10b981', '#f59e0b', '#ef4444',
    '#8b5cf6', '#ec4899', '#14b8a6', '#f97316', '#64748b',
];

const STATUS_ICONS: Record<string, string> = {
    planned: '📋',
    in_progress: '🔄',
    blocked: '🚫',
    completed: '✅',
};

export function GanttChart({
    program,
    initiatives,
    dependencies,
    teams,
    conflicts,
    scenarioMode,
    onScenarioAdjust,
}: Props) {
    const [filterTeam, setFilterTeam] = useState<string>('all');
    const [filterStatus, setFilterStatus] = useState<string>('all');

    // Filtered initiatives
    const filteredInitiatives = useMemo(() => {
        let result = initiatives;
        if (filterTeam !== 'all') {
            result = result.filter(i => i.team_id === filterTeam);
        }
        if (filterStatus !== 'all') {
            result = result.filter(i => i.status === filterStatus);
        }
        return result;
    }, [initiatives, filterTeam, filterStatus]);

    // Calculate timeline bounds
    const { startDate, endDate, totalDays } = useMemo(() => {
        const allDates = [
            new Date(program.start_date),
            new Date(program.end_date),
            ...filteredInitiatives.map(i => new Date(i.start_date)),
            ...filteredInitiatives.map(i => new Date(i.end_date)),
        ];
        const start = new Date(Math.min(...allDates.map(d => d.getTime())));
        const end = new Date(Math.max(...allDates.map(d => d.getTime())));
        const days = Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)));
        return { startDate: start, endDate: end, totalDays: days };
    }, [program, filteredInitiatives]);

    // Generate month markers strictly in UTC so local timezone offsets never skip/duplicate months
    const months = useMemo(() => {
        const result: { label: string; left: number; width: number }[] = [];
        let year = startDate.getUTCFullYear();
        let month = startDate.getUTCMonth();
        const endMs = endDate.getTime();
        const startMs = startDate.getTime();

        while (Date.UTC(year, month, 1) <= endMs) {
            const curMs = Date.UTC(year, month, 1);
            const nextMs = Date.UTC(year, month + 1, 1);
            const monthStartMs = Math.max(curMs, startMs);
            const monthEndMs = Math.min(nextMs, endMs);

            const leftPct = ((monthStartMs - startMs) / 86_400_000) / totalDays * 100;
            const widthPct = ((monthEndMs - monthStartMs) / 86_400_000) / totalDays * 100;

            result.push({
                label: new Date(curMs).toLocaleDateString('en-US', {
                    month: 'short',
                    year: 'numeric',
                    timeZone: 'UTC',
                }),
                left: leftPct,
                width: widthPct,
            });

            month += 1;
            if (month > 11) {
                month = 0;
                year += 1;
            }
        }
        return result;
    }, [startDate, endDate, totalDays]);

    // Team color map
    const teamColorMap = useMemo(() => {
        const map = new Map<ID, string>();
        teams.forEach((t, i) => map.set(t.id, TEAM_COLORS[i % TEAM_COLORS.length]));
        return map;
    }, [teams]);

    // Team name map
    const teamNameMap = useMemo(() => {
        const map = new Map<ID, string>();
        teams.forEach(t => map.set(t.id, t.name));
        return map;
    }, [teams]);

    // Conflict map: initiative_id → has conflict
    const conflictMap = useMemo(() => {
        const map = new Set<ID>();
        for (const c of conflicts) {
            map.add(c.initiative_id);
            if (c.related_initiative_id) map.add(c.related_initiative_id);
        }
        return map;
    }, [conflicts]);

    // Group initiatives by team
    const groupedByTeam = useMemo(() => {
        const map = new Map<ID, Initiative[]>();
        for (const init of filteredInitiatives) {
            const group = map.get(init.team_id) || [];
            group.push(init);
            map.set(init.team_id, group);
        }
        return map;
    }, [filteredInitiatives]);

    const calcPosition = (dateStr: string) => {
        const d = new Date(dateStr);
        return ((d.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) / totalDays * 100;
    };

    const calcWidth = (start: string, end: string) => {
        const s = new Date(start);
        const e = new Date(end);
        return ((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)) / totalDays * 100;
    };

    return (
        <div className="card glass-panel animate-fade-in">
            <div className="card__header">
                <h3 className="card__title">📊 Program Timeline — {program.name}</h3>
                <div className="flex gap-md">
                    <select className="form-select" style={{ width: 'auto', fontSize: 'var(--font-size-xs)' }} value={filterTeam} onChange={e => setFilterTeam(e.target.value)}>
                        <option value="all">All Teams</option>
                        {teams.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </select>
                    <select className="form-select" style={{ width: 'auto', fontSize: 'var(--font-size-xs)' }} value={filterStatus} onChange={e => setFilterStatus(e.target.value)}>
                        <option value="all">All Statuses</option>
                        <option value="planned">Planned</option>
                        <option value="in_progress">In Progress</option>
                        <option value="blocked">Blocked</option>
                        <option value="completed">Completed</option>
                    </select>
                </div>
            </div>

            {/* Timeline Header */}
            <div style={{ position: 'relative', marginBottom: '4px', height: '28px', background: 'var(--color-bg-tertiary)', borderRadius: 'var(--radius-sm)', overflow: 'hidden' }}>
                {months.map((m, i) => (
                    <div key={i} style={{
                        position: 'absolute',
                        left: `${m.left}%`,
                        width: `${m.width}%`,
                        height: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 'var(--font-size-xs)',
                        color: 'var(--color-text-muted)',
                        borderRight: '1px solid var(--color-border)',
                        boxSizing: 'border-box',
                    }}>
                        {m.width > 5 ? m.label : ''}
                    </div>
                ))}
            </div>

            {/* Gantt Rows */}
            <div style={{ position: 'relative' }}>
                {Array.from(groupedByTeam.entries()).map(([teamId, teamInits]) => (
                    <div key={teamId} style={{ marginBottom: 'var(--space-md)' }}>
                        {/* Team label */}
                        <div style={{
                            fontSize: 'var(--font-size-xs)',
                            fontWeight: 600,
                            color: teamColorMap.get(teamId) || 'var(--color-text-secondary)',
                            padding: '4px 0',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '6px',
                        }}>
                            <span style={{
                                width: '10px',
                                height: '10px',
                                borderRadius: '3px',
                                background: teamColorMap.get(teamId),
                                display: 'inline-block',
                            }} />
                            {teamNameMap.get(teamId) || 'Unknown Team'}
                        </div>

                        {/* Initiative bars */}
                        {teamInits.map(init => {
                            const left = calcPosition(init.start_date);
                            const width = calcWidth(init.start_date, init.end_date);
                            const hasConflict = conflictMap.has(init.id);
                            const color = teamColorMap.get(init.team_id) || '#6366f1';
                            const isHighCrit = init.criticality === 'high';

                            return (
                                <div key={init.id} style={{ position: 'relative', height: '36px', marginBottom: '4px' }}>
                                    {/* Track background */}
                                    <div style={{
                                        position: 'absolute',
                                        left: 0,
                                        right: 0,
                                        top: '4px',
                                        height: '28px',
                                        background: 'var(--color-bg-tertiary)',
                                        borderRadius: 'var(--radius-sm)',
                                    }} />

                                    {/* Initiative bar */}
                                    <Link to={'/initiatives?' + new URLSearchParams({ program: program.id, record: init.id })}
                                        style={{
                                            position: 'absolute',
                                            left: `${Math.max(0, left)}%`,
                                            width: `${Math.max(1, Math.min(width, 100 - left))}%`,
                                            top: '4px',
                                            height: '28px',
                                            background: hasConflict
                                                ? `repeating-linear-gradient(45deg, ${color}, ${color} 4px, rgba(239,68,68,0.3) 4px, rgba(239,68,68,0.3) 8px)`
                                                : color,
                                            borderRadius: 'var(--radius-sm)',
                                            display: 'flex',
                                            alignItems: 'center',
                                            padding: '0 8px',
                                            cursor: 'pointer',
                                            opacity: init.status === 'completed' ? 0.6 : 1,
                                            border: isHighCrit ? '2px solid var(--color-warning)' : hasConflict ? '2px solid var(--color-danger)' : 'none',
                                            transition: 'all var(--transition-fast)',
                                            overflow: 'hidden',
                                        }}
                                        title={`${init.title}\nStatus: ${init.status}\nCriticality: ${init.criticality}\n${init.start_date} → ${init.end_date}${hasConflict ? '\n⚠️ HAS CONFLICTS' : ''}`}
                                    >
                                        <span style={{
                                            fontSize: 'var(--font-size-xs)',
                                            fontWeight: 600,
                                            color: 'white',
                                            whiteSpace: 'nowrap',
                                            overflow: 'hidden',
                                            textOverflow: 'ellipsis',
                                            textShadow: '0 1px 2px rgba(0,0,0,0.3)',
                                        }}>
                                            {STATUS_ICONS[init.status]} {init.title}
                                        </span>
                                    </Link>

                                    {/* Scenario mode: editable dates */}
                                    {scenarioMode && (
                                        <div style={{
                                            position: 'absolute',
                                            right: 0,
                                            top: '4px',
                                            display: 'flex',
                                            gap: '4px',
                                            alignItems: 'center',
                                        }}>
                                            <input
                                                type="date"
                                                defaultValue={init.start_date}
                                                style={{
                                                    fontSize: '10px',
                                                    padding: '2px 4px',
                                                    background: 'var(--color-bg-elevated)',
                                                    border: '1px solid var(--color-border)',
                                                    borderRadius: '4px',
                                                    color: 'var(--color-text-primary)',
                                                }}
                                                onChange={e => {
                                                    if (e.target.value) {
                                                        onScenarioAdjust({
                                                            initiative_id: init.id,
                                                            new_start_date: e.target.value,
                                                            new_end_date: init.end_date,
                                                        });
                                                    }
                                                }}
                                            />
                                            <input
                                                type="date"
                                                defaultValue={init.end_date}
                                                style={{
                                                    fontSize: '10px',
                                                    padding: '2px 4px',
                                                    background: 'var(--color-bg-elevated)',
                                                    border: '1px solid var(--color-border)',
                                                    borderRadius: '4px',
                                                    color: 'var(--color-text-primary)',
                                                }}
                                                onChange={e => {
                                                    if (e.target.value) {
                                                        onScenarioAdjust({
                                                            initiative_id: init.id,
                                                            new_start_date: init.start_date,
                                                            new_end_date: e.target.value,
                                                        });
                                                    }
                                                }}
                                            />
                                        </div>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                ))}

                {filteredInitiatives.length === 0 && (
                    <div className="empty-state" style={{ padding: 'var(--space-xl)' }}>
                        <div className="text-muted">No initiatives match the current filters.</div>
                    </div>
                )}
            </div>

            {/* Legend */}
            <div style={{
                marginTop: 'var(--space-lg)',
                padding: 'var(--space-md)',
                background: 'var(--color-bg-tertiary)',
                borderRadius: 'var(--radius-sm)',
                display: 'flex',
                gap: 'var(--space-lg)',
                flexWrap: 'wrap',
                fontSize: 'var(--font-size-xs)',
                color: 'var(--color-text-muted)',
            }}>
                <span>📋 Planned</span>
                <span>🔄 In Progress</span>
                <span>🚫 Blocked</span>
                <span>✅ Completed</span>
                <span style={{ color: 'var(--color-warning)' }}>━ High Criticality</span>
                <span style={{ color: 'var(--color-danger)' }}>▨ Has Conflicts</span>
            </div>
        </div>
    );
}
