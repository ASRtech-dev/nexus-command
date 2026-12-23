// ============================================================
// Nexus Command — App Entry Point (React Query + Router + Auth + Sonner + Native <dialog>)
// ============================================================

import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster, toast } from 'sonner';
import { AuthProvider } from './domain/auth/auth-context';
import { ConfirmDialogProvider } from './ui/shared/components/ConfirmDialog';
import App from './App';
import './tailwind.css';
import './index.css';
import { seedDemoData } from './seed-data';
import { I18nProvider } from './i18n/I18nContext';

// Populate demo data once on fresh storage (never wipes user edits on reload)
seedDemoData();

const queryClient = new QueryClient({
    defaultOptions: {
        queries: {
            staleTime: 30_000,
            retry: 1,
            refetchOnWindowFocus: false,
        },
    },
});

if (typeof window !== 'undefined') {
    window.addEventListener('nexus:logout', () => {
        queryClient.clear();
    });
    window.addEventListener('nexus:reauthenticated', () => {
        queryClient.invalidateQueries();
    });
    let lastStorageToastAt = 0;
    window.addEventListener('nexus:storage-error', (ev: Event) => {
        const now = Date.now();
        if (now - lastStorageToastAt < 8_000) return;
        lastStorageToastAt = now;
        const detail = (ev as CustomEvent<{ storageKey?: string; message?: string }>).detail;
        toast.error(
            `Local browser storage could not save "${detail?.storageKey ?? 'workspace'}" (${detail?.message ?? 'quota exceeded'}). Export a JSON backup in Settings.`
        );
    });
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <QueryClientProvider client={queryClient}>
            <BrowserRouter>
                <AuthProvider>
                    <I18nProvider>
                        <ConfirmDialogProvider>
                            <App />
                            <Toaster
                                position="bottom-right"
                                theme="dark"
                                richColors
                                closeButton
                            />
                        </ConfirmDialogProvider>
                    </I18nProvider>
                </AuthProvider>
            </BrowserRouter>
        </QueryClientProvider>
    </React.StrictMode>
);
