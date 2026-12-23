import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from '../../../i18n/I18nContext';

export function ModuleViews({ children }: { children: ReactNode }) {
    const { pathname, search } = useLocation();
    const { language } = useTranslation();
    const es = language === 'es';
    const query = new URLSearchParams(search);
    for (const key of ['record', 'view', 'new', 'status']) query.delete(key);
    const tail = query.size ? '?' + query.toString() : '';
    const views = [
        { to: '/roadmap', label: es ? 'Cronograma' : 'Timeline' },
        { to: '/initiatives', label: es ? 'Trabajo' : 'Work' },
        { to: '/adr', label: es ? 'Decisiones' : 'Decisions' },
    ];
    return (
        <>
            <nav className="segmented-control" aria-label={es ? 'Plan de mejora' : 'Improvement plan'}>
                {views.map(view => (
                    <Link key={view.to} to={view.to + tail}
                        aria-current={pathname === view.to ? 'page' : undefined}
                        className={'segmented-control__btn' + (pathname === view.to ? ' segmented-control__btn--active' : '')}>
                        {view.label}
                    </Link>
                ))}
            </nav>
            {children}
        </>
    );
}
