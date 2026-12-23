// ============================================================
// Nexus Command — FM-Style Radar/Spider Chart
// Labels (name + value) positioned cleanly outside the polygon
// ============================================================

import React, { useId } from 'react';

interface DataPoint {
    label: string;
    value: number; // 0 to 100
    color?: string;
}

interface Props {
    data: DataPoint[];
    size?: number;
    color?: string;
}

export function RadarChart({
    data,
    size = 280,
    color = '#8ccbe9',
}: Props) {
    const uid = useId().replace(/:/g, '');
    if (!data || data.length < 3) return null;

    const numAxes = data.length;

    // Inner drawing area uses a smaller fraction so labels fit in the padding
    const padding = 64; // px on each side for labels
    const drawSize = size - padding * 2;
    const center = size / 2;
    const radius = drawSize / 2;

    const getPoint = (value: number, index: number, maxVal = 100) => {
        const angle = (Math.PI * 2 * index) / numAxes - Math.PI / 2;
        const distance = (value / maxVal) * radius;
        return {
            x: center + Math.cos(angle) * distance,
            y: center + Math.sin(angle) * distance,
            angle,
        };
    };

    // Grid rings
    const gridLevels = [100, 75, 50, 25];
    const grids = gridLevels.map(level => {
        const pts = data.map((_, i) => {
            const p = getPoint(level, i);
            return `${p.x},${p.y}`;
        }).join(' ');
        const isOuter = level === 100;
        return (
            <polygon
                key={level}
                points={pts}
                fill={isOuter ? 'rgba(0,80,141,0.08)' : 'none'}
                stroke={isOuter ? 'rgba(140,203,233,0.34)' : 'rgba(140,203,233,0.1)'}
                strokeWidth={isOuter ? 1.5 : 1}
                strokeDasharray={isOuter ? 'none' : '3,3'}
            />
        );
    });

    // Axis lines
    const axes = data.map((_, i) => {
        const p = getPoint(100, i);
        return (
            <line key={i} x1={center} y1={center} x2={p.x} y2={p.y}
                stroke="rgba(140,203,233,0.12)" strokeWidth={1} />
        );
    });

    // Data polygon
    const dataPointsStr = data.map((d, i) => {
        const p = getPoint(d.value, i);
        return `${p.x},${p.y}`;
    }).join(' ');

    const gradId = `rg-${uid}`;
    const glowId = `gw-${uid}`;
    const summaryLabel = `Program profile radar: ${data.map(d => `${d.label} ${d.value}`).join(', ')}`;

    return (
        <svg
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            role="img"
            aria-label={summaryLabel}
            style={{ overflow: 'visible' }}
        >
            <title>{summaryLabel}</title>
            <defs>
                <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
                    <stop offset="0%" stopColor="rgba(140,203,233,0.28)" />
                    <stop offset="100%" stopColor="rgba(0,80,141,0.06)" />
                </radialGradient>
                <filter id={glowId} x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="2.5" result="blur" />
                    <feMerge>
                        <feMergeNode in="blur" />
                        <feMergeNode in="SourceGraphic" />
                    </feMerge>
                </filter>
            </defs>

            {/* Grid + Axes */}
            {grids}
            {axes}

            {/* Fill */}
            <polygon points={dataPointsStr} fill={`url(#${gradId})`} stroke="none" />

            {/* Stroke with glow */}
            <polygon
                points={dataPointsStr}
                fill="none"
                stroke={color}
                strokeWidth={2.5}
                strokeLinejoin="round"
                filter={`url(#${glowId})`}
                style={{ transition: 'all 0.5s cubic-bezier(0.175,0.885,0.32,1.275)' }}
            />

            {/* Dots + external labels */}
            {data.map((d, i) => {
                const dot = getPoint(d.value, i);
                const dotColor = d.color || color;

                // Label anchor: just outside the outer ring
                const labelDist = radius + 22;
                const angle = dot.angle;
                const lx = center + Math.cos(angle) * labelDist;
                const ly = center + Math.sin(angle) * labelDist;

                // Text anchor: left/right/center based on angle quadrant
                let anchor: 'start' | 'middle' | 'end' = 'middle';
                const cosA = Math.cos(angle);
                if (cosA > 0.25) anchor = 'start';
                else if (cosA < -0.25) anchor = 'end';

                // Vertical offset: if label is above center push names up, below push down
                const sinA = Math.sin(angle);
                const vOffset = sinA < -0.1 ? -8 : sinA > 0.1 ? 8 : 0;

                return (
                    <g key={i}>
                        {/* Glow ring */}
                        <circle cx={dot.x} cy={dot.y} r={9} fill={dotColor} opacity={0.15} />
                        {/* Main dot */}
                        <circle cx={dot.x} cy={dot.y} r={5} fill={dotColor}
                            stroke="var(--color-bg-secondary)" strokeWidth={2}
                            style={{ transition: 'all 0.5s ease' }} />
                        {/* Highlight */}
                        <circle cx={dot.x - 1.2} cy={dot.y - 1.2} r={1.5} fill="rgba(255,255,255,0.55)" />

                        {/* Metric abbreviation — bold, colored, larger */}
                        <text
                            x={lx}
                            y={ly + vOffset - 7}
                            textAnchor={anchor}
                            dominantBaseline="middle"
                            fill={dotColor}
                            fontSize="11"
                            fontWeight="800"
                            letterSpacing="0.5"
                        >
                            {d.label}
                        </text>

                        {/* Numeric value — slightly smaller, muted */}
                        <text
                            x={lx}
                            y={ly + vOffset + 8}
                            textAnchor={anchor}
                            dominantBaseline="middle"
                            fill="rgba(200,215,230,0.75)"
                            fontSize="10"
                            fontWeight="700"
                        >
                            {d.value}
                        </text>
                    </g>
                );
            })}
        </svg>
    );
}
