import { useEffect, useId, useRef, useState } from 'react';
import { Info, X } from 'lucide-react';
import { PROCESS_STAGES } from '../../../domain/process/process-stage';
import { useTranslation } from '../../../i18n/I18nContext';
import './process-stage-badge.css';

export interface InfoLegendItem {
    label: string;
    description: string;
    color?: string;
    tag?: string;
}

interface InfoPopoverProps {
    label: string;
    title: string;
    body?: string;
    items?: InfoLegendItem[];
    align?: 'start' | 'end';
    wide?: boolean;
}

export function InfoPopover({
    label,
    title,
    body,
    items,
    align = 'start',
    wide = false,
}: InfoPopoverProps) {
    const [open, setOpen] = useState(false);
    const containerRef = useRef<HTMLSpanElement>(null);
    const popoverId = useId();
    const { language } = useTranslation();
    const es = language === 'es';

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        const onPointerDown = (event: PointerEvent) => {
            if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
                setOpen(false);
            }
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('pointerdown', onPointerDown);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('pointerdown', onPointerDown);
        };
    }, [open]);

    return (
        <span className="info-popover" ref={containerRef}>
            <button
                type="button"
                className={`info-popover__trigger ${open ? 'info-popover__trigger--open' : ''}`}
                aria-label={label}
                aria-expanded={open}
                aria-controls={popoverId}
                title={title}
                onClick={event => {
                    event.stopPropagation();
                    setOpen(prev => !prev);
                }}
            >
                <Info size={12} strokeWidth={2.2} aria-hidden="true" />
            </button>
            {open && (
                <div
                    id={popoverId}
                    role="dialog"
                    aria-label={title}
                    className={`info-popover__panel info-popover__panel--${align} ${wide ? 'info-popover__panel--wide' : ''}`}
                >
                    <div className="info-popover__header">
                        <strong className="info-popover__title">{title}</strong>
                        <button
                            type="button"
                            className="info-popover__close"
                            aria-label={es ? 'Cerrar ayuda' : 'Close help'}
                            onClick={() => setOpen(false)}
                        >
                            <X size={13} aria-hidden="true" />
                        </button>
                    </div>
                    {body && <p className="info-popover__body">{body}</p>}
                    {items && items.length > 0 && (
                        <ul className="info-popover__list">
                            {items.map(item => (
                                <li key={item.label} className="info-popover__item">
                                    <div className="info-popover__item-head">
                                        {item.color && (
                                            <span
                                                className="info-popover__dot"
                                                style={{ backgroundColor: item.color }}
                                                aria-hidden="true"
                                            />
                                        )}
                                        {item.tag && <span className="info-popover__tag">{item.tag}</span>}
                                        <span className="info-popover__item-label">{item.label}</span>
                                    </div>
                                    <p className="info-popover__item-desc">{item.description}</p>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </span>
    );
}

export function ProcessStatesHelpPopover({ align = 'end' }: { align?: 'start' | 'end' }) {
    const { language } = useTranslation();
    const es = language === 'es';

    const items: InfoLegendItem[] = [
        {
            tag: 'AS-IS',
            color: '#0ea5e9',
            label: es ? 'Proceso actual (As-Is)' : 'Current process (As-Is)',
            description: es
                ? 'Fotografía real de cómo trabaja hoy la empresa. Nunca se sobreescribe al proponer mejoras.'
                : 'Baseline snapshot of how the company works today. Preserved as reference when designing improvements.',
        },
        {
            tag: 'TO-BE',
            color: '#a78bfa',
            label: es ? 'Proceso futuro (To-Be)' : 'Future process (To-Be)',
            description: es
                ? 'Propuesta rediseñada y editable derivada de un As-Is. Pasa por revisión y aprobación formal.'
                : 'Editable future-state redesign derived from an As-Is baseline. Goes through revision and formal approval.',
        },
        ...Object.values(PROCESS_STAGES).map(stage => ({
            color: stage.swatch,
            label: es ? stage.labelEs : stage.label,
            description: es ? stage.descriptionEs : stage.description,
        })),
    ];

    return (
        <InfoPopover
            align={align}
            wide
            label={es ? 'Guía de tipos y estados de proceso' : 'Guide to process types and stages'}
            title={es ? 'Guía de procesos: As-Is, To-Be y estados' : 'Process guide: As-Is, To-Be & stages'}
            body={es
                ? 'Cada proceso indica si es el estado actual (AS-IS) o una propuesta futura (TO-BE), junto con su fase exacta de avance.'
                : 'Each process shows whether it is the current state (AS-IS) or a future proposal (TO-BE), along with its exact lifecycle stage.'}
            items={items}
        />
    );
}
