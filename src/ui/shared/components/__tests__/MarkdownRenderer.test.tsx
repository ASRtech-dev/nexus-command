import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { MarkdownRenderer } from '../MarkdownRenderer';

describe('MarkdownRenderer XSS Protection & Theme Contrast', () => {
    it('strips script tags, event handlers, and javascript: links in both markdown and allowHtml modes', () => {
        const malicious = [
            '# Safe Heading',
            '<script>window.__xss = 1</script>',
            '<img src="x" onerror="window.__xss = 2" />',
            '[Click Me](javascript:alert(1))',
            '| Col A | Col B |\n| --- | --- |\n| 1 | 2 |',
        ].join('\n\n');

        for (const allowHtml of [false, true]) {
            const { container } = render(
                <MarkdownRenderer content={malicious} theme="light" allowHtml={allowHtml} />
            );
            expect(container.querySelector('script')).toBeNull();
            const imgs = container.querySelectorAll('img');
            imgs.forEach(img => expect(img.getAttribute('onerror')).toBeNull());
            const links = container.querySelectorAll('a');
            links.forEach(a => {
                const href = a.getAttribute('href') || '';
                expect(href.toLowerCase().startsWith('javascript:')).toBe(false);
            });
            expect(container.querySelector('table')).not.toBeNull();
            expect(container.querySelector('.markdown-renderer--light')).not.toBeNull();
            expect(container.querySelector('h1')?.textContent).toBe('Safe Heading');
        }
    });
});
