import { ArrowRight, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { ADRService } from '../../../api/adr/adr-service';
import { useQuery } from '@tanstack/react-query';
import { crmApi, releasesApi } from '../../../api/http-client';
import { CriterionService, EvaluationService, ReleaseService } from '../../../api/releases/release-service';
import { useAuth } from '../../../domain/auth/auth-context';
import { RiskService } from '../../../api/risks/risk-service';
import { InitiativeService } from '../../../api/roadmap/initiative-service';
import { ProgramService } from '../../../api/roadmap/program-team-service';
import { classifyRisk } from '../../../domain/risks/entities';
import { resolveActiveProgram, useProgram } from '../../../domain/program/program-context';
import { calculateGoNoGo } from '../../../domain/releases/entities';

export function DashboardGovernance({ companyId }: { companyId: string }) {
    const { authMode } = useAuth();
    const { selectedProgramId } = useProgram();
    const programs = ProgramService.getAll().filter(program => !program.client_id || program.client_id === companyId);
    const program = resolveActiveProgram(programs, selectedProgramId);
    const serverMode = authMode === 'backend_jwt';
    const releases = useQuery({
        queryKey: ['release-gates', companyId],
        queryFn: () => releasesApi.list({ client_id: companyId }),
        enabled: serverMode && Boolean(program),
        retry: false,
    });
    const processes = useQuery({
        queryKey: ['crm', 'processes', companyId],
        queryFn: () => crmApi.listProcesses(companyId),
        enabled: serverMode && Boolean(program),
        retry: 0,
    });
    const items: { count: number; label: string; to: string }[] = [];

    if (program) {
        const blocked = InitiativeService.getByProgram(program.id)
            .filter(initiative => initiative.status === 'blocked').length;
        const critical = RiskService.getByProgram(program.id)
            .filter(risk => ['identified', 'mitigating'].includes(risk.status) && classifyRisk(risk.risk_score) === 'critical').length;
        const pending = ADRService.getByProgram(program.id)
            .filter(decision => decision.status === 'proposed').length;
        const programReleases = ReleaseService.getByProgram(program.id);
        const localBlocked = programReleases
            .filter(release => {
                if (release.status === 'released' || release.status === 'cancelled') return false;
                const criteria = CriterionService.getByRelease(release.id);
                const evaluations = EvaluationService.getByRelease(release.id);
                return criteria.some(criterion => evaluations.some(evaluation => evaluation.criterion_id === criterion.id))
                    && calculateGoNoGo(criteria, evaluations).result === 'NO_GO';
            }).length;
        const localGateIds = new Set(programReleases.map(release => release.server_gate_id));
        const activeProcesses = new Map((processes.data ?? []).filter(process => process.client_id === companyId
            && (process.program_id === program.id || program.process_ids?.includes(process.id)
                || programReleases.some(release => release.origin?.processId === process.id)))
            .map(process => [process.id, process.graph_revision ?? 1]));
        const serverBlocked = (releases.data ?? []).filter(gate => {
            if (gate.client_id !== companyId || !gate.is_mandatory || gate.go_no_go_result !== 'NO_GO'
                || gate.status === 'cancelled') return false;
            if (!gate.process_id) return true;
            const revision = activeProcesses.get(gate.process_id);
            return /^r[1-9][0-9]*$/.test(gate.version)
                ? revision !== undefined && gate.version === 'r' + revision
                : revision !== undefined || localGateIds.has(gate.id);
        });
        const blockedReleases = serverMode ? serverBlocked.length : localBlocked;
        const singleRelease = serverBlocked.length === 1
            ? programReleases.find(release => release.server_gate_id === serverBlocked[0].id) : undefined;
        const programQuery = new URLSearchParams({ program: program.id });
        const releaseQuery = new URLSearchParams(programQuery);
        if (singleRelease) releaseQuery.set('record', singleRelease.id);
        else if (serverMode) releaseQuery.set('view', 'server');
        items.push(
            { count: blocked, label: blocked === 1 ? 'Blocked initiative' : 'Blocked initiatives', to: '/initiatives?' + programQuery },
            { count: critical, label: critical === 1 ? 'Critical risk' : 'Critical risks', to: '/risks?' + programQuery },
            { count: blockedReleases, label: serverMode
                ? (blockedReleases === 1 ? 'Mandatory gate blocked by server' : 'Mandatory gates blocked by server')
                : (blockedReleases === 1 ? 'Local release blocked by its gate' : 'Local releases blocked by their gates'), to: '/releases?' + releaseQuery },
            { count: pending, label: pending === 1 ? 'Decision awaiting review' : 'Decisions awaiting review',
                to: '/adr?' + programQuery + '&status=proposed' },
        );
    }

    const alerts = items.filter(item => item.count > 0);

    return (
        <section className="card company-governance" aria-labelledby="company-governance-title">
            <header className="company-governance__header">
                <div>
                    <h3 id="company-governance-title" className="card__title">
                        <ShieldCheck size={18} aria-hidden="true" />
                        Governance
                    </h3>
                    <p className="company-home__metadata">
                        {program?.name ?? (programs.length ? 'Choose a program in Roadmaps to see its alerts.' : 'No delivery program yet.')}
                    </p>
                </div>
                <Link to={program ? `/roadmap?program=${program.id}` : '/roadmap'} className="btn btn--secondary btn--sm">Open Roadmaps <ArrowRight size={14} aria-hidden="true" /></Link>
            </header>
            {program && serverMode && (releases.isError || processes.isError) && (
                <p className="text-sm" role="status">Server release status unavailable.</p>
            )}
            {alerts.length > 0 ? (
                <ul className="company-governance__alerts">
                    {alerts.map(item => (
                        <li key={item.to}>
                            <Link to={item.to}>
                                <span><strong>{item.count}</strong> {item.label}</span>
                                <ArrowRight size={14} aria-hidden="true" />
                            </Link>
                        </li>
                    ))}
                </ul>
            ) : program && (!serverMode || (releases.isSuccess && processes.isSuccess)) && (
                <p className="company-home__metadata">No open governance alerts for this program.</p>
            )}
        </section>
    );
}
