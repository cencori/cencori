"""
Handing a conversation to a person.

Give an agent the ``human_handoff()`` tool and it can pass the conversation to
your team: it says so, then goes quiet. While a person handles it, the user's
messages are kept for them (``run()`` returns ``with_human=True`` instead of an
answer). Your team replies with ``human_reply()`` and hands it back with
``release_to_agent()``; it also goes back on its own after 30 quiet minutes.
The agent is then told what was said, and carries on::

    support = Agent(
        name="Support",
        tools=[lookup_order, human_handoff(on_handoff=lambda session_id, reason, ctx: slack.post(reason))],
    )
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Literal, Optional, Union

from .context import RunContext
from .errors import AgentsError
from .tool import FunctionTool, maybe_await, tool
from .transport import Transport

HUMAN_HANDOFF_TOOL = "handoff_to_human"


def _transport(run_context: RunContext[Any]) -> Transport:
    options = run_context._options
    return Transport(
        api_key=options.api_key if options else None,
        base_url=options.base_url if options else None,
        http_client=options.http_client if options else None,
    )


def human_handoff(
    *,
    description: Optional[str] = None,
    on_handoff: Optional[Callable[[str, str, RunContext[Any]], Union[None, Awaitable[None]]]] = None,
) -> FunctionTool:
    """
    The tool that hands the conversation to your team.

    Args:
        description: When the model should use it.
        on_handoff: Tell your team (post to Slack, open a ticket, page
            someone): called with ``(session_id, reason, run_context)``.
    """

    async def handoff_to_human(run_context: RunContext[Any], reason: str) -> str:
        transport = _transport(run_context)
        try:
            await transport.human(run_context.session_id, {"action": "handoff", "reason": reason})
        finally:
            await transport.aclose()
        if on_handoff is not None:
            await maybe_await(on_handoff(run_context.session_id, reason, run_context))
        return (
            "Handed to a person on the team. Tell the user, in one short sentence, that a person "
            "will reply here soon. Don't try to solve it yourself now."
        )

    summary = description or (
        "Hand this conversation to a person on the team. Use it when the user asks for a human, "
        "when they are upset, or when you can't help. Tell the user a person will reply here."
    )
    handoff_to_human.__doc__ = summary + "\n\nArgs:\n    reason: Why, in one sentence, for the person picking it up.\n"
    return tool(name=HUMAN_HANDOFF_TOOL)(handoff_to_human)


@dataclass
class HumanMessage:
    id: str
    #: "user" (your end user), "human" (your team), "agent".
    sender: Literal["user", "human", "agent"]
    text: str
    at: str


@dataclass
class HumanStatus:
    handled_by: Literal["human", "agent"]
    handoff: Optional[Dict[str, Any]] = None
    messages: List[HumanMessage] = field(default_factory=list)


def _message(raw: Dict[str, Any]) -> HumanMessage:
    return HumanMessage(id=str(raw.get("id", "")), sender=raw.get("from", "agent"), text=str(raw.get("text", "")), at=str(raw.get("at", "")))


async def human_reply(session_id: str, text: str, *, api_key: Optional[str] = None, base_url: Optional[str] = None) -> HumanMessage:
    """A person on your team replies in the conversation (and keeps it with them)."""
    transport = Transport(api_key=api_key, base_url=base_url)
    try:
        body = await transport.human(session_id, {"action": "reply", "text": text})
    finally:
        await transport.aclose()
    if not isinstance(body, dict) or not body.get("message"):
        raise AgentsError("The reply was not saved.")
    return _message(body["message"])


async def release_to_agent(session_id: str, *, api_key: Optional[str] = None, base_url: Optional[str] = None) -> None:
    """Hand the conversation back to the agent."""
    transport = Transport(api_key=api_key, base_url=base_url)
    try:
        await transport.human(session_id, {"action": "release"})
    finally:
        await transport.aclose()


async def human_status(
    session_id: str, *, after: Optional[str] = None, api_key: Optional[str] = None, base_url: Optional[str] = None
) -> HumanStatus:
    """Who's handling the conversation, and what was said while a person was (optionally only after a time)."""
    transport = Transport(api_key=api_key, base_url=base_url)
    try:
        body = await transport.human_status(session_id, after)
    finally:
        await transport.aclose()
    return HumanStatus(
        handled_by=body.get("handled_by", "agent"),
        handoff=body.get("handoff"),
        messages=[_message(m) for m in body.get("messages") or []],
    )
