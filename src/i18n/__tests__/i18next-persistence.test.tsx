import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { I18nProvider, useTranslation, LANG_STORAGE_KEY } from '../I18nContext';

function LangProbe() {
    const { language, setLanguage, t } = useTranslation();
    return (
        <div>
            <span data-testid="lang">{language}</span>
            <span data-testid="studio-label">{t('nav.studio')}</span>
            <span data-testid="audit-label">{t('audit.title')}</span>
            <button type="button" onClick={() => setLanguage('es')}>
                Switch ES
            </button>
            <button type="button" onClick={() => setLanguage('de')}>
                Switch DE
            </button>
        </div>
    );
}

describe('i18next Engine & localStorage Persistence (Phase 4)', () => {
    beforeEach(() => {
        localStorage.clear();
    });

    afterEach(() => {
        cleanup();
    });

    it('switches languages dynamically, translates Phase 3/4 keys, and persists to localStorage', () => {
        render(
            <I18nProvider>
                <LangProbe />
            </I18nProvider>
        );

        expect(screen.getByTestId('lang').textContent).toBe('en');
        expect(screen.getByTestId('studio-label').textContent).toBe('AI Process Studio');

        fireEvent.click(screen.getByText('Switch ES'));
        expect(screen.getByTestId('lang').textContent).toBe('es');
        expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe('es');
        expect(screen.getByTestId('studio-label').textContent).toBe('Estudio IA de Procesos');

        fireEvent.click(screen.getByText('Switch DE'));
        expect(localStorage.getItem(LANG_STORAGE_KEY)).toBe('de');
        expect(screen.getByTestId('studio-label').textContent).toBe('KI-Prozess-Studio');
    });
});
