// ============================================================
// Nexus Command — Authentication Context (Real FastAPI JWT + Offline Fallback)
// ============================================================

import React, { createContext, useContext, useState, ReactNode, useEffect } from 'react';
import { authApi, getStoredToken, setStoredToken, type CompanyChoice } from '../../api/http-client';
import { setCompanyStorageScope } from '../../api/shared/company-storage';
import { hydrateWorkspace, stopWorkspaceSync } from '../../api/shared/workspace-sync';
import { ProgramService } from '../../api/roadmap/program-team-service';
import { seedNorthlineWorkspace } from '../../demo/northline-workspace';
import { useUIStore } from '../ui/ui-store';

export interface User {
    id: string;
    name: string;
    email: string;
    role: string;
}

export interface LoginResult {
    ok: boolean;
    error?: string;
}

interface AuthContextType {
    currentUser: User;
    setCurrentUser: (user: User) => void;
    isAuthenticated: boolean;
    sessionExpired: boolean;
    authMode: 'backend_jwt' | 'offline_demo';
    company: CompanyChoice | null;
    login: (email: string, password: string, companyId?: string) => Promise<LoginResult>;
    logout: () => void;
}

const DEFAULT_USER: User = {
    id: 'user-001',
    name: 'Demo Admin',
    email: 'admin@nexuscommand.local',
    role: 'admin',
};

const SESSION_KEY = 'nexus_auth';

/** Load the company's governance stores from PostgreSQL and make sure its program exists. */
async function prepareCompanyWorkspace(company: CompanyChoice | null, actor: string): Promise<void> {
    if (!company) return;
    try {
        await hydrateWorkspace(company.id);
    } catch (err) {
        console.warn('[Nexus Workspace] Server workspace unavailable; using local data.', err);
    }
    ProgramService.ensureLinkedProgram({ id: company.id, name: company.name }, actor);
    seedNorthlineWorkspace(company, actor);
}
const USER_KEY = 'nexus_user';

const AuthContext = createContext<AuthContextType>({
    currentUser: DEFAULT_USER,
    setCurrentUser: () => {},
    isAuthenticated: false,
    sessionExpired: false,
    authMode: 'offline_demo',
    company: null,
    login: async () => ({ ok: false }),
    logout: () => {},
});

