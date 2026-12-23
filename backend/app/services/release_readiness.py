"""Select mandatory blocking gates for the revision being prepared."""

import re
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models.release_gate import ReleaseGate


async def blocking_release_gates(
    db: AsyncSession, company_id: UUID, process_id: UUID, revision: int,
) -> list[ReleaseGate]:
    candidates = (
        await db.execute(
            select(ReleaseGate).where(
                ReleaseGate.client_id == company_id,
                ReleaseGate.is_mandatory.is_(True),
                ReleaseGate.go_no_go_result == "NO_GO",
                ReleaseGate.status != "cancelled",
                or_(ReleaseGate.process_id == process_id, ReleaseGate.process_id.is_(None)),
            )
        )
    ).scalars().all()
    # Studio labels revision-bound gates rN. Company gates and legacy process
    # gates with a conventional release version apply across graph revisions.
    return [
        gate for gate in candidates
        if gate.process_id is None
        or not re.fullmatch(r"r[1-9][0-9]*", gate.version)
        or gate.version == f"r{revision}"
    ]
