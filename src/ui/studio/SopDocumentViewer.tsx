import { useMemo } from 'react';
import { type SopVersion } from '../../api/process-documents';
import { useTranslation } from '../../i18n/I18nContext';
import { MarkdownRenderer } from '../shared/components/MarkdownRenderer';
import '../shared/components/document-sheet.css';
import './sop-document-viewer.css';

interface SopDocumentSheetProps {
    documentNumber: string;
    versions: SopVersion[];
    selectedVersion: SopVersion;
}

export interface ComparisonDossierSheetProps {
    processName: string;
    department?: string;
    baselineName?: string;
    processRevision: number;
    mode: 'gemini' | 'deterministic';
    generatedAt: string;
    stale: boolean;
    markdown: string;
}

function splitMarkdownSections(markdown: string): Array<{ number: string; title: string; body: string }> {
    const trimmed = markdown.trim();
    const parts = trimmed.split(/^##[ \t]+([^\r\n]+)\r?\n/m);
    const sections: Array<{ number: string; title: string; body: string }> = [];
    if (parts[0]?.trim()) {
        sections.push({ number: '0.0', title: 'Overview', body: parts[0].trim() });
    }
    let idx = 1;
    for (let i = 1; i < parts.length; i += 2) {
        const title = (parts[i] ?? '').trim();
        const body = (parts[i + 1] ?? '').trim();
        sections.push({ number: `${idx}.0`, title, body });
        idx += 1;
    }
    if (sections.length === 0 && trimmed) {
        sections.push({ number: '1.0', title: 'Procedure', body: trimmed });
    }
    return sections;
}

/**
 * Formats inline numbered steps ("1. Do A. 2. Do B. 3. Do C.") onto clean separate lines
 * for readability inside the Procedure section without altering stored Markdown.
 */
function formatSectionBody(title: string, body: string): string {
    if (!/procedure|procedimiento/i.test(title)) return body;
    return body.replace(/([^\n])[ \t]+(\d+\.[ \t]+(?=[A-ZÁÉÍÓÚÑ]))/g, '$1\n$2');
}

export function SopDocumentSheet({
    documentNumber,
    versions,
    selectedVersion,
}: SopDocumentSheetProps) {
    const { language } = useTranslation();
    const es = language === 'es';

    const sections = useMemo(
        () => splitMarkdownSections(selectedVersion.markdown),
        [selectedVersion.markdown]
    );
    const historyUpToVersion = useMemo(
        () => versions.filter(v => v.version <= selectedVersion.version),
        [versions, selectedVersion.version]
    );

    const statusTone = selectedVersion.stale
        ? 'outdated'
        : selectedVersion.approved_at
          ? 'approved'
          : 'draft';
    const statusLabel = selectedVersion.stale
        ? es ? 'Desactualizado' : 'Outdated'
        : selectedVersion.approved_at
          ? es ? 'Aprobado' : 'Approved'
          : es ? 'Borrador' : 'Draft';

    const dateFmt = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });
    const nextSectionNum = sections.filter(s => s.number !== '0.0').length + 1;

    return (
        <div className="sop-inline-stage">
            <article className="sop-sheet" aria-label={es ? 'Documento controlado SOP' : 'SOP controlled document'}>
                <div className="sop-sheet__banner">
                    <div className="sop-sheet__banner-top">
                        <span className="sop-sheet__brand">NEXUS COMMAND · STANDARD OPERATING PROCEDURE</span>
                        <span className={`sop-sheet__status sop-sheet__status--${statusTone}`}>{statusLabel}</span>
                    </div>
                    <h1 className="sop-sheet__title">{selectedVersion.process_name}</h1>
                    <div className="sop-sheet__sub">
                        {selectedVersion.department} · {documentNumber} · v{selectedVersion.version}.0
                    </div>
                </div>
                <div className="sop-sheet__accent" />

                <div className="sop-sheet__body">
                    <table className="sop-sheet__control-grid">
                        <tbody>
                            <tr>
                                <th>{es ? 'Código' : 'Document ID'}</th>
                                <td className="sop-sheet__mono">{documentNumber}</td>
                                <th>{es ? 'Versión' : 'Version'}</th>
                                <td><strong>v{selectedVersion.version}.0</strong> ({statusLabel})</td>
                            </tr>
                            <tr>
                                <th>{es ? 'Departamento' : 'Department'}</th>
                                <td>{selectedVersion.department}</td>
                                <th>{es ? 'Revisión mapa' : 'Process rev.'}</th>
                                <td>Rev. {selectedVersion.process_revision}</td>
                            </tr>
                            <tr>
                                <th>{es ? 'Autor' : 'Author'}</th>
                                <td>{selectedVersion.author}</td>
                                <th>{es ? 'Fecha emisión' : 'Issue date'}</th>
                                <td>{dateFmt.format(new Date(selectedVersion.date))}</td>
                            </tr>
                            <tr>
                                <th>{es ? 'Aprobado por' : 'Approved by'}</th>
                                <td>
                                    {selectedVersion.approved_by && selectedVersion.approved_at
                                        ? `${selectedVersion.approved_by} (${dateFmt.format(new Date(selectedVersion.approved_at))})`
                                        : es ? 'Pendiente de aprobación formal' : 'Pending formal approval'}
                                </td>
                                <th>{es ? 'Estándar' : 'Framework'}</th>
                                <td>ISO 9001:2015 §7.5 · EPA QA/G-6</td>
                            </tr>
                        </tbody>
                    </table>

                    {selectedVersion.stale ? (
                        <div className="sop-sheet__notice sop-sheet__notice--danger">
                            <strong>{es ? 'Aviso de revisión:' : 'Revision notice:'}</strong>{' '}
                            {es
                                ? 'El mapa del proceso cambió desde la creación de esta versión del SOP. Actualiza y vuelve a aprobar antes de su uso operativo.'
                                : 'The underlying process map changed since this SOP version was authored. Update and re-approve before operational use.'}
                        </div>
                    ) : !selectedVersion.approved_at ? (
                        <div className="sop-sheet__notice">
                            <strong>{es ? 'Documento en borrador:' : 'Draft document:'}</strong>{' '}
                            {es
                                ? 'Pendiente de aprobación humana formal en Nexus Command.'
                                : 'Awaiting formal human approval in Nexus Command.'}
                        </div>
                    ) : null}

                    {sections.map(sec => (
                        <section key={`${sec.number}-${sec.title}`} className="sop-sheet__section">
                            <h2 className="sop-sheet__section-title">
                                <span className="sop-sheet__section-num">{sec.number}</span>
                                {sec.title}
                            </h2>
                            <div className="sop-sheet__markdown">
                                <MarkdownRenderer content={formatSectionBody(sec.title, sec.body)} />
                            </div>
                        </section>
                    ))}

                    <section className="sop-sheet__section">
                        <h2 className="sop-sheet__section-title">
                            <span className="sop-sheet__section-num">{nextSectionNum}.0</span>
                            {es ? 'Control de versiones e historial de cambios' : 'Document Control & Revision History'}
                        </h2>
                        <table className="sop-sheet__history">
                            <thead>
                                <tr>
                                    <th>{es ? 'Versión' : 'Version'}</th>
                                    <th>{es ? 'Fecha' : 'Date'}</th>
                                    <th>{es ? 'Autor' : 'Author'}</th>
                                    <th>{es ? 'Resumen de cambios' : 'Summary of changes'}</th>
                                    <th>{es ? 'Estado' : 'Status'}</th>
                                </tr>
                            </thead>
                            <tbody>
                                {historyUpToVersion.map(item => (
                                    <tr key={item.version}>
                                        <td><strong>v{item.version}.0</strong></td>
                                        <td>{dateFmt.format(new Date(item.date))}</td>
                                        <td>{item.author}</td>
                                        <td>{item.change_note}</td>
                                        <td>{item.approved_at ? (es ? 'Aprobado' : 'Approved') : (es ? 'Borrador' : 'Draft')}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </section>
                </div>
            </article>
        </div>
    );
}

export function ComparisonDossierSheet({
    processName,
    department,
    baselineName,
    processRevision,
    mode,
    generatedAt,
    stale,
    markdown,
}: ComparisonDossierSheetProps) {
    const { language } = useTranslation();
    const es = language === 'es';

    const sections = useMemo(() => splitMarkdownSections(markdown), [markdown]);
    const statusTone = stale ? 'outdated' : 'approved';
    const statusLabel = stale
        ? es ? 'Desactualizado' : 'Outdated'
        : es ? 'Actualizado' : 'Current';
    const modeLabel = mode === 'gemini'
        ? es ? 'Análisis IA (cifras verificadas)' : 'AI analysis (verified figures)'
        : es ? 'Resumen determinista' : 'Deterministic summary';
    const dateFmt = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short' });

    return (
        <div className="sop-inline-stage">
            <article
                className="sop-sheet"
                aria-label={es ? 'Dossier comparativo As-Is a To-Be' : 'As-Is to To-Be comparison dossier'}
            >
                <div className="sop-sheet__banner sop-sheet__banner--dossier">
                    <div className="sop-sheet__banner-top">
                        <span className="sop-sheet__brand">
                            {es
                                ? 'NEXUS COMMAND · DOSSIER DE TRANSFORMACIÓN AS-IS → TO-BE'
                                : 'NEXUS COMMAND · AS-IS → TO-BE TRANSFORMATION DOSSIER'}
                        </span>
                        <span className={`sop-sheet__status sop-sheet__status--${statusTone}`}>
                            {statusLabel}
                        </span>
                    </div>
                    <h1 className="sop-sheet__title">{processName}</h1>
                    <div className="sop-sheet__sub">
                        {department ? `${department} · ` : ''}
                        {es ? 'Revisión mapa' : 'Process rev.'} {processRevision}
                        {baselineName ? ` · Baseline: ${baselineName}` : ''}
                    </div>
                </div>
                <div className="sop-sheet__accent sop-sheet__accent--dossier" />

                <div className="sop-sheet__body">
                    <table className="sop-sheet__control-grid">
                        <tbody>
                            <tr>
                                <th>{es ? 'Proceso objetivo' : 'Target process'}</th>
                                <td><strong>{processName}</strong></td>
                                <th>{es ? 'Revisión mapa' : 'Process rev.'}</th>
                                <td><strong>Rev. {processRevision}</strong> ({statusLabel})</td>
                            </tr>
                            <tr>
                                <th>{es ? 'Línea base (As-Is)' : 'As-Is baseline'}</th>
                                <td>{baselineName ?? '—'}</td>
                                <th>{es ? 'Modo de análisis' : 'Analysis mode'}</th>
                                <td>{modeLabel}</td>
                            </tr>
                            <tr>
                                <th>{es ? 'Departamento' : 'Department'}</th>
                                <td>{department ?? '—'}</td>
                                <th>{es ? 'Fecha generación' : 'Generated at'}</th>
                                <td>{dateFmt.format(new Date(generatedAt))}</td>
                            </tr>
                        </tbody>
                    </table>

                    {stale && (
                        <div className="sop-sheet__notice sop-sheet__notice--danger">
                            <strong>{es ? 'Aviso de revisión:' : 'Revision notice:'}</strong>{' '}
                            {es
                                ? 'El mapa del proceso cambió desde la generación de este dossier. Pulsa "Regenerar con IA" para actualizarlo.'
                                : 'The process map changed since this dossier was generated. Click "Regenerate with AI" to update it.'}
                        </div>
                    )}

                    {sections.map(sec => (
                        <section key={`${sec.number}-${sec.title}`} className="sop-sheet__section">
                            <h2 className="sop-sheet__section-title">
                                <span className="sop-sheet__section-num">{sec.number}</span>
                                {sec.title}
                            </h2>
                            <div className="sop-sheet__markdown">
                                <MarkdownRenderer content={sec.body} />
                            </div>
                        </section>
                    ))}
                </div>
            </article>
        </div>
    );
}
