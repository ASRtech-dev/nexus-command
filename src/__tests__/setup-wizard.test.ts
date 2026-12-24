import { describe, expect, it } from 'vitest';
import {
    isInstalled, mergeEnv, missingSecrets, parseEnv, prepareWorkflow, quoteEnv, toContainerUrl, toHostUrl,
    // @ts-expect-error plain JavaScript module shared with the Node wizard
} from '../../scripts/setup-lib.mjs';

describe('setup wizard helpers', () => {
    it('updates only the requested keys and round-trips special characters', () => {
        const source = '# comment\nCUSTOM=keep # note\nNAME=old\n';
        const merged = mergeEnv(source, { NAME: 'a $b #c "d"', NEW: 'x y' });
        expect(merged).toContain('# comment\nCUSTOM=keep # note\n');
        expect(parseEnv(merged)).toEqual({ CUSTOM: 'keep', NAME: 'a $b #c "d"', NEW: 'x y' });
        expect(() => quoteEnv("it's")).toThrow();
    });

    it('creates missing secrets and never rotates existing ones', () => {
        const first = missingSecrets({ POSTGRES_PASSWORD: 'CHANGE_ME_RANDOM_PASSWORD', JWT_SECRET_KEY: 'mine' });
        expect(Object.keys(first).sort()).toEqual(
            ['N8N_ENCRYPTION_KEY', 'NEXUS_WEBHOOK_SECRET', 'PII_VAULT_ENCRYPTION_KEY', 'POSTGRES_PASSWORD'],
        );
        expect(first.PII_VAULT_ENCRYPTION_KEY).toMatch(/^[A-Za-z0-9_-]{43}=$/);
        expect(missingSecrets({ ...first, JWT_SECRET_KEY: 'mine' })).toEqual({});
    });

    it('translates local model servers for Docker and leaves remote ones alone', () => {
        expect(toContainerUrl('http://localhost:11434/v1/')).toBe('http://host.docker.internal:11434/v1');
        expect(toHostUrl('http://host.docker.internal:11434/v1')).toBe('http://127.0.0.1:11434/v1');
        expect(toContainerUrl('https://localhost.example.com/v1')).toBe('https://localhost.example.com/v1');
    });

    it('imports workflows inactive with stable ids and the error watchdog', () => {
        const flow = { name: 'n', active: true, tags: [{ name: 'x' }], settings: { a: 1 }, nodes: [] };
        expect(prepareWorkflow('WF-B1', flow)).toEqual({
            name: 'n', id: 'nexusWFB1', active: false, nodes: [], settings: { a: 1, errorWorkflow: 'nexusWFG1' },
        });
        expect(prepareWorkflow('WF-G1', flow).settings).toEqual({ a: 1 });
    });

    it('recognizes installed workflows by id or by name with a version note', () => {
        const flow = { name: 'WF-B1 — Feeder (Nexus Command)' };
        const has = (id: string, name: string) => isInstalled('WF-B1', flow, [{ id, name }]);
        expect(has('nexusWFB1', 'Renamed')).toBe(true);
        expect(has('x', 'WF-B1 — Feeder (Nexus Command)')).toBe(true);
        expect(has('x', 'WF-B1 — Feeder (Nexus Command) [repo 2026-12-08]')).toBe(true);
        expect(has('x', 'WF-B1 — Another feeder [repo 2026-12-08]')).toBe(false);
    });
});