export function AuthProvider({ children }: { children: ReactNode }) {
    const [company, setCompany] = useState<CompanyChoice | null>(null);
    const [currentUser, setCurrentUser] = useState<User>(() => {
        try {
            const raw = sessionStorage.getItem(USER_KEY);
            return raw ? (JSON.parse(raw) as User) : DEFAULT_USER;
        } catch {
            return DEFAULT_USER;
        }
    });
    const [authMode, setAuthMode] = useState<'backend_jwt' | 'offline_demo'>(() =>
        getStoredToken() ? 'backend_jwt' : 'offline_demo'
    );
    const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => {
        return !getStoredToken() && sessionStorage.getItem(SESSION_KEY) === 'true';
    });
    const [sessionExpired, setSessionExpired] = useState<boolean>(false);

    // Validate persisted JWT against FastAPI /api/v1/auth/me on initial mount
    useEffect(() => {
        const token = getStoredToken();
        if (!token) return;
        let cancelled = false;
        authApi
            .me()
            .then(user => {
                if (cancelled) return;
                const mapped: User = {
                    id: user.id,
                    name: user.full_name,
                    email: user.email,
                    role: user.role,
                };
                setCurrentUser(mapped);
                const verifiedCompany = user.company ?? null;
                setCompanyStorageScope(verifiedCompany?.id ?? null);
                return prepareCompanyWorkspace(verifiedCompany, mapped.name).then(() => {
                    if (cancelled) return;
                    useUIStore.getState().setCompanySession(verifiedCompany?.id ?? null);
                    setCompany(verifiedCompany);
                    setAuthMode('backend_jwt');
                    setIsAuthenticated(true);
                    setSessionExpired(false);
                    sessionStorage.setItem(USER_KEY, JSON.stringify(mapped));
                    sessionStorage.setItem(SESSION_KEY, 'true');
                });
            })
            .catch(() => {
                if (cancelled) return;
                setStoredToken(null);
                sessionStorage.removeItem(SESSION_KEY);
                sessionStorage.removeItem(USER_KEY);
                setCurrentUser(DEFAULT_USER);
                setCompany(null);
                setCompanyStorageScope(null);
                useUIStore.getState().setCompanySession(null);
                setAuthMode('offline_demo');
                setSessionExpired(false);
                setIsAuthenticated(false);
            });
        return () => {
            cancelled = true;
        };
    }, []);

    useEffect(() => {
        const onUnauthorized = () => {
            // Preserve mounted AppShell & unsaved forms behind an in-place Re-Auth modal
            setStoredToken(null);
            setIsAuthenticated(prev => {
                if (prev) {
                    setSessionExpired(true);
                    return true;
                }
                sessionStorage.removeItem(SESSION_KEY);
                sessionStorage.removeItem(USER_KEY);
                setCurrentUser(DEFAULT_USER);
                setAuthMode('offline_demo');
                setSessionExpired(false);
                return false;
            });
        };
        window.addEventListener('nexus:unauthorized', onUnauthorized);
        return () => window.removeEventListener('nexus:unauthorized', onUnauthorized);
    }, []);

    const login = async (email: string, password: string, companyId?: string): Promise<LoginResult> => {
        const targetId = companyId ?? company?.id;
        try {
            const res = targetId
                ? await authApi.login(email.trim(), password, targetId)
                : await authApi.login(email.trim(), password);
            const verifiedCompany = res.user.company ?? null;
            if (targetId && verifiedCompany?.id !== targetId) {
                return { ok: false, error: 'The server did not confirm the selected company.' };
            }
            if (company && res.user.id !== currentUser.id) {
                return { ok: false, error: 'Sign out before switching accounts.' };
            }
            setStoredToken(res.access_token);
            const mapped: User = {
                id: res.user.id,
                name: res.user.full_name,
                email: res.user.email,
                role: res.user.role,
            };
            setCurrentUser(mapped);
            setCompanyStorageScope(verifiedCompany?.id ?? null);
            await prepareCompanyWorkspace(verifiedCompany, mapped.name);
            useUIStore.getState().setCompanySession(verifiedCompany?.id ?? null);
            setCompany(verifiedCompany);
            setAuthMode('backend_jwt');
            setIsAuthenticated(true);
            setSessionExpired(false);
            sessionStorage.setItem(SESSION_KEY, 'true');
            sessionStorage.setItem(USER_KEY, JSON.stringify(mapped));
            if (typeof window !== 'undefined') {
                window.dispatchEvent(new CustomEvent('nexus:reauthenticated'));
            }
            return { ok: true };
        } catch (err: unknown) {
            const status = (err as { status?: number })?.status;
            // Reject on any explicit backend HTTP error (4xx auth/validation or 500 backend error);
            // only fall back to local offline demo when backend is unreachable (network error / 502 / 504).
            if (targetId || (status && status !== 502 && status !== 503 && status !== 504)) {
                return {
                    ok: false,
                    error: err instanceof Error ? err.message : 'Authentication failed.',
                };
            }
            const offlineUser: User = {
                ...DEFAULT_USER,
                email: email.trim() || DEFAULT_USER.email,
            };
            setCurrentUser(offlineUser);
            setAuthMode('offline_demo');
            setIsAuthenticated(true);
            setSessionExpired(false);
            sessionStorage.setItem(SESSION_KEY, 'true');
            sessionStorage.setItem(USER_KEY, JSON.stringify(offlineUser));
            return { ok: true };
        }
    };

    const logout = () => {
        void stopWorkspaceSync();
        setIsAuthenticated(false);
        setSessionExpired(false);
        setStoredToken(null);
        setCompany(null);
        setCompanyStorageScope(null);
        useUIStore.getState().setCompanySession(null);
        setCurrentUser(DEFAULT_USER);
        setAuthMode('offline_demo');
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(USER_KEY);
        if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('nexus:logout'));
        }
    };

    return (
        <AuthContext.Provider
            value={{
                currentUser,
                setCurrentUser,
                isAuthenticated,
                sessionExpired,
                authMode,
                company,
                login,
                logout,
            }}
        >
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth(): AuthContextType {
    return useContext(AuthContext);
}
