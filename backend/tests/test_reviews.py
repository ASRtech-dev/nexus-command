"""Role-based review rounds: routing, staged dispatch, single-use links and HITL sign-off."""

import secrets
from datetime import timedelta

import httpx
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.api.v1.endpoints import reviews as reviews_module
from app.core.config import Settings, get_settings
from app.core.security import hash_password
from app.db.models import Client, CompanyAccess, Contact, User
from app.db.models.immutable_report import AuditEvent
from app.db.models.review import ReviewAssignment
from app.db.session import get_db
from app.main import create_app
from app.services.circuit_breakers import encode_webhook_body, sign_nexus_payload
from app.services.review_routing import route_contact


def test_routing_rules_follow_title_then_role() -> None:
    assert [t.task_type for t in route_contact("Order Desk Lead / Subject Matter Expert",
                                               "champion")] == ["analyse", "modify"]
    assert [t.task_type for t in route_contact("Operations Manager / Process Owner",
                                               "sponsor")] == ["validate"]
    assert [t.task_type for t in route_contact("General Manager / Sign-off Approver",
                                               "sponsor")] == ["accept"]
    assert route_contact("Finance Director", "blocker") == []
    assert [t.task_type for t in route_contact("", "technical_owner")] == ["modify"]


@pytest.fixture
def sent_links(monkeypatch: pytest.MonkeyPatch) -> dict[str, list[str]]:
    """Replace the n8n hand-off: mint the link exactly like production, keep it for the test."""
    links: dict[str, list[str]] = {}

    async def fake_send(row, *, contact, report, company, settings):
        token = secrets.token_urlsafe(32)
        row.token_sha256 = reviews_module._hash_token(token)
        row.token_expires_at = reviews_module._now() + timedelta(days=settings.review_link_ttl_days)
        links.setdefault(contact.email, []).append(token)
        return True, "Handed to fake n8n.", f"http://app/review/{token}"

    monkeypatch.setattr(reviews_module, "_send_to_n8n", fake_send)
    return links


