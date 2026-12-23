from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.crm import BusinessProcess, Client
from app.db.models.release_gate import ReleaseGate
from app.services.release_readiness import blocking_release_gates


async def test_only_applicable_mandatory_gates_block_a_revision(db_session: AsyncSession) -> None:
    company = Client(name="Order operations")
    other_company = Client(name="Different workspace")
    db_session.add_all([company, other_company])
    await db_session.flush()
    process = BusinessProcess(name="Order intake", client_id=company.id)
    other_process = BusinessProcess(name="Warehouse", client_id=company.id)
    db_session.add_all([process, other_process])
    await db_session.flush()

    db_session.add_all([
        ReleaseGate(name="Current", client_id=company.id, process_id=process.id, version="r4"),
        ReleaseGate(name="Historic", client_id=company.id, process_id=process.id, version="r1"),
        ReleaseGate(name="Future", client_id=company.id, process_id=process.id, version="r5"),
        ReleaseGate(name="Legacy", client_id=company.id, process_id=process.id, version="v1.0"),
        ReleaseGate(name="Company policy", client_id=company.id, version="r1"),
        ReleaseGate(name="Different process", client_id=company.id, process_id=other_process.id),
        ReleaseGate(name="Different company", client_id=other_company.id),
        ReleaseGate(name="Optional", client_id=company.id, is_mandatory=False),
        ReleaseGate(name="Cancelled", client_id=company.id, status="cancelled"),
        ReleaseGate(name="Confirmed", client_id=company.id, go_no_go_result="GO"),
    ])
    await db_session.flush()

    result = await blocking_release_gates(db_session, company.id, process.id, 4)
    assert {gate.name for gate in result} == {"Current", "Legacy", "Company policy"}
