"""Errors raised by cencori.agents_sdk."""

from __future__ import annotations

from typing import Any, Optional


class AgentsError(Exception):
    """Base class for errors raised by cencori.agents_sdk."""


class MaxTurnsExceededError(AgentsError):
    """The run used up max_turns model calls without a final answer."""

    def __init__(self, max_turns: int, session_id: str) -> None:
        super().__init__(
            f"The run exceeded max_turns ({max_turns}) without a final answer. "
            "Raise max_turns or check for a tool loop."
        )
        self.session_id = session_id


class GuardrailTripwireTriggered(AgentsError):
    """A guardrail's tripwire fired; the run stopped."""

    def __init__(self, kind: str, guardrail: str, output_info: Any) -> None:
        super().__init__(f'{"Input" if kind == "input" else "Output"} guardrail "{guardrail}" tripped.')
        self.kind = kind
        self.guardrail = guardrail
        self.output_info = output_info


class CencoriRunError(AgentsError):
    """
    Cencori refused or failed a request, or the turn failed (a project policy
    blocked it, the model provider errored, credits ran out...).
    """

    def __init__(
        self,
        message: str,
        *,
        status: Optional[int] = None,
        code: Optional[str] = None,
        session_id: Optional[str] = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.session_id = session_id


class SchemaValidationError(AgentsError):
    """Tool arguments or a structured output didn't match their schema."""

    def __init__(self, what: str, detail: str) -> None:
        super().__init__(f"{what}: {detail}")
        self.detail = detail
