import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bell, BellRing, Check, X } from 'lucide-react';
import { apiClient } from '../../../api/http-client';
import { useAuth } from '../../../domain/auth/auth-context';
import { useTranslation } from '../../../i18n/I18nContext';
import {
    loadActivity,
    useAreaAlertsCount,
    type ActivityArea,
    type AlertsFilterArea,
} from './use-area-alerts';
import './sidebar-activity.css';

type AlertsTab = 'today' | 'unread' | 'history';

const labels: Record<string, [string, string]> = {
    analysis_registered: ['Registered for analysis', 'Registrado para análisis'],
    ingested: ['Evidence indexed in RAG', 'Evidencia indexada en el RAG'],
    created: ['Process created', 'Proceso creado'],
    updated: ['Process updated', 'Proceso modificado'],
    deleted: ['Process deleted', 'Proceso eliminado'],
    evidence_linked: ['Evidence linked', 'Evidencia vinculada'],
    analyzed_networkx: ['Process analysis completed', 'Análisis del proceso completado'],
    evaluated_17_methodologies: ['Methodology evaluation completed', 'Evaluación de metodologías completada'],
    execute_evaluate_process: ['Process evaluated', 'Proceso evaluado'],
    generated_to_be: ['To-Be generated', 'To-Be generado'],
    optimized_from_as_is: ['To-Be designed', 'To-Be diseñado'],
    applied_co_design_patch: ['Co-design applied', 'Codiseño aplicado'],
    to_be_graph_revised: ['To-Be revision saved', 'Revisión del To-Be guardada'],
    approved: ['Process approved', 'Proceso aprobado'],
    n8n_draft_deployed: ['n8n draft saved', 'Borrador de n8n guardado'],
    triggered_wf_e1: ['Factory request accepted', 'Solicitud recibida por la fábrica'],
    wf_e1_queued: ['Factory request not sent', 'Solicitud sin enviar a la fábrica'],
    execute_deploy_n8n_draft: ['n8n draft deployment checked', 'Despliegue del borrador de n8n comprobado'],
    n8n_draft_not_deployed: ['n8n draft not deployed', 'Borrador de n8n sin desplegar'],
    deployment_blocked_no_go: ['Deployment blocked by release gate', 'Despliegue bloqueado por el Go/No-Go'],
    comparison_generated: ['Comparison dossier generated', 'Dossier comparativo generado'],
    sop_generated: ['SOP draft generated', 'Borrador del SOP generado'],
    sop_revised: ['SOP revision saved', 'Revisión del SOP guardada'],
    sop_approved: ['SOP approved', 'SOP aprobado'],
    dispatched: ['Review sent', 'Revisión enviada'],
    dispatch_blocked_domain: ['Review delivery blocked', 'Envío de revisión bloqueado'],
    delivery_failed: ['Review delivery failed', 'Falló el envío de la revisión'],
    decision_approved: ['Review approved', 'Revisión aprobada'],
    decision_changes_requested: ['Changes requested', 'Cambios solicitados'],
    decision_rejected: ['Review rejected', 'Revisión rechazada'],
    decision_signed_off: ['Report signed off', 'Informe firmado'],
    reminder_delivered: ['Review reminder sent', 'Recordatorio de revisión enviado'],
    reminder_delivery_failed: ['Review reminder delivery failed', 'Falló el envío del recordatorio'],
    reminder_blocked_domain: ['Review reminder blocked', 'Recordatorio de revisión bloqueado'],
};

function isSameLocalDay(isoDate: string, reference: Date): boolean {
    const parsed = new Date(isoDate);
    if (Number.isNaN(parsed.getTime())) return false;
    return (
        parsed.getFullYear() === reference.getFullYear() &&
        parsed.getMonth() === reference.getMonth() &&
        parsed.getDate() === reference.getDate()
    );
}

export function SidebarAreaAlertBadge({
    area,
    sectionLabel,
    onOpenAlerts,
}: {
    area: ActivityArea;
    sectionLabel: string;
    onOpenAlerts: (area: ActivityArea) => void;
}) {
    const { language } = useTranslation();
    const { count, enabled } = useAreaAlertsCount(area);
    if (!enabled || count <= 0) return null;

    const es = language === 'es';
    const ariaLabel = es
        ? `${count} alertas en ${sectionLabel}. Abrir registro`
        : `${count} alerts in ${sectionLabel}. Open alerts log`;

    return (
        <button
            type="button"
            className="sidebar__alert-badge"
            aria-label={ariaLabel}
            title={ariaLabel}
            onClick={event => {
                event.preventDefault();
                event.stopPropagation();
                onOpenAlerts(area);
            }}
        >
            <span aria-live="polite">{count > 99 ? '99+' : count}</span>
        </button>
    );
}

