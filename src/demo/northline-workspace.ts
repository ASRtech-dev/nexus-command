// ============================================================
// Nexus Command — Northline Industrial Supply demo workspace
// Fills each governance module for the single demo company so the
// presentation has material everywhere. Every section is idempotent: it is
// only created when that module is still empty for the Northline program.
// Figures come from the synthetic discovery interview (320 orders/month,
// 25 + 10 min per order, EUR 65/hour) and the deterministic analysis already
// stored for the To-Be process; nothing here is computed by an LLM.
// ============================================================

import { ProgramService, TeamService, TeamMemberService } from '../api/roadmap/program-team-service';
import { InitiativeService } from '../api/roadmap/initiative-service';
import { DependencyService } from '../api/roadmap/dependency-service';
import { RiskService, MitigationService } from '../api/risks/risk-service';
import {
    MetricSourceService,
    MetricDefinitionService,
    MetricRecordService,
    HealthRuleService,
} from '../api/metrics/metrics-service';
import { ArchNodeService, ArchEdgeService } from '../api/architecture/architecture-service';
import { ADRService, ADRCommentService } from '../api/adr/adr-service';
import { ReleaseService, CriterionService, EvaluationService } from '../api/releases/release-service';
import {
    StakeholderGroupService,
    CommTemplateService,
    CommEventService,
} from '../api/communication/communication-service';
import { ReportTemplateService, GeneratedReportService } from '../api/reports/report-service';
import type { ID } from '../domain/shared/types';

export const NORTHLINE_COMPANY_NAME = 'Northline Industrial Supply';

function day(offsetDays: number): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
}

export function seedNorthlineWorkspace(company: { id: string; name: string }, actor: string): void {
    if (company.name !== NORTHLINE_COMPANY_NAME) return;
    try {
        const { program } = ProgramService.ensureLinkedProgram(company, actor);
        if (
            program.name !== 'Northline — Order Intake Automation Pilot' ||
            program.start_date > day(-30) ||
            !program.department ||
            !program.owner_name
        ) {
            ProgramService.update(
                program.id,
                {
                    name: 'Northline — Order Intake Automation Pilot',
                    department: program.department || 'Operations',
                    owner_name: program.owner_name || 'Maya Chen',
                    start_date: day(-30),
                    description:
                        'Lean redesign of Customer Order Intake & Entry: AI-assisted field extraction from emailed PDF purchase orders, human review of exceptions and human approval of every ERP write.',
                },
                actor
            );
        }
        seedTeamsAndRoadmap(program.id, actor);
        seedRisks(program.id, actor);
        seedArchitecture(program.id, actor);
        seedAdrs(program.id, actor);
        seedRelease(program.id, actor);
        seedMetrics(program.id, actor);
        seedCommunication(program.id, actor);
        seedReports(program.id, actor);
    } catch (err) {
        console.error('[Nexus Command] Northline workspace seed error:', err);
    }
}

