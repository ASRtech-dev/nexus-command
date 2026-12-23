from __future__ import annotations

import logging
import uuid
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.models import (
    AuditEvent,
    BusinessProcess,
    Client,
    Contact,
    ImmutableExecReport,
    Program,
    User,
)
from app.services.graph_engine import analyze_process_graph
from app.services.report_pdf import compute_report_hash

logger = logging.getLogger(__name__)

DEMO_USER_EMAIL = "admin@nexuscommand.local"
DEMO_USER_NAME = "Demo Admin"
DEMO_USER_PASSWORD = "NexusDemo2026!"  # noqa: S105  # Local development seed account only
DEMO_CLIENT_NAMES: frozenset[str] = frozenset(
    {
        "TransNorte Logística PyME",
        "FerreMax Distribución PyME",
        "Consultoría Vértice PyME",
    }
)


def _iso_offset(days: int) -> str:
    return (date.today() + timedelta(days=days)).isoformat()


async def seed_initial_data(
    db: AsyncSession, *, only_missing_demo: bool = False, settings: Settings | None = None
) -> None:
    """Idempotently seed the first admin plus the demo portfolio (or the operator's own company).

    The setup wizard supplies NEXUS_ADMIN_* and NEXUS_COMPANY_NAME. They only matter while the
    users and clients tables are empty, so changing them later never alters an existing account.
    """
    settings = settings or get_settings()
    admin_email = settings.nexus_admin_email.strip().lower()
    admin_password = settings.nexus_admin_password
    custom_admin = bool(admin_email and admin_password)
    # 1. Seed default consultant user if users table is empty
    user_count = (await db.execute(select(func.count(User.id)))).scalar_one()
    if user_count == 0:
        db.add(
            User(
                id=uuid.uuid4(),
                email=admin_email if custom_admin else DEMO_USER_EMAIL,
                full_name=(settings.nexus_admin_name.strip() or "Administrator")
                if custom_admin
                else DEMO_USER_NAME,
                hashed_password=hash_password(
                    admin_password if custom_admin else DEMO_USER_PASSWORD
                ),
                role="admin",
                is_active=True,
            )
        )
        await db.flush()
        logger.info("Seeded first admin user (%s).", "custom" if custom_admin else "demo")

    # 2. Seed generalist SME portfolio if empty (or restore missing demo accounts on demo reset)
    existing_names = set((await db.execute(select(Client.name))).scalars().all())
    if not only_missing_demo and existing_names:
        await db.commit()
        return
    if not only_missing_demo and not settings.seed_demo_data:
        # Sign-in needs a company, so an installation without demo data starts with the operator's.
        name = settings.nexus_company_name.strip() or "My Company"
        db.add(Client(id=uuid.uuid4(), name=name, lifecycle_stage="active"))
        await db.commit()
        logger.info("Seeded the operator's own company; demo portfolio skipped.")
        return

    c1_exists = "TransNorte Logística PyME" in existing_names
    c2_exists = "FerreMax Distribución PyME" in existing_names
    c3_exists = "Consultoría Vértice PyME" in existing_names
    if c1_exists and c2_exists and c3_exists:
        await db.commit()
        return

    c1 = Client(
        id=uuid.uuid4(),
        name="TransNorte Logística PyME",
        industry="Logistics & Fleet Operations",
        company_size="50-100",
        country="ES",
        lifecycle_stage="retainer",
        hourly_rate_baseline=32.0,
        monthly_retainer=2400.0,
        tech_stack=["ERP Local", "n8n", "WhatsApp Business", "Google Sheets"],
        pii_blocklist=["TransNorte Logística", "TransNorte", "Proyecto RutaCero"],
        notes="Flota regional (~60 vehículos). Fase 1 de despacho automatizado operando en verde.",
    )
    c2 = Client(
        id=uuid.uuid4(),
        name="FerreMax Distribución PyME",
        industry="B2B Wholesale & Distribution",
        company_size="40-80",
        country="MX",
        lifecycle_stage="active",
        hourly_rate_baseline=28.0,
        monthly_retainer=1800.0,
        tech_stack=["ERP Legacy", "Portal B2B", "SPEI Banking API", "Excel"],
        pii_blocklist=["FerreMax Distribución", "FerreMax"],
        notes="Digitalización de pedidos mayoristas y conciliación bancaria automática.",
    )
    c3 = Client(
        id=uuid.uuid4(),
        name="Consultoría Vértice PyME",
        industry="Professional & Advisory Services",
        company_size="15-40",
        country="ES",
        lifecycle_stage="active",
        hourly_rate_baseline=48.0,
        monthly_retainer=2200.0,
        tech_stack=["IMAP Email", "Google Drive", "n8n Self-Hosted", "Slack", "Google Calendar"],
        pii_blocklist=["Consultoría Vértice", "Vértice PyME"],
        notes="Automatización documental omnicanal con anonimización PII obligatoria previa a Gemini.",
    )
    new_clients = []
    if not c1_exists:
        new_clients.append(c1)
    if not c2_exists:
        new_clients.append(c2)
    if not c3_exists:
        new_clients.append(c3)
    db.add_all(new_clients)
    await db.flush()

    # Contacts per SME
    new_contacts = []
    if not c1_exists:
        new_contacts.extend(
            [
                Contact(
                    client_id=c1.id,
                    full_name="Roberto Morales",
                    title="Operations Director",
                    stakeholder_role="sponsor",
                    email="rmorales@transnorte-pyme.example",
                    phone="+34 612 000 101",
                ),
                Contact(
                    client_id=c1.id,
                    full_name="Laura Gómez",
                    title="Dispatch Coordinator",
                    stakeholder_role="champion",
                    email="lgomez@transnorte-pyme.example",
                    phone="+34 612 000 102",
                ),
            ]
        )
    if not c2_exists:
        new_contacts.append(
            Contact(
                client_id=c2.id,
                full_name="Carlos Mendoza",
                title="Finance Director",
                stakeholder_role="blocker",
                email="cmendoza@ferremax-pyme.example",
                phone="+52 55 1000 201",
                notes="Requiere validación bancaria antes de activar cobranza automática.",
            )
        )
    if not c3_exists:
        new_contacts.extend(
            [
                Contact(
                    client_id=c3.id,
                    full_name="Martín Delgado",
                    title="Managing Partner",
                    stakeholder_role="sponsor",
                    email="mdelgado@vertice-pyme.example",
                    phone="+34 622 000 301",
                ),
                Contact(
                    client_id=c3.id,
                    full_name="Sofía Herrera",
                    title="Operations Manager",
                    stakeholder_role="technical_owner",
                    email="sherrera@vertice-pyme.example",
                    phone="+34 622 000 302",
                ),
            ]
        )
    db.add_all(new_contacts)

    # Programs linked to Clients
    p1 = Program(
        client_id=c1.id,
        name="Automatización Operativa — TransNorte Logística PyME",
        description="Rediseño Lean de despacho y ruteo automático.",
        start_date=_iso_offset(-120),
        end_date=_iso_offset(60),
        status="completed",
    )
    p2 = Program(
        client_id=c2.id,
        name="Portal Pedidos B2B & Cobranza — FerreMax Distribución PyME",
        description="Digitalización de pedidos mayoristas y conciliación de cobros.",
        start_date=_iso_offset(-60),
        end_date=_iso_offset(150),
        status="active",
    )
    p3 = Program(
        client_id=c3.id,
        name="Automatización Documental & Intake — Consultoría Vértice PyME",
        description="Triage omnicanal, OCR y clasificación con IA anonimizada.",
        start_date=_iso_offset(-45),
        end_date=_iso_offset(140),
        status="pending_launch",
    )
    new_programs = []
    if not c1_exists:
        new_programs.append(p1)
    if not c2_exists:
        new_programs.append(p2)
    if not c3_exists:
        new_programs.append(p3)
    db.add_all(new_programs)
    await db.flush()

    # Business Processes with embedded graph JSONB + initial NetworkX analysis
    proc1_nodes = [
        {"id": "erp_order", "name": "ERP New Order Webhook", "type": "external", "role_lane": "ERP", "duration_min": 1, "wait_min": 0},
        {"id": "n8n_router", "name": "n8n Dispatch Router", "type": "service", "role_lane": "Automation", "duration_min": 2, "wait_min": 1, "critical": True},
        {"id": "route_opt", "name": "Route Consolidation", "type": "service", "role_lane": "Operations", "duration_min": 6, "wait_min": 5},
        {"id": "driver_sms", "name": "Driver SMS / WhatsApp", "type": "external", "role_lane": "Drivers", "duration_min": 1, "wait_min": 0},
    ]
    proc1_edges = [
        {"source": "erp_order", "target": "n8n_router", "edge_type": "async_event"},
        {"source": "n8n_router", "target": "route_opt", "edge_type": "sync_call"},
        {"source": "route_opt", "target": "driver_sms", "edge_type": "async_event"},
    ]

    proc2_nodes = [
        {"id": "email_order", "name": "Email / WhatsApp Order", "type": "external", "role_lane": "Customer", "duration_min": 5, "wait_min": 45},
        {"id": "manual_excel", "name": "Manual Re-key to Excel", "type": "frontend", "role_lane": "Sales Admin", "duration_min": 18, "wait_min": 90, "critical": True},
        {"id": "erp_stock", "name": "Manual ERP Stock Check", "type": "database", "role_lane": "Warehouse", "duration_min": 12, "wait_min": 60},
        {"id": "bank_reconcile", "name": "Manual Bank Reconciliation", "type": "service", "role_lane": "Finance", "duration_min": 25, "wait_min": 180, "critical": True},
    ]
    proc2_edges = [
        {"source": "email_order", "target": "manual_excel", "edge_type": "data_flow"},
        {"source": "manual_excel", "target": "erp_stock", "edge_type": "sync_call"},
        {"source": "erp_stock", "target": "bank_reconcile", "edge_type": "data_flow"},
    ]

    proc3_nodes = [
        {"id": "imap_trig", "name": "IMAP Email Trigger", "type": "external", "role_lane": "Intake", "duration_min": 0.5, "wait_min": 0},
        {"id": "drive_trig", "name": "Google Drive Trigger", "type": "external", "role_lane": "Intake", "duration_min": 0.5, "wait_min": 0},
        {"id": "ocr_pii", "name": "FastAPI OCR + PII Vault", "type": "service", "role_lane": "Privacy API", "duration_min": 2.0, "wait_min": 0.5, "critical": True},
        {"id": "gemini_triage", "name": "Gemini Analyst (Redacted)", "type": "service", "role_lane": "AI Engine", "duration_min": 1.5, "wait_min": 0.5},
        {"id": "n8n_switch", "name": "Router n8n", "type": "service", "role_lane": "Automation", "duration_min": 0.5, "wait_min": 0, "critical": True},
        {"id": "drive_search", "name": "Drive Search Folder", "type": "service", "role_lane": "Storage", "duration_min": 0.5, "wait_min": 0},
        {"id": "drive_upload", "name": "Drive Upload File", "type": "database", "role_lane": "Storage", "duration_min": 0.5, "wait_min": 0},
        {"id": "if_urgency", "name": "IF Check Urgency", "type": "service", "role_lane": "Automation", "duration_min": 0.5, "wait_min": 0},
        {"id": "slack_urgent", "name": "Slack / Telegram Urgent", "type": "external", "role_lane": "Notifications", "duration_min": 0.5, "wait_min": 0},
        {"id": "slack_info", "name": "Slack Standard Log", "type": "external", "role_lane": "Notifications", "duration_min": 0.5, "wait_min": 0},
        {"id": "gcal_sla", "name": "Google Calendar SLA", "type": "external", "role_lane": "Scheduling", "duration_min": 0.5, "wait_min": 0},
    ]
    proc3_edges = [
        {"source": "imap_trig", "target": "ocr_pii", "edge_type": "async_event"},
        {"source": "drive_trig", "target": "ocr_pii", "edge_type": "async_event"},
        {"source": "ocr_pii", "target": "gemini_triage", "edge_type": "data_flow"},
        {"source": "gemini_triage", "target": "n8n_switch", "edge_type": "data_flow"},
        {"source": "n8n_switch", "target": "drive_search", "edge_type": "sync_call"},
        {"source": "n8n_switch", "target": "if_urgency", "edge_type": "sync_call"},
        {"source": "drive_search", "target": "drive_upload", "edge_type": "data_flow"},
        {"source": "if_urgency", "target": "slack_urgent", "edge_type": "async_event"},
        {"source": "if_urgency", "target": "slack_info", "edge_type": "async_event"},
        {"source": "slack_urgent", "target": "gcal_sla", "edge_type": "sync_call"},
    ]

    bp1 = BusinessProcess(
        client_id=c1.id,
        program_id=p1.id,
        name="Despacho Automático de Flota (To-Be)",
        department="Logistics",
        description="Flujo automatizado desde ERP a asignación de rutas y aviso a choferes.",
        status="automated",
        volume_per_month=450,
        avg_process_time_min=10.0,
        avg_wait_time_min=6.0,
        error_rate_pct=0.8,
        hourly_rate=32.0,
        automation_tier="AUTOMATE_DETERMINISTIC",
        graph_nodes=proc1_nodes,
        graph_edges=proc1_edges,
        last_analysis=analyze_process_graph(
            nodes=proc1_nodes,
            edges=proc1_edges,
            volume_per_month=450,
            fallback_process_time_min=10.0,
            fallback_wait_time_min=6.0,
            hourly_rate=32.0,
        ),
    )
    bp2 = BusinessProcess(
        client_id=c2.id,
        program_id=p2.id,
        name="Recepción de Pedidos Mayoristas y Conciliación (As-Is)",
        department="Sales & Finance",
        description="Proceso manual actual con alta re-digitación en Excel y esperas de validación bancaria.",
        status="as_is",
        volume_per_month=280,
        avg_process_time_min=60.0,
        avg_wait_time_min=375.0,
        error_rate_pct=14.5,
        hourly_rate=28.0,
        automation_tier="HUMAN_IN_THE_LOOP",
        graph_nodes=proc2_nodes,
        graph_edges=proc2_edges,
        last_analysis=analyze_process_graph(
            nodes=proc2_nodes,
            edges=proc2_edges,
            volume_per_month=280,
            fallback_process_time_min=60.0,
            fallback_wait_time_min=375.0,
            hourly_rate=28.0,
        ),
    )
    bp3 = BusinessProcess(
        client_id=c3.id,
        program_id=p3.id,
        name="Triage Documental Omnicanal con Firewall PII (To-Be)",
        department="Client Intake",
        description="Ingesta por email/Drive, OCR + anonimización PII en FastAPI y ruteo inteligente en n8n.",
        status="to_be_designed",
        volume_per_month=320,
        avg_process_time_min=7.5,
        avg_wait_time_min=1.0,
        error_rate_pct=1.2,
        hourly_rate=48.0,
        automation_tier="AUTOMATE_AI_AGENT",
        graph_nodes=proc3_nodes,
        graph_edges=proc3_edges,
        last_analysis=analyze_process_graph(
            nodes=proc3_nodes,
            edges=proc3_edges,
            volume_per_month=320,
            fallback_process_time_min=7.5,
            fallback_wait_time_min=1.0,
            hourly_rate=48.0,
        ),
    )
    new_bps = []
    if not c1_exists:
        new_bps.append(bp1)
    if not c2_exists:
        new_bps.append(bp2)
    if not c3_exists:
        new_bps.append(bp3)
    db.add_all(new_bps)
    await db.flush()

    if not c3_exists:
        # Initial SHA-256 Sealed Executive Report (SOP 04)
        sample_md = (
            "# Executive Process & Automation Audit — Consultoría Vértice PyME\n\n"
            "## 1. Transformation Summary\n"
            "Omni-channel intake automation reduces average triage lead time from **45 min** "
            "to **< 4 min** while preserving **zero cloud PII exposure** via the local FastAPI "
            "Reversible PII Vault.\n\n"
            "## 2. Quantified Impact\n"
            "| Metric | As-Is Baseline | To-Be Target | Delta |\n"
            "| --- | --- | --- | --- |\n"
            "| Lead Response Time | 45 min | 3.5 min | -92% |\n"
            "| Monthly Manual Effort | 160 hrs | 40 hrs | **120 hrs saved/mo** |\n"
            "| Automation Uptime | N/A | 99.95% | Verified |\n\n"
            "## 3. Governance Verdict\n"
            "> All mandatory PII Security and UAT criteria passed. "
            "Ready for controlled n8n activation."
        )
        opi_snapshot = {
            "opi_t_score": 92,
            "status": "pending_launch",
            "dcs": 25,
            "active_circuit_breakers": 0,
            "monthly_hours_saved": 120,
        }
        digest = compute_report_hash(
            client_id=str(c3.id),
            title="Phase 1 Executive Audit — Consultoría Vértice PyME",
            report_type="program_status",
            content_markdown=sample_md,
            opi_snapshot=opi_snapshot,
        )
        rep_id = uuid.uuid4()
        db.add(
            ImmutableExecReport(
                id=rep_id,
                client_id=c3.id,
                program_id=p3.id,
                title="Phase 1 Executive Audit — Consultoría Vértice PyME",
                report_type="program_status",
                content_markdown=sample_md,
                opi_snapshot=opi_snapshot,
                snapshot_hash=digest,
                created_by=DEMO_USER_NAME,
            )
        )
        db.add(
            AuditEvent(
                entity_type="immutable_exec_report",
                entity_id=str(rep_id),
                action="sealed",
                actor="system:seed",
                payload={"snapshot_hash": digest, "client": c3.name},
            )
        )
    await db.commit()
    logger.info("Seeded generalist SME CRM portfolio (3 clients, 3 processes, 1 sealed report).")
