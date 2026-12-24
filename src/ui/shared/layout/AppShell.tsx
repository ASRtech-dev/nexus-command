// ============================================================
// Nexus Command — Responsive App Shell Layout
// Mobile Sidebar Drawer + Live API Health Pill + Lucide Icons
// ============================================================

import React, { ReactNode, useEffect, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
    Menu,
    X,
    Settings,
    LogOut,
    LayoutDashboard,
    Building2,
    Workflow,
    Map as MapIcon,
    FileBarChart2,
    Mail,
    ShieldAlert,
    Activity,
    Rocket,
    BookOpen,
    WifiOff,
    type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../../../domain/auth/auth-context';
import { NexusLogo } from '../components/NexusLogo';
import { useTranslation, Language } from '../../../i18n/I18nContext';
import { healthApi } from '../../../api/http-client';
import { GlobalAgentCopilot } from '../components/GlobalAgentCopilot';
import {
    HeaderAlertsCenter,
    SidebarAreaAlertBadge,
} from './SidebarActivity';
import {
    useAreaAlertsCount,
    type ActivityArea,
    type AlertsFilterArea,
} from './use-area-alerts';

interface AppShellProps {
    children: ReactNode;
}

interface NavItemDef {
    to: string;
    labelKey: string;
    fallback: string;
    Icon: LucideIcon;
}

const NAV_SECTIONS: Array<{ sectionKey: string; fallback: string; items: NavItemDef[] }> = [
    {
        sectionKey: 'sidebar.sec_consulting',
        fallback: 'Process Improvement',
        items: [
            { to: '/', labelKey: 'nav.dashboard', fallback: 'Command Center', Icon: LayoutDashboard },
            { to: '/studio', labelKey: 'nav.studio', fallback: 'AI Process Studio', Icon: Workflow },
            { to: '/reports', labelKey: 'nav.reports', fallback: 'Executive Reports', Icon: FileBarChart2 },
        ],
    },
    {
        sectionKey: 'sidebar.sec_delivery',
        fallback: 'Execution & Planning',
        items: [
            { to: '/roadmap', labelKey: 'nav.improvement_plan', fallback: 'Improvement Plan', Icon: MapIcon },
            { to: '/communication', labelKey: 'nav.communication', fallback: 'Communication', Icon: Mail },
        ],
    },
    {
        sectionKey: 'sidebar.sec_governance',
        fallback: 'Governance',
        items: [
            { to: '/risks', labelKey: 'nav.risks', fallback: 'Risk Intelligence', Icon: ShieldAlert },
            { to: '/metrics', labelKey: 'nav.improvement_metrics', fallback: 'Improvement Metrics', Icon: Activity },
            { to: '/releases', labelKey: 'nav.releases', fallback: 'Release Gates', Icon: Rocket },
        ],
    },
];

export function AppShell({ children }: AppShellProps) {
    const { currentUser, company, logout } = useAuth();
    const rehearsal = import.meta.env.VITE_REHEARSAL_LOGIN === 'true';
    const navigate = useNavigate();
    const location = useLocation();
    const { t, language, setLanguage } = useTranslation();
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const [alertsOpen, setAlertsOpen] = useState(false);
    const [alertsArea, setAlertsArea] = useState<AlertsFilterArea>('all');
    const studioAlerts = useAreaAlertsCount('studio');
    const reportsAlerts = useAreaAlertsCount('reports');

    // Close drawer automatically on Escape key
    useEffect(() => {
        if (!mobileMenuOpen) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setMobileMenuOpen(false);
        };
        document.addEventListener('keydown', onKeyDown);
        return () => document.removeEventListener('keydown', onKeyDown);
    }, [mobileMenuOpen]);

    // Track pathname changes via click handlers on NavLinks instead of effect setState
    void location.pathname;

    const healthQuery = useQuery({
        queryKey: ['system', 'health'],
        queryFn: () => healthApi.getHealth(),
        refetchInterval: 30_000,
        retry: 0,
    });

    const apiOnline = healthQuery.isSuccess && healthQuery.data?.status !== 'error';

    function renderNavItem({ to, labelKey, fallback, Icon }: NavItemDef) {
        const translated = t(labelKey);
        const label = translated === labelKey ? fallback : translated;
        const activeSibling = (to === '/roadmap' && ['/initiatives', '/adr', '/architecture'].includes(location.pathname));
        const closeMenu = () => setMobileMenuOpen(false);
        const area: ActivityArea | null = to === '/studio' ? 'studio' : to === '/reports' ? 'reports' : null;
        const hasAlerts = area === 'studio'
            ? studioAlerts.enabled && studioAlerts.count > 0
            : area === 'reports'
              ? reportsAlerts.enabled && reportsAlerts.count > 0
              : false;
        const openAreaAlerts = (targetArea: ActivityArea) => {
            setAlertsArea(targetArea);
            setAlertsOpen(true);
            setMobileMenuOpen(false);
        };
        return (
            <div
                key={to}
                className={`sidebar__nav-item ${hasAlerts ? 'sidebar__nav-item--has-alerts' : ''}`}
            >
                <NavLink
                    to={to}
                    end={to === '/'}
                    onClick={closeMenu}
                    className={({ isActive }) =>
                        `sidebar__link ${isActive || activeSibling ? 'sidebar__link--active' : ''}`
                    }
                >
                    <span className="sidebar__link-icon" aria-hidden="true">
                        <Icon size={16} strokeWidth={1.85} />
                    </span>
                    <span className="sidebar__link-label">{label}</span>
                </NavLink>
                {area && (
                    <SidebarAreaAlertBadge
                        area={area}
                        sectionLabel={label}
                        onOpenAlerts={openAreaAlerts}
                    />
                )}
            </div>
        );
    }

    return (
        <div className="app-shell">
            <div
                className={`mobile-nav-backdrop ${mobileMenuOpen ? 'mobile-nav-backdrop--open' : ''}`}
                onClick={() => setMobileMenuOpen(false)}
                aria-hidden="true"
            />

            <aside
                id="nexus-sidebar"
                className={`sidebar ${mobileMenuOpen ? 'sidebar--mobile-open' : ''}`}
                aria-label="Primary navigation"
            >
                <div className="sidebar__logo" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <NexusLogo variant="login" />
                    <button
                        type="button"
                        className="mobile-nav-toggle"
                        aria-label="Close menu"
                        onClick={() => setMobileMenuOpen(false)}
                    >
                        <X size={18} />
                    </button>
                </div>

                <nav className="sidebar__nav">
                    {NAV_SECTIONS.map((sec, idx) => {
                        const secTranslated = t(sec.sectionKey);
                        const secLabel = secTranslated === sec.sectionKey ? sec.fallback : secTranslated;
                        return (
                            <React.Fragment key={sec.sectionKey}>
                                <div
                                    className="sidebar__section-label"
                                    style={idx > 0 ? { marginTop: 'var(--space-sm)' } : undefined}
                                >
                                    {secLabel}
                                </div>
                                {sec.items.map(renderNavItem)}
                            </React.Fragment>
                        );
                    })}

                    <div className="sidebar__section-label" style={{ marginTop: 'var(--space-md)' }}>
                        {t('sidebar.system')}
                    </div>
                    <NavLink
                        to="/guide"
                        onClick={() => setMobileMenuOpen(false)}
                        className={({ isActive }) =>
                            `sidebar__link ${isActive ? 'sidebar__link--active' : ''}`
                        }
                    >
                        <span className="sidebar__link-icon" aria-hidden="true">
                            <BookOpen size={16} strokeWidth={1.85} />
                        </span>
                        {language === 'es' ? 'Instalación y guía' : 'Setup & guide'}
                    </NavLink>
                    <NavLink
                        to="/settings"
                        onClick={() => setMobileMenuOpen(false)}
                        className={({ isActive }) =>
                            `sidebar__link ${isActive ? 'sidebar__link--active' : ''}`
                        }
                    >
                        <span className="sidebar__link-icon" aria-hidden="true">
                            <Settings size={16} strokeWidth={1.85} />
                        </span>
                        {t('nav.settings')}
                    </NavLink>
                </nav>
            </aside>

            <div className="main-content">
                <header className="header">
                    <button
                        type="button"
                        className="mobile-nav-toggle"
                        aria-label="Open navigation menu"
                        aria-expanded={mobileMenuOpen}
                        aria-controls="nexus-sidebar"
                        onClick={() => setMobileMenuOpen(prev => !prev)}
                    >
                        <Menu size={18} />
                    </button>

                    {company && (
                        <span className="header__company" aria-label="Active company" title={company.name}>
                            <Building2 size={16} aria-hidden="true" />
                            <span>{company.name}</span>
                        </span>
                    )}
                    <div className="header__actions">
                        {rehearsal ? (
                            <div className="header__status-pill header__status-pill--airgap">
                                <span>Synthetic demo</span>
                            </div>
                        ) : healthQuery.isFetched && !apiOnline && (
                            <div className="header__status-pill header__status-pill--offline" role="status">
                                <WifiOff size={13} aria-hidden="true" />
                                <span>{language === 'es' ? 'Conexión no disponible' : 'Connection unavailable'}</span>
                            </div>
                        )}

                        <select
                            className="form-select"
                            aria-label="Language"
                            value={language}
                            onChange={e => setLanguage(e.target.value as Language)}
                            style={{
                                padding: '4px 32px 4px 12px',
                                borderRadius: '4px',
                                background: 'transparent',
                                color: 'var(--color-text-primary)',
                                border: '1px solid var(--color-border)',
                                cursor: 'pointer',
                                fontSize: 'var(--font-size-sm)',
                                width: 'auto',
                            }}
                        >
                            <option value="en">🇬🇧 English</option>
                            <option value="es">🇪🇸 Español</option>
                            {language !== 'en' && language !== 'es' && (
                                <option value={language}>{language.toUpperCase()}</option>
                            )}
                        </select>
                        <HeaderAlertsCenter
                            open={alertsOpen}
                            areaFilter={alertsArea}
                            onOpenChange={nextOpen => {
                                if (nextOpen && !alertsOpen) setAlertsArea('all');
                                setAlertsOpen(nextOpen);
                            }}
                            onAreaFilterChange={setAlertsArea}
                        />
                        <button
                            type="button"
                            className="header__icon-btn"
                            title={t('nav.settings')}
                            aria-label={t('nav.settings')}
                            onClick={() => navigate('/settings')}
                        >
                            <Settings size={16} />
                        </button>
                        <button
                            type="button"
                            className="header__icon-btn"
                            title={t('header.logout')}
                            aria-label={t('header.logout')}
                            onClick={logout}
                        >
                            <LogOut size={16} />
                        </button>
                        <div className="header__user" title={currentUser.name}>
                            <div className="header__avatar">
                                {currentUser.name.charAt(0).toUpperCase()}
                            </div>
                            <span>{currentUser.name}</span>
                        </div>
                    </div>
                </header>

                <main className="page">{children}</main>
            </div>
            <GlobalAgentCopilot />
        </div>
    );
}
