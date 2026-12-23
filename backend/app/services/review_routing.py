"""Deterministic routing of review tasks (analyse, modify, validate, accept) to contacts.

Rules are explainable on purpose: a consultant previews and confirms every assignment
before anything is dispatched (HITL). Job title wins over the coarse stakeholder role.
"""

from __future__ import annotations

from dataclasses import dataclass

from app.db.models.review import TASK_SEQUENCE

_TITLE_RULES: tuple[tuple[tuple[str, ...], tuple[str, ...], str], ...] = (
    (("sign-off", "signoff", "general manager", "approver", "ceo", "director general"),
     ("accept",), "Title marks the sign-off approver"),
    (("process owner", "operations manager"), ("validate",), "Title marks the process owner"),
    (("sme", "subject matter", "lead", "specialist", "analyst"),
     ("analyse", "modify"), "Title marks a subject-matter expert"),
)
_ROLE_RULES: dict[str, tuple[tuple[str, ...], str]] = {
    "sponsor": (("validate",), "Stakeholder role sponsor validates"),
    "champion": (("analyse", "modify"), "Stakeholder role champion analyses and modifies"),
    "technical_owner": (("modify",), "Technical owner modifies"),
    "end_user": (("analyse",), "End user analyses"),
    "blocker": ((), "Blockers receive no task"),
}

TASK_LABELS = {
    "analyse": "Analyse",
    "modify": "Modify",
    "validate": "Validate",
    "accept": "Accept (sign-off)",
}


@dataclass(frozen=True)
class RoutedTask:
    task_type: str
    sequence: int
    rule: str


def route_contact(title: str, stakeholder_role: str) -> list[RoutedTask]:
    """Return the review tasks a contact should receive, with the rule that decided it."""
    lowered = (title or "").lower()
    for keywords, tasks, rule in _TITLE_RULES:
        if any(keyword in lowered for keyword in keywords):
            return [RoutedTask(task, TASK_SEQUENCE[task], rule) for task in tasks]
    tasks, rule = _ROLE_RULES.get((stakeholder_role or "").lower(), ((), "No matching rule"))
    return [RoutedTask(task, TASK_SEQUENCE[task], rule) for task in tasks]


def template_cover_message(*, task_type: str, recipient_name: str, report_title: str,
                           company: str, due_label: str) -> str:
    """Deterministic fallback cover message for one review task."""
    asks = {
        "analyse": "Please read the report and tell us whether the current process (As-Is) "
        "and the findings match how the work is really done.",
        "modify": "Please review the proposed future process (To-Be) and tell us which "
        "steps should change before we validate it.",
        "validate": "Please validate that the proposed process and the estimated benefits "
        "are correct and workable for your team.",
        "accept": "Please decide whether to sign off the pilot described in this report. "
        "Nothing is activated without your explicit decision.",
    }
    first = recipient_name.split(" ")[0] if recipient_name else "there"
    return (
        f"Hello {first},\n\n"
        f"Nexus Command has prepared \"{report_title}\" for {company}.\n"
        f"Your task: {TASK_LABELS[task_type]}. {asks[task_type]}\n\n"
        f"Please record your decision through the secure link{due_label}.\n\n"
        "Thank you."
    )
