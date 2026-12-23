#!/usr/bin/env node
// Nexus Command setup wizard. Uses only Node built-ins, so it runs before `npm install`.
//   npm run setup            interactive wizard (safe to run again)
//   npm run setup -- --yes   no questions: defaults plus any setting passed as an environment variable
//   npm run setup:check      report the state of an existing installation
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, chmodSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import {
    isUnset, mergeEnv, missingSecrets, parseEnv, prepareWorkflow, quoteEnv, toContainerUrl, toHostUrl, workflowId,
} from './setup-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ENV_FILE = join(ROOT, '.env');
const WORKFLOWS_DIR = join(ROOT, 'infra', 'n8n', 'workflows');
const FOLDERS = ['shared_intake', 'backups'];
const args = new Set(process.argv.slice(2));
const YES = args.has('--yes');
let spanish = /^es/i.test(process.env.NEXUS_LANG || Intl.DateTimeFormat().resolvedOptions().locale);

const t = (en, es) => (spanish ? es : en);
const color = code => text => (process.stdout.isTTY ? `\x1b[${code}m${text}\x1b[0m` : text);
const bold = color(1), green = color(32), yellow = color(33), red = color(31), dim = color(2);
const ok = text => console.log(`  ${green('✓')} ${text}`);
const warn = text => console.log(`  ${yellow('!')} ${text}`);
const info = text => console.log(`  ${dim(text)}`);
class SetupError extends Error {}

let stepNumber = 0;
function step(en, es) {
    stepNumber += 1;
    console.log(`\n${bold(`[${stepNumber}/8] ${t(en, es)}`)}`);
}

// ---------------------------------------------------------------- questions
let rl = null;
let muted = false;
let closed = false;
const answers = [];
const waiting = [];
function openPrompt() {
    if (YES || rl) return;
    // Everything readline echoes goes through this stream, so hidden answers never reach the screen.
    const output = new Writable({ write(chunk, _encoding, done) { if (!muted) process.stdout.write(chunk); done(); } });
    rl = createInterface({ input: process.stdin, output, terminal: Boolean(process.stdin.isTTY) });
    rl.on('line', line => (waiting.length ? waiting.shift().resolve(line) : answers.push(line)));
    rl.on('close', () => {
        closed = true;
        waiting.splice(0).forEach(({ reject }) => reject(new SetupError(t('Setup cancelled.', 'Instalación cancelada.'))));
    });
}
async function question(text, hidden = false) {
    rl.setPrompt(text);
    if (!closed) rl.prompt();
    muted = hidden;
    const answer = await new Promise((resolve, reject) => {
        if (answers.length) resolve(answers.shift());
        else if (closed) reject(new SetupError(t('Setup cancelled.', 'Instalación cancelada.')));
        else waiting.push({ resolve, reject });
    });
    muted = false;
    if (hidden || !process.stdin.isTTY) console.log();
    return answer.trim();
}
async function ask(label, fallback = '', { hidden = false, validate } = {}) {
    if (YES) {
        const problem = validate?.(fallback);
        if (problem) throw new SetupError(`${label}: ${problem}`);
        return fallback;
    }
    for (;;) {
        const hint = fallback ? dim(hidden ? ` [${t('keep current', 'mantener actual')}]` : ` [${fallback}]`) : '';
        const value = (await question(`  ${label}${hint}: `, hidden)) || fallback;
        let problem = validate?.(value);
        if (!problem) try { quoteEnv(value); } catch { problem = t("Single quotes (') are not allowed.", "No se admiten comillas simples (')."); }
        if (!problem) return value;
        warn(problem);
    }
}
async function confirm(label, fallback = true) {
    if (YES) return fallback;
    const answer = await question(`  ${label} ${dim(fallback ? t('[Y/n]', '[S/n]') : t('[y/N]', '[s/N]'))} `);
    return answer ? /^[sy]/i.test(answer) : fallback;
}
async function choose(label, options, fallbackKey) {
    const fallback = Math.max(0, options.findIndex(option => option.key === fallbackKey));
    if (YES) return options[fallback].key;
    console.log(`  ${label}`);
    options.forEach((option, index) => console.log(`    ${bold(index + 1)}) ${option.label}`));
    const value = await ask(t('Number', 'Número'), String(fallback + 1), {
        validate: v => (options[Number(v) - 1] ? '' : t('Choose a number from the list.', 'Elige un número de la lista.')),
    });
    return options[Number(value) - 1].key;
}

