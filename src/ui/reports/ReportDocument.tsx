import { MarkdownRenderer } from '../shared/components/MarkdownRenderer';
import '../shared/components/document-sheet.css';
import './report-document.css';

interface ReportDocumentProps {
    title: string;
    label: string;
    status: string;
    fields: Array<{ label: string; value: string }>;
    content: string;
    allowHtml?: boolean;
    adjustment?: { label: string; value: string };
}

export function ReportDocument({ title, label, status, fields, content, allowHtml, adjustment }: ReportDocumentProps) {
    // The title on the document cover already represents an identical leading Markdown heading.
    const normalized = content.trimStart();
    const [openingLine] = normalized.split(/\r?\n/, 1);
    const body = openingLine.replace(/^#[ \t]+/, '').trim() === title.trim() && /^#[ \t]+/.test(openingLine)
        ? normalized.slice(openingLine.length).trimStart()
        : content;

    return (
        <div className="sop-inline-stage report-document-stage">
            <article className="sop-sheet report-document" aria-label={label}>
                <header className="sop-sheet__banner">
                    <div className="sop-sheet__banner-top">
                        <span className="sop-sheet__brand">Nexus Command · {label}</span>
                        <span className="sop-sheet__status report-document__status">{status}</span>
                    </div>
                    <h1 className="sop-sheet__title">{title}</h1>
                </header>
                <div className="sop-sheet__accent" />
                <div className="sop-sheet__body">
                    <dl className="report-document__metadata">
                        {fields.map(field => (
                            <div key={field.label}>
                                <dt>{field.label}</dt>
                                <dd>{field.value}</dd>
                            </div>
                        ))}
                    </dl>
                    {adjustment && (
                        <p className="sop-sheet__notice"><strong>{adjustment.label}</strong> · {adjustment.value}</p>
                    )}
                    <MarkdownRenderer className="sop-sheet__markdown report-document__content" content={body} allowHtml={allowHtml} />
                </div>
            </article>
        </div>
    );
}