function seedTeamsAndRoadmap(programId: ID, actor: string): void {
    if (InitiativeService.getByProgram(programId).length > 0) return;
    const teams = TeamService.getByProgram(programId);
    const automation =
        teams[0] ??
        TeamService.create(
            { name: 'Automation & Lean Squad', program_id: programId, technical_area: 'n8n, FastAPI & Operations', capacity_notes: 'Core SME delivery squad' },
            actor
        );
    TeamService.update(automation.id, { name: 'Automation & Lean Squad', technical_area: 'n8n, FastAPI, pgvector RAG', capacity_notes: '1 process architect + 1 automation engineer' }, actor);
    const orderDesk = TeamService.create(
        { name: 'Order Desk (Sales & Customer Service)', program_id: programId, technical_area: 'Order entry, exceptions, ERP', capacity_notes: '6 people; 2 reviewers during the pilot' },
        actor
    );
    if (TeamMemberService.getByTeam(automation.id).length === 0) {
        TeamMemberService.create({ name: 'Demo Admin', team_id: automation.id, role: 'Lead Process Architect' }, actor);
    }
    TeamMemberService.create({ name: 'Maya Chen', team_id: orderDesk.id, role: 'Operations Manager / Process Owner' }, actor);
    TeamMemberService.create({ name: 'Alex Reed', team_id: orderDesk.id, role: 'Order Desk Lead / SME' }, actor);
    TeamMemberService.create({ name: 'Jordan Shaw', team_id: orderDesk.id, role: 'General Manager / Pilot sign-off' }, actor);

    const discovery = InitiativeService.create(
        { title: 'Discovery: Customer Order Intake As-Is', description: 'Interview with Alex Reed, evidence indexed in pgvector, As-Is swimlane promoted.', team_id: automation.id, program_id: programId, start_date: day(-21), end_date: day(-7), status: 'completed', criticality: 'high' },
        actor
    );
    const extraction = InitiativeService.create(
        { title: 'AI-assisted PO field extraction', description: 'Extract customer, PO number, product codes and quantities from emailed PDFs through SafeGeminiClient (pseudonymised).', team_id: automation.id, program_id: programId, start_date: day(-6), end_date: day(14), status: 'in_progress', criticality: 'high' },
        actor
    );
    const duplicates = InitiativeService.create(
        { title: 'Duplicate & price-mismatch flags', description: 'Deterministic checks against open orders and the quoted price; uncertain matches go to the order desk.', team_id: orderDesk.id, program_id: programId, start_date: day(0), end_date: day(21), status: 'planned', criticality: 'medium' },
        actor
    );
    const approval = InitiativeService.create(
        { title: 'Human approval gate before ERP write', description: 'Maya Chen approves corrected orders; no ERP write without explicit approval (HITL).', team_id: orderDesk.id, program_id: programId, start_date: day(15), end_date: day(28), status: 'planned', criticality: 'high' },
        actor
    );
    const pilot = InitiativeService.create(
        { title: 'Pilot sign-off and go-live review', description: 'Jordan Shaw signs off after 4 weeks of measured results.', team_id: orderDesk.id, program_id: programId, start_date: day(29), end_date: day(45), status: 'planned', criticality: 'medium' },
        actor
    );
    DependencyService.create({ source_initiative_id: discovery.id, target_initiative_id: extraction.id, dependency_type: 'blocks', notes: 'Extraction fields come from the validated As-Is.' }, actor);
    DependencyService.create({ source_initiative_id: extraction.id, target_initiative_id: duplicates.id, dependency_type: 'informs', notes: 'Flags use the extracted fields.' }, actor);
    DependencyService.create({ source_initiative_id: extraction.id, target_initiative_id: approval.id, dependency_type: 'blocks', notes: 'Approval screen shows extracted values.' }, actor);
    DependencyService.create({ source_initiative_id: approval.id, target_initiative_id: pilot.id, dependency_type: 'blocks', notes: 'Sign-off requires the approval gate in place.' }, actor);
}

function seedRisks(programId: ID, actor: string): void {
    if (RiskService.getByProgram(programId).length > 0) return;
    const extractionError = RiskService.create(
        { program_id: programId, title: 'Wrong field extracted from a PDF purchase order', description: 'Scanned or non-standard PDFs may produce wrong quantities or product codes.', category: 'technical', probability: 3, impact: 4, detectability: 2, owner: 'Alex Reed' },
        actor
    );
    const personalData = RiskService.create(
        { program_id: programId, title: 'Customer personal data sent to the LLM', description: 'Contact names inside POs are free text; EgressGuard only validates structured formats.', category: 'compliance', probability: 2, impact: 5, detectability: 3, owner: 'Demo Admin' },
        actor
    );
    const adoption = RiskService.create(
        { program_id: programId, title: 'Order desk bypasses the review queue', description: 'Under pressure the team may keep re-keying orders manually.', category: 'operational', probability: 3, impact: 3, detectability: 2, owner: 'Maya Chen' },
        actor
    );
    RiskService.create(
        { program_id: programId, title: 'Automation writes to the ERP without approval', description: 'A misconfigured workflow could post orders before the human check.', category: 'security', probability: 1, impact: 5, detectability: 2, owner: 'Maya Chen' },
        actor
    );
    const m1 = MitigationService.create({ risk_id: extractionError.id, title: 'Confidence threshold + mandatory review', description: 'Fields below the threshold are highlighted and must be confirmed.', due_date: day(10), assignee: 'Alex Reed' }, actor);
    MitigationService.updateStatus(m1.id, 'in_progress', actor);
    MitigationService.create({ risk_id: personalData.id, title: 'Pseudonymise before egress', description: 'Reversible pseudonymisation and data minimisation in SafeGeminiClient (GDPR Art. 4(5) / Art. 32); client blocklist updated.', due_date: day(5), assignee: 'Demo Admin' }, actor);
    MitigationService.create({ risk_id: adoption.id, title: 'Daily review huddle during the pilot', description: '10-minute stand-up on the exception queue for the first 2 weeks.', due_date: day(14), assignee: 'Maya Chen' }, actor);
}

