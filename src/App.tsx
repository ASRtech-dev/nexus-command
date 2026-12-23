// ============================================================
// Nexus Command — Root App Component with Lazy Route Splitting
// All 8 modules active + Settings, Login gate, ErrorBoundary
// ============================================================

import React, { Suspense, lazy } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from './domain/auth/auth-context';
import { ProgramProvider } from './domain/program/program-context';
import { AppShell } from './ui/shared/layout/AppShell';
import { LoginPage } from './ui/shared/pages/LoginPage';
import { ErrorBoundary } from './ui/shared/components/ErrorBoundary';
import { ReAuthModal } from './ui/shared/components/ReAuthModal';
import { ProgramFollowUp } from './ui/shared/components/ProgramFollowUp';
import { ModuleViews } from './ui/shared/components/ModuleViews';

function lazyNamed<T, K extends keyof T>(factory: () => Promise<T>, name: K) {
    return lazy(() => factory().then(mod => ({ default: mod[name] as React.ComponentType<any> })));
}

const DashboardPage = lazyNamed(() => import('./ui/shared/pages/DashboardPage'), 'DashboardPage');
const ClientsPage = lazyNamed(() => import('./ui/clients/ClientsPage'), 'ClientsPage');
const ProcessStudioPage = lazyNamed(() => import('./ui/studio/ProcessStudioPage'), 'ProcessStudioPage');
const SettingsPage = lazyNamed(() => import('./ui/shared/pages/SettingsPage'), 'SettingsPage');
const GuidePage = lazyNamed(() => import('./ui/shared/pages/GuidePage'), 'GuidePage');
const RoadmapPage = lazyNamed(() => import('./ui/roadmap/RoadmapPage'), 'RoadmapPage');
const InitiativesPage = lazyNamed(() => import('./ui/initiatives/InitiativesPage'), 'InitiativesPage');
const MetricsPage = lazyNamed(() => import('./ui/metrics/MetricsPage'), 'MetricsPage');
const ProgramHealthPage = lazyNamed(() => import('./ui/shared/pages/ProgramHealthPage'), 'ProgramHealthPage');
const RisksPage = lazyNamed(() => import('./ui/risks/RisksPage'), 'RisksPage');
const ArchitecturePage = lazyNamed(() => import('./ui/architecture/ArchitecturePage'), 'ArchitecturePage');
const ADRPage = lazyNamed(() => import('./ui/adr/ADRPage'), 'ADRPage');
const ReleasesPage = lazyNamed(() => import('./ui/releases/ReleasesPage'), 'ReleasesPage');
const CommunicationPage = lazyNamed(() => import('./ui/communication/CommunicationPage'), 'CommunicationPage');
const ReportsPage = lazyNamed(() => import('./ui/reports/ReportsPage'), 'ReportsPage');
const PublicReviewPage = lazyNamed(() => import('./ui/reviews/PublicReviewPage'), 'PublicReviewPage');
const PublicSopAckPage = lazyNamed(() => import('./ui/reviews/PublicSopAckPage'), 'PublicSopAckPage');

function PageLoader() {
    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minHeight: '320px',
                color: 'var(--color-text-muted)',
                fontSize: 'var(--font-size-sm)',
            }}
        >
            Loading module...
        </div>
    );
}

export default function App() {
    const { isAuthenticated, company } = useAuth();
    const location = useLocation();
    const linkedRecord = new URLSearchParams(location.search).get('record') ?? undefined;

    // Single-use review links work without an app session (the link token is the credential).
    const reviewMatch = location.pathname.match(/^\/review\/([A-Za-z0-9_-]{20,100})\/?$/);
    if (reviewMatch) {
        return (
            <Suspense fallback={<PageLoader />}>
                <PublicReviewPage token={reviewMatch[1]} />
            </Suspense>
        );
    }

    // Single-use SOP read-acknowledgment links (WF-K1 -> CB-6 Adoption) work without an app session.
    const sopAckMatch = location.pathname.match(/^\/sop-ack\/([A-Za-z0-9_-]{20,100})\/?$/);
    if (sopAckMatch) {
        return (
            <Suspense fallback={<PageLoader />}>
                <PublicSopAckPage token={sopAckMatch[1]} />
            </Suspense>
        );
    }

    if (!isAuthenticated || !company) {
        return <LoginPage />;
    }

    return (
        <ProgramProvider key={company.id}>
            <AppShell>
                <ErrorBoundary>
                    <Suspense fallback={<PageLoader />}>
                        <Routes>
                            <Route path="/" element={<DashboardPage />} />
                            <Route path="/clients" element={<ClientsPage />} />
                            <Route path="/studio" element={<ProcessStudioPage />} />
                            <Route path="/roadmap" element={<ModuleViews><RoadmapPage /></ModuleViews>} />
                            <Route path="/initiatives" element={<ModuleViews><InitiativesPage key={linkedRecord} /></ModuleViews>} />
                            <Route path="/metrics" element={<ProgramFollowUp><MetricsPage /></ProgramFollowUp>} />
                            <Route path="/metrics/program-health" element={<ProgramFollowUp><ProgramHealthPage /></ProgramFollowUp>} />
                            <Route path="/risks" element={<ProgramFollowUp><RisksPage key={linkedRecord} /></ProgramFollowUp>} />
                            <Route path="/architecture" element={<ArchitecturePage key={linkedRecord} />} />
                            <Route path="/adr" element={<ModuleViews><ADRPage key={linkedRecord} /></ModuleViews>} />
                            <Route path="/releases" element={<ProgramFollowUp><ReleasesPage key={linkedRecord} /></ProgramFollowUp>} />
                            <Route path="/communication" element={<ProgramFollowUp><CommunicationPage /></ProgramFollowUp>} />
                            <Route path="/reports" element={<ReportsPage key={linkedRecord} />} />
                            <Route path="/guide" element={<GuidePage />} />
                            <Route path="/settings" element={<SettingsPage />} />
                            <Route path="*" element={<Navigate to="/" replace />} />
                        </Routes>
                    </Suspense>
                </ErrorBoundary>
            </AppShell>
            <ReAuthModal />
        </ProgramProvider>
    );
}
