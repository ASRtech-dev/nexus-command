// ============================================================
// Nexus Command — Generalist SME Consultancy Seed Data
// Populates all 8 modules with 3 representative PyME programs:
// 1. TransNorte Logística PyME (Success / Green track)
// 2. FerreMax Distribución PyME (Critical / At-Risk track)
// 3. Consultoría Vértice PyME (Pending Launch / Yellow track + n8n graph)
// ============================================================

import { ProgramService, TeamService, TeamMemberService } from './api/roadmap/program-team-service';
import { InitiativeService } from './api/roadmap/initiative-service';
import { DependencyService } from './api/roadmap/dependency-service';
import { RiskService, MitigationService } from './api/risks/risk-service';
import {
    MetricSourceService,
    MetricDefinitionService,
    MetricRecordService,
    HealthRuleService,
} from './api/metrics/metrics-service';
import { ArchNodeService, ArchEdgeService } from './api/architecture/architecture-service';
import { ADRService, ADRCommentService } from './api/adr/adr-service';
import { ReleaseService, CriterionService, EvaluationService } from './api/releases/release-service';
import {
    StakeholderGroupService,
    CommTemplateService,
    CommEventService,
} from './api/communication/communication-service';
import { ReportTemplateService, GeneratedReportService } from './api/reports/report-service';

const ACTOR = 'Demo Admin';
export const SEED_VERSION_KEY = 'nexus-cmd:seed-version';
export const SEED_VERSION = '2.0.0-sme';

function daysFromNow(offsetDays: number): string {
    const d = new Date();
    d.setDate(d.getDate() + offsetDays);
    return d.toISOString().slice(0, 10);
}

export function seedDemoData(): void {
    if (ProgramService.getAll().length > 0) return;
    if (typeof localStorage !== 'undefined' && localStorage.getItem(SEED_VERSION_KEY) === SEED_VERSION) {
        return;
    }

    try {
        seedSmePortfolioData();
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem(SEED_VERSION_KEY, SEED_VERSION);
        }
    } catch (err) {
        console.error('[Nexus Command] Seed error:', err);
    }
}