function seedArchitecture(programId: ID, actor: string): void {
    if (ArchNodeService.getByProgram(programId).length > 0) return;
    const inbox = ArchNodeService.create({ program_id: programId, name: 'Order mailbox (PDF POs)', type: 'external', description: '~320 purchase orders per month arrive by email.', owner_team_id: null, tags: ['email', 'intake'] }, actor);
    const n8n = ArchNodeService.create({ program_id: programId, name: 'n8n WF-A1 Discovery Inbox', type: 'service', description: 'Watches the company intake folder and forwards files to FastAPI.', owner_team_id: null, tags: ['n8n', 'automation'], critical: true }, actor);
    const api = ArchNodeService.create({ program_id: programId, name: 'Nexus FastAPI + SafeGeminiClient', type: 'service', description: 'Pseudonymised extraction, deterministic checks, audit trail.', owner_team_id: null, tags: ['fastapi', 'llm-egress'], critical: true }, actor);
    const vector = ArchNodeService.create({ program_id: programId, name: 'PostgreSQL + pgvector', type: 'database', description: 'Evidence chunks, processes and sealed reports.', owner_team_id: null, tags: ['postgres', 'rag'] }, actor);
    const review = ArchNodeService.create({ program_id: programId, name: 'Order desk review queue', type: 'frontend', description: 'Human review of exceptions and approval of ERP writes.', owner_team_id: null, tags: ['hitl'] }, actor);
    const erp = ArchNodeService.create({ program_id: programId, name: 'Northline ERP', type: 'external', description: 'Order entry target; written only after approval.', owner_team_id: null, tags: ['erp'], critical: true }, actor);
    ArchEdgeService.create({ program_id: programId, source_node_id: inbox.id, target_node_id: n8n.id, edge_type: 'async_event', description: 'New PDF saved to intake folder' }, actor);
    ArchEdgeService.create({ program_id: programId, source_node_id: n8n.id, target_node_id: api.id, edge_type: 'sync_call', description: 'POST intake-file (HMAC signed)' }, actor);
    ArchEdgeService.create({ program_id: programId, source_node_id: api.id, target_node_id: vector.id, edge_type: 'data_flow', description: 'Chunks + embeddings' }, actor);
    ArchEdgeService.create({ program_id: programId, source_node_id: api.id, target_node_id: review.id, edge_type: 'data_flow', description: 'Extracted fields + flags' }, actor);
    ArchEdgeService.create({ program_id: programId, source_node_id: review.id, target_node_id: erp.id, edge_type: 'sync_call', description: 'Approved order only' }, actor);
}

function seedAdrs(programId: ID, actor: string): void {
    if (ADRService.getByProgram(programId).length > 0) return;
    const hitl = ADRService.create(
        { program_id: programId, title: 'Human approval before any ERP write', context: 'Wrong orders reach the warehouse and the customer; Northline wants speed without losing control.', decision: 'AI only proposes field values. Maya Chen (or delegate) approves every ERP write; the n8n ERP step stays inactive during the pilot.', consequences: 'Keeps ~1 approval step per order but removes re-keying. Clear accountability for each order.', tags: ['hitl', 'erp', 'governance'] },
        actor
    );
    ADRService.update(hitl.id, { status: 'accepted' }, actor);
    ADRCommentService.create({ adr_id: hitl.id, content: 'Approved by Jordan Shaw as a pilot condition.' }, actor);
    const egress = ADRService.create(
        { program_id: programId, title: 'Single LLM egress through SafeGeminiClient', context: 'Purchase orders contain customer contact data.', decision: 'All model calls go through SafeGeminiClient with reversible pseudonymisation and data minimisation; no direct LLM nodes in n8n.', consequences: 'One place to audit and switch off (Air-Gap kill-switch). Free-text names still need human attention.', tags: ['privacy', 'llm'] },
        actor
    );
    ADRService.update(egress.id, { status: 'accepted' }, actor);
    ADRService.create(
        { program_id: programId, title: 'Self-hosted n8n for intake orchestration', context: 'SME budget and data-control requirements.', decision: 'Use the existing Docker n8n with HMAC-signed webhooks to FastAPI; workflows ship inactive and are enabled per company.', consequences: 'No per-execution SaaS cost; Northline owns the backups.', tags: ['n8n', 'cost'] },
        actor
    );
}