async def test_review_round_runs_stage_by_stage_with_single_use_links(
    db_session: AsyncSession,
    test_settings: Settings,
    sent_links: dict[str, list[str]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    password = "Synthetic-review-password"
    consultant = User(email="rev-consultant@example.test", full_name="Consultant",
                      hashed_password=hash_password(password), role="consultant")
    company = Client(name="Review Co")
    db_session.add_all([consultant, company])
    await db_session.flush()
    db_session.add(CompanyAccess(user_id=consultant.id, client_id=company.id))
    db_session.add_all([
        Contact(client_id=company.id, full_name="Sam Expert", email="sam@review.example",
                title="Subject Matter Expert", stakeholder_role="champion"),
        Contact(client_id=company.id, full_name="Olga Owner", email="olga@review.example",
                title="Process Owner", stakeholder_role="sponsor"),
        Contact(client_id=company.id, full_name="Gene Approver", email="gene@review.example",
                title="Sign-off Approver", stakeholder_role="sponsor"),
        Contact(client_id=company.id, full_name="Outside Person", email="x@gmail.com",
                title="Specialist", stakeholder_role="end_user"),
    ])
    await db_session.commit()
    company_id = str(company.id)
    factory = async_sessionmaker(db_session.bind, expire_on_commit=False)

    async def provide_db():
        async with factory() as session:
            yield session

    settings = test_settings.model_copy(
        update={"app_env": "rehearsal", "review_mail_allowed_domains": ["example"],
                "nexus_webhook_secret": "review-test-webhook-secret-value"}
    )
    app = create_app()
    app.dependency_overrides[get_db] = provide_db
    app.dependency_overrides[get_settings] = lambda: settings
    reminder_emails: list[dict[str, str]] = []

    async def record_reminder(outbound, _settings):
        reminder_emails.append(outbound)
        return True, "Handed to fake n8n."

    monkeypatch.setattr(reviews_module, "_post_to_n8n", record_reminder)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),
                                 base_url="http://test") as api:
        login = await api.post("/api/v1/auth/login", json={
            "email": consultant.email, "password": password, "company_id": company_id})
        headers = {"Authorization": f"Bearer {login.json()['access_token']}"}

        sealed = await api.post("/api/v1/reports", headers=headers, json={
            "client_id": company_id, "title": "Order Intake Review Pack",
            "report_type": "review_pack", "content_markdown": "# Pack\n\nAs-Is vs To-Be."})
        assert sealed.status_code == 201
        report_id = sealed.json()["id"]

        routed = (await api.post("/api/v1/reviews/routing/preview", headers=headers,
                                 json={"report_id": report_id})).json()
        assert sorted((r["full_name"], r["task_type"]) for r in routed) == sorted([
            ("Sam Expert", "analyse"), ("Sam Expert", "modify"), ("Olga Owner", "validate"),
            ("Gene Approver", "accept"), ("Outside Person", "analyse"),
            ("Outside Person", "modify")])

        created = await api.post("/api/v1/reviews/rounds", headers=headers, json={
            "report_id": report_id,
            "assignments": [{"contact_id": r["contact_id"], "task_type": r["task_type"]}
                            for r in routed]})
        assert created.status_code == 201
        round_id = created.json()[0]["round_id"]

        # Viewers of the assignment list never see tokens.
        listed = (await api.get("/api/v1/reviews/assignments", headers=headers)).json()
        assert all("token" not in key for row in listed for key in row)

        dispatched = (await api.post(f"/api/v1/reviews/rounds/{round_id}/dispatch",
                                     headers=headers)).json()
        assert [r["task_type"] for r in dispatched["dispatched"]] == ["analyse"]
        assert {r["task_type"] for r in dispatched["waiting"]} == {"modify", "validate", "accept"}
        assert list(sent_links) == ["sam@review.example"]

        # The outside domain is blocked, never emailed.
        rows = (await api.get("/api/v1/reviews/assignments", headers=headers)).json()
        outside = [r for r in rows if r["contact_email"] == "x@gmail.com"]
        assert outside and all(r["status"] in ("blocked", "draft") for r in outside)
        assert any(r["status"] == "blocked" for r in outside)

        token = sent_links["sam@review.example"][0]
        view = await api.get(f"/api/v1/reviews/public/{token}")
        assert view.status_code == 200
        assert view.json()["task_type"] == "analyse"
        assert view.headers["cache-control"] == "no-store"

        # Wrong decision for the task, missing confirmation: rejected.
        bad = await api.post(f"/api/v1/reviews/public/{token}/decision", json={
            "decision": "signed_off", "typed_name": "Sam Expert", "confirm": True})
        assert bad.status_code == 422
        unconfirmed = await api.post(f"/api/v1/reviews/public/{token}/decision", json={
            "decision": "approved", "typed_name": "Sam Expert", "confirm": False})
        assert unconfirmed.status_code == 422

        assignment_id = view.json()["assignment_id"]
        async with factory() as session:
            row = (await session.scalars(
                select(ReviewAssignment).where(ReviewAssignment.task_type == "analyse",
                                               ReviewAssignment.status == "opened")
            )).one()
            row.due_at = reviews_module._now() + timedelta(hours=12)
            await session.commit()

        scan = "/api/v1/reviews/webhook/reminders"
        scan_body = encode_webhook_body({"workflow": "WF-H1"})
        signature = sign_nexus_payload(scan_body, settings.nexus_webhook_secret)
        scan_headers = {"X-Nexus-Signature": f"sha256={signature}"}
        assert (await api.post(scan)).status_code == 401
        assert (await api.post(scan, content=scan_body, headers=scan_headers)).json() == {
            "requested": 1, "forwarded": 1,
        }
        assert (await api.post(scan, content=scan_body, headers=scan_headers)).json() == {
            "requested": 0, "forwarded": 0,
        }
        reminder = reminder_emails[0]
        assert reminder["assignment_id"] == assignment_id
        reminder_token = reminder["decision_url"].rsplit("/", 1)[-1]
        assert reminder_token != token
        assert (await api.get(f"/api/v1/reviews/public/{token}")).status_code == 200
        for _ in range(2):
            callback = await api.post(
                "/api/v1/reviews/webhook/delivery-callback",
                headers={"X-Nexus-Webhook-Secret": settings.nexus_webhook_secret},
                json={"assignment_id": assignment_id, "status": "delivered",
                      "reminder_attempt": reminder["reminder_attempt"]},
            )
            assert callback.json() == {"status": "delivered"}
        after_retry_window = reviews_module._now() + timedelta(days=2)
        with monkeypatch.context() as clock:
            clock.setattr(reviews_module, "_now", lambda: after_retry_window)
            assert (await api.post(scan, content=scan_body, headers=scan_headers)).json() == {
                "requested": 0, "forwarded": 0,
            }

        ok = await api.post(f"/api/v1/reviews/public/{reminder_token}/decision", json={
            "decision": "approved", "comment": "Steps match reality.",
            "typed_name": "Sam Expert", "confirm": True})
        assert ok.status_code == 200 and ok.json()["decision"] == "approved"
        # Single use.
        reused = await api.post(f"/api/v1/reviews/public/{token}/decision", json={
            "decision": "approved", "typed_name": "Sam Expert", "confirm": True})
        assert reused.status_code == 404
        assert (await api.get(f"/api/v1/reviews/public/{reminder_token}")).status_code == 404

        # Next stage (modify) went out automatically.
        assert len(sent_links["sam@review.example"]) == 2
        modify_token = sent_links["sam@review.example"][1]
        await api.post(f"/api/v1/reviews/public/{modify_token}/decision", json={
            "decision": "approved", "typed_name": "Sam Expert", "confirm": True})

        # Validation rejected -> sign-off is never dispatched.
        validate_token = sent_links["olga@review.example"][0]
        rejected = await api.post(f"/api/v1/reviews/public/{validate_token}/decision", json={
            "decision": "changes_requested", "comment": "Approval step needs a backup owner.",
            "typed_name": "Olga Owner", "confirm": True})
        assert rejected.status_code == 200
        assert "gene@review.example" not in sent_links

        # n8n may report delivery but cannot decide.
        cb = await api.post("/api/v1/reviews/webhook/delivery-callback",
                            headers={"X-Nexus-Webhook-Secret": "wrong"},
                            json={"assignment_id": round_id, "status": "delivered"})
        assert cb.status_code == 401
        sneaky = await api.post(
            "/api/v1/reviews/webhook/delivery-callback",
            headers={"X-Nexus-Webhook-Secret": "review-test-webhook-secret-value"},
            json={"assignment_id": created.json()[0]["id"], "status": "delivered",
                  "decision": "signed_off"})
        assert sneaky.status_code == 422

    async with factory() as session:
        rows = (await session.execute(select(ReviewAssignment))).scalars().all()
        accept = next(r for r in rows if r.task_type == "accept")
        assert accept.decision is None and accept.status == "draft"
        actions = {a.action for a in (await session.execute(
            select(AuditEvent).where(AuditEvent.entity_type == "review_assignment"))).scalars()}
        assert {"created", "dispatched", "decision_approved",
                "decision_changes_requested", "dispatch_blocked_domain",
                "reminder_requested", "reminder_delivered"} <= actions
        reminder_audit = (await session.scalars(
            select(AuditEvent).where(AuditEvent.action == "reminder_delivered")
        )).one()
        assert str(reminder_audit.workspace_id) == company_id
