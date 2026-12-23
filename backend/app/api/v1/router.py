from fastapi import APIRouter, Depends

from app.api.deps import require_api_auth
from app.api.v1.endpoints import (
    auth,
    automation,
    briefing,
    clients,
    health,
    ingestion,
    intelligence,
    privacy,
    process_documents,
    process_graph,
    process_rollout,
    processes,
    releases,
    reports,
    reviews,
    sop_distribution,
    workspace,
)

_auth_deps = [Depends(require_api_auth)]

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(health.router)
api_router.include_router(auth.router)
api_router.include_router(clients.router, dependencies=_auth_deps)
# Register intelligence before processes so POST /processes/generate matches cleanly
api_router.include_router(intelligence.router, dependencies=_auth_deps)
api_router.include_router(processes.router, dependencies=_auth_deps)
api_router.include_router(process_graph.router, dependencies=_auth_deps)
api_router.include_router(process_rollout.router, dependencies=_auth_deps)
api_router.include_router(process_documents.router, dependencies=_auth_deps)
api_router.include_router(sop_distribution.router, dependencies=_auth_deps)
api_router.include_router(sop_distribution.public_router)
api_router.include_router(releases.router, dependencies=_auth_deps)
api_router.include_router(ingestion.router)
api_router.include_router(automation.router)
api_router.include_router(reports.router, dependencies=_auth_deps)
api_router.include_router(briefing.router, dependencies=_auth_deps)
api_router.include_router(briefing.public_router)
api_router.include_router(privacy.router, dependencies=_auth_deps)
api_router.include_router(workspace.router, dependencies=_auth_deps)
api_router.include_router(reviews.router, dependencies=_auth_deps)
api_router.include_router(reviews.public_router)