function seedRelease(programId: ID, actor: string): void {
    if (ReleaseService.getByProgram(programId).length > 0) return;
    const release = ReleaseService.create(
        { program_id: programId, name: 'Order Intake Pilot (4 weeks)', version: 'pilot-1', target_date: day(28), description: 'AI-assisted extraction with human review for Sales & Customer Service.', is_mandatory: true },
        actor
    );
    const criteria = [
        { name: 'Extraction accuracy on 50 sample POs', category: 'testing', description: '≥ 95% of fields correct before go-live.', required: true, result: 'partial', evidence: '38 of 50 samples reviewed; 36 fully correct so far.' },
        { name: 'Pseudonymisation verified on outbound payloads', category: 'security', description: 'EgressGuard + vault checks on the pilot document set.', required: true, result: 'pass', evidence: 'Red-team regression suite passing.' },
        { name: 'ERP write requires approval', category: 'approval', description: 'No order is posted without a recorded approval.', required: true, result: 'pass', evidence: 'ERP step inactive; approval queue in place.' },
        { name: 'Order desk SOP updated', category: 'documentation', description: 'Exception handling and approval steps documented.', required: false, result: 'not_evaluated', evidence: '' },
        { name: 'Pilot sign-off by General Manager', category: 'approval', description: 'Jordan Shaw signs off the pilot scope.', required: true, result: 'not_evaluated', evidence: '' },
    ];
    for (const c of criteria) {
        const criterion = CriterionService.create({ release_id: release.id, name: c.name, category: c.category, description: c.description, required: c.required }, actor);
        if (c.result !== 'not_evaluated') {
            EvaluationService.evaluate({ criterion_id: criterion.id, release_id: release.id, result: c.result, evidence: c.evidence }, actor);
        }
    }
    ReleaseService.updateStatus(release.id, 'in_progress', actor);
}

function seedMetrics(programId: ID, actor: string): void {
    if (MetricRecordService.getByProgram(programId).length > 0) return;
    const desk = MetricSourceService.create({ name: 'Order desk log', type: 'manual', description: 'Weekly counts recorded by Alex Reed', connected_system: 'manual' }, actor);
    const n8n = MetricSourceService.create({ name: 'n8n WF-B1 telemetry', type: 'api', description: 'Execution telemetry from the habitual n8n', connected_system: 'n8n' }, actor);
    const handling = MetricDefinitionService.create({ name: 'Order handling time (min)', category: 'flow', unit: 'duration', aggregation_method: 'average', description: 'Entry + review per order. Baseline 35 min.' }, actor);
    const approvalWait = MetricDefinitionService.create({ name: 'Exception approval wait (hours)', category: 'flow', unit: 'duration', aggregation_method: 'average', description: 'Baseline 24 h (1 day).' }, actor);
    const errors = MetricDefinitionService.create({ name: 'Orders with entry errors', category: 'quality', unit: 'count', aggregation_method: 'sum', description: 'Typing errors and duplicates found after entry.' }, actor);
    const reviewed = MetricDefinitionService.create({ name: 'Orders processed through review queue', category: 'delivery', unit: 'percentage', aggregation_method: 'latest', description: 'Share of incoming POs handled in the new flow.' }, actor);
    const uptime = MetricDefinitionService.create({ name: 'Intake workflow availability', category: 'stability', unit: 'percentage', aggregation_method: 'average', description: 'WF-A1 watcher and FastAPI intake.' }, actor);
    HealthRuleService.create({ metric_definition_id: handling.id, threshold_type: 'max', threshold_value: 20, severity: 'warning', description: 'Handling time above 20 min per order' }, actor);
    HealthRuleService.create({ metric_definition_id: approvalWait.id, threshold_type: 'max', threshold_value: 8, severity: 'warning', description: 'Exceptions waiting more than one working day' }, actor);
    HealthRuleService.create({ metric_definition_id: errors.id, threshold_type: 'max', threshold_value: 5, severity: 'critical', description: 'More than 5 entry errors in a period' }, actor);
    HealthRuleService.create({ metric_definition_id: uptime.id, threshold_type: 'min', threshold_value: 99, severity: 'critical', description: 'Intake availability below 99%' }, actor);
    const records: [ID, ID, number][] = [
        [handling.id, desk.id, 35],
        [handling.id, desk.id, 28],
        [handling.id, desk.id, 22],
        [approvalWait.id, desk.id, 24],
        [approvalWait.id, desk.id, 10],
        [errors.id, desk.id, 9],
        [errors.id, desk.id, 4],
        [reviewed.id, n8n.id, 40],
        [uptime.id, n8n.id, 99.6],
    ];
    for (const [definitionId, sourceId, value] of records) {
        MetricRecordService.create({ metric_definition_id: definitionId, program_id: programId, team_id: null, source_id: sourceId, value }, actor);
    }
}

