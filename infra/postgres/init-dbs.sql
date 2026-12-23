-- ==============================================================================
-- Nexus Command — PostgreSQL 16 First-Boot Database & Extension Initialization
-- Mounted at: /docker-entrypoint-initdb.d/01-init-dbs.sql
-- ==============================================================================

-- 1. Ensure primary application database exists (idempotent via psql \gexec)
SELECT 'CREATE DATABASE nexus_crm'
WHERE NOT EXISTS (
    SELECT 1 FROM pg_database WHERE datname = 'nexus_crm'
)\gexec

-- 2. Ensure dedicated n8n metadata/execution database exists (strict isolation)
SELECT 'CREATE DATABASE n8n'
WHERE NOT EXISTS (
    SELECT 1 FROM pg_database WHERE datname = 'n8n'
)\gexec

-- 3. Enable pgvector + pgcrypto extensions inside nexus_crm
\connect nexus_crm

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 4. Sanity check in startup logs
SELECT current_database() AS db, extname, extversion
FROM pg_extension
WHERE extname IN ('vector', 'pgcrypto');
