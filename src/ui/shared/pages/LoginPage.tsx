// ============================================================
// Nexus Command — Login Page (Connected to FastAPI JWT Auth)
// ============================================================

import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { authApi } from '../../../api/http-client';
import { useAuth } from '../../../domain/auth/auth-context';
import { NexusLogo } from '../components/NexusLogo';
import { useTranslation } from '../../../i18n/I18nContext';

export function LoginPage() {
    const { login } = useAuth();
    const { t } = useTranslation();
    const navigate = useNavigate();
    const [companyId, setCompanyId] = useState('');
    const companies = useQuery({ queryKey: ['auth', 'companies'], queryFn: authApi.companies, retry: 0 });
    const selectedCompany = companies.data?.find(company => company.id === companyId);
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [isLoading, setIsLoading] = useState(false);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!selectedCompany) return;
        if (!email.trim() || !password.trim()) {
            setError(t('login.error_missing'));
            return;
        }

        setIsLoading(true);
        const result = await login(email, password, selectedCompany.id);
        setIsLoading(false);
        if (!result.ok) {
            setError(result.error || 'Authentication failed.');
        } else {
            navigate('/', { replace: true });
        }
    };

    const rehearsalLogin = import.meta.env.VITE_REHEARSAL_LOGIN === 'true';
    const showDevDemoFill = import.meta.env.DEV && import.meta.env.VITE_HIDE_DEMO_LOGIN !== 'true';

    const fillLocalDemo = () => {
        setEmail(rehearsalLogin ? 'demo.ensayo@nexus-demo.example' : 'admin@nexuscommand.local');
        setPassword(rehearsalLogin ? 'Ensayo-Sintetico-2026!' : 'NexusDemo2026!');
        setError('');
    };

    return (
        <div className="login-page">
            <div className="login-page__orb login-page__orb--1" />
            <div className="login-page__orb login-page__orb--2" />
            <div className="login-page__orb login-page__orb--3" />

            <div className="login-card">
                <div className="login-card__logo">
                    <NexusLogo variant="login" />
                </div>
                <ol className="login-card__steps" aria-label="Sign-in steps">
                    <li aria-current={selectedCompany ? undefined : 'step'}>{t('login.company_label')}</li>
                    <li aria-current={selectedCompany ? 'step' : undefined}>{t('login.btn_signin')}</li>
                </ol>
                {rehearsalLogin && <div className="login-card__demo">Synthetic demo workspace</div>}

                {!selectedCompany ? (
                    <div className="login-card__form">
                        <div className="login-card__field">
                            <label htmlFor="login-company" className="login-card__label">
                                {t('login.company_label')}
                            </label>
                            <select
                                id="login-company"
                                className="login-card__input"
                                value={companyId}
                                disabled={!companies.data?.length}
                                onChange={event => {
                                    setCompanyId(event.target.value);
                                    setError('');
                                }}
                            >
                                <option value="">{t('login.company_placeholder')}</option>
                                {companies.data?.map(company => (
                                    <option key={company.id} value={company.id}>{company.name}</option>
                                ))}
                            </select>
                            {companies.isPending && <p role="status">{t('login.company_loading')}</p>}
                            {companies.isError && <p role="alert">{t('login.company_error')}</p>}
                            {companies.isSuccess && !companies.data.length && (
                                <p role="status">{t('login.company_empty')}</p>
                            )}
                            {companies.isError && (
                                <button type="button" className="btn btn--secondary" onClick={() => companies.refetch()}>
                                    {t('login.company_retry')}
                                </button>
                            )}
                        </div>
                    </div>
                ) : <form className="login-card__form" onSubmit={handleSubmit}>
                    <div className="login-card__field">
                        <span className="login-card__label">{t('login.company_label')}</span>
                        <strong>{selectedCompany.name}</strong>
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={isLoading}
                            onClick={() => {
                                setCompanyId('');
                                setPassword('');
                                setError('');
                            }}
                        >
                            {t('login.company_change')}
                        </button>
                    </div>
                    <div className="login-card__field">
                        <label htmlFor="login-email" className="login-card__label">
                            {t('login.email_label')}
                        </label>
                        <input
                            id="login-email"
                            type="email"
                            className="login-card__input"
                            placeholder="admin@nexuscommand.local"
                            value={email}
                            onChange={e => setEmail(e.target.value)}
                            autoComplete="email"
                            autoFocus
                        />
                    </div>

                    <div className="login-card__field">
                        <label htmlFor="login-password" className="login-card__label">
                            {t('login.password_label')}
                        </label>
                        <input
                            id="login-password"
                            type="password"
                            className="login-card__input"
                            placeholder={t('login.password_placeholder')}
                            value={password}
                            onChange={e => setPassword(e.target.value)}
                            autoComplete="current-password"
                        />
                    </div>

                    {error && <div className="login-card__error">{error}</div>}

                    <button type="submit" className="login-card__btn" disabled={isLoading}>
                        {isLoading ? <span className="login-card__spinner" /> : t('login.btn_signin')}
                    </button>

                    {showDevDemoFill && (
                        <div className="login-card__footer" style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'center' }}>
                            <button
                                type="button"
                                className="btn btn--secondary btn--sm"
                                style={{ fontSize: '11px', opacity: 0.9 }}
                                onClick={fillLocalDemo}
                            >
                                {rehearsalLogin ? 'Fill Demo Credentials' : 'Fill Local Dev Credentials'}
                            </button>
                        </div>
                    )}
                </form>}
            </div>
        </div>
    );
}