interface HeaderAlertsCenterProps {
    open: boolean;
    areaFilter: AlertsFilterArea;
    onOpenChange: (open: boolean) => void;
    onAreaFilterChange: (area: AlertsFilterArea) => void;
}

export function HeaderAlertsCenter({
    open,
    areaFilter,
    onOpenChange,
    onAreaFilterChange,
}: HeaderAlertsCenterProps) {
    const { authMode, company, currentUser } = useAuth();
    const { language } = useTranslation();
    const queryClient = useQueryClient();
    const containerRef = useRef<HTMLDivElement>(null);
    const panelId = useId();
    const [tab, setTab] = useState<AlertsTab>('today');
    const [offset, setOffset] = useState(0);

    const enabled = authMode === 'backend_jwt' && Boolean(company);
    const studioBadge = useAreaAlertsCount('studio');
    const reportsBadge = useAreaAlertsCount('reports');
    const totalAlerts = studioBadge.count + reportsBadge.count;

    const unreadOnly = tab === 'unread';
    const queryOffset = tab === 'history' ? offset : 0;
    const includeStudio = areaFilter === 'all' || areaFilter === 'studio';
    const includeReports = areaFilter === 'all' || areaFilter === 'reports';

    const studioFeed = useQuery({
        queryKey: ['workspace-activity', company?.id, currentUser.id, 'studio', 'feed', unreadOnly, queryOffset],
        queryFn: () => loadActivity('studio', unreadOnly, queryOffset),
        enabled: enabled && open && includeStudio,
        retry: false,
    });

    const reportsFeed = useQuery({
        queryKey: ['workspace-activity', company?.id, currentUser.id, 'reports', 'feed', unreadOnly, queryOffset],
        queryFn: () => loadActivity('reports', unreadOnly, queryOffset),
        enabled: enabled && open && includeReports,
        retry: false,
    });

    const change = useMutation({
        mutationFn: async ({ type, area, id }: { type: 'read' | 'analysis'; area: ActivityArea; id: string }) => {
            const result = type === 'read'
                ? await apiClient.PUT('/api/v1/workspace/activity/{area}/{event_id}/read', {
                    params: { path: { area, event_id: id } },
                })
                : await apiClient.POST('/api/v1/processes/{process_id}/analysis-request', {
                    params: { path: { process_id: id } },
                });
            if (!result.response.ok) throw new Error('Activity update failed');
        },
        onSuccess: async () => {
            await queryClient.invalidateQueries({
                queryKey: ['workspace-activity', company?.id, currentUser.id],
            });
        },
    });

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') onOpenChange(false);
        };
        const onPointerDown = (event: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                onOpenChange(false);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('pointerdown', onPointerDown);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('pointerdown', onPointerDown);
        };
    }, [open, onOpenChange]);

    if (!enabled) return null;

    const es = language === 'es';
    const labelIndex = es ? 1 : 0;
    const now = new Date();
    const dateFormatter = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
    const todayFormatter = new Intl.DateTimeFormat(language, { dateStyle: 'full' });

    const studioEvents = (includeStudio ? studioFeed.data?.events ?? [] : []).map(event => ({
        ...event,
        area: 'studio' as const,
    }));
    const reportsEvents = (includeReports ? reportsFeed.data?.events ?? [] : []).map(event => ({
        ...event,
        area: 'reports' as const,
    }));

    const combinedEvents = [...studioEvents, ...reportsEvents]
        .filter(event => (tab === 'today' ? isSameLocalDay(event.happened_at, now) : true))
        .sort((a, b) => new Date(b.happened_at).getTime() - new Date(a.happened_at).getTime());

    const reminders = includeStudio ? (studioFeed.data?.reminders ?? []) : [];

    const isLoading = (includeStudio && studioFeed.isPending) || (includeReports && reportsFeed.isPending);
    const hasError = (includeStudio && studioFeed.isError) || (includeReports && reportsFeed.isError) || change.isError;
    const hasMore = Boolean(
        (includeStudio && studioFeed.data?.has_more) || (includeReports && reportsFeed.data?.has_more)
    );

    const triggerLabel = es
        ? totalAlerts > 0
            ? `Registro de alertas (${totalAlerts} pendientes)`
            : 'Registro de alertas del día'
        : totalAlerts > 0
            ? `Alerts log (${totalAlerts} pending)`
            : 'Daily alerts log';

    return (
        <div className="header-alerts" ref={containerRef}>
            <button
                type="button"
                className={`header__icon-btn header-alerts__trigger ${totalAlerts > 0 ? 'header-alerts__trigger--has-alerts' : ''}`}
                aria-label={triggerLabel}
                title={triggerLabel}
                aria-expanded={open}
                aria-controls={panelId}
                onClick={() => {
                    if (!open) {
                        setOffset(0);
                    }
                    onOpenChange(!open);
                }}
            >
                {totalAlerts > 0 ? <BellRing size={16} aria-hidden="true" /> : <Bell size={16} aria-hidden="true" />}
                {totalAlerts > 0 && (
                    <span className="header-alerts__count" aria-live="polite">
                        {totalAlerts > 99 ? '99+' : totalAlerts}
                    </span>
                )}
            </button>

            {open && (
                <section
                    id={panelId}
                    className="header-alerts__panel"
                    role="dialog"
                    aria-label={es ? 'Registro de alertas' : 'Alerts log'}
                >
                    <header className="header-alerts__header">
                        <div className="header-alerts__title-wrap">
                            <h3 className="header-alerts__title">
                                <BellRing size={15} color="#f87171" aria-hidden="true" />
                                <span>{es ? 'Registro de alertas' : 'Alerts log'}</span>
                                {totalAlerts > 0 && (
                                    <span className="badge badge--danger tabular-nums" style={{ fontSize: '10px' }}>
                                        {totalAlerts}
                                    </span>
                                )}
                            </h3>
                            <p className="header-alerts__subtitle">{todayFormatter.format(now)}</p>
                        </div>
                        <button
                            type="button"
                            className="header__icon-btn"
                            style={{ width: '28px', height: '28px' }}
                            aria-label={es ? 'Cerrar registro de alertas' : 'Close alerts log'}
                            onClick={() => onOpenChange(false)}
                        >
                            <X size={15} aria-hidden="true" />
                        </button>
                    </header>

                    <div className="header-alerts__controls">
                        <div className="header-alerts__tabs" role="tablist" aria-label={es ? 'Vista de alertas' : 'Alerts view'}>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tab === 'today'}
                                className={`header-alerts__tab ${tab === 'today' ? 'header-alerts__tab--active' : ''}`}
                                onClick={() => { setTab('today'); setOffset(0); }}
                            >
                                {es ? 'Hoy' : 'Today'}
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tab === 'unread'}
                                className={`header-alerts__tab ${tab === 'unread' ? 'header-alerts__tab--active' : ''}`}
                                onClick={() => { setTab('unread'); setOffset(0); }}
                            >
                                {es ? 'Pendientes' : 'Unread'}
                                {totalAlerts > 0 && <span className="tabular-nums">({totalAlerts})</span>}
                            </button>
                            <button
                                type="button"
                                role="tab"
                                aria-selected={tab === 'history'}
                                className={`header-alerts__tab ${tab === 'history' ? 'header-alerts__tab--active' : ''}`}
                                onClick={() => { setTab('history'); setOffset(0); }}
                            >
                                {es ? 'Historial' : 'History'}
                            </button>
                        </div>

                        <div className="header-alerts__areas" role="group" aria-label={es ? 'Filtrar por sección' : 'Filter by section'}>
                            <button
                                type="button"
                                aria-pressed={areaFilter === 'all'}
                                className={`header-alerts__area-pill ${areaFilter === 'all' ? 'header-alerts__area-pill--active' : ''}`}
                                onClick={() => { onAreaFilterChange('all'); setOffset(0); }}
                            >
                                {es ? 'Todas' : 'All'}
                            </button>
                            <button
                                type="button"
                                aria-pressed={areaFilter === 'studio'}
                                className={`header-alerts__area-pill ${areaFilter === 'studio' ? 'header-alerts__area-pill--active' : ''}`}
                                onClick={() => { onAreaFilterChange('studio'); setOffset(0); }}
                            >
                                AI Process Studio {studioBadge.count > 0 ? `(${studioBadge.count})` : ''}
                            </button>
                            <button
                                type="button"
                                aria-pressed={areaFilter === 'reports'}
                                className={`header-alerts__area-pill ${areaFilter === 'reports' ? 'header-alerts__area-pill--active' : ''}`}
                                onClick={() => { onAreaFilterChange('reports'); setOffset(0); }}
                            >
                                Exec Reports {reportsBadge.count > 0 ? `(${reportsBadge.count})` : ''}
                            </button>
                        </div>
                    </div>

                    <div className="header-alerts__body">
                        {hasError && (
                            <p role="status" className="header-alerts__status">
                                {es ? 'La actividad no está disponible.' : 'Activity is unavailable.'}
                            </p>
                        )}
                        {isLoading && (
                            <p role="status" className="header-alerts__status">
                                {es ? 'Cargando alertas…' : 'Loading alerts…'}
                            </p>
                        )}
                        {!isLoading && !hasError && reminders.length === 0 && combinedEvents.length === 0 && (
                            <p className="header-alerts__empty">
                                {tab === 'today'
                                    ? es
                                        ? 'No hay alertas registradas hoy en esta vista.'
                                        : 'No alerts recorded today in this view.'
                                    : es
                                        ? 'Sin alertas nuevas.'
                                        : 'No new alerts.'}
                            </p>
                        )}

                        {(reminders.length > 0 || combinedEvents.length > 0) && (
                            <ul className="header-alerts__list">
                                {reminders.map(reminder => (
                                    <li key={`rem-${reminder.process_id}`} className="header-alerts__item header-alerts__item--overdue">
                                        <div className="header-alerts__item-top">
                                            <span className="header-alerts__area-tag header-alerts__area-tag--studio">Studio</span>
                                            <span className="header-alerts__action-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#fbbf24' }}>
                                                <AlertTriangle size={12} aria-hidden="true" />
                                                {es ? 'Análisis pendiente' : 'Analysis overdue'}
                                            </span>
                                        </div>
                                        <Link
                                            className="header-alerts__link"
                                            to={`/studio?process=${reminder.process_id}`}
                                            onClick={() => onOpenChange(false)}
                                        >
                                            {reminder.name}
                                        </Link>
                                        <time className="header-alerts__meta" dateTime={reminder.due_at}>
                                            {dateFormatter.format(new Date(reminder.due_at))}
                                        </time>
                                    </li>
                                ))}

                                {combinedEvents.map(event => (
                                    <li
                                        key={`${event.area}-${event.id}`}
                                        className={`header-alerts__item ${!event.read ? 'header-alerts__item--unread' : ''}`}
                                    >
                                        <div className="header-alerts__item-top">
                                            <span className={`header-alerts__area-tag header-alerts__area-tag--${event.area}`}>
                                                {event.area === 'studio' ? 'Studio' : 'Reports'}
                                            </span>
                                            <span className="header-alerts__action-title">
                                                {labels[event.action]?.[labelIndex] ?? event.action}
                                            </span>
                                            {event.analysis_registered && (
                                                <span className="badge badge--primary" style={{ fontSize: '9.5px' }}>
                                                    {labels.analysis_registered[labelIndex]}
                                                </span>
                                            )}
                                        </div>

                                        {event.process_id ? (
                                            <Link
                                                className="header-alerts__link"
                                                to={`/studio?process=${event.process_id}`}
                                                onClick={() => onOpenChange(false)}
                                            >
                                                {event.label || (es ? 'Abrir proceso' : 'Open process')}
                                            </Link>
                                        ) : event.area === 'reports' ? (
                                            <Link
                                                className="header-alerts__link"
                                                to="/reports"
                                                onClick={() => onOpenChange(false)}
                                            >
                                                {event.label || (es ? 'Abrir informes' : 'Open reports')}
                                            </Link>
                                        ) : event.label ? (
                                            <span className="header-alerts__label">{event.label}</span>
                                        ) : null}

                                        <time className="header-alerts__meta" dateTime={event.happened_at}>
                                            {dateFormatter.format(new Date(event.happened_at))} · {event.actor}
                                        </time>

                                        {!event.read && (
                                            <button
                                                type="button"
                                                className="header-alerts__read-btn"
                                                aria-label={es ? 'Marcar como leído' : 'Mark as read'}
                                                title={es ? 'Marcar como leído' : 'Mark as read'}
                                                onClick={() => change.mutate({ type: 'read', area: event.area, id: event.id })}
                                                disabled={change.isPending}
                                            >
                                                <Check size={14} aria-hidden="true" />
                                            </button>
                                        )}

                                        {event.can_request_analysis && event.process_id &&
                                            ['analyzed_networkx', 'evaluated_17_methodologies', 'execute_evaluate_process'].includes(event.action) && (
                                                <button
                                                    type="button"
                                                    className="header-alerts__inline-action"
                                                    disabled={change.isPending}
                                                    onClick={() => event.process_id && change.mutate({
                                                        type: 'analysis',
                                                        area: event.area,
                                                        id: event.process_id,
                                                    })}
                                                >
                                                    {es ? 'Registrar para análisis' : 'Register for analysis'}
                                                </button>
                                            )}
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    {tab === 'history' && (offset > 0 || hasMore) && (
                        <footer className="header-alerts__footer">
                            <span className="header-alerts__meta">
                                {es ? 'Navegación de historial' : 'History pagination'}
                            </span>
                            <div className="header-alerts__pager">
                                {offset > 0 && (
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        onClick={() => setOffset(Math.max(0, offset - 25))}
                                    >
                                        {es ? 'Anterior' : 'Previous'}
                                    </button>
                                )}
                                {hasMore && (
                                    <button
                                        type="button"
                                        className="btn btn--secondary btn--sm"
                                        onClick={() => setOffset(offset + 25)}
                                    >
                                        {es ? 'Más' : 'More'}
                                    </button>
                                )}
                            </div>
                        </footer>
                    )}
                </section>
            )}
        </div>
    );
}
