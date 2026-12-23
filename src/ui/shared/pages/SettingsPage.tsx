// ============================================================
// Nexus Command — Settings Page
// Categories: Profile, Appearance, Notifications, Data, About
// ============================================================

import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '../../../domain/auth/auth-context';
import { useTranslation } from '../../../i18n/I18nContext';
import { useConfirm } from '../components/ConfirmDialog';
import { authApi, crmApi, privacyApi, sealedReportsApi } from '../../../api/http-client';
import { isCurrentCompanyStorageKey } from '../../../api/shared/company-storage';
import { SystemStatus } from './SystemStatus';

export function SettingsPage() {
    const { t } = useTranslation();
    const { currentUser, authMode, company, logout } = useAuth();
    const confirmAction = useConfirm();
    const queryClient = useQueryClient();
    const isAdmin = currentUser.role === 'admin';

    const privacyModeQuery = useQuery({
        queryKey: ['privacy', 'mode'],
        queryFn: () => privacyApi.getMode(),
        retry: 0,
    });

    const privacyModeMutation = useMutation({
        mutationFn: (nextMode: 'hybrid_pii_redacted' | 'local_only') =>
            privacyApi.setMode(nextMode),
        onSuccess: res => {
            queryClient.invalidateQueries({ queryKey: ['privacy', 'mode'] });
            queryClient.invalidateQueries({ queryKey: ['system', 'health'] });
            queryClient.invalidateQueries({ queryKey: ['governance', 'audit-events'] });
            toast.success(res.detail);
        },
        onError: err =>
            toast.error(err instanceof Error ? err.message : 'Failed to switch privacy mode'),
    });

    const [newUserForm, setNewUserForm] = useState({
        full_name: '',
        email: '',
        password: '',
        role: 'consultant' as 'admin' | 'consultant' | 'viewer',
    });

    const registerUserMutation = useMutation({
        mutationFn: () => authApi.register(newUserForm),
        onSuccess: created => {
            setNewUserForm({ full_name: '', email: '', password: '', role: 'consultant' });
            queryClient.invalidateQueries({ queryKey: ['governance', 'audit-events'] });
            toast.success(`Created ${created.role} account for ${created.email}.`);
        },
        onError: err =>
            toast.error(err instanceof Error ? err.message : 'Failed to register user'),
    });

    const auditQuery = useQuery({
        queryKey: ['governance', 'audit-events'],
        queryFn: () => sealedReportsApi.listAuditEvents(25),
        retry: 0,
    });

    // Local settings state (persisted to localStorage)
    const [notifications, setNotifications] = useState(() => ({
        emailAlerts: localStorage.getItem('nc_notify_email') !== 'false',
        conflictAlerts: localStorage.getItem('nc_notify_conflicts') !== 'false',
    }));

    const toggleNotification = (key: 'emailAlerts' | 'conflictAlerts') => {
        setNotifications(prev => {
            const val = !prev[key];
            localStorage.setItem(key === 'emailAlerts' ? 'nc_notify_email' : 'nc_notify_conflicts', String(val));
            return { ...prev, [key]: val };
        });
    };

    const handleExportData = () => {
        const data: Record<string, unknown> = {};
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key && isCurrentCompanyStorageKey(key)) {
                try {
                    data[key] = JSON.parse(localStorage.getItem(key)!);
                } catch {
                    data[key] = localStorage.getItem(key);
                }
            }
        }
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `nexus-command-export-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleImportData = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
            try {
                const rawParsed: unknown = JSON.parse(String(reader.result || '{}'));
                if (!rawParsed || typeof rawParsed !== 'object' || Array.isArray(rawParsed)) {
                    toast.error('Backup file must contain a JSON key-value object.');
                    return;
                }
                const parsed = rawParsed as Record<string, unknown>;
                let count = 0;
                let skippedImmutable = 0;
                for (const [k, v] of Object.entries(parsed)) {
                    if (!isCurrentCompanyStorageKey(k)) continue;
                    // SOP 04: Never allow JSON backup imports to overwrite immutable append-only ledger keys
                    if (k.startsWith('nexus-cmd:immutable:')) {
                        skippedImmutable++;
                        continue;
                    }
                    if (
                        k.startsWith('nexus-cmd:') ||
                        k.startsWith('nc_') ||
                        k === 'nexus_initiative_comments'
                    ) {
                        localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v));
                        count++;
                    }
                }
                if (count === 0) {
                    toast.warning('No valid Nexus workspace keys found in backup JSON.');
                    return;
                }
                toast.success(
                    `Imported ${count} workspace keys${skippedImmutable > 0 ? ` (${skippedImmutable} immutable SOP 04 key(s) protected)` : ''}. Reloading...`
                );
                setTimeout(() => window.location.reload(), 400);
            } catch {
                toast.error('Invalid backup JSON file.');
            }
        };
        reader.readAsText(file);
        e.target.value = '';
    };

    const handleResetData = async () => {
        if (company) return;
        if (!isAdmin) {
            toast.error('Only admin accounts can reset the demo portfolio.');
            return;
        }
        const confirmed = await confirmAction({
            title: 'Reset Demo Portfolio?',
            message: t('set.alert_reset'),
            confirmLabel: 'Reset All',
            destructive: true,
        });
        if (!confirmed) return;
        if (authMode === 'backend_jwt') {
            try {
                await crmApi.resetDemo();
            } catch (err) {
                toast.error(
                    err instanceof Error
                        ? `Server reset rejected: ${err.message}`
                        : 'Server reset rejected; local workspace preserved.'
                );
                return;
            }
        }
        // Preserve active auth session keys (auth-context.tsx uses nexus_auth, nexus_user, nexus_jwt)
        const savedJwt = sessionStorage.getItem('nexus_jwt');
        const savedAuth = sessionStorage.getItem('nexus_auth');
        const savedUser = sessionStorage.getItem('nexus_user');
        const savedN8nKey = sessionStorage.getItem('nexus_n8n_api_key');
        const savedLang = localStorage.getItem('nc_language');
        // Preserve SOP 04 immutable append-only keys when resetting demo workspace
        const immutableBackup: Array<[string, string]> = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith('nexus-cmd:immutable:')) {
                const val = localStorage.getItem(k);
                if (val !== null) immutableBackup.push([k, val]);
            }
        }
        localStorage.clear();
        sessionStorage.clear();
        for (const [k, val] of immutableBackup) {
            localStorage.setItem(k, val);
        }
        if (savedJwt) sessionStorage.setItem('nexus_jwt', savedJwt);
        if (savedAuth) sessionStorage.setItem('nexus_auth', savedAuth);
        if (savedUser) sessionStorage.setItem('nexus_user', savedUser);
        if (savedN8nKey) sessionStorage.setItem('nexus_n8n_api_key', savedN8nKey);
        if (savedLang) localStorage.setItem('nc_language', savedLang);
        toast.info('Demo portfolio reset. Reloading...');
        window.location.reload();
    };

    return (
        <div>
            <div className="page__header">
                <h2 className="page__title">{t('set.title')}</h2>
                <p className="page__subtitle">{t('set.subtitle')}</p>
            </div>

            {isAdmin && authMode === 'backend_jwt' && <SystemStatus companyId={company?.id} />}
            <div className="settings-grid">

                {/* --- Profile --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.profile_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-profile">
                            <div className="settings-profile__avatar">
                                {currentUser.name.charAt(0).toUpperCase()}
                            </div>
                            <div className="settings-profile__info">
                                <div className="settings-profile__name">{currentUser.name}</div>
                                <div className="settings-profile__email">{currentUser.email}</div>
                                <span className="badge badge--blocks">{currentUser.role.replace('_', ' ')}</span>
                            </div>
                        </div>
                    </div>
                </div>

                {/* --- Appearance --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.appear_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.theme_lbl')}</div>
                                <div className="settings-row__desc">{t('set.theme_desc')}</div>
                            </div>
                            <div className="settings-theme-pills">
                                <button className="settings-pill settings-pill--active">{t('set.theme_dark')}</button>
                                <button className="settings-pill" disabled title={t('set.coming_soon')}>{t('set.theme_light')}</button>
                            </div>
                        </div>
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.compact_lbl')}</div>
                                <div className="settings-row__desc">{t('set.compact_desc')}</div>
                            </div>
                            <span className="text-muted text-xs">{t('set.coming_soon')}</span>
                        </div>
                    </div>
                </div>

                {/* --- Notifications --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.notif_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.email_lbl')}</div>
                                <div className="settings-row__desc">{t('set.email_desc')}</div>
                            </div>
                            <button
                                className={`settings-toggle ${notifications.emailAlerts ? 'settings-toggle--on' : ''}`}
                                onClick={() => toggleNotification('emailAlerts')}
                            >
                                <span className="settings-toggle__knob" />
                            </button>
                        </div>
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.conflict_lbl')}</div>
                                <div className="settings-row__desc">{t('set.conflict_desc')}</div>
                            </div>
                            <button
                                className={`settings-toggle ${notifications.conflictAlerts ? 'settings-toggle--on' : ''}`}
                                onClick={() => toggleNotification('conflictAlerts')}
                            >
                                <span className="settings-toggle__knob" />
                            </button>
                        </div>
                    </div>
                </div>

                {/* --- Data & Privacy --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.data_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">
                                    🔒 100% Local Air-Gap Mode (0 Bytes to Cloud)
                                </div>
                                <div className="settings-row__desc">
                                    {privacyModeQuery.data?.privacy_mode === 'local_only'
                                        ? 'Active: All outbound AI calls are hard-blocked; 100% deterministic local engines run at $0.'
                                        : 'Hybrid PII-Redacted active (4-Layer PII Firewall + EgressGuard). Toggle ON to hard-block all cloud LLM calls.'}
                                </div>
                            </div>
                            <button
                                type="button"
                                className={`settings-toggle ${privacyModeQuery.data?.privacy_mode === 'local_only' ? 'settings-toggle--on' : ''}`}
                                aria-label="Toggle 100% Local Air-Gap Mode"
                                disabled={
                                    privacyModeMutation.isPending ||
                                    !privacyModeQuery.data ||
                                    !privacyModeQuery.data.can_toggle
                                }
                                title={
                                    privacyModeQuery.data?.can_toggle
                                        ? 'Switch between Hybrid PII-Redacted and 100% Local Air-Gap'
                                        : 'Admin role + online backend required to toggle runtime privacy mode'
                                }
                                onClick={() => {
                                    const nextMode =
                                        privacyModeQuery.data?.privacy_mode === 'local_only'
                                            ? 'hybrid_pii_redacted'
                                            : 'local_only';
                                    privacyModeMutation.mutate(nextMode);
                                }}
                            >
                                <span className="settings-toggle__knob" />
                            </button>
                        </div>
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.export_lbl')}</div>
                                <div className="settings-row__desc">{t('set.export_desc')}</div>
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--space-xs)' }}>
                                <label className="btn btn--secondary btn--sm" style={{ cursor: 'pointer', margin: 0 }}>
                                    📥 Import JSON
                                    <input type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={handleImportData} />
                                </label>
                                <button className="btn btn--secondary btn--sm" onClick={handleExportData}>
                                    {t('set.btn_export')}
                                </button>
                            </div>
                        </div>
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.reset_lbl')}</div>
                                <div className="settings-row__desc">{t('set.reset_desc')}</div>
                            </div>
                            <button
                                className="btn btn--danger btn--sm"
                                disabled={!isAdmin || Boolean(company)}
                                title={
                                    isAdmin
                                        ? 'Reset seeded demo portfolio (real SME clients and sealed reports are preserved)'
                                        : 'Admin role required to reset demo data'
                                }
                                onClick={handleResetData}
                            >
                                {t('set.btn_reset')}
                            </button>
                        </div>
                    </div>
                </div>

                {/* --- About --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.about_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-row">
                            <span className="settings-row__label">{t('set.app_lbl')}</span>
                            <span style={{ color: 'var(--color-text-primary)', fontWeight: 500 }}>Nexus Command</span>
                        </div>
                        <div className="settings-row">
                            <span className="settings-row__label">{t('set.version_lbl')}</span>
                            <span className="badge badge--informs">v5.0</span>
                        </div>
                        <div className="settings-row">
                            <span className="settings-row__label">{t('set.author_lbl')}</span>
                            <span style={{ color: 'var(--color-text-primary)' }}>Nexus Command contributors</span>
                        </div>
                        <div className="settings-row">
                            <span className="settings-row__label">{t('set.license_lbl')}</span>
                            <span className="text-muted">Apache License 2.0</span>
                        </div>
                    </div>
                </div>

                {/* --- Admin Team Accounts (RBAC User Provisioning) --- */}
                {isAdmin && authMode === 'backend_jwt' && (
                    <div className="card settings-card glass-panel animate-fade-in">
                        <div className="card__header">
                            <h3 className="card__title">👥 Team Accounts (Admin)</h3>
                        </div>
                        <div className="settings-card__body">
                            <form
                                onSubmit={e => {
                                    e.preventDefault();
                                    registerUserMutation.mutate();
                                }}
                                style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}
                            >
                                <div className="form-row">
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label text-xs">Full Name *</label>
                                        <input
                                            className="form-input"
                                            required
                                            minLength={2}
                                            placeholder="e.g. Elena Navarro"
                                            value={newUserForm.full_name}
                                            onChange={e =>
                                                setNewUserForm(prev => ({ ...prev, full_name: e.target.value }))
                                            }
                                        />
                                    </div>
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label text-xs">Email *</label>
                                        <input
                                            className="form-input"
                                            type="email"
                                            required
                                            placeholder="elena@company.com"
                                            value={newUserForm.email}
                                            onChange={e =>
                                                setNewUserForm(prev => ({ ...prev, email: e.target.value }))
                                            }
                                        />
                                    </div>
                                </div>
                                <div className="form-row">
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label text-xs">Password (min 8 chars) *</label>
                                        <input
                                            className="form-input"
                                            type="password"
                                            required
                                            minLength={8}
                                            placeholder="Strong password..."
                                            value={newUserForm.password}
                                            onChange={e =>
                                                setNewUserForm(prev => ({ ...prev, password: e.target.value }))
                                            }
                                        />
                                    </div>
                                    <div className="form-group" style={{ marginBottom: 0 }}>
                                        <label className="form-label text-xs">RBAC Role</label>
                                        <select
                                            className="form-select"
                                            value={newUserForm.role}
                                            onChange={e =>
                                                setNewUserForm(prev => ({
                                                    ...prev,
                                                    role: e.target.value as 'admin' | 'consultant' | 'viewer',
                                                }))
                                            }
                                        >
                                            <option value="consultant">Consultant</option>
                                            <option value="viewer">Viewer (Read-Only)</option>
                                            {!company && <option value="admin">Admin</option>}
                                        </select>
                                    </div>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
                                    <button
                                        type="submit"
                                        className="btn btn--primary btn--sm"
                                        disabled={registerUserMutation.isPending}
                                    >
                                        {registerUserMutation.isPending ? 'Creating...' : '＋ Create Account'}
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                )}

                {/* --- Session --- */}
                <div className="card settings-card glass-panel animate-fade-in">
                    <div className="card__header">
                        <h3 className="card__title">{t('set.session_title')}</h3>
                    </div>
                    <div className="settings-card__body">
                        <div className="settings-row">
                            <div>
                                <div className="settings-row__label">{t('set.signout_lbl')}</div>
                                <div className="settings-row__desc">{t('set.signout_desc')}</div>
                            </div>
                            <button className="btn btn--danger btn--sm" onClick={logout}>
                                {t('set.btn_logout')}
                            </button>
                        </div>
                    </div>
                </div>

                {/* --- SOP 04 Append-Only PostgreSQL Audit Trail --- */}
                <div className="card settings-card glass-panel animate-fade-in" style={{ gridColumn: '1 / -1' }}>
                    <div className="card__header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                            <h3 className="card__title">{t('audit.title')}</h3>
                            <p className="text-xs text-muted" style={{ margin: '2px 0 0 0' }}>{t('audit.subtitle')}</p>
                        </div>
                        <button
                            className="btn btn--secondary btn--sm"
                            onClick={() => auditQuery.refetch()}
                            disabled={auditQuery.isFetching}
                        >
                            🔄 Refresh
                        </button>
                    </div>
                    <div className="settings-card__body">
                        {auditQuery.isError ? (
                            <div className="text-xs text-muted">
                                FastAPI audit stream offline — start Docker Compose to inspect live PostgreSQL append-only events.
                            </div>
                        ) : (auditQuery.data ?? []).length === 0 ? (
                            <div className="text-xs text-muted">No audit events recorded yet.</div>
                        ) : (
                            <div className="table-wrapper" tabIndex={0} role="region" aria-label="SOP 04 Append-Only Audit Events">
                                <table className="data-table" style={{ width: '100%' }}>
                                    <thead>
                                        <tr>
                                            <th>Timestamp</th>
                                            <th>Entity</th>
                                            <th>Action</th>
                                            <th>Actor</th>
                                            <th>Metadata</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(auditQuery.data ?? []).map(ev => (
                                            <tr key={ev.id}>
                                                <td className="text-xs">{new Date(ev.created_at).toLocaleString()}</td>
                                                <td><span className="badge badge--neutral">{ev.entity_type}</span></td>
                                                <td><span className="badge badge--informs">{ev.action}</span></td>
                                                <td className="text-xs">{ev.actor}</td>
                                                <td className="text-xs text-muted" style={{ fontFamily: 'monospace' }}>
                                                    {JSON.stringify(ev.payload).slice(0, 120)}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>

            </div>
        </div>
    );
}
