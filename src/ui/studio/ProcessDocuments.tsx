import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    CheckCircle2,
    ChevronDown,
    ClipboardCheck,
    Download,
    FileDiff,
    Loader2,
    Sparkles,
} from 'lucide-react';
import { processDocumentsApi, type SopVersion } from '../../api/process-documents';
import { useTranslation } from '../../i18n/I18nContext';
import { useConfirm } from '../shared/components/ConfirmDialog';
import { ComparisonDossierSheet, SopDocumentSheet } from './SopDocumentViewer';
import { SopDistributionPanel } from './SopDistributionPanel';
import './sop-document-viewer.css';

interface Props {
    processId: string;
    companyId: string;
    revision: number;
    canWrite: boolean;
    linkedToBe: boolean;
    processName?: string;
    department?: string;
    baselineName?: string;
    /** Which documents to show: the As-Is → To-Be dossier, the SOP, or both (default). */
    part?: 'all' | 'dossier' | 'sop';
    /** Open the SOP body on first render. */
    defaultExpanded?: boolean;
}

function documentError(error: Error | null) {
    return error && <p role="alert" className="text-sm">{error.message}</p>;
}

function ProcessComparison({
    processId,
    companyId,
    revision,
    canWrite,
    processName,
    department,
    baselineName,
}: Props) {
    const { language } = useTranslation();
    const es = language === 'es';
    const client = useQueryClient();
    const bodyId = useId();
    const [expanded, setExpanded] = useState(false);
    const key = ['process-comparison', companyId, processId, revision];
    const comparison = useQuery({
        queryKey: key,
        queryFn: () => processDocumentsApi.comparison(processId),
        retry: false,
    });
    const generate = useMutation({
        mutationFn: () => processDocumentsApi.generateComparison(processId),
        onSuccess: data => {
            client.setQueryData(key, data);
            setExpanded(true);
        },
    });
    const dossier = comparison.data;

    const statusTone = dossier?.stale ? 'outdated' : dossier ? 'approved' : 'draft';
    const statusLabel = dossier?.stale
        ? es ? 'Desactualizado' : 'Outdated'
        : dossier
          ? es ? 'Actualizado' : 'Current'
          : es ? 'Sin generar' : 'Not drafted';

    return (
        <section className="card glass-panel sop-accordion" aria-label="As-Is and To-Be comparison dossier">
            <div className={`sop-accordion__bar ${expanded ? 'sop-accordion__bar--open' : ''}`}>
                <button
                    type="button"
                    className="sop-accordion__toggle"
                    aria-expanded={expanded}
                    aria-controls={bodyId}
                    onClick={() => setExpanded(prev => !prev)}
                >
                    <span className="sop-accordion__icon-box sop-accordion__icon-box--dossier" aria-hidden="true">
                        <FileDiff size={19} strokeWidth={1.9} />
                    </span>
                    <span className="sop-accordion__heading-wrap">
                        <span className="sop-accordion__title-row">
                            <span className="sop-accordion__title">
                                {es ? 'Dossier comparativo As-Is → To-Be' : 'As-Is → To-Be dossier'}
                            </span>
                            {!comparison.isPending && (
                                <span className={`sop-status-pill sop-status-pill--${statusTone}`}>
                                    {statusTone === 'approved' && <CheckCircle2 size={11} aria-hidden="true" />}
                                    {statusLabel}
                                </span>
                            )}
                        </span>
                        <span className="sop-accordion__subtitle">
                            {comparison.isPending
                                ? es ? 'Cargando dossier comparativo…' : 'Loading comparison dossier…'
                                : dossier
                                  ? `${es ? 'Revisión' : 'Rev.'} ${dossier.process_revision} · ${dossier.mode === 'gemini' ? 'AI analysis' : 'Deterministic summary'}${processName ? ` · ${processName}` : ''}`
                                  : es ? 'Análisis ejecutivo de cambios frente al As-Is · Despliega o genera' : 'Executive analysis of changes vs. As-Is baseline · Expand or generate'}
                        </span>
                    </span>
                </button>

                <div className="sop-accordion__right">
                    {canWrite && (
                        <button
                            type="button"
                            className="btn btn--secondary btn--sm"
                            disabled={generate.isPending || comparison.isPending}
                            onClick={event => {
                                event.stopPropagation();
                                generate.mutate();
                            }}
                        >
                            {generate.isPending ? (
                                <Loader2 size={14} className="spin" aria-hidden="true" />
                            ) : (
                                <Sparkles size={14} aria-hidden="true" />
                            )}
                            <span>
                                {generate.isPending
                                    ? es ? 'Generando dossier…' : 'Generating dossier…'
                                    : dossier
                                      ? es ? 'Regenerar con IA' : 'Regenerate with AI'
                                      : es ? 'Generar con IA' : 'Generate with AI'}
                            </span>
                        </button>
                    )}
                    <button
                        type="button"
                        className={`sop-accordion__chevron ${expanded ? 'sop-accordion__chevron--open' : ''}`}
                        aria-label={expanded
                            ? es ? 'Contraer dossier comparativo' : 'Collapse comparison dossier'
                            : es ? 'Desplegar dossier comparativo' : 'Expand comparison dossier'}
                        aria-expanded={expanded}
                        aria-controls={bodyId}
                        onClick={() => setExpanded(prev => !prev)}
                    >
                        <ChevronDown size={16} aria-hidden="true" />
                    </button>
                </div>
            </div>

            {expanded && (
                <div id={bodyId} className="sop-accordion__body">
                    {documentError(generate.error ?? comparison.error)}
                    {comparison.isPending && <p role="status">Loading dossier…</p>}
                    {dossier ? (
                        <ComparisonDossierSheet
                            processName={processName ?? (es ? 'Proceso To-Be' : 'To-Be Process')}
                            department={department}
                            baselineName={baselineName}
                            processRevision={dossier.process_revision}
                            mode={dossier.mode}
                            generatedAt={dossier.generated_at}
                            stale={dossier.stale}
                            markdown={dossier.markdown}
                        />
                    ) : (
                        !comparison.isPending && !comparison.error && (
                            <p className="text-sm text-muted" style={{ margin: 0 }}>
                                {es
                                    ? 'Genera un análisis estructurado que compare la propuesta To-Be actual frente a su línea base As-Is.'
                                    : 'Generate an analysis of the current proposal and its baseline.'}
                            </p>
                        )
                    )}
                </div>
            )}
        </section>
    );
}

