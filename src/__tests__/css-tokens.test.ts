import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

function walk(dir: string, acc: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            walk(full, acc);
        } else if (/\.(ts|tsx|css)$/.test(entry.name) && !entry.name.includes('.test.')) {
            acc.push(full);
        }
    }
    return acc;
}

describe('CSS Design Token Integrity', () => {
    it('defines every var(--*) referenced across src/ inside :root of src/index.css', () => {
        const srcRoot = path.resolve(__dirname, '..');
        const cssContent = fs.readFileSync(path.join(srcRoot, 'index.css'), 'utf8');

        const definedTokens = new Set<string>();
        for (const match of cssContent.matchAll(/(--[a-zA-Z0-9-]+)\s*:/g)) {
            definedTokens.add(match[1]);
        }

        const undefinedUsages: string[] = [];
        for (const file of walk(srcRoot)) {
            const text = fs.readFileSync(file, 'utf8');
            for (const match of text.matchAll(/var\(\s*(--[a-zA-Z0-9-]+)\s*(?:,|\))/g)) {
                const token = match[1];
                if (!definedTokens.has(token)) {
                    undefinedUsages.push(`${path.relative(srcRoot, file)} -> ${token}`);
                }
            }
        }

        expect(undefinedUsages).toEqual([]);
    });

    it('contains zero dangerouslySetInnerHTML usages in src/', () => {
        const srcRoot = path.resolve(__dirname, '..');
        const hits: string[] = [];
        for (const file of walk(srcRoot)) {
            const text = fs.readFileSync(file, 'utf8');
            if (text.includes('dangerouslySetInnerHTML')) {
                hits.push(path.relative(srcRoot, file));
            }
        }
        expect(hits).toEqual([]);
    });
});