function seedSmePortfolioData(): void {
    // ================================================================
    // SHARED METRIC SOURCES, DEFINITIONS & HEALTH RULES
    // ================================================================
    const s_n8n = MetricSourceService.create(
        { name: 'n8n Telemetry Collector', type: 'api', description: 'Local n8n execution webhooks', connected_system: 'n8n' },
        ACTOR
    );
    const s_erp = MetricSourceService.create(
        { name: 'ERP & Ops Tracker API', type: 'api', description: 'Automated delivery & quality metrics', connected_system: 'erp-api' },
        ACTOR
    );

    const m_vel = MetricDefinitionService.create(
        { name: 'Process Improvements Delivered', category: 'delivery', unit: 'count', aggregation_method: 'sum', description: 'Completed automation milestones' },
        ACTOR
    );
    const m_defects = MetricDefinitionService.create(
        { name: 'Production Errors (P0)', category: 'quality', unit: 'count', aggregation_method: 'sum', description: 'Target: 0 critical failures' },
        ACTOR
    );
    const m_resp = MetricDefinitionService.create(
        { name: 'Lead Response Time (min)', category: 'flow', unit: 'duration', aggregation_method: 'average', description: 'Target: < 5 minutes' },
        ACTOR
    );
    const m_uptime = MetricDefinitionService.create(
        { name: 'Automation Uptime (Webhooks)', category: 'stability', unit: 'percentage', aggregation_method: 'average', description: 'Target: >= 99.5%' },
        ACTOR
    );
    const m_adopt = MetricDefinitionService.create(
        { name: 'Tech Adoption Rate', category: 'delivery', unit: 'percentage', aggregation_method: 'average', description: 'Target: >= 80% active SME users' },
        ACTOR
    );

    HealthRuleService.create(
        { metric_definition_id: m_resp.id, threshold_type: 'max', threshold_value: 10, severity: 'warning', description: 'Lead response exceeds 10-minute SLA' },
        ACTOR
    );
    HealthRuleService.create(
        { metric_definition_id: m_defects.id, threshold_type: 'max', threshold_value: 5, severity: 'critical', description: 'More than 5 critical P0 errors detected' },
        ACTOR
    );
    HealthRuleService.create(
        { metric_definition_id: m_adopt.id, threshold_type: 'min', threshold_value: 75, severity: 'warning', description: 'Team adoption below 75% threshold' },
        ACTOR
    );

    // ================================================================
    // PROGRAM 1: TransNorte Logística PyME (Success / Green Track)
    // ================================================================
    const p1 = ProgramService.create(
        {
            name: 'Automatización Operativa — TransNorte Logística PyME',
            description: 'Rediseño Lean de despacho y ruteo automático para una pyme logística regional (~60 vehículos).',
            start_date: daysFromNow(-120),
            end_date: daysFromNow(60),
        },
        ACTOR
    );

    const t1_auto = TeamService.create(
        { program_id: p1.id, name: 'Squad Automatización & APIs', technical_area: 'n8n, Webhooks, ERP', capacity_notes: '2 Automation Engineers' },
        ACTOR
    );
    const t1_ops = TeamService.create(
        { program_id: p1.id, name: 'Equipo Operaciones & Rutas', technical_area: 'Lean Six Sigma, Despacho', capacity_notes: '2 Process Consultants' },
        ACTOR
    );

    TeamMemberService.create({ name: 'Demo Admin', team_id: t1_auto.id, role: 'Lead Process Architect' }, ACTOR);
    TeamMemberService.create({ name: 'Laura Gómez', team_id: t1_auto.id, role: 'Automation Engineer' }, ACTOR);
    TeamMemberService.create({ name: 'Roberto Morales', team_id: t1_ops.id, role: 'Client Ops Manager' }, ACTOR);

    const i1_1 = InitiativeService.create(
        { title: 'Gateway Recepción Órdenes ERP', description: 'Captura automática de pedidos vía webhook hacia n8n.', team_id: t1_auto.id, program_id: p1.id, start_date: daysFromNow(-110), end_date: daysFromNow(-75), status: 'completed', criticality: 'high' },
        ACTOR
    );
    const i1_2 = InitiativeService.create(
        { title: 'Motor de Asignación de Rutas', description: 'Clasificación de prioridad y consolidación de cargas.', team_id: t1_ops.id, program_id: p1.id, start_date: daysFromNow(-70), end_date: daysFromNow(-35), status: 'completed', criticality: 'high' },
        ACTOR
    );
    const i1_3 = InitiativeService.create(
        { title: 'Notificaciones Automáticas a Choferes', description: 'Alertas SMS/WhatsApp al iniciar despacho.', team_id: t1_auto.id, program_id: p1.id, start_date: daysFromNow(-30), end_date: daysFromNow(-5), status: 'completed', criticality: 'medium' },
        ACTOR
    );

    // Forward dependencies: prerequisite (source) -> dependent (target)
    DependencyService.create({ source_initiative_id: i1_1.id, target_initiative_id: i1_2.id, dependency_type: 'blocks', notes: 'Requiere webhooks de órdenes activos.' }, ACTOR);
    DependencyService.create({ source_initiative_id: i1_2.id, target_initiative_id: i1_3.id, dependency_type: 'blocks', notes: 'Necesita rutas asignadas para notificar.' }, ACTOR);

    RiskService.create(
        { program_id: p1.id, title: 'Límites de cuota en API mensajería', description: 'Picos de envío en temporada alta comercial.', category: 'technical', probability: 2, impact: 3, detectability: 1, owner: 'Laura Gómez' },
        ACTOR
    );

    const n1_erp = ArchNodeService.create({ program_id: p1.id, name: 'ERP Logístico PyME', type: 'database', description: 'Base central de pedidos y entregas', owner_team_id: null, tags: ['erp', 'data'] }, ACTOR);
    const n1_n8n = ArchNodeService.create({ program_id: p1.id, name: 'Orquestador n8n Local', type: 'service', description: 'Motor de flujos de despacho', owner_team_id: t1_auto.id, tags: ['n8n', 'automation'], critical: true }, ACTOR);
    const n1_msg = ArchNodeService.create({ program_id: p1.id, name: 'Gateway SMS / WhatsApp', type: 'external', description: 'Avisos automáticos a conductores', owner_team_id: null, tags: ['notifications'] }, ACTOR);

    ArchEdgeService.create({ program_id: p1.id, source_node_id: n1_erp.id, target_node_id: n1_n8n.id, edge_type: 'async_event', description: 'Webhook nuevo pedido' }, ACTOR);
    ArchEdgeService.create({ program_id: p1.id, source_node_id: n1_n8n.id, target_node_id: n1_msg.id, edge_type: 'sync_call', description: 'Envío de hoja de ruta' }, ACTOR);

    const adr1 = ADRService.create(
        { program_id: p1.id, title: 'Orquestación local con n8n frente a SaaS propietario', context: 'La pyme busca costo recurrente cercano a cero y control total de sus datos de clientes.', decision: 'Adoptar n8n self-hosted sobre Docker con backups diarios.', consequences: 'Elimina costos por ejecución y garantiza trazabilidad completa.', tags: ['n8n', 'cost-optimization'] },
        ACTOR
    );
    ADRService.update(adr1.id, { status: 'accepted' }, ACTOR);

    const rel1 = ReleaseService.create(
        { program_id: p1.id, name: 'Despacho Automatizado Producción', version: 'v1.0.0', target_date: daysFromNow(-5), description: 'Lanzamiento completo para los 60 vehículos de flota.', is_mandatory: true },
        ACTOR
    );
    const cr1_e2e = CriterionService.create({ release_id: rel1.id, name: 'Pruebas E2E de Despacho', description: '100% de pedidos procesados sin pérdida.', category: 'testing', required: true }, ACTOR);
    EvaluationService.evaluate({ criterion_id: cr1_e2e.id, release_id: rel1.id, result: 'pass', evidence: 'Suite E2E aprobada con 0 fallos.' }, ACTOR);
    ReleaseService.updateStatus(rel1.id, 'released', ACTOR);

    const sg1 = StakeholderGroupService.create({ program_id: p1.id, name: 'Dirección TransNorte', audience_type: 'executive', members: ['direccion@transnorte-pyme.example'] }, ACTOR);
    const ct1 = CommTemplateService.create({ program_id: p1.id, name: 'Resumen Ejecutivo Mensual', type: 'status_update', audience_type: 'executive', subject_template: 'Estado TransNorte — {{status}}', body_template: 'Ahorro acumulado: {{hours}}h/mes.' }, ACTOR);
    const ev1 = CommEventService.generate({ template_id: ct1.id, stakeholder_group_id: sg1.id, variables: { status: 'Operando en Verde', hours: '140' }, program_id: p1.id }, ACTOR);
    CommEventService.markSent(ev1.id, ACTOR);

    const rt1 = ReportTemplateService.create({ program_id: p1.id, name: 'Cierre de Fase Logística', type: 'program_status', sections: [{ title: 'Resumen de Impacto', content_template: 'Horas ahorradas/mes: **{{hours}}h**\nErrores P0: **{{errors}}**', order: 1 }] }, ACTOR);
    GeneratedReportService.generate({ template_id: rt1.id, variables: { hours: '140', errors: '0' }, format: 'markdown', program_id: p1.id }, ACTOR);

    MetricRecordService.create({ metric_definition_id: m_vel.id, program_id: p1.id, team_id: null, source_id: s_erp.id, value: 12 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_defects.id, program_id: p1.id, team_id: null, source_id: s_erp.id, value: 0 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_adopt.id, program_id: p1.id, team_id: null, source_id: s_n8n.id, value: 94 }, ACTOR);

    // ================================================================
    // PROGRAM 2: FerreMax Distribución PyME (Critical / At-Risk Track)
    // ================================================================
    const p2 = ProgramService.create(
        {
            name: 'Portal Pedidos B2B & Cobranza — FerreMax Distribución PyME',
            description: 'Digitalización de pedidos mayoristas y conciliación de pagos para distribuidora pyme (~55 empleados).',
            start_date: daysFromNow(-60),
            end_date: daysFromNow(150),
        },
        ACTOR
    );

    const t2_web = TeamService.create(
        { program_id: p2.id, name: 'Squad Portal B2B', technical_area: 'React, Catálogo, UX', capacity_notes: '2 Frontend Engineers' },
        ACTOR
    );
    const t2_fin = TeamService.create(
        { program_id: p2.id, name: 'Squad Integración ERP & Pagos', technical_area: 'APIs Bancarias, Conciliación', capacity_notes: '2 Backend Engineers' },
        ACTOR
    );

    TeamMemberService.create({ name: 'Carlos Mendoza', team_id: t2_fin.id, role: 'Director Finanzas (Cliente)' }, ACTOR);
    TeamMemberService.create({ name: 'Elena Vargas', team_id: t2_web.id, role: 'Delivery Lead' }, ACTOR);

    const i2_1 = InitiativeService.create(
        { title: 'Alta y Autenticación Clientes B2B', description: 'Acceso seguro por distribuidor con tarifas asignadas.', team_id: t2_fin.id, program_id: p2.id, start_date: daysFromNow(-55), end_date: daysFromNow(-20), status: 'completed', criticality: 'high' },
        ACTOR
    );
    const i2_2 = InitiativeService.create(
        { title: 'Sincronización Precios & Stock ERP', description: 'Conector en tiempo real con inventario local.', team_id: t2_fin.id, program_id: p2.id, start_date: daysFromNow(-15), end_date: daysFromNow(25), status: 'blocked', criticality: 'high' },
        ACTOR
    );
    const i2_3 = InitiativeService.create(
        { title: 'Flujo de Carrito y Facturación Automática', description: 'Emisión automática de pedido y cobranza.', team_id: t2_web.id, program_id: p2.id, start_date: daysFromNow(30), end_date: daysFromNow(80), status: 'planned', criticality: 'high' },
        ACTOR
    );

    DependencyService.create({ source_initiative_id: i2_1.id, target_initiative_id: i2_2.id, dependency_type: 'blocks', notes: 'Requiere identidad de cliente activa.' }, ACTOR);
    DependencyService.create({ source_initiative_id: i2_2.id, target_initiative_id: i2_3.id, dependency_type: 'blocks', notes: 'No se puede habilitar carrito sin catálogo sincronizado.' }, ACTOR);

    RiskService.create(
        { program_id: p2.id, title: 'Retraso en certificación bancaria de pagos', description: 'Aprobación del proveedor bancario bloqueando conciliación automática.', category: 'compliance', probability: 5, impact: 5, detectability: 5, owner: 'Carlos Mendoza' },
        ACTOR
    );

    const n2_b2b = ArchNodeService.create({ program_id: p2.id, name: 'Portal Pedidos B2B', type: 'frontend', description: 'Interfaz web para clientes mayoristas', owner_team_id: t2_web.id, tags: ['b2b', 'portal'] }, ACTOR);
    const n2_erp = ArchNodeService.create({ program_id: p2.id, name: 'Conector ERP Stock', type: 'service', description: 'Sincronización de tarifas e inventario', owner_team_id: t2_fin.id, tags: ['erp', 'sync'], critical: true }, ACTOR);
    const n2_bank = ArchNodeService.create({ program_id: p2.id, name: 'API Conciliación Bancaria', type: 'external', description: 'Validación de transferencias', owner_team_id: null, tags: ['payments'] }, ACTOR);

    ArchEdgeService.create({ program_id: p2.id, source_node_id: n2_b2b.id, target_node_id: n2_erp.id, edge_type: 'sync_call', description: 'Consulta precios y stock' }, ACTOR);
    ArchEdgeService.create({ program_id: p2.id, source_node_id: n2_erp.id, target_node_id: n2_bank.id, edge_type: 'async_event', description: 'Conciliación de cobros' }, ACTOR);

    const adr2 = ADRService.create(
        { program_id: p2.id, title: 'Caché intermedia para ERP legacy sin webhooks', context: 'El ERP actual de FerreMax no tolera más de 15 consultas/min.', decision: 'Introducir sincronización incremental cada 5 minutos en PostgreSQL.', consequences: 'Reduce riesgo de caída del ERP pero exige control de stock reservado.', tags: ['erp', 'performance'] },
        ACTOR
    );
    ADRService.update(adr2.id, { status: 'proposed' }, ACTOR);

    const rel2 = ReleaseService.create(
        { program_id: p2.id, name: 'Piloto Portal B2B + Cobranza', version: 'v0.5.0-Beta', target_date: daysFromNow(90), description: 'Piloto con los 10 distribuidores principales.', is_mandatory: true },
        ACTOR
    );
    const cr2_sec = CriterionService.create({ release_id: rel2.id, name: 'Certificación API Bancaria', description: 'Validación formal de sandbox y seguridad.', category: 'security', required: true }, ACTOR);
    EvaluationService.evaluate({ criterion_id: cr2_sec.id, release_id: rel2.id, result: 'fail', evidence: 'Pendiente firma de homologación bancaria.' }, ACTOR);

    StakeholderGroupService.create({ program_id: p2.id, name: 'Comité FerreMax', audience_type: 'management', members: ['finanzas@ferremax-pyme.example'] }, ACTOR);
    CommTemplateService.create({ program_id: p2.id, name: 'Alerta de Bloqueo Crítico', type: 'incident_report', audience_type: 'management', subject_template: 'Bloqueo en {{program}}', body_template: 'Detalle: {{detail}}' }, ACTOR);

    MetricRecordService.create({ metric_definition_id: m_vel.id, program_id: p2.id, team_id: null, source_id: s_erp.id, value: 3 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_defects.id, program_id: p2.id, team_id: null, source_id: s_erp.id, value: 8 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_adopt.id, program_id: p2.id, team_id: null, source_id: s_erp.id, value: 62 }, ACTOR);

    // ================================================================
    // PROGRAM 3: Consultoría Vértice PyME (Pending Launch / Yellow Track + n8n Flow)
    // ================================================================
    const p3 = ProgramService.create(
        {
            name: 'Automatización Documental & Intake — Consultoría Vértice PyME',
            description: 'Triage omnicanal, OCR y clasificación con IA local/anonimizada para reducir cuellos de botella en servicios profesionales.',
            start_date: daysFromNow(-45),
            end_date: daysFromNow(140),
        },
        ACTOR
    );

    const t3_auto = TeamService.create(
        { program_id: p3.id, name: 'Escuadrón Automatización n8n & IA', technical_area: 'n8n, FastAPI, Gemini + PII Vault', capacity_notes: '3 Automation Engineers' },
        ACTOR
    );

    TeamMemberService.create({ name: 'Demo Admin', team_id: t3_auto.id, role: 'AI Process Architect' }, ACTOR);
    TeamMemberService.create({ name: 'Sofía Herrera', team_id: t3_auto.id, role: 'n8n Automation Engineer' }, ACTOR);
    TeamMemberService.create({ name: 'Martín Delgado', team_id: t3_auto.id, role: 'Managing Partner (Cliente)' }, ACTOR);

    // Architecture (11-node n8n workflow map)
    const n_imap = ArchNodeService.create({ program_id: p3.id, name: 'IMAP Email Trigger', type: 'external', description: 'Listens for incoming client inquiries via email', owner_team_id: null, tags: ['trigger', 'email'] }, ACTOR);
    const n_drive_trig = ArchNodeService.create({ program_id: p3.id, name: 'Google Drive Trigger', type: 'external', description: 'Listens for newly uploaded client documents', owner_team_id: null, tags: ['trigger', 'drive'] }, ACTOR);
    const n_ocr = ArchNodeService.create({ program_id: p3.id, name: 'FastAPI OCR + PII Vault', type: 'service', description: 'Extracts text and anonymizes PII before LLM call', owner_team_id: t3_auto.id, tags: ['processing', 'ocr', 'pii'] }, ACTOR);
    const n_ai = ArchNodeService.create({ program_id: p3.id, name: 'Gemini Analyst (Redacted)', type: 'service', description: 'Classifies anonymized intake and recommends routing', owner_team_id: t3_auto.id, tags: ['ai', 'gemini'] }, ACTOR);
    const n_router = ArchNodeService.create({ program_id: p3.id, name: 'Router n8n', type: 'service', description: 'Deterministic logic gateway', owner_team_id: t3_auto.id, tags: ['logic', 'router'], critical: true }, ACTOR);
    const n_drive_search = ArchNodeService.create({ program_id: p3.id, name: 'Google Drive (Search Folder)', type: 'service', description: 'Finds client expediente folder', owner_team_id: t3_auto.id, tags: ['drive', 'storage'] }, ACTOR);
    const n_drive_upload = ArchNodeService.create({ program_id: p3.id, name: 'Google Drive (Upload File)', type: 'service', description: 'Archives classified document', owner_team_id: t3_auto.id, tags: ['drive', 'storage'] }, ACTOR);
    const n_if = ArchNodeService.create({ program_id: p3.id, name: 'IF (Check Urgency)', type: 'service', description: 'Checks SLA deadlines and escalation rules', owner_team_id: t3_auto.id, tags: ['logic', 'sla'] }, ACTOR);
    const n_slack_alert = ArchNodeService.create({ program_id: p3.id, name: 'Slack / Telegram (Urgent Alert)', type: 'external', description: 'Immediate escalation notification', owner_team_id: null, tags: ['notification'] }, ACTOR);
    const n_slack_info = ArchNodeService.create({ program_id: p3.id, name: 'Slack / Email (Standard Log)', type: 'external', description: 'Standard routing confirmation', owner_team_id: null, tags: ['notification'] }, ACTOR);
    const n_gcal = ArchNodeService.create({ program_id: p3.id, name: 'Google Calendar (SLA Deadline)', type: 'external', description: 'Creates mandatory SLA calendar event', owner_team_id: null, tags: ['scheduling', 'calendar'] }, ACTOR);

    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_imap.id, target_node_id: n_ocr.id, edge_type: 'async_event', description: 'On new email' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_drive_trig.id, target_node_id: n_ocr.id, edge_type: 'async_event', description: 'On new file' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_ocr.id, target_node_id: n_ai.id, edge_type: 'data_flow', description: 'PII-redacted text' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_ai.id, target_node_id: n_router.id, edge_type: 'data_flow', description: 'Structured triage JSON' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_router.id, target_node_id: n_drive_search.id, edge_type: 'sync_call', description: 'Find Client' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_router.id, target_node_id: n_if.id, edge_type: 'sync_call', description: 'Urgency?' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_drive_search.id, target_node_id: n_drive_upload.id, edge_type: 'data_flow', description: 'Folder ID' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_if.id, target_node_id: n_slack_alert.id, edge_type: 'async_event', description: 'True (Urgent)' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_if.id, target_node_id: n_slack_info.id, edge_type: 'async_event', description: 'False (Standard)' }, ACTOR);
    ArchEdgeService.create({ program_id: p3.id, source_node_id: n_slack_alert.id, target_node_id: n_gcal.id, edge_type: 'sync_call', description: 'Create deadline' }, ACTOR);

    // Initiatives (relative dates so no accidental overdue)
    const i3_1 = InitiativeService.create(
        { title: 'Despliegue Intake Omnicanal + Firewall PII', description: 'Captura de solicitudes y anonimización previa a Gemini (Fase 1).', team_id: t3_auto.id, program_id: p3.id, start_date: daysFromNow(-20), end_date: daysFromNow(25), status: 'in_progress', criticality: 'high' },
        ACTOR
    );
    const i3_2 = InitiativeService.create(
        { title: 'Estandarización 50 Plantillas Inteligentes', description: 'Generación documental automatizada (Fase 2).', team_id: t3_auto.id, program_id: p3.id, start_date: daysFromNow(30), end_date: daysFromNow(85), status: 'planned', criticality: 'high' },
        ACTOR
    );
    InitiativeService.create(
        { title: 'Capacitación Equipo Operativo y Socios', description: 'Adopción y guías rápidas del nuevo flujo.', team_id: t3_auto.id, program_id: p3.id, start_date: daysFromNow(90), end_date: daysFromNow(120), status: 'planned', criticality: 'medium' },
        ACTOR
    );

    DependencyService.create({ source_initiative_id: i3_1.id, target_initiative_id: i3_2.id, dependency_type: 'blocks', notes: 'Requiere validación de Política de Privacidad (Legal).' }, ACTOR);

    // Health Metrics (valid enums!)
    MetricRecordService.create({ metric_definition_id: m_resp.id, program_id: p3.id, team_id: null, source_id: s_n8n.id, value: 3.5 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_uptime.id, program_id: p3.id, team_id: null, source_id: s_n8n.id, value: 99.95 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_adopt.id, program_id: p3.id, team_id: null, source_id: s_n8n.id, value: 85 }, ACTOR);
    MetricRecordService.create({ metric_definition_id: m_vel.id, program_id: p3.id, team_id: null, source_id: s_n8n.id, value: 8 }, ACTOR);

    // Risks with active mitigations (so no unmitigated High risk orange override)
    const r3_1 = RiskService.create(
        { program_id: p3.id, title: 'Resistencia al cambio en equipo operativo', description: 'Adopción lenta de nuevos flujos automatizados.', category: 'organizational', probability: 3, impact: 4, detectability: 4, owner: 'Martín Delgado' },
        ACTOR
    );
    const mit1 = MitigationService.create({ risk_id: r3_1.id, title: 'Sesiones de onboarding y sponsor ejecutivo', description: 'Talleres prácticos por rol', due_date: daysFromNow(20), assignee: 'Martín Delgado' }, ACTOR);
    MitigationService.updateStatus(mit1.id, 'in_progress', ACTOR);
    RiskService.update(r3_1.id, { status: 'mitigating' }, ACTOR);

    const r3_2 = RiskService.create(
        { program_id: p3.id, title: 'Límites de cuota en APIs de mensajería y LLM', description: 'Posible throttling durante picos de ingesta.', category: 'technical', probability: 3, impact: 4, detectability: 3, owner: 'Sofía Herrera' },
        ACTOR
    );
    const mit2 = MitigationService.create({ risk_id: r3_2.id, title: 'Rate limiter local + cola de reintentos n8n', description: 'Control 10 RPM y backoff exponencial', due_date: daysFromNow(15), assignee: 'Sofía Herrera' }, ACTOR);
    MitigationService.updateStatus(mit2.id, 'in_progress', ACTOR);
    RiskService.update(r3_2.id, { status: 'mitigating' }, ACTOR);

    // ADR (valid statuses!)
    const adr3 = ADRService.create(
        { program_id: p3.id, title: 'n8n Self-Hosted + Anonimización PII previa a Gemini', decision: 'Usar n8n local y bóveda PII reversible en FastAPI antes de invocar Gemini.', context: 'Las pymes de servicios manejan datos personales y fiscales regulados por GDPR/LFPDPPP.', consequences: 'Cero exposición de PII en la nube y costo de infraestructura de $0.', tags: ['n8n', 'privacy', 'gemini'] },
        ACTOR
    );
    ADRService.update(adr3.id, { status: 'accepted' }, ACTOR);
    ADRCommentService.create({ adr_id: adr3.id, content: 'Aprobado formalmente tras pruebas de redacción PII reversible.' }, ACTOR);

    // Release Go/No-Go (valid categories, status 'ready' = Pending Launch)
    const rel3 = ReleaseService.create(
        { program_id: p3.id, name: 'Triage Documental Fase 1', version: 'v1.0.0', target_date: daysFromNow(25), description: 'Liberación del flujo omnicanal de clasificación.', is_mandatory: true },
        ACTOR
    );
    const cr_pii = CriterionService.create({ release_id: rel3.id, name: 'Auditoría de Anonimización PII', description: 'Cero fugas de datos confidenciales hacia LLM.', category: 'security', required: true }, ACTOR);
    const cr_uat = CriterionService.create({ release_id: rel3.id, name: 'Aprobación UAT Dirección', description: 'Conformidad del cliente sobre flujo en staging.', category: 'approval', required: true }, ACTOR);
    EvaluationService.evaluate({ criterion_id: cr_pii.id, release_id: rel3.id, result: 'pass', evidence: 'Suite de tests EgressGuard aprobada al 100%.' }, ACTOR);
    EvaluationService.evaluate({ criterion_id: cr_uat.id, release_id: rel3.id, result: 'pass', evidence: 'Aprobado en demostración de staging.' }, ACTOR);
    ReleaseService.updateStatus(rel3.id, 'ready', ACTOR);

    // Communication & Reports (valid enums!)
    const sg_clevel = StakeholderGroupService.create({ program_id: p3.id, name: 'Dirección & Socios Vértice', audience_type: 'executive', members: ['direccion@vertice-pyme.example'] }, ACTOR);
    StakeholderGroupService.create({ program_id: p3.id, name: 'Equipo Operativo Vértice', audience_type: 'management', members: ['operaciones@vertice-pyme.example'] }, ACTOR);

    const ct_exec = CommTemplateService.create(
        { program_id: p3.id, name: 'Resumen Semanal de Progreso', type: 'status_update', audience_type: 'executive', subject_template: 'Avance Automatización Vértice', body_template: 'Índice OPI-T actual: {{OPI_score}}/100' },
        ACTOR
    );
    const ev3 = CommEventService.generate({ template_id: ct_exec.id, stakeholder_group_id: sg_clevel.id, variables: { OPI_score: '92' }, program_id: p3.id }, ACTOR);
    CommEventService.markSent(ev3.id, ACTOR);

    CommTemplateService.create(
        { program_id: p3.id, name: 'Guía Rápida de Lanzamiento', type: 'milestone_announcement', audience_type: 'management', subject_template: 'Nuevo Flujo Activo', body_template: 'Consulta la guía operativa en el portal.' },
        ACTOR
    );

    const re_audit = ReportTemplateService.create(
        { program_id: p3.id, name: 'Auditoría de Cierre de Fase', type: 'program_status', sections: [{ title: 'Resultados Clave', content_template: '- **Horas ahorradas/mes:** {{hours}}h\n- **OPI-T:** {{opi}}\n- **Riesgos mitigados:** {{risk}}', order: 1 }] },
        ACTOR
    );
    GeneratedReportService.generate({ template_id: re_audit.id, variables: { hours: '120', opi: '92', risk: '100%' }, format: 'markdown', program_id: p3.id }, ACTOR);
}
