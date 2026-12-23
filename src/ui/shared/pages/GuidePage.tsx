// ============================================================
// Nexus Command — Setup & Guide
// Live installation checklist plus the short in-app manual (EN/ES)
// ============================================================

import type { ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleAlert, CircleDashed } from 'lucide-react';
import { Link } from 'react-router-dom';
import { automationApi, healthApi, ingestionApi } from '../../../api/http-client';
import { useAuth } from '../../../domain/auth/auth-context';
import { useTranslation } from '../../../i18n/I18nContext';
import './guide.css';

type CheckState = 'ok' | 'attention' | 'optional';
interface Check { label: string; state: CheckState; detail: string }

const ICONS = { ok: CheckCircle2, attention: CircleAlert, optional: CircleDashed };

const WORKFLOWS: Array<[key: string, en: string, es: string]> = [
    ['WF-A1', 'Indexes files dropped in the company inbox folder', 'Indexa los archivos que dejas en la carpeta de la empresa'],
    ['WF-B1', 'Checks system health every 15 minutes', 'Revisa la salud del sistema cada 15 minutos'],
    ['WF-C1', 'Sends alerts to Slack, Discord or Telegram (optional URL)', 'Envía alertas a Slack, Discord o Telegram (URL opcional)'],
    ['WF-D1', 'Carries Copilot questions, signed, to the backend', 'Lleva las preguntas del Copilot, firmadas, al backend'],
    ['WF-E1', 'Turns an approved To-Be into an inactive n8n draft', 'Convierte un To-Be aprobado en un borrador inactivo de n8n'],
    ['WF-F1', 'Drafts proposal text around calculated figures', 'Redacta propuestas alrededor de cifras calculadas'],
    ['WF-G1', 'Records failures of the other workflows', 'Registra los fallos de los demás workflows'],
    ['WF-H1', 'Sends reports for review and sign-off', 'Envía informes para revisión y firma'],
    ['WF-J1', 'Sends the executive briefing (Mondays or on demand)', 'Envía el resumen ejecutivo (lunes o a demanda)'],
    ['WF-K1', 'Distributes approved SOPs and collects read receipts', 'Distribuye SOP aprobados y recoge acuses de lectura'],
];

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
    return (
        <section id={id} className="card glass-panel guide-section" aria-labelledby={`${id}-title`}>
            <h3 id={`${id}-title`} className="card__title">{title}</h3>
            {children}
        </section>
    );
}