function SopEditor({
    documentNumber,
    versions,
    version,
    busy,
    onSave,
    onApprove,
}: {
    documentNumber: string;
    versions: SopVersion[];
    version: SopVersion;
    busy: boolean;
    onSave: (markdown: string, note: string) => void;
    onApprove: () => void;
}) {
    const [editing, setEditing] = useState(false);
    const [markdown, setMarkdown] = useState(version.markdown);
    const [note, setNote] = useState('');
    return (
        <>
            {editing ? (
                <form onSubmit={event => {
                    event.preventDefault();
                    onSave(markdown.trim(), note.trim());
                }}>
                    <label className="form-group">
                        <span className="form-label">SOP content (Markdown)</span>
                        <textarea className="input" rows={12} value={markdown} required minLength={30}
                            maxLength={20000} onChange={event => setMarkdown(event.target.value)} />
                    </label>
                    <label className="form-group">
                        <span className="form-label">Change summary</span>
                        <input className="input" value={note} required minLength={3} maxLength={500}
                            onChange={event => setNote(event.target.value)} />
                    </label>
                    <div className="sop-card__actions-row">
                        <div className="sop-card__actions-group">
                            <button className="btn btn--primary btn--sm" disabled={busy || note.trim().length < 3}
                                type="submit">Save new version</button>
                            <button className="btn btn--secondary btn--sm" type="button" disabled={busy}
                                onClick={() => { setEditing(false); setMarkdown(version.markdown); setNote(''); }}>
                                Cancel
                            </button>
                        </div>
                    </div>
                </form>
            ) : (
                <>
                    <SopDocumentSheet
                        documentNumber={documentNumber}
                        versions={versions}
                        selectedVersion={version}
                    />
                    <div className="sop-card__actions-row">
                        <div className="sop-card__actions-group">
                            <button className="btn btn--secondary btn--sm" type="button" disabled={busy}
                                onClick={() => setEditing(true)}>Edit SOP</button>
                            {!version.approved_at && !version.stale && (
                                <button className="btn btn--primary btn--sm" type="button" disabled={busy}
                                    onClick={onApprove}>Approve version {version.version}</button>
                            )}
                        </div>
                    </div>
                </>
            )}
        </>
    );
}

