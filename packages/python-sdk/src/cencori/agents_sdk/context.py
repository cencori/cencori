"""What tools, guardrails and dynamic instructions receive during a run."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Dict, Generic, List, Optional, TypeVar

if TYPE_CHECKING:
    from .agent import ToolResult
    from .run import _RunOptions

Ctx = TypeVar("Ctx")


@dataclass
class RunContext(Generic[Ctx]):
    """
    Handed to tools (annotate a parameter as ``RunContext``), guardrails and
    instruction functions.
    """

    #: Your own value from ``run(..., context=...)``: a user, a db handle, anything. Never sent to Cencori.
    context: Ctx
    #: The Cencori session this run lives in. Empty in input guardrails and
    #: instructions of a new run: the session is created with its first turn.
    session_id: str
    #: Name of the agent currently answering.
    agent_name: str
    #: What each tool returned in this run so far, in order (read it in output guardrails).
    tool_results: List["ToolResult"] = field(default_factory=list)
    _options: Optional["_RunOptions"] = field(default=None, repr=False, compare=False)

    def _with(self, **changes: Any) -> "RunContext[Ctx]":
        values: Dict[str, Any] = {
            "context": self.context,
            "session_id": self.session_id,
            "agent_name": self.agent_name,
            "tool_results": self.tool_results,
            "_options": self._options,
        }
        values.update(changes)
        return RunContext(**values)
