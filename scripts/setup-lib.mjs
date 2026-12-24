// Pure helpers for the setup wizard (no I/O), covered by src/__tests__/setup-wizard.test.ts.
import { randomBytes } from 'node:crypto';

const PLACEHOLDER = /^CHANGE_ME/;
const ENV_LINE = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export function parseEnv(text) {
    const values = {};
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(ENV_LINE);
        if (!match) continue;
        let value = match[2].trim();
        const quote = value[0];
        if ((quote === "'" || quote === '"') && value.length > 1 && value.endsWith(quote)) {
            value = value.slice(1, -1);
        } else {
            value = value.replace(/\s+#.*$/, '');
        }
        values[match[1]] = value;
    }
    return values;
}

/** Single quotes stop Docker Compose from expanding `$` and from cutting values at `#`. */
export function quoteEnv(value) {
    const text = String(value);
    if (/['\r\n]/.test(text)) throw new Error('Values cannot contain single quotes or line breaks.');
    return /^[A-Za-z0-9_@%+=:,./-]*$/.test(text) ? text : `'${text}'`;
}

/** Update only the given keys; every other line, comment and custom variable is kept. */
export function mergeEnv(text, updates) {
    const pending = new Map(Object.entries(updates));
    const lines = text.replace(/\s+$/, '').split(/\r?\n/).map(line => {
        const key = line.match(ENV_LINE)?.[1];
        if (!key || !(key in updates)) return line;
        pending.delete(key);
        return `${key}=${quoteEnv(updates[key])}`;
    });
    if (pending.size) {
        lines.push('', '# --- Added by the setup wizard ---');
        for (const [key, value] of pending) lines.push(`${key}=${quoteEnv(value)}`);
    }
    return `${lines.join('\n')}\n`;
}

export function isUnset(value) {
    return !value || PLACEHOLDER.test(value);
}

const SECRET_FACTORIES = {
    POSTGRES_PASSWORD: () => randomBytes(24).toString('hex'),
    JWT_SECRET_KEY: () => randomBytes(32).toString('hex'),
    PII_VAULT_ENCRYPTION_KEY: () => `${randomBytes(32).toString('base64url')}=`,
    N8N_ENCRYPTION_KEY: () => randomBytes(32).toString('hex'),
    NEXUS_WEBHOOK_SECRET: () => randomBytes(32).toString('hex'),
};

/** New values for missing secrets only. Existing ones encrypt stored data and are never rotated. */
export function missingSecrets(env) {
    const created = {};
    for (const [key, make] of Object.entries(SECRET_FACTORIES)) {
        if (isUnset(env[key])) created[key] = make();
    }
    return created;
}

/** A model server on this computer is `localhost` here but `host.docker.internal` for Docker. */
export function toContainerUrl(url) {
    return url.trim().replace(/\/+$/, '')
        .replace(/^(https?:\/\/)(localhost|127\.0\.0\.1|\[::1\])(?=[:/]|$)/i, '$1host.docker.internal');
}

export function toHostUrl(url) {
    return url.replace('//host.docker.internal', '//127.0.0.1');
}

export function workflowId(key) {
    return `nexus${key.replace(/[^A-Za-z0-9]/g, '')}`;
}

/** True when n8n already has this repository workflow, even if its name carries a version note such as "[repo 2026-12-08]". */
export function isInstalled(key, workflow, installed) {
    const baseName = name => name.trim().replace(/\s*\[[^\]]*\]$/, '');
    return installed.some(w => w.id === workflowId(key) || baseName(w.name) === baseName(workflow.name));
}

/** Give a repository workflow a stable id and route its failures to the WF-G1 watchdog. */
export function prepareWorkflow(key, workflow) {
    const settings = { ...workflow.settings };
    if (key !== 'WF-G1') settings.errorWorkflow = workflowId('WF-G1');
    // Tags reference rows by id in the n8n database, so repository tags are dropped on import.
    const { tags: _tags, ...rest } = workflow;
    return { ...rest, id: workflowId(key), active: false, settings };
}
