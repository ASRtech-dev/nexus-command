#!/usr/bin/env node
// Backs up both databases (Nexus Command and n8n) into backups/. Usage: npm run backup
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from './setup-lib.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const envFile = join(ROOT, '.env');
if (!existsSync(envFile)) {
    console.error('No .env found. Run "npm run setup" first.');
    process.exit(1);
}
const env = parseEnv(readFileSync(envFile, 'utf8'));
const user = env.POSTGRES_USER || 'nexus';
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '_').slice(0, 15);
mkdirSync(join(ROOT, 'backups'), { recursive: true });

for (const database of [env.POSTGRES_DB || 'nexus_crm', env.N8N_DB_NAME || 'n8n']) {
    const file = join(ROOT, 'backups', `${database}_${stamp}.dump`);
    // The dump is binary, so it goes straight to the file instead of through a shell pipe.
    const output = openSync(file, 'w');
    const result = spawnSync('docker', ['compose', 'exec', '-T', 'postgres', 'pg_dump', '-U', user, '-Fc', database], {
        cwd: ROOT, stdio: ['ignore', output, 'inherit'],
    });
    closeSync(output);
    const header = readFileSync(file).subarray(0, 5).toString('latin1');
    if (result.status !== 0 || header !== 'PGDMP') {
        unlinkSync(file);
        console.error(`Backup of "${database}" failed. Check that Docker is running and Nexus Command is started.`);
        process.exit(1);
    }
    console.log(`✓ ${file} (${Math.ceil(statSync(file).size / 1024)} KB)`);
}
console.log('\nKeep a copy of .env in a safe place too: without its keys, the encrypted data in a backup cannot be read.');
