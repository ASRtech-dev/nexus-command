// ============================================================
// Nexus Command — Enterprise SVG Logo Component (Precision Flow N)
// Variants: 'sidebar' (icon only) | 'login' (full horizontal lockup)
// Prop `framed`: true (rounded command tile, default) | false (free N mark)
// ============================================================

import React, { useId } from 'react';

interface NexusLogoProps {
    variant?: 'sidebar' | 'login';
    framed?: boolean;
}

export function NexusLogo({ variant = 'sidebar', framed = true }: NexusLogoProps) {
    const uid = useId().replace(/:/g, '');
    const tileBgId = `nc-tile-bg-${uid}`;
    const tileStrokeId = `nc-tile-stroke-${uid}`;
    const pillarId = `nc-pillar-${uid}`;
    const diagId = `nc-diag-${uid}`;

    const defs = (
        <defs>
            <linearGradient id={tileStrokeId} x1="4" y1="4" x2="76" y2="76" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.82" />
                <stop offset="55%" stopColor="#1e4976" stopOpacity="0.68" />
                <stop offset="100%" stopColor="#34d399" stopOpacity="0.58" />
            </linearGradient>
            <linearGradient id={tileBgId} x1="8" y1="6" x2="72" y2="76" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#11263d" />
                <stop offset="100%" stopColor="#081423" />
            </linearGradient>
            <linearGradient id={pillarId} x1="20" y1="20" x2="20" y2="60" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#f8fafc" />
                <stop offset="100%" stopColor="#cbd5e1" />
            </linearGradient>
            <linearGradient id={diagId} x1="21" y1="20" x2="58" y2="60" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#7dd3fc" />
                <stop offset="55%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#0ea5e9" />
            </linearGradient>
        </defs>
    );

    const mark = (
        <>
            {framed && (
                <>
                    <rect
                        x="4"
                        y="4"
                        width="72"
                        height="72"
                        rx="18"
                        fill={`url(#${tileBgId})`}
                        stroke={`url(#${tileStrokeId})`}
                        strokeWidth="1.6"
                    />
                    <rect
                        x="7.5"
                        y="7.5"
                        width="65"
                        height="65"
                        rx="14.5"
                        stroke="rgba(125, 211, 252, 0.12)"
                        strokeWidth="1"
                    />
                </>
            )}
            {/* Left pillar (As-Is baseline) */}
            <rect x="20" y="21" width="9.5" height="38" rx="4.75" fill={`url(#${pillarId})`} />
            {/* Right pillar (To-Be target) */}
            <rect x="50.5" y="33.5" width="9.5" height="25.5" rx="4.75" fill={`url(#${pillarId})`} opacity="0.92" />
            {/* Flow transformation diagonal */}
            <path
                d="M21.4 25.2C20.2 23.6 21.3 21 23.4 21H29.2C30.4 21 31.5 21.6 32.2 22.6L58.6 54.8C59.8 56.4 58.7 59 56.6 59H50.8C49.6 59 48.5 58.4 47.8 57.4L21.4 25.2Z"
                fill={`url(#${diagId})`}
            />
            {/* Emerald HITL verification node */}
            <circle cx="55.25" cy="24.2" r="8.2" fill="#34d399" opacity="0.22" />
            <circle cx="55.25" cy="24.2" r="5.2" fill="#34d399" />
        </>
    );

    if (variant === 'login') {
        return (
            <svg
                width="248"
                height="72"
                viewBox="0 0 276 80"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
                role="img"
                aria-label="Nexus Command"
            >
                {defs}
                {mark}
                <text
                    x="94"
                    y="41"
                    fontFamily="'Manrope', 'Segoe UI', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
                    fontSize="29.5"
                    fontWeight="800"
                    letterSpacing="4.6"
                    fill="#f1f5f9"
                >
                    NEXUS
                </text>
                <text
                    x="95.5"
                    y="61.5"
                    fontFamily="'Manrope', 'Segoe UI', 'Inter', -apple-system, BlinkMacSystemFont, sans-serif"
                    fontSize="13.5"
                    fontWeight="600"
                    letterSpacing="7.6"
                    fill="#7dd3fc"
                >
                    COMMAND
                </text>
            </svg>
        );
    }

    // Sidebar / compact icon-only variant
    const iconViewBox = framed ? '0 0 80 80' : '15 15 50 50';
    return (
        <svg
            width="36"
            height="36"
            viewBox={iconViewBox}
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
            role="img"
            aria-label="Nexus Command"
        >
            {defs}
            {mark}
        </svg>
    );
}