export function GuidePage() {
    const { language } = useTranslation();
    const { company, currentUser } = useAuth();
    const es = language === 'es';
    const text = (en: string, spanish: string) => (es ? spanish : en);

    const health = useQuery({
        queryKey: ['system', 'health'], queryFn: () => healthApi.getHealth(), refetchInterval: 30_000, retry: 0,
    });
    const workflows = useQuery({
        queryKey: ['automation', 'workflows'], queryFn: automationApi.listWorkflows, retry: false,
    });

    const reindex = useMutation({ mutationFn: (companyId: string) => ingestionApi.reindex(companyId) });

    const data = health.data?.checks;
    const ai = data?.gemini;
    const checks: Check[] = data && ai ? [
        {
            label: text('Database', 'Base de datos'),
            state: data.database.status === 'ok' && data.pgvector.status === 'ok' ? 'ok' : 'attention',
            detail: `PostgreSQL ${data.database.status} · pgvector ${data.pgvector.version ?? data.pgvector.status}`,
        },
        {
            label: text('Privacy filter', 'Filtro de privacidad'),
            state: data.pii_engine.status === 'ok' ? 'ok' : 'attention',
            detail: data.pii_engine.loaded_models.join(', ') || text('No language model loaded', 'Sin modelos de idioma cargados'),
        },
        {
            label: 'n8n',
            state: data.n8n.status === 'ok' ? 'ok' : 'attention',
            detail: data.n8n.status === 'ok'
                ? text(`Running · ${workflows.data?.length ?? '…'} workflows in the package`, `En marcha · ${workflows.data?.length ?? '…'} workflows en el paquete`)
                : text('Not reachable. Run: docker compose up -d n8n', 'No responde. Ejecuta: docker compose up -d n8n'),
        },
        {
            label: text('AI model', 'Modelo de IA'),
            state: health.data?.privacy_mode === 'local_only' ? 'optional' : ai.api_key_configured ? 'ok' : 'optional',
            detail: health.data?.privacy_mode === 'local_only'
                ? text('Blocked by Air-Gap mode', 'Bloqueado por el modo Air-Gap')
                : ai.api_key_configured
                    ? `${ai.provider === 'gemini' ? 'Google Gemini' : text('Your own server', 'Tu propio servidor')} · ${ai.default_model}`
                    : text('Not configured (optional). Run: npm run setup', 'Sin configurar (opcional). Ejecuta: npm run setup'),
        },
        {
            label: text('Document search (RAG)', 'Búsqueda en documentos (RAG)'),
            state: 'ok',
            detail: ai.rag_embeddings === 'local' ? text('Offline index', 'Índice sin conexión') : ai.rag_embeddings ?? '',
        },
    ] : [];

    return (
        <div className="guide">
            <header className="page__header">
                <h2 className="page__title">{text('Setup & guide', 'Instalación y guía')}</h2>
                <p className="page__subtitle">
                    {text('Check your installation and learn the main workflow.', 'Comprueba tu instalación y aprende el flujo principal.')}
                </p>
            </header>

            <nav className="guide__toc" aria-label={text('Guide sections', 'Secciones de la guía')}>
                <a href="#guide-status">{text('Status', 'Estado')}</a>
                <a href="#guide-start">{text('First process', 'Primer proceso')}</a>
                <a href="#guide-files">{text('Documents', 'Documentos')}</a>
                <a href="#guide-ai">{text('Your AI model', 'Tu modelo de IA')}</a>
                <a href="#guide-n8n">n8n</a>
                <a href="#guide-privacy">{text('Privacy', 'Privacidad')}</a>
                <a href="#guide-help">{text('Problems', 'Problemas')}</a>
            </nav>

            <Section id="guide-status" title={text('Installation status', 'Estado de la instalación')}>
                {health.isPending && <p role="status">{text('Checking…', 'Comprobando…')}</p>}
                {health.isError && (
                    <p role="alert">{text('The backend does not answer. Run: docker compose up -d', 'El backend no responde. Ejecuta: docker compose up -d')}</p>
                )}
                <ul className="guide__checks">
                    {checks.map(check => {
                        const Icon = ICONS[check.state];
                        return (
                            <li key={check.label} className={`guide__check guide__check--${check.state}`}>
                                <Icon size={18} aria-hidden="true" />
                                <strong>{check.label}</strong>
                                <span className="sr-only">
                                    {check.state === 'ok' ? 'OK' : check.state === 'attention' ? text('Needs attention', 'Requiere atención') : text('Optional', 'Opcional')}
                                </span>
                                <span>{check.detail}</span>
                            </li>
                        );
                    })}
                </ul>
                <p>
                    {text('Run', 'Ejecuta')} <code>npm run setup:check</code> {text('in the project folder for a full check, or', 'en la carpeta del proyecto para una revisión completa, o')}{' '}
                    <code>npm run setup</code> {text('to change the configuration. It keeps your data and keys.', 'para cambiar la configuración. Conserva tus datos y claves.')}
                </p>
            </Section>

            <Section id="guide-start" title={text('Improve your first process', 'Mejora tu primer proceso')}>
                <ol>
                    <li>
                        <Link to="/clients">{text('Company profile', 'Perfil de la empresa')}</Link>:{' '}
                        {text('add the hourly rate, contacts and the terms that must be hidden from AI.', 'añade el coste por hora, los contactos y los términos que hay que ocultar a la IA.')}
                    </li>
                    <li>
                        <Link to="/studio">AI Process Studio</Link>:{' '}
                        {text('create a process and add evidence such as interviews, manuals, emails or audio.', 'crea un proceso y añade evidencias como entrevistas, manuales, correos o audio.')}
                    </li>
                    <li>{text('Review and validate the current map (As-Is), then run the diagnosis.', 'Revisa y valida el mapa actual (As-Is) y ejecuta el diagnóstico.')}</li>
                    <li>{text('Design the target process (To-Be) and approve it. Nothing is approved automatically.', 'Diseña el proceso objetivo (To-Be) y apruébalo. Nada se aprueba de forma automática.')}</li>
                    <li>
                        {text('Prepare the SOP and the rollout, then follow the work in', 'Prepara el SOP y la implantación, y sigue el trabajo en')}{' '}
                        <Link to="/roadmap">{text('Improvement Plan', 'Plan de mejora')}</Link>.
                    </li>
                    <li>
                        {text('Record results in', 'Registra los resultados en')} <Link to="/metrics">{text('Improvement Metrics', 'Métricas de mejora')}</Link>{' '}
                        {text('and seal the report in', 'y sella el informe en')} <Link to="/reports">{text('Executive Reports', 'Informes ejecutivos')}</Link>.
                    </li>
                </ol>
                <p>{text('Practice with the fictional case in', 'Practica con el caso ficticio de')} <code>caso_simulado_pyme/</code> {text('or the sample files in', 'o con los archivos de ejemplo de')} <code>test_ingestion_docs/</code>.</p>
            </Section>

            <Section id="guide-files" title={text('Folders and documents', 'Carpetas y documentos')}>
                <p>{text('Upload files in Studio, or drop them into this company’s inbox while WF-A1 is active:', 'Sube archivos en Studio o déjalos en la bandeja de esta empresa con WF-A1 activo:')}</p>
                <pre><code>shared_intake/{company?.id ?? '<company-id>'}/</code></pre>
                <p>{text('Files are split, pseudonymized and indexed for search within this company only. Accepted: TXT, MD, CSV, EML, PDF, DOCX and audio.', 'Los archivos se dividen, se seudonimizan y se indexan solo para esta empresa. Se aceptan TXT, MD, CSV, EML, PDF, DOCX y audio.')}</p>
                <p>{text('After changing the embedding model, rebuild the search index of this company:', 'Después de cambiar el modelo de embeddings, reconstruye el índice de búsqueda de esta empresa:')}</p>
                <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={!company || currentUser.role === 'viewer' || reindex.isPending}
                    onClick={() => company && reindex.mutate(company.id)}
                >
                    {reindex.isPending ? text('Rebuilding…', 'Reconstruyendo…') : text('Rebuild search index', 'Reconstruir índice')}
                </button>
                {reindex.data && (
                    <p role="status">
                        {text(`${reindex.data.chunks_reindexed} fragments indexed`, `${reindex.data.chunks_reindexed} fragmentos indexados`)}
                        {reindex.data.embedding_space ? ` · ${reindex.data.embedding_space}` : ''}
                    </p>
                )}
                {reindex.isError && <p role="alert">{text('The index could not be rebuilt.', 'No se pudo reconstruir el índice.')}</p>}
            </Section>

            <Section id="guide-ai" title={text('Use your own AI model', 'Usa tu propio modelo de IA')}>
                <p>
                    {text('Run', 'Ejecuta')} <code>npm run setup</code> {text('and choose Ollama, LM Studio, Google Gemini, OpenAI, Mistral, OpenRouter or any OpenAI-compatible server. Studio, the Copilot and all included n8n workflows use that model.', 'y elige Ollama, LM Studio, Google Gemini, OpenAI, Mistral, OpenRouter o cualquier servidor compatible con la API de OpenAI. Studio, el Copilot y todos los workflows de n8n incluidos usan ese modelo.')}
                </p>
                <p>
                    {text('In your own n8n workflows you can add any AI node with your own credentials. Those nodes connect directly to the provider and do not pass through the Nexus privacy filter, so only send data you are allowed to share.', 'En tus propios workflows de n8n puedes añadir cualquier nodo de IA con tus credenciales. Esos nodos conectan directamente con el proveedor y no pasan por el filtro de privacidad de Nexus: envía solo datos que puedas compartir.')}
                </p>
                <p>{text('Small local models can fail on structured tasks. Nexus then uses its rule-based result.', 'Los modelos locales pequeños pueden fallar en tareas estructuradas. En ese caso Nexus usa su resultado basado en reglas.')}</p>
            </Section>

            <Section id="guide-n8n" title={text('n8n workflows', 'Workflows de n8n')}>
                <p>
                    {text('Open n8n (http://localhost:5679 unless you changed the port) and create its owner account. The wizard imports these workflows and asks before activating them:', 'Abre n8n (http://localhost:5679 salvo que cambiaras el puerto) y crea su cuenta de propietario. El wizard importa estos workflows y pregunta antes de activarlos:')}
                </p>
                <dl className="guide__workflows">
                    {WORKFLOWS.map(([key, en, spanish]) => <div key={key}><dt>{key}</dt><dd>{es ? spanish : en}</dd></div>)}
                </dl>
                <p>
                    {text('To create drafts from the app, make a key in n8n → Settings → n8n API, save it in .env as N8N_API_KEY and run', 'Para crear borradores desde la app, genera una clave en n8n → Settings → n8n API, guárdala en .env como N8N_API_KEY y ejecuta')}{' '}
                    <code>docker compose up -d</code>.
                </p>
                <p>{text('Emails stay in the local Mailpit mailbox (http://localhost:8025) until you connect a real mail server in n8n.', 'Los correos se quedan en el buzón local Mailpit (http://localhost:8025) hasta que conectes un servidor de correo real en n8n.')}</p>
            </Section>

            <Section id="guide-privacy" title={text('Privacy: what it does and does not do', 'Privacidad: qué hace y qué no')}>
                <ul>
                    <li>{text('Before an AI call, Nexus replaces detected personal data with placeholders and restores it on this computer.', 'Antes de llamar a la IA, Nexus sustituye los datos personales detectados por etiquetas y los restaura en este equipo.')}</li>
                    <li>{text('This is pseudonymization, not anonymization. Names in free text can be missed: add important terms to the company blocklist.', 'Es seudonimización, no anonimización. Puede no detectar nombres en texto libre: añade los términos importantes a la lista de bloqueo de la empresa.')}</li>
                    <li>
                        {text('Air-Gap mode in', 'El modo Air-Gap de')} <Link to="/settings">{text('Settings', 'Ajustes')}</Link>{' '}
                        {text('blocks every AI call, including local models, until the backend restarts. To make it permanent, set PRIVACY_MODE=local_only in .env.', 'bloquea todas las llamadas a la IA, también a modelos locales, hasta que se reinicie el backend. Para hacerlo permanente, pon PRIVACY_MODE=local_only en .env.')}
                    </li>
                    <li>{text('Keep a private copy of .env. Its keys decrypt your stored data.', 'Guarda una copia privada de .env. Sus claves descifran tus datos guardados.')}</li>
                </ul>
            </Section>

            <Section id="guide-help" title={text('If something does not work', 'Si algo no funciona')}>
                <dl className="guide__help">
                    <dt>{text('A service is down', 'Un servicio está caído')}</dt>
                    <dd><code>docker compose up -d</code> · <code>docker compose logs backend n8n</code></dd>
                    <dt>{text('The AI model does not answer', 'El modelo de IA no responde')}</dt>
                    <dd><code>npm run setup:check</code> {text('tests the connection from the backend.', 'prueba la conexión desde el backend.')}</dd>
                    <dt>{text('Files in the inbox are not indexed', 'Los archivos de la bandeja no se indexan')}</dt>
                    <dd>{text('Check that WF-A1 is active in n8n and the file is inside the company folder.', 'Comprueba que WF-A1 está activo en n8n y que el archivo está en la carpeta de la empresa.')}</dd>
                    <dt>{text('Back up your data', 'Copia de seguridad')}</dt>
                    <dd><code>npm run backup</code> {text('saves both databases in backups/.', 'guarda ambas bases de datos en backups/.')}</dd>
                </dl>
            </Section>
        </div>
    );
}
