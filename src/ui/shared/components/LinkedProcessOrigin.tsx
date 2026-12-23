import { Link } from 'react-router-dom';
import { processHref, processTrace, type TraceKind } from '../../../api/shared/process-trace';
import { useAuth } from '../../../domain/auth/auth-context';
import { useTranslation } from '../../../i18n/I18nContext';

export function LinkedProcessOrigin({ kind, recordId }: { kind: TraceKind; recordId: string }) {
    const { company } = useAuth();
    const { language } = useTranslation();
    if (!company) return null;
    const links = processTrace.forRecord(company.id, kind, recordId);
    if (!links.length) return null;
    return (
        <p className="text-sm">
            {links.map(({ id, origin }, i) => <span key={id}>
                {i > 0 && ' · '}
                <Link to={processHref(origin)}>
                    {language === 'es' ? 'Proceso de origen · revisión ' : 'Source process · revision '}{origin.revision}
                </Link>
            </span>)}
        </p>
    );
}
