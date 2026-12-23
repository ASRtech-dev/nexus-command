import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { LoginPage } from '../ui/shared/pages/LoginPage';
import { setCompanyStorageScope } from '../api/shared/company-storage';
import { Store } from '../api/shared/store';
import { AppendOnlyStore } from '../api/shared/append-only-store';
import { generateId, type ID } from '../domain/shared/types';

const login = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock('../domain/auth/auth-context', () => ({ useAuth: () => ({ login }) }));
vi.mock('../api/http-client', () => ({
    authApi: { companies: async () => [{ id: 'a', name: 'Company Alpha' }, { id: 'b', name: 'Company Beta' }] },
}));
vi.mock('../i18n/I18nContext', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('asks for a company before credentials and sends that choice with the login', async () => {
    const queryClient = new QueryClient();
    render(
        <QueryClientProvider client={queryClient}>
            <MemoryRouter><LoginPage /></MemoryRouter>
        </QueryClientProvider>,
    );
    expect(screen.queryByLabelText('login.email_label')).toBeNull();
    await screen.findByRole('option', { name: 'Company Beta' });
    fireEvent.change(screen.getByLabelText('login.company_label'), { target: { value: 'b' } });
    fireEvent.change(screen.getByLabelText('login.email_label'), { target: { value: 'owner@example.test' } });
    fireEvent.change(screen.getByLabelText('login.password_label'), { target: { value: 'synthetic-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'login.btn_signin' }));
    await waitFor(() => expect(login).toHaveBeenCalledWith(
        'owner@example.test', 'synthetic-password', 'b',
    ));
});

it('partitions browser governance records and preserves the immutable ledger across company changes', () => {
    const programs = new Store<{ id: ID }>('company-test-programs');
    const reports = new AppendOnlyStore<{ id: ID }>('company-test-reports');
    const alphaProgram = { id: generateId() };
    const betaProgram = { id: generateId() };
    const alphaReport = { id: generateId() };
    try {
        setCompanyStorageScope('a');
        programs.create(alphaProgram);
        reports.create(alphaReport);
        setCompanyStorageScope('b');
        expect(programs.getAll()).toEqual([]);
        expect(reports.getAll()).toEqual([]);
        programs.create(betaProgram);
        setCompanyStorageScope('a');
        expect(programs.getAll()).toEqual([alphaProgram]);
        expect(reports.getAll()).toEqual([alphaReport]);
    } finally {
        setCompanyStorageScope(null);
    }
});
