import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, screen, cleanup } from '@testing-library/react';
import { AuthProvider, useAuth } from '../auth-context';
import { authApi, JWT_STORAGE_KEY } from '../../../api/http-client';
import { useUIStore } from '../../ui/ui-store';

function AuthProbe({
    onReady,
}: {
    onReady: (ctx: ReturnType<typeof useAuth>) => void;
}) {
    const auth = useAuth();
    onReady(auth);
    return (
        <div>
            <span data-testid="auth-status">{auth.isAuthenticated ? 'in' : 'out'}</span>
            <span data-testid="auth-expired">{auth.sessionExpired ? 'expired' : 'active'}</span>
            <span data-testid="auth-mode">{auth.authMode}</span>
            <span data-testid="auth-email">{auth.currentUser.email}</span>
        </div>
    );
}

describe('AuthProvider (FastAPI JWT + 401 Enforcement + Offline Fallback)', () => {
    beforeEach(() => {
        sessionStorage.clear();
        vi.restoreAllMocks();
    });

    afterEach(() => {
        useUIStore.getState().setCompanySession(null);
        cleanup();
    });

    it('stores JWT and authenticates in backend_jwt mode on valid backend login', async () => {
        vi.spyOn(authApi, 'login').mockResolvedValue({
            access_token: 'signed.jwt.token',
            token_type: 'bearer',
            expires_in_minutes: 60,
            user: {
                id: 'u-123',
                email: 'admin@nexuscommand.local',
                full_name: 'Demo Admin',
                role: 'admin',
                is_active: true,
                created_at: new Date().toISOString(),
            },
        });

        let latestAuth!: ReturnType<typeof useAuth>;
        render(
            <AuthProvider>
                <AuthProbe onReady={ctx => (latestAuth = ctx)} />
            </AuthProvider>
        );

        let result!: { ok: boolean; error?: string };
        await act(async () => {
            result = await latestAuth.login('admin@nexuscommand.local', 'NexusDemo2026!');
        });

        expect(result.ok).toBe(true);
        expect(sessionStorage.getItem(JWT_STORAGE_KEY)).toBe('signed.jwt.token');
        expect(screen.getByTestId('auth-status').textContent).toBe('in');
        expect(screen.getByTestId('auth-mode').textContent).toBe('backend_jwt');

        await act(async () => {
            latestAuth.logout();
        });
        expect(sessionStorage.getItem(JWT_STORAGE_KEY)).toBeNull();
        expect(screen.getByTestId('auth-status').textContent).toBe('out');
    });

    it('rejects login and does NOT fall back to demo mode on HTTP 401', async () => {
        const err = new Error('Invalid email or password.') as Error & { status?: number };
        err.status = 401;
        vi.spyOn(authApi, 'login').mockRejectedValue(err);

        let latestAuth!: ReturnType<typeof useAuth>;
        render(
            <AuthProvider>
                <AuthProbe onReady={ctx => (latestAuth = ctx)} />
            </AuthProvider>
        );

        let result!: { ok: boolean; error?: string };
        await act(async () => {
            result = await latestAuth.login('admin@nexuscommand.local', 'wrong-pass');
        });

        expect(result.ok).toBe(false);
        expect(result.error).toContain('Invalid email or password');
        expect(screen.getByTestId('auth-status').textContent).toBe('out');
    });

    it('locks the UI to the company confirmed by the server and releases it on logout', async () => {
        const company = { id: 'company-a', name: 'Company Alpha' };
        vi.spyOn(authApi, 'login').mockResolvedValue({
            access_token: 'signed.jwt.token',
            token_type: 'bearer',
            expires_in_minutes: 60,
            user: {
                id: 'owner',
                email: 'owner@example.test',
                full_name: 'Owner',
                role: 'admin',
                is_active: true,
                created_at: '2026-01-01',
                company,
            },
        });
        let latestAuth!: ReturnType<typeof useAuth>;
        render(<AuthProvider><AuthProbe onReady={ctx => { latestAuth = ctx; }} /></AuthProvider>);

        await act(async () => {
            expect((await latestAuth.login('owner@example.test', 'synthetic-password', company.id)).ok)
                .toBe(true);
        });
        expect(latestAuth.company).toEqual(company);
        useUIStore.getState().setActiveClientId('company-b');
        expect(useUIStore.getState().activeClientId).toBe(company.id);
        act(() => latestAuth.logout());
        expect(useUIStore.getState().lockedCompanyId).toBeNull();
        expect(useUIStore.getState().activeClientId).toBeNull();
    });

    it('rejects an offline fallback for a company login', async () => {
        vi.spyOn(authApi, 'login').mockRejectedValue(new TypeError('Failed to fetch'));
        let latestAuth!: ReturnType<typeof useAuth>;
        render(<AuthProvider><AuthProbe onReady={ctx => { latestAuth = ctx; }} /></AuthProvider>);

        await act(async () => {
            expect((await latestAuth.login('owner@example.test', 'synthetic-password', 'company-a')).ok)
                .toBe(false);
        });
        expect(latestAuth.company).toBeNull();
        expect(latestAuth.isAuthenticated).toBe(false);
    });

    it('falls back to offline_demo ONLY when backend is unreachable (network error)', async () => {
        vi.spyOn(authApi, 'login').mockRejectedValue(new TypeError('Failed to fetch'));

        let latestAuth!: ReturnType<typeof useAuth>;
        render(
            <AuthProvider>
                <AuthProbe onReady={ctx => (latestAuth = ctx)} />
            </AuthProvider>
        );

        let result!: { ok: boolean; error?: string };
        await act(async () => {
            result = await latestAuth.login('offline@nexuscommand.local', 'anypass');
        });

        expect(result.ok).toBe(true);
        expect(screen.getByTestId('auth-status').textContent).toBe('in');
        expect(screen.getByTestId('auth-mode').textContent).toBe('offline_demo');
        expect(screen.getByTestId('auth-email').textContent).toBe('offline@nexuscommand.local');
    });

    it('keeps workspace mounted and flips sessionExpired=true on nexus:unauthorized (no hard unmount)', async () => {
        vi.spyOn(authApi, 'login').mockResolvedValue({
            access_token: 'signed.jwt.token',
            token_type: 'bearer',
            expires_in_minutes: 60,
            user: {
                id: 'u-123',
                email: 'admin@nexuscommand.local',
                full_name: 'Demo Admin',
                role: 'admin',
                is_active: true,
                created_at: new Date().toISOString(),
            },
        });

        let latestAuth!: ReturnType<typeof useAuth>;
        render(
            <AuthProvider>
                <AuthProbe onReady={ctx => (latestAuth = ctx)} />
            </AuthProvider>
        );

        await act(async () => {
            await latestAuth.login('admin@nexuscommand.local', 'NexusDemo2026!');
        });
        expect(screen.getByTestId('auth-status').textContent).toBe('in');
        expect(screen.getByTestId('auth-expired').textContent).toBe('active');

        await act(async () => {
            window.dispatchEvent(new CustomEvent('nexus:unauthorized'));
        });

        // Workspace stays mounted (isAuthenticated === true) while modal prompts in-place re-auth
        expect(screen.getByTestId('auth-status').textContent).toBe('in');
        expect(screen.getByTestId('auth-expired').textContent).toBe('expired');
        expect(sessionStorage.getItem(JWT_STORAGE_KEY)).toBeNull();

        await act(async () => {
            await latestAuth.login('admin@nexuscommand.local', 'NexusDemo2026!');
        });
        expect(screen.getByTestId('auth-expired').textContent).toBe('active');
    });
});