export function ProcessDocuments(props: Props) {
    const { companyId, processId, revision, canWrite, linkedToBe, part = 'all', defaultExpanded = false } = props;
    const { language } = useTranslation();
    const es = language === 'es';
    const client = useQueryClient();
    const confirm = useConfirm();
    const bodyId = useId();
    const [expanded, setExpanded] = useState(defaultExpanded);
    const [selectedVersion, setSelectedVersion] = useState<number | null>(null);
    const [pdfError, setPdfError] = useState<Error | null>(null);
    const [downloadingPdf, setDownloadingPdf] = useState(false);
    const key = ['process-sop', companyId, processId, revision];
    const sop = useQuery({
        queryKey: key,
        queryFn: () => processDocumentsApi.sop(processId),
        retry: false,
    });
    const latest = sop.data?.versions[0];
    const version = sop.data?.versions.find(item => item.version === selectedVersion) ?? latest;
    const mutation = useMutation({
        mutationFn: (command:
            | { type: 'generate'; version: number }
            | { type: 'edit'; version: number; markdown: string; note: string }
            | { type: 'approve'; version: number }
        ) => {
            switch (command.type) {
                case 'generate': return processDocumentsApi.generateSop(processId, command.version);
                case 'edit': return processDocumentsApi.editSop(processId, command.version, command.markdown, command.note);
                case 'approve': return processDocumentsApi.approveSop(processId, command.version);
            }
        },
        onSuccess: data => {
            client.setQueryData(key, data);
            setSelectedVersion(null);
            setExpanded(true);
        },
    });

    const statusTone = version?.stale
        ? 'outdated'
        : version?.approved_at
          ? 'approved'
          : 'draft';
    const statusLabel = version?.stale
        ? es ? 'Desactualizado' : 'Outdated'
        : version?.approved_at
          ? es ? 'Aprobado' : 'Approved'
          : es ? 'Borrador' : 'Draft';

    async function handleDownloadPdf() {
        if (!version) return;
        setDownloadingPdf(true);
        setPdfError(null);
        try {
            await processDocumentsApi.downloadSopPdf(processId, version.version);
        } catch (err) {
            setPdfError(err instanceof Error ? err : new Error('SOP PDF export failed'));
            setExpanded(true);
        } finally {
            setDownloadingPdf(false);
        }
    }

    if (part === 'dossier') return linkedToBe ? <ProcessComparison {...props} /> : null;

    return (
        <>
            {linkedToBe && part === 'all' && <ProcessComparison {...props} />}
            <section className="card glass-panel sop-accordion" aria-label="Standard operating procedure">
                <div className={`sop-accordion__bar ${expanded ? 'sop-accordion__bar--open' : ''}`}>
                    <button
                        type="button"
                        className="sop-accordion__toggle"
                        aria-expanded={expanded}
                        aria-controls={bodyId}
                        onClick={() => setExpanded(prev => !prev)}
                    >
                        <span className="sop-accordion__icon-box" aria-hidden="true">
                            <ClipboardCheck size={19} strokeWidth={1.9} />
                        </span>
                        <span className="sop-accordion__heading-wrap">
                            <span className="sop-accordion__title-row">
                                <span className="sop-accordion__title">
                                    {sop.data?.basis === 'target'
                                        ? 'Target SOP · To-Be'
                                        : sop.data?.basis === 'current'
                                          ? 'Current SOP · As-Is'
                                          : 'Standard operating procedure (SOP)'}
                                </span>
                                {sop.data?.basis && (
                                    <span
                                        className={`sop-basis-pill sop-basis-pill--${sop.data.basis}`}
                                        title={sop.data.basis === 'target'
                                            ? 'Procedure for the proposed To-Be process. It is not how the work is done today until the To-Be is implemented.'
                                            : 'Procedure for the current As-Is process: how the work is done today.'}
                                    >
                                        {sop.data.basis === 'target' ? 'Proposed way of working' : 'How the work is done today'}
                                    </span>
                                )}
                                {version && (
                                    <span className={`sop-status-pill sop-status-pill--${statusTone}`}>
                                        {statusTone === 'approved' && <CheckCircle2 size={11} aria-hidden="true" />}
                                        {statusLabel}
                                    </span>
                                )}
                            </span>
                            <span className="sop-accordion__subtitle">
                                {sop.isPending
                                    ? es ? 'Cargando documentación SOP…' : 'Loading SOP documentation…'
                                    : sop.data && version
                                      ? `${sop.data.document_number} · v${version.version}.0 · ${version.process_name} · ISO 9001 §7.5`
                                      : es ? 'Sin SOP redactado aún · Despliega para generar' : 'No SOP drafted yet · Expand to draft'}
                            </span>
                        </span>
                    </button>

                    <div className="sop-accordion__right">
                        {sop.data && version && (
                            <button
                                type="button"
                                className="btn btn--primary btn--sm"
                                disabled={downloadingPdf}
                                onClick={event => {
                                    event.stopPropagation();
                                    void handleDownloadPdf();
                                }}
                            >
                                {downloadingPdf
                                    ? <Loader2 size={14} className="spin" aria-hidden="true" />
                                    : <Download size={14} aria-hidden="true" />}
                                <span>{es ? 'Descargar PDF' : 'Download PDF'}</span>
                            </button>
                        )}
                        <button
                            type="button"
                            className={`sop-accordion__chevron ${expanded ? 'sop-accordion__chevron--open' : ''}`}
                            aria-label={expanded
                                ? es ? 'Contraer documento SOP' : 'Collapse SOP document'
                                : es ? 'Desplegar documento SOP' : 'Expand SOP document'}
                            aria-expanded={expanded}
                            aria-controls={bodyId}
                            onClick={() => setExpanded(prev => !prev)}
                        >
                            <ChevronDown size={16} aria-hidden="true" />
                        </button>
                    </div>
                </div>

                {expanded && (
                    <div id={bodyId} className="sop-accordion__body">
                        {documentError(mutation.error ?? sop.error ?? pdfError)}
                        {sop.isPending && <p role="status">Loading SOP…</p>}
                        {sop.data && !version && (
                            <p className="text-sm text-muted">No SOP has been drafted for this process.</p>
                        )}
                        {version && sop.data && (
                            <>
                                {canWrite && version.version === latest?.version ? (
                                    <SopEditor
                                        key={version.version}
                                        documentNumber={sop.data.document_number}
                                        versions={sop.data.versions}
                                        version={version}
                                        busy={mutation.isPending}
                                        onSave={(markdown, note) => mutation.mutate({ type: 'edit', version: version.version, markdown, note })}
                                        onApprove={async () => {
                                            if (await confirm({
                                                title: 'Approve SOP',
                                                message: `Approve version ${version.version} for ${version.process_name}. Future edits create a new draft.`,
                                                confirmLabel: 'Approve version',
                                                destructive: false,
                                            })) mutation.mutate({ type: 'approve', version: version.version });
                                        }}
                                    />
                                ) : (
                                    <SopDocumentSheet
                                        documentNumber={sop.data.document_number}
                                        versions={sop.data.versions}
                                        selectedVersion={version}
                                    />
                                )}
                                {version.approved_at && !version.stale && (
                                    <SopDistributionPanel
                                        processId={processId}
                                        companyId={companyId}
                                        sopVersion={version.version}
                                        processName={version.process_name}
                                        canWrite={canWrite}
                                    />
                                )}
                                <details style={{ marginTop: '14px' }}>
                                    <summary>Version control ({sop.data.versions.length})</summary>
                                    <ul>
                                        {sop.data.versions.map(item => (
                                            <li key={item.version}>
                                                <button className="btn btn--secondary btn--sm" type="button"
                                                    aria-pressed={item.version === version.version}
                                                    disabled={mutation.isPending} onClick={() => setSelectedVersion(item.version)}>
                                                    Version {item.version}
                                                </button>{' '}
                                                {new Date(item.date).toLocaleDateString()} · {item.author} · {item.change_note}
                                                {' · '}{item.approved_at ? 'Approved' : 'Draft'}
                                            </li>
                                        ))}
                                    </ul>
                                </details>
                            </>
                        )}
                        {canWrite && sop.data && (
                            <div className="sop-card__actions-row">
                                <div className="sop-card__actions-group">
                                    <button type="button" className="btn btn--secondary btn--sm" disabled={mutation.isPending}
                                        onClick={() => mutation.mutate({ type: 'generate', version: latest?.version ?? 0 })}>
                                        {mutation.isPending && mutation.variables?.type === 'generate' ? 'Drafting SOP…' :
                                            latest ? 'Draft new version with AI' : 'Draft SOP with AI'}
                                    </button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </section>
        </>
    );
}