// ---------------------------------------------------------------- system helpers
function run(command, params, { input, inherit = false, timeout } = {}) {
    const result = spawnSync(command, params, {
        cwd: ROOT, input, timeout, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
        stdio: inherit ? 'inherit' : 'pipe', windowsHide: true,
    });
    return { ok: result.status === 0, out: result.stdout || '', err: result.stderr || String(result.error || '') };
}
const npm = params => (process.platform === 'win32'
    ? run('cmd.exe', ['/d', '/s', '/c', 'npm', ...params], { inherit: true })
    : run('npm', params, { inherit: true }));
const readEnv = () => (existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')) : {});
const container = (env, service) => `${env.NEXUS_STACK || 'nexus'}-${service}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function fetchJson(url, options = {}, timeout = 8000) {
    try {
        const response = await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) });
        return { ok: response.ok, status: response.status, data: await response.json().catch(() => null) };
    } catch (error) {
        return { ok: false, status: 0, data: null, error: error.cause?.code || error.name };
    }
}
async function waitFor(check, seconds, label) {
    const end = Date.now() + seconds * 1000;
    while (Date.now() < end) {
        if (await check()) return true;
        if (process.stdout.isTTY) process.stdout.write(`\r  ${dim(`${label}… ${Math.ceil((end - Date.now()) / 1000)}s `)}`);
        await sleep(2000);
    }
    return false;
}
function portFree(port) {
    return new Promise(resolve => {
        const server = createServer();
        server.once('error', () => resolve(false));
        server.listen({ port, host: '127.0.0.1', exclusive: true }, () => server.close(() => resolve(true)));
    });
}
async function nextFreePort(port, taken) {
    let candidate = port;
    while (taken.has(candidate) || !(await portFree(candidate))) candidate += 1;
    return candidate;
}
const healthUrl = env => `http://127.0.0.1:${env.BACKEND_PORT || 8000}/api/v1/health`;

// ---------------------------------------------------------------- steps
function checkPrerequisites() {
    step('Checking this computer', 'Comprobando este equipo');
    const major = Number(process.versions.node.split('.')[0]);
    if (major < 20) throw new SetupError(t('Node.js 20 or newer is required: https://nodejs.org', 'Se necesita Node.js 20 o superior: https://nodejs.org'));
    ok(`Node.js ${process.versions.node}`);
    if (!run('docker', ['--version']).ok) {
        throw new SetupError(t('Docker is not installed. Get Docker Desktop: https://docs.docker.com/get-docker/', 'Docker no está instalado. Descarga Docker Desktop: https://docs.docker.com/get-docker/'));
    }
    if (!run('docker', ['compose', 'version']).ok) throw new SetupError(t('Docker Compose v2 is required.', 'Se necesita Docker Compose v2.'));
    if (!run('docker', ['info'], { timeout: 30000 }).ok) {
        throw new SetupError(t('Docker is installed but not running. Open Docker Desktop, wait until it is ready and run the wizard again.', 'Docker está instalado pero apagado. Abre Docker Desktop, espera a que esté listo y vuelve a ejecutar el wizard.'));
    }
    ok(t('Docker is running', 'Docker está en marcha'));
}

function createFolders() {
    step('Creating the folder structure', 'Creando la estructura de carpetas');
    for (const folder of FOLDERS) {
        mkdirSync(join(ROOT, folder), { recursive: true });
        ok(`${folder}/`);
    }
    // The containers run as other users; on Linux they need write access to the shared inbox.
    if (process.platform === 'linux') {
        try { chmodSync(join(ROOT, 'shared_intake'), 0o777); } catch { warn(t('Could not open shared_intake/ to the containers.', 'No se pudo abrir shared_intake/ a los contenedores.')); }
    }
    info(t('Each company gets its own shared_intake/<company-id>/ inbox when the backend starts.', 'Cada empresa recibe su bandeja shared_intake/<id-empresa>/ al arrancar el backend.'));
}

async function configureStack(env) {
    step('Security keys and ports', 'Claves de seguridad y puertos');
    const updates = {};
    let stack = env.NEXUS_STACK || process.env.NEXUS_STACK || 'nexus';
    const volumeExists = name => run('docker', ['volume', 'inspect', `${name}_pgdata`]).ok;
    // A new password cannot open a database created with another one, so never adopt it silently.
    while (isUnset(env.POSTGRES_PASSWORD) && volumeExists(stack)) {
        warn(t(`Docker already holds a "${stack}" database from another copy, and this folder has no .env for it.`, `Docker ya tiene una base de datos "${stack}" de otra copia y esta carpeta no tiene su .env.`));
        info(t('To reuse that data, stop here and copy its original .env into this folder.', 'Para reutilizar esos datos, detente aquí y copia su .env original en esta carpeta.'));
        if (YES) throw new SetupError(t('Set NEXUS_STACK to a new name to install a separate copy.', 'Define NEXUS_STACK con otro nombre para instalar una copia separada.'));
        stack = await ask(t('Name for a separate installation', 'Nombre para una instalación separada'), `${stack}2`, {
            validate: v => (/^[a-z0-9][a-z0-9-]{1,30}$/.test(v) ? '' : t('Use lowercase letters, numbers and hyphens.', 'Usa minúsculas, números y guiones.')),
        });
    }
    updates.NEXUS_STACK = stack;

    const secrets = missingSecrets(env);
    Object.assign(updates, secrets);
    ok(Object.keys(secrets).length
        ? t(`${Object.keys(secrets).length} random keys generated in .env`, `${Object.keys(secrets).length} claves aleatorias generadas en .env`)
        : t('Existing keys kept', 'Se conservan las claves existentes'));

    const running = run('docker', ['ps', '--format', '{{.Names}}']).out.split(/\s+/);
    const taken = new Set();
    for (const [key, port, service] of [
        ['POSTGRES_PORT', 5432, 'postgres'], ['BACKEND_PORT', 8000, 'backend'],
        ['N8N_HOST_PORT', 5679, 'n8n'], ['MAILPIT_UI_PORT', 8025, 'mailpit'], ['FRONTEND_PORT', 5173, null],
    ]) {
        const wanted = Number(process.env[key] || env[key] || port);
        // Our own running containers (or an already configured frontend) legitimately hold their port.
        const ours = service ? running.includes(`${stack}-${service}`) : Boolean(env.FRONTEND_PORT);
        const chosen = ours ? wanted : await nextFreePort(wanted, taken);
        taken.add(chosen);
        updates[key] = String(chosen);
        if (chosen !== wanted) warn(t(`Port ${wanted} is busy; ${key}=${chosen}`, `El puerto ${wanted} está ocupado; ${key}=${chosen}`));
    }
    const web = updates.FRONTEND_PORT;
    updates.CORS_ORIGINS = `http://localhost:${web},http://127.0.0.1:${web}`;
    updates.PUBLIC_APP_URL = `http://localhost:${web}`;
    updates.TZ = isUnset(env.TZ) ? Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' : env.TZ;
    ok(t('Ports ready', 'Puertos listos'));
    return updates;
}

async function configureAccount(env, installed) {
    step('Your account and company', 'Tu cuenta y tu empresa');
    if (installed) {
        ok(t('Already created on first start. Manage accounts in Settings.', 'Ya se crearon en el primer arranque. Gestiona las cuentas en Ajustes.'));
        return {};
    }
    const given = key => process.env[key] || env[key] || '';
    const demo = YES ? given('SEED_DEMO_DATA') !== 'false' : await confirm(t('Load three fictional demo companies to explore the app?', '¿Cargar tres empresas ficticias de demostración para explorar la app?'));
    const own = YES ? Boolean(given('NEXUS_ADMIN_EMAIL')) : true;
    const updates = { SEED_DEMO_DATA: String(demo), VITE_HIDE_DEMO_LOGIN: String(own) };
    if (!demo) updates.NEXUS_COMPANY_NAME = await ask(t('Company name', 'Nombre de tu empresa'), given('NEXUS_COMPANY_NAME') || t('My Company', 'Mi empresa'));
    if (!own) {
        warn(t('Using the public demo login. Change it before sharing this computer.', 'Se usa el acceso demo público. Cámbialo antes de compartir este equipo.'));
        return updates;
    }
    updates.NEXUS_ADMIN_NAME = await ask(t('Your name', 'Tu nombre'), given('NEXUS_ADMIN_NAME') || 'Administrator');
    updates.NEXUS_ADMIN_EMAIL = await ask(t('Email to sign in', 'Correo para entrar'), given('NEXUS_ADMIN_EMAIL') || 'admin@nexus.local', {
        validate: v => (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? '' : t('Enter a valid email.', 'Escribe un correo válido.')),
    });
    updates.NEXUS_ADMIN_PASSWORD = await ask(t('Password (8+ characters, hidden)', 'Contraseña (mínimo 8 caracteres, oculta)'), given('NEXUS_ADMIN_PASSWORD'), {
        hidden: true,
        validate: v => (v.length >= 8 && v.length <= 128 ? '' : t('Use 8 to 128 characters.', 'Usa entre 8 y 128 caracteres.')),
    });
    return updates;
}

const PROVIDERS = {
    ollama: { url: 'http://localhost:11434/v1', local: true },
    lmstudio: { url: 'http://localhost:1234/v1', local: true },
    openai: { url: 'https://api.openai.com/v1' },
    mistral: { url: 'https://api.mistral.ai/v1' },
    openrouter: { url: 'https://openrouter.ai/api/v1' },
    custom: { url: '' },
};

async function configureAi(env) {
    step('AI model and document search (RAG)', 'Modelo de IA y búsqueda en documentos (RAG)');
    const given = key => process.env[key] || env[key] || '';
    let current = 'none';
    if (given('LLM_PROVIDER') === 'openai_compatible' && given('LLM_BASE_URL')) current = 'custom';
    else if (given('GEMINI_API_KEY')) current = 'gemini';
    const choice = await choose(t('Which AI should Nexus use? (you can change it later)', '¿Qué IA debe usar Nexus? (puedes cambiarla después)'), [
        { key: 'none', label: t('None for now: calculations, maps and search work offline', 'Ninguna por ahora: cálculos, mapas y búsqueda funcionan sin conexión') },
        { key: 'ollama', label: t('Ollama (models on this computer, free)', 'Ollama (modelos en este equipo, gratis)') },
        { key: 'lmstudio', label: t('LM Studio (models on this computer, free)', 'LM Studio (modelos en este equipo, gratis)') },
        { key: 'gemini', label: 'Google Gemini' },
        { key: 'openai', label: 'OpenAI' },
        { key: 'mistral', label: 'Mistral' },
        { key: 'openrouter', label: t('OpenRouter (many models with one key)', 'OpenRouter (muchos modelos con una clave)') },
        { key: 'custom', label: t('Any other OpenAI-compatible server', 'Otro servidor compatible con la API de OpenAI') },
    ], current);

    if (choice === 'none') {
        ok(t('No AI provider. Document search uses the offline index.', 'Sin proveedor de IA. La búsqueda usa el índice sin conexión.'));
        return { LLM_PROVIDER: 'gemini', GEMINI_API_KEY: '', LLM_BASE_URL: '', RAG_EMBEDDING_PROVIDER: 'local', WF_A1_USE_LLM: 'false' };
    }
    if (choice === 'gemini') {
        info(t('Free key: https://aistudio.google.com/apikey', 'Clave gratuita: https://aistudio.google.com/apikey'));
        const key = await ask('GEMINI_API_KEY', given('GEMINI_API_KEY'), { hidden: true, validate: v => (v ? '' : t('Paste the key.', 'Pega la clave.')) });
        const model = await ask(t('Model', 'Modelo'), given('GEMINI_DEFAULT_MODEL') || 'gemini-2.5-flash');
        const test = await fetchJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}`, { headers: { 'x-goog-api-key': key } });
        if (test.ok) ok(t('Key and model accepted', 'Clave y modelo aceptados'));
        else warn(t(`Google did not accept the key or model (HTTP ${test.status}). You can fix it later.`, `Google no aceptó la clave o el modelo (HTTP ${test.status}). Puedes corregirlo después.`));
        const rag = await confirm(t('Use Gemini embeddings for document search? (No = offline index)', '¿Usar embeddings de Gemini para buscar en documentos? (No = índice sin conexión)'), (given('RAG_EMBEDDING_PROVIDER') || 'gemini') === 'gemini');
        return { LLM_PROVIDER: 'gemini', GEMINI_API_KEY: key, GEMINI_DEFAULT_MODEL: model, RAG_EMBEDDING_PROVIDER: rag ? 'gemini' : 'local', WF_A1_USE_LLM: 'true' };
    }

    const preset = PROVIDERS[choice];
    const savedUrl = toHostUrl(given('LLM_BASE_URL'));
    const typedUrl = await ask(t('Server URL (usually ends in /v1)', 'URL del servidor (suele acabar en /v1)'), preset.url || savedUrl, {
        validate: v => (/^https?:\/\/\S+$/.test(v) ? '' : t('Enter an http(s) URL.', 'Escribe una URL http(s).')),
    });
    const url = toHostUrl(typedUrl).replace(/\/+$/, '');
    // A saved key belongs to the server it was entered for; never offer it to a different one.
    const savedKey = !savedUrl || savedUrl === url ? given('LLM_API_KEY') : '';
    const key = preset.local ? '' : await ask(t('API key (hidden, Enter if none)', 'Clave de API (oculta, Intro si no hay)'), savedKey, { hidden: true });
    const headers = { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) };
    const listed = await fetchJson(`${url}/models`, { headers });
    const models = (listed.data?.data || []).map(model => model.id).filter(Boolean);
    if (listed.ok) ok(t(`Connected: ${models.length} models available`, `Conectado: ${models.length} modelos disponibles`));
    else warn(t(`No answer from ${url} (${listed.error || `HTTP ${listed.status}`}). Is it running?`, `Sin respuesta de ${url} (${listed.error || `HTTP ${listed.status}`}). ¿Está en marcha?`));
    if (models.length && models.length <= 30) info(models.join(', '));
    const isEmbedding = name => /embed|bge|minilm|e5-/i.test(name);
    const required = v => (v ? '' : t('Enter a model name.', 'Escribe el nombre de un modelo.'));
    const model = await ask(t('Chat model', 'Modelo de chat'), given('LLM_MODEL') || (models.length <= 30 ? models.find(m => !isEmbedding(m)) || '' : ''), { validate: required });
    let embedding = await ask(t('Embedding model for document search ("local" = offline index)', 'Modelo de embeddings para buscar en documentos ("local" = índice sin conexión)'), given('LLM_EMBEDDING_MODEL') || (models.length <= 30 && models.find(isEmbedding)) || 'local');
    if (embedding !== 'local') {
        const test = await fetchJson(`${url}/embeddings`, { method: 'POST', headers, body: JSON.stringify({ model: embedding, input: ['test'] }) }, 60000);
        if (test.data?.data?.[0]?.embedding) ok(t('Embedding model works', 'El modelo de embeddings funciona'));
        else {
            warn(t('The embedding model did not answer; using the offline index.', 'El modelo de embeddings no respondió; se usa el índice sin conexión.'));
            embedding = 'local';
        }
    }
    return {
        LLM_PROVIDER: 'openai_compatible', LLM_BASE_URL: toContainerUrl(url), LLM_API_KEY: key, LLM_MODEL: model,
        LLM_EMBEDDING_MODEL: embedding === 'local' ? '' : embedding,
        RAG_EMBEDDING_PROVIDER: embedding === 'local' ? 'local' : 'openai_compatible', WF_A1_USE_LLM: 'true',
        // The default limits protect the Gemini free tier; a model on this computer has no quota.
        ...(preset.local && { GEMINI_MAX_RPM: '600', GEMINI_MAX_RPD: '100000' }),
    };
}

function saveEnv(updates) {
    const existed = existsSync(ENV_FILE);
    const base = readFileSync(existed ? ENV_FILE : join(ROOT, '.env.example'), 'utf8');
    if (existed) copyFileSync(ENV_FILE, `${ENV_FILE}.backup-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    writeFileSync(ENV_FILE, mergeEnv(base, updates), { mode: 0o600 });
    ok(existed ? t('.env updated (previous version saved as .env.backup-*)', '.env actualizado (la versión anterior queda como .env.backup-*)') : t('.env created', '.env creado'));
}

/** The password is only needed to create the first account; do not leave it readable in .env. */
function forgetAdminPassword() {
    if (readEnv().NEXUS_ADMIN_PASSWORD) {
        writeFileSync(ENV_FILE, mergeEnv(readFileSync(ENV_FILE, 'utf8'), { NEXUS_ADMIN_PASSWORD: '' }), { mode: 0o600 });
    }
}

async function startServices() {
    step('Starting Docker (the first build takes several minutes)', 'Arrancando Docker (la primera vez tarda varios minutos)');
    if (!run('docker', ['compose', 'up', '-d', '--build'], { inherit: true }).ok) {
        throw new SetupError(t('Docker Compose failed; see the message above.', 'Docker Compose falló; revisa el mensaje anterior.'));
    }
    const env = readEnv();
    let health = null;
    const ready = await waitFor(async () => {
        health = (await fetchJson(healthUrl(env))).data;
        return health?.checks?.database.status === 'ok' && health.checks.n8n.status === 'ok';
    }, 240, t('Waiting for the services', 'Esperando a los servicios'));
    if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
    if (!ready) throw new SetupError(t('The services did not become ready. Check: docker compose logs backend n8n', 'Los servicios no llegaron a estar listos. Revisa: docker compose logs backend n8n'));
    ok(t('Database, backend and n8n are ready', 'Base de datos, backend y n8n listos'));
    checkAiFromBackend(env);
}

/** The backend, not this script, is what must reach the model server. */
function checkAiFromBackend(env) {
    if (env.LLM_PROVIDER !== 'openai_compatible' || !env.LLM_BASE_URL) return;
    const code = 'import os,httpx;k=os.environ["LLM_API_KEY"];r=httpx.get(os.environ["LLM_BASE_URL"].rstrip("/")+"/models",headers={"Authorization":"Bearer "+k} if k else {},timeout=10);print(r.status_code)';
    const result = run('docker', ['exec', container(env, 'backend'), 'python', '-c', code]);
    if (result.out.trim() === '200') ok(t('The backend reaches your AI server', 'El backend llega a tu servidor de IA'));
    else warn(t('The backend cannot reach your AI server. If it runs on this computer, allow connections from Docker (Ollama on Linux: OLLAMA_HOST=0.0.0.0).', 'El backend no llega a tu servidor de IA. Si está en este equipo, permite conexiones desde Docker (Ollama en Linux: OLLAMA_HOST=0.0.0.0).'));
}

function repositoryWorkflows() {
    return readdirSync(WORKFLOWS_DIR).filter(name => name.endsWith('.json')).sort().map(name => ({
        key: name.split('_')[0], workflow: JSON.parse(readFileSync(join(WORKFLOWS_DIR, name), 'utf8')),
    }));
}
function installedWorkflows(env, active = false) {
    const result = run('docker', ['exec', container(env, 'n8n'), 'n8n', 'list:workflow', ...(active ? ['--active=true'] : [])]);
    if (!result.ok) throw new SetupError(t('Could not read the n8n workflows.', 'No se pudieron leer los workflows de n8n.'));
    return result.out.split(/\r?\n/).filter(line => line.includes('|')).map(line => {
        const at = line.indexOf('|');
        return { id: line.slice(0, at), name: line.slice(at + 1) };
    });
}
function importIntoN8n(env, kind, payload) {
    const target = `/tmp/nexus-${kind}.json`;
    const name = container(env, 'n8n');
    // Sent over stdin: no temporary files on the host and no path conversion on Windows.
    const copied = run('docker', ['exec', '-i', name, 'sh', '-c', `cat > ${target}`], { input: JSON.stringify(payload) });
    const imported = copied.ok && run('docker', ['exec', name, 'n8n', `import:${kind}`, `--input=${target}`]);
    run('docker', ['exec', name, 'rm', '-f', target]);
    if (!imported?.ok) throw new SetupError(`n8n import:${kind}: ${(imported?.err || copied.err).trim().split('\n').pop()}`);
}

async function setupN8n() {
    step('Installing the n8n workflows', 'Instalando los workflows de n8n');
    const env = readEnv();
    const existing = installedWorkflows(env);
    const all = repositoryWorkflows();
    const missing = all.filter(({ key, workflow }) => !existing.some(w => w.id === workflowId(key) || w.name === workflow.name));
    if (missing.length) {
        const mail = JSON.parse(readFileSync(join(ROOT, 'infra/n8n/credentials/mailpit-smtp.example.json'), 'utf8'));
        importIntoN8n(env, 'credentials', mail);
        importIntoN8n(env, 'workflow', missing.map(({ key, workflow }) => prepareWorkflow(key, workflow)));
        ok(t(`${missing.length} workflows imported (inactive)`, `${missing.length} workflows importados (inactivos)`));
    } else ok(t('All workflows are already in n8n; your changes were kept', 'Todos los workflows ya están en n8n; se conservan tus cambios'));

    const active = new Set(installedWorkflows(env, true).map(w => w.id));
    const pending = all.map(({ key }) => workflowId(key)).filter(id => !active.has(id) && (missing.some(m => workflowId(m.key) === id) || existing.some(w => w.id === id)));
    if (!pending.length) return;
    info(t('Active workflows watch the inbox folder and send mail only to the local Mailpit mailbox.', 'Los workflows activos vigilan la carpeta de entrada y solo envían correo al buzón local Mailpit.'));
    if (!(await confirm(t(`Activate the ${pending.length} inactive workflows now?`, `¿Activar ahora los ${pending.length} workflows inactivos?`), !YES || args.has('--activate')))) {
        info(t('Activate them later in n8n, or run the wizard again.', 'Actívalos después en n8n o vuelve a ejecutar el wizard.'));
        return;
    }
    for (const id of pending) {
        if (!run('docker', ['exec', container(env, 'n8n'), 'n8n', 'publish:workflow', `--id=${id}`]).ok) warn(t(`Could not activate ${id}`, `No se pudo activar ${id}`));
    }
    run('docker', ['compose', 'restart', 'n8n']); // n8n registers triggers on start
    const up = await waitFor(async () => (await fetchJson(healthUrl(env))).data?.checks?.n8n.status === 'ok', 90, 'n8n');
    if (process.stdout.isTTY) process.stdout.write('\r\x1b[K');
    const count = up ? installedWorkflows(env, true).length : 0;
    if (up) ok(t(`${count} workflows active`, `${count} workflows activos`));
    else warn(t('n8n is still restarting.', 'n8n sigue reiniciándose.'));
}

async function finish() {
    step('Installing the web app', 'Instalando la aplicación web');
    if (args.has('--skip-npm')) info('--skip-npm');
    else if (!npm(['ci', '--no-audit', '--no-fund']).ok) throw new SetupError(t('npm ci failed; see the message above.', 'npm ci falló; revisa el mensaje anterior.'));
    const env = readEnv();
    console.log(`\n${green(bold(t('Nexus Command is ready.', 'Nexus Command está listo.')))}`);
    console.log(`  ${t('Start the app', 'Inicia la app')}:   ${bold('npm start')}`);
    console.log(`  ${t('Open', 'Abre')}:            http://localhost:${env.FRONTEND_PORT}  ${dim(t('(guide: Setup & guide in the sidebar)', '(guía: Instalación y guía en el menú)'))}`);
    console.log(`  n8n:             http://localhost:${env.N8N_HOST_PORT}  ${dim(t('(create its owner account on first visit)', '(crea su cuenta de propietario en la primera visita)'))}`);
    console.log(`  Mailpit:         http://localhost:${env.MAILPIT_UI_PORT}`);
    console.log(`  ${t('Sign in as', 'Entra como')}:      ${env.NEXUS_ADMIN_EMAIL || 'admin@nexuscommand.local / NexusDemo2026!'}`);
    if (isUnset(env.N8N_API_KEY)) {
        info(t('Optional: to publish To-Be drafts from the app, create a key in n8n → Settings → n8n API, save it in .env as N8N_API_KEY and run: docker compose up -d', 'Opcional: para enviar borradores To-Be desde la app, crea una clave en n8n → Settings → n8n API, guárdala en .env como N8N_API_KEY y ejecuta: docker compose up -d'));
    }
    warn(t('Keep a private copy of .env: without its keys, stored personal data and n8n credentials cannot be decrypted.', 'Guarda una copia privada de .env: sin sus claves no se pueden descifrar los datos personales ni las credenciales de n8n.'));
}

async function check() {
    const env = readEnv();
    if (!Object.keys(env).length) throw new SetupError(t('Not installed yet. Run: npm run setup', 'Aún no está instalado. Ejecuta: npm run setup'));
    let failures = 0;
    const report = (good, label, hint) => { if (good) ok(label); else { failures += 1; warn(`${label}: ${hint}`); } };
    report(FOLDERS.every(folder => existsSync(join(ROOT, folder))), t('Folders', 'Carpetas'), 'npm run setup');
    report(!Object.keys(missingSecrets(env)).length, t('Security keys', 'Claves de seguridad'), 'npm run setup');
    const health = (await fetchJson(healthUrl(env))).data;
    report(health?.checks?.database.status === 'ok', t('Backend and database', 'Backend y base de datos'), 'docker compose up -d');
    report(health?.checks?.n8n.status === 'ok', 'n8n', 'docker compose up -d n8n');
    if (health?.checks?.n8n.status === 'ok') {
        const installed = installedWorkflows(env);
        const all = repositoryWorkflows();
        const found = all.filter(({ key, workflow }) => installed.some(w => w.id === workflowId(key) || w.name === workflow.name)).length;
        report(found === all.length, `Workflows ${found}/${all.length}`, 'npm run setup');
        info(t(`${installedWorkflows(env, true).length} active`, `${installedWorkflows(env, true).length} activos`));
    }
    if (health) {
        const ai = health.checks.gemini;
        if (ai.api_key_configured) { ok(`${t('AI', 'IA')}: ${ai.provider} · ${ai.default_model} · RAG: ${ai.rag_embeddings}`); checkAiFromBackend(env); }
        else info(t('No AI provider configured (optional).', 'Sin proveedor de IA configurado (opcional).'));
    }
    process.exitCode = failures ? 1 : 0;
}

async function main() {
    if (args.has('--check')) return check();
    openPrompt();
    console.log(bold('\nNexus Command · Setup / Instalación'));
    if (!YES) spanish = (await choose('Language / Idioma', [{ key: 'en', label: 'English' }, { key: 'es', label: 'Español' }], spanish ? 'es' : 'en')) === 'es';
    checkPrerequisites();
    createFolders();
    const env = readEnv();
    const stack = await configureStack(env);
    const installed = run('docker', ['volume', 'inspect', `${stack.NEXUS_STACK}_pgdata`]).ok;
    const account = await configureAccount(env, installed);
    const ai = await configureAi(env);
    saveEnv({ ...stack, ...account, ...ai });
    await startServices();
    forgetAdminPassword();
    await setupN8n();
    await finish();
}

main().catch(error => {
    console.error(`\n${red('✗')} ${error instanceof SetupError ? error.message : error.stack}`);
    process.exitCode = 1;
}).finally(() => rl?.close());