function seedCommunication(programId: ID, actor: string): void {
    if (StakeholderGroupService.getByProgram(programId).length > 0) return;
    const leadership = StakeholderGroupService.create({ program_id: programId, name: 'Northline leadership', audience_type: 'executive', members: ['jordan.shaw@northline.example', 'maya.chen@northline.example'] }, actor);
    const desk = StakeholderGroupService.create({ program_id: programId, name: 'Order desk team', audience_type: 'management', members: ['alex.reed@northline.example'] }, actor);
    const weekly = CommTemplateService.create({ program_id: programId, name: 'Weekly pilot status', type: 'status_update', audience_type: 'executive', subject_template: 'Order intake pilot — week {{week}}: {{status}}', body_template: 'Handling time: {{handling}} min per order (baseline 35).\nExceptions waiting: {{wait}} h (baseline 24).\nNext decision: {{decision}}.' }, actor);
    const change = CommTemplateService.create({ program_id: programId, name: 'Process change notice', type: 'change_notification', audience_type: 'management', subject_template: 'Change to order entry from {{date}}', body_template: 'From {{date}} PDF orders arrive pre-filled. Check highlighted fields, resolve exceptions, and send to Maya for approval. Nothing is written to the ERP without approval.' }, actor);
    const sent = CommEventService.generate({ template_id: weekly.id, stakeholder_group_id: leadership.id, variables: { week: '1', status: 'On track', handling: '28', wait: '10', decision: 'confirm accuracy threshold' }, program_id: programId }, actor);
    CommEventService.markSent(sent.id, actor);
    CommEventService.generate({ template_id: change.id, stakeholder_group_id: desk.id, variables: { date: day(7) }, program_id: programId }, actor);
}

function seedReports(programId: ID, actor: string): void {
    if (ReportTemplateService.getByProgram(programId).length > 0) return;
    const template = ReportTemplateService.create(
        {
            program_id: programId,
            name: 'Order intake pilot — status',
            type: 'program_status',
            sections: [
                { title: 'Scenario', content_template: 'Orders per month: **{{orders}}**\nBaseline handling: **{{baseline}} min/order** at **€{{rate}}/hour**', order: 1 },
                { title: 'Deterministic estimate (To-Be)', content_template: 'Annual benefit: **{{benefit}}**\nNPV 3 years: **{{npv}}**\nPayback: **{{payback}}**', order: 2 },
                { title: 'Controls', content_template: 'Every ERP write needs human approval. Outbound data is pseudonymised, not anonymised.', order: 3 },
            ],
        },
        actor
    );
    GeneratedReportService.generate(
        { template_id: template.id, variables: { orders: '320', baseline: '35', rate: '65', benefit: '€121,995 / year', npv: '€281,835', payback: '1.6 months' }, format: 'markdown', program_id: programId },
        actor
    );
}
