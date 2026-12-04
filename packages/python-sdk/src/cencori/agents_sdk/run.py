"""Running agents: the loop between Cencori sessions and the tools in your process."""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Awaitable, Callable, Dict, Generic, List, Optional, TypeVar, Union

import httpx

from .agent import Agent, ToolResult, run_guardrail
from .context import RunContext
from .errors import AgentsError, CencoriRunError, GuardrailTripwireTriggered, MaxTurnsExceededError
from .human import HUMAN_HANDOFF_TOOL
from .input import AgentInput, text_of
from .schema import to_json_schema, validate
from .tool import FunctionTool, maybe_await
from .transport import Transport, read_session_events

Ctx = TypeVar("Ctx")
DEFAULT_MAX_TURNS = 10
#: Same tag as the TypeScript SDK: the console files these sessions under "SDK".
SDK_TAG = "cencori/agents"


# --- results --------------------------------------------------------------------


@dataclass
class Usage:
    input_tokens: int = 0
    output_tokens: int = 0
    total_tokens: int = 0

    def add(self, raw: Any) -> "Usage":
        u = raw if isinstance(raw, dict) else {}
        return Usage(
            self.input_tokens + int(u.get("input_tokens") or 0),
            self.output_tokens + int(u.get("output_tokens") or 0),
            self.total_tokens + int(u.get("total_tokens") or 0),
        )


@dataclass
class RunStep:
    """One model call in a run: which model answered it and what it cost."""

    agent_name: str
    #: The model that answered. With model="auto", the one it was routed to.
    model: Optional[str]
    provider: Optional[str]
    #: True when the model you asked for failed and another answered.
    used_fallback: bool
    usage: Usage
    #: What Cencori charged, in USD. 0 on your own provider key.
    cost_usd: float
    #: What the provider's price list says the call cost, in USD.
    provider_cost_usd: float


@dataclass
class ToolApprovalItem:
    """A tool call waiting for a human. Approve or reject it on ``result.state``, then run again."""

    call_id: str
    tool_name: str
    #: The model's arguments, as JSON text.
    arguments: str
    agent_name: str
    type: str = "tool_approval"


@dataclass
class MessageItem:
    agent_name: str
    text: str
    type: str = "message"


@dataclass
class ToolCallItem:
    agent_name: str
    call_id: str
    tool_name: str
    arguments: str
    type: str = "tool_call"


@dataclass
class ToolOutputItem:
    agent_name: str
    call_id: str
    tool_name: str
    output: str
    type: str = "tool_output"


@dataclass
class HandoffItem:
    from_agent: str
    to_agent: str
    type: str = "handoff"


@dataclass
class WidgetItem:
    agent_name: str
    call_id: str
    widget_id: str
    widget: Dict[str, Any]
    type: str = "widget"


RunItem = Union[MessageItem, ToolCallItem, ToolOutputItem, HandoffItem, WidgetItem]


# --- stream events --------------------------------------------------------------------


@dataclass
class AgentUpdatedEvent:
    agent: Agent[Any]
    type: str = "agent_updated"


@dataclass
class TextDeltaEvent:
    delta: str
    agent_name: str
    type: str = "text_delta"


@dataclass
class ToolCallEvent:
    call_id: str
    tool_name: str
    arguments: str
    agent_name: str
    type: str = "tool_call"


@dataclass
class ToolOutputEvent:
    call_id: str
    tool_name: str
    output: str
    agent_name: str
    type: str = "tool_output"


@dataclass
class HandoffEvent:
    from_agent: str
    to_agent: str
    type: str = "handoff"


@dataclass
class WidgetEvent:
    """UI the model showed with render_ui (agents with ``widgets=True``)."""

    call_id: str
    widget_id: str
    widget: Dict[str, Any]
    agent_name: str
    type: str = "widget"


@dataclass
class InterruptionEvent:
    interruptions: List[ToolApprovalItem]
    type: str = "interruption"


@dataclass
class HumanHandoffEvent:
    """The agent handed the conversation to a person (human_handoff)."""

    reason: str
    agent_name: str
    type: str = "human_handoff"


@dataclass
class WithHumanEvent:
    """A person is handling the conversation: the message was kept for them, no answer from the agent."""

    type: str = "with_human"


RunStreamEvent = Union[
    AgentUpdatedEvent,
    TextDeltaEvent,
    ToolCallEvent,
    ToolOutputEvent,
    HandoffEvent,
    WidgetEvent,
    InterruptionEvent,
    HumanHandoffEvent,
    WithHumanEvent,
]


# --- state ------------------------------------------------------------------------------


class RunState:
    """
    A paused run: tool calls are waiting for a human. Approve or reject each,
    then pass the state back to ``run()``. ``to_json()`` / ``from_json()`` let the
    decision come minutes or hours later from another process (Cencori keeps a
    paused session for 24 hours). The format is the same as the TypeScript
    SDK's, so either can resume the other's run.
    """

    def __init__(
        self,
        *,
        session_id: str,
        agent_name: str,
        turns_used: int,
        usage: Usage,
        pending: Dict[str, Any],
        decisions: Optional[Dict[str, Dict[str, Any]]] = None,
    ) -> None:
        self.session_id = session_id
        self.agent_name = agent_name
        self.turns_used = turns_used
        self.usage = usage
        self._pending = pending
        self._decisions: Dict[str, Dict[str, Any]] = dict(decisions or {})

    @staticmethod
    def _id(item: Union[ToolApprovalItem, str]) -> str:
        return item if isinstance(item, str) else item.call_id

    def approve(self, item: Union[ToolApprovalItem, str]) -> None:
        self._decisions[self._id(item)] = {"approved": True}

    def reject(self, item: Union[ToolApprovalItem, str], *, message: Optional[str] = None) -> None:
        """The model is told the call was rejected, with your message if given."""
        decision: Dict[str, Any] = {"approved": False}
        if message:
            decision["message"] = message
        self._decisions[self._id(item)] = decision

    def _decision(self, call_id: str) -> Optional[Dict[str, Any]]:
        return self._decisions.get(call_id)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "v": 1,
            "sessionId": self.session_id,
            "agentName": self.agent_name,
            "turnsUsed": self.turns_used,
            "usage": {
                "inputTokens": self.usage.input_tokens,
                "outputTokens": self.usage.output_tokens,
                "totalTokens": self.usage.total_tokens,
            },
            "pending": self._pending,
            "decisions": dict(self._decisions),
        }

    def to_json(self) -> str:
        return json.dumps(self.to_dict())

    @classmethod
    def from_json(cls, value: Union[str, Dict[str, Any]]) -> "RunState":
        data = json.loads(value) if isinstance(value, str) else value
        if not isinstance(data, dict) or data.get("v") != 1 or not data.get("sessionId") or not data.get("pending"):
            raise AgentsError("Not a cencori agents run state.")
        usage = data.get("usage") or {}
        return cls(
            session_id=data["sessionId"],
            agent_name=data["agentName"],
            turns_used=int(data.get("turnsUsed") or 0),
            usage=Usage(int(usage.get("inputTokens") or 0), int(usage.get("outputTokens") or 0), int(usage.get("totalTokens") or 0)),
            pending=data["pending"],
            decisions=data.get("decisions") or {},
        )


@dataclass
class RunResult(Generic[Ctx]):
    #: The final answer: text, or the parsed output_type. None while interrupted.
    final_output: Any
    #: The Cencori session: pass it as session_id to continue the conversation.
    session_id: str
    #: The agent that gave the final answer (after any handoffs).
    last_agent: Agent[Ctx]
    #: Tool calls waiting for approval; empty when the run finished.
    interruptions: List[ToolApprovalItem] = field(default_factory=list)
    #: Set when interrupted: approve or reject, then run(agent, state).
    state: Optional[RunState] = None
    #: Messages, tool calls and handoffs in this run, in order.
    new_items: List[RunItem] = field(default_factory=list)
    usage: Usage = field(default_factory=Usage)
    #: Each model call this run made, in order (since the RunState it resumed from, if any).
    steps: List[RunStep] = field(default_factory=list)
    #: A person is handling this conversation: the message was kept for them and the agent
    #: didn't answer. See human_reply / release_to_agent.
    with_human: bool = False


@dataclass
class _RunOptions:
    context: Any = None
    session_id: Optional[str] = None
    max_turns: int = DEFAULT_MAX_TURNS
    memory: Optional[Dict[str, Any]] = None
    user: Optional[str] = None
    metadata: Optional[Dict[str, str]] = None
    on_tool_end: Optional[Callable[[ToolResult, RunContext[Any]], Union[None, Awaitable[None]]]] = None
    api_key: Optional[str] = None
    base_url: Optional[str] = None
    http_client: Optional[httpx.AsyncClient] = None


# --- the loop --------------------------------------------------------------------------


def _collect_agents(start: Agent[Any]) -> Dict[str, Agent[Any]]:
    seen: Dict[str, Agent[Any]] = {}

    def visit(agent: Agent[Any]) -> None:
        if agent.name in seen:
            return
        seen[agent.name] = agent
        for target in agent.handoffs:
            visit(target)

    visit(start)
    return seen


def _wire_tools(agent: Agent[Any]) -> List[Dict[str, Any]]:
    tools: List[Dict[str, Any]] = []
    for t in agent.tools:
        wired: Dict[str, Any] = {
            "type": "function",
            "function": {"name": t.name, "description": t.description, "parameters": t.parameters},
        }
        # Only an unconditional approval is the server's to hold and record;
        # a conditional one is decided here, per call.
        if t.needs_approval is True:
            wired["needsApproval"] = True
        tools.append(wired)
    for target in agent.handoffs:
        description = (
            f"Hand the conversation to {target.name}: {target.handoff_description}"
            if target.handoff_description
            else f"Hand the conversation to the {target.name} agent."
        )
        tools.append({
            "type": "function",
            "function": {
                "name": Agent.handoff_tool_name(target),
                "description": description,
                "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
            },
        })
    return tools


def _step(agent_name: str, usage: Any, trace: Any) -> RunStep:
    t = trace if isinstance(trace, dict) else {}

    def number(value: Any) -> float:
        try:
            return float(value or 0)
        except (TypeError, ValueError):
            return 0.0

    return RunStep(
        agent_name=agent_name,
        model=t.get("model") if isinstance(t.get("model"), str) else None,
        provider=t.get("provider") if isinstance(t.get("provider"), str) else None,
        used_fallback=t.get("used_fallback") is True,
        usage=Usage().add(usage),
        cost_usd=number(t.get("cost_usd")),
        provider_cost_usd=number(t.get("provider_cost_usd")),
    )


def _completed_text(streamed: str, data: Dict[str, Any]) -> str:
    if streamed:
        return streamed
    out = data.get("output")
    if isinstance(out, dict) and isinstance(out.get("text"), str):
        return str(out["text"])
    text = ""
    if isinstance(out, dict) and isinstance(out.get("output"), list):
        for item in out["output"]:
            if isinstance(item, dict) and item.get("type") == "message" and isinstance(item.get("content"), list):
                for c in item["content"]:
                    if isinstance(c, dict) and c.get("type") == "output_text" and isinstance(c.get("text"), str):
                        text += c["text"]
    return text


class _Loop:
    """One run, as a stream of events; ``result`` is set when it ends."""

    def __init__(self, start: Agent[Any], input: Union[AgentInput, RunState], options: _RunOptions) -> None:
        self.start = start
        self.input = input
        self.options = options
        self.result: Optional[RunResult[Any]] = None
        self.items: List[RunItem] = []
        self.steps: List[RunStep] = []
        self.tool_results: List[ToolResult] = []

    def _context(self, agent: Agent[Any], session_id: str) -> RunContext[Any]:
        return RunContext(
            context=self.options.context,
            session_id=session_id,
            agent_name=agent.name,
            tool_results=self.tool_results,
            _options=self.options,
        )

    async def _next_for(self, agent: Agent[Any], session_id: str) -> Dict[str, Any]:
        # A handoff replaces the session's instructions and model, which for a
        # stored agent live on Cencori: it can be called as a tool instead.
        if agent.cencori_agent_id:
            raise AgentsError(
                f'"{agent.name}" is stored in Cencori and can\'t be a handoff target yet. Use {agent.name}.as_tool() instead.'
            )
        return {
            "instructions": (await agent.resolve_instructions(self._context(agent, session_id))) or "",
            "model": agent.model,
            "tools": _wire_tools(agent),
            "metadata": {"sdk": SDK_TAG, "agent": agent.name},
        }

    async def _turn(self, response: httpx.Response, agent_name: str, session_id: str) -> AsyncIterator[Any]:
        """Read one turn's stream: yields events, then finally an outcome dict."""
        text = ""
        async for message in read_session_events(response):
            event, data = message.event, message.data
            if event == "output_text.delta":
                delta = data.get("delta")
                if isinstance(delta, str) and delta:
                    text += delta
                    yield TextDeltaEvent(delta=delta, agent_name=agent_name)
            elif event == "tool_call.completed":
                # render_ui runs on Cencori: a valid widget arrives as the call's output.
                out = data.get("output")
                if data.get("tool") == "render_ui" and isinstance(out, dict) and out.get("ok") and out.get("widget") and out.get("widget_id"):
                    call_id = str(data.get("action_id") or "")
                    self.items.append(WidgetItem(agent_name, call_id, out["widget_id"], out["widget"]))
                    yield WidgetEvent(call_id=call_id, widget_id=out["widget_id"], widget=out["widget"], agent_name=agent_name)
            elif event == "turn.paused":
                if isinstance(data.get("actions"), list):
                    actions = data["actions"]
                else:
                    tool_name = str(data.get("tool"))
                    args = (data.get("arguments") or {}).get(tool_name, {}) if isinstance(data.get("arguments"), dict) else {}
                    actions = [{"action_id": str(data.get("action_id")), "tool": tool_name, "arguments": json.dumps(args)}]
                yield {
                    "kind": "paused",
                    "pause": {"actionId": str(data.get("action_id")), "actions": actions, "text": text},
                    "usage": data.get("usage"),
                    "trace": data.get("trace"),
                }
                return
            elif event == "turn.completed":
                yield {"kind": "completed", "text": _completed_text(text, data), "usage": data.get("usage"), "trace": data.get("trace")}
                return
            elif event == "owner.handling":
                yield {"kind": "with_human"}
                return
            elif event == "turn.failed":
                failed = data.get("output")
                failure: Dict[str, Any] = failed if isinstance(failed, dict) else {}
                raise CencoriRunError(str(failure.get("error") or "The turn failed."), code="turn_failed", session_id=session_id)
            elif event == "error":
                raw_error = data.get("error")
                err: Dict[str, Any] = raw_error if isinstance(raw_error, dict) else data
                raise CencoriRunError(str(err.get("message") or "The turn failed."), code=err.get("code"), session_id=session_id)
        raise CencoriRunError("The turn ended without a result.", code="stream_ended", session_id=session_id)

    async def events(self) -> AsyncIterator[RunStreamEvent]:
        transport = Transport(api_key=self.options.api_key, base_url=self.options.base_url, http_client=self.options.http_client)
        try:
            async for event in self._events(transport):
                yield event
        finally:
            await transport.aclose()

    async def _events(self, transport: Transport) -> AsyncIterator[RunStreamEvent]:
        options = self.options
        agents = _collect_agents(self.start)
        resumed: Optional[RunState] = None
        response: Optional[httpx.Response] = None
        pending: Optional[Dict[str, Any]] = None

        if isinstance(self.input, RunState):
            resumed = self.input
            found = agents.get(resumed.agent_name)
            if found is None:
                raise AgentsError(
                    f'The run state belongs to agent "{resumed.agent_name}", which isn\'t reachable from "{self.start.name}".'
                )
            agent = found
            session_id = resumed.session_id
            turns_used = resumed.turns_used
            usage = resumed.usage
            pending = resumed._pending
        else:
            agent = self.start
            turns_used = 0
            usage = Usage()
            # A new run's session is created together with its first turn (one round trip).
            session_id = options.session_id or ""

            # Input guardrails run on the first agent, before any model call.
            run_context = self._context(agent, session_id)
            for guardrail in agent.input_guardrails:
                verdict = await run_guardrail(guardrail, run_context, agent, text_of(self.input))
                if verdict.tripwire_triggered:
                    raise GuardrailTripwireTriggered("input", guardrail.name, verdict.output_info)

            yield AgentUpdatedEvent(agent=agent)
            turns_used += 1
            tools = _wire_tools(agent)
            first: Dict[str, Any] = {
                "input": self.input,
                "model": agent.model,
                "metadata": {"sdk": SDK_TAG, "agent": agent.name},
            }
            instructions = await agent.resolve_instructions(run_context)
            if instructions is not None:
                first["instructions"] = instructions
            if tools:
                first["tools"] = tools
            if agent.output_type is not None:
                first["response_format"] = {
                    "type": "json_schema",
                    "json_schema": {"name": "final_output", "schema": to_json_schema(agent.output_type)},
                }
            settings = agent.model_settings
            if settings.temperature is not None:
                first["temperature"] = settings.temperature
            if settings.max_tokens is not None:
                first["max_output_tokens"] = settings.max_tokens
            if settings.reasoning_effort:
                first["reasoning_effort"] = settings.reasoning_effort
            if options.memory:
                first["memory"] = options.memory
            if options.user:
                first["user"] = options.user
            if agent.widgets:
                first["widgets"] = True

            if session_id:
                response = await transport.turn(session_id, first)
            else:
                # The console counts a session as an Agents SDK one by this tag; the language is extra.
                metadata = {**(options.metadata or {}), "sdk": SDK_TAG, "sdk_language": "python", "agent": self.start.name}
                session_id, response = await transport.create_session_with_turn(metadata, first, agent.cencori_agent_id)

        while True:
            if response is not None:
                outcome: Dict[str, Any] = {}
                turn = self._turn(response, agent.name, session_id)
                async for item in turn:
                    if isinstance(item, dict):
                        outcome = item
                    else:
                        yield item
                response = None

                if outcome.get("kind") == "with_human":
                    # A person is handling it: the message was kept for them.
                    yield WithHumanEvent()
                    self.result = RunResult(None, session_id, agent, [], None, self.items, usage, self.steps, True)
                    return

                usage = usage.add(outcome.get("usage"))
                self.steps.append(_step(agent.name, outcome.get("usage"), outcome.get("trace")))

                if outcome.get("kind") == "completed":
                    text = outcome["text"]
                    final_output: Any = text
                    if agent.output_type is not None:
                        try:
                            parsed = json.loads(text)
                        except json.JSONDecodeError as error:
                            raise CencoriRunError(
                                f"{agent.name} did not return valid JSON for its output_type.",
                                code="invalid_output",
                                session_id=session_id,
                            ) from error
                        final_output = validate(agent.output_type, parsed, f"{agent.name}'s output")
                    self.items.append(MessageItem(agent.name, text))
                    run_context = self._context(agent, session_id)
                    for out_guardrail in agent.output_guardrails:
                        verdict = await run_guardrail(out_guardrail, run_context, agent, final_output)
                        if verdict.tripwire_triggered:
                            raise GuardrailTripwireTriggered("output", out_guardrail.name, verdict.output_info)
                    self.result = RunResult(final_output, session_id, agent, [], None, self.items, usage, self.steps, False)
                    return

                # Paused for tools. That round used tokens too: tool definitions are read on every round.
                pending = outcome["pause"]
                if pending.get("text"):
                    self.items.append(MessageItem(agent.name, pending["text"]))
                for action in pending["actions"]:
                    self.items.append(ToolCallItem(agent.name, action["action_id"], action["tool"], action.get("arguments") or ""))
                    yield ToolCallEvent(action["action_id"], action["tool"], action.get("arguments") or "", agent.name)

            if pending is None:
                raise AgentsError("Nothing to continue.")

            # Decide each paused call: run it, hand off, or wait for a human.
            run_context = self._context(agent, session_id)
            tools_by_name: Dict[str, FunctionTool] = {t.name: t for t in agent.tools}
            handoffs_by_name: Dict[str, Agent[Any]] = {Agent.handoff_tool_name(a): a for a in agent.handoffs}
            interruptions: List[ToolApprovalItem] = []
            for action in pending["actions"]:
                call_id, tool_name, arguments = action["action_id"], action["tool"], action.get("arguments") or ""
                decided = resumed._decision(call_id) if resumed else None
                # A tool Cencori runs (an app connected to the agent) that someone
                # has to approve first: there is no local tool, only the decision.
                if action.get("runs_on") == "cencori":
                    if not decided:
                        interruptions.append(ToolApprovalItem(call_id, tool_name, arguments, agent.name))
                    continue
                t = tools_by_name.get(tool_name)
                if t is None or decided:
                    continue
                needs = action.get("needs_approval") is True or t.needs_approval is True
                if not needs and callable(t.needs_approval):
                    try:
                        needs = bool(await maybe_await(t.needs_approval(run_context, t.parse_arguments(arguments), call_id)))
                    except Exception:
                        needs = False  # invalid arguments: invoke reports the error to the model
                if needs:
                    interruptions.append(ToolApprovalItem(call_id, tool_name, arguments, agent.name))
            if interruptions:
                state = RunState(session_id=session_id, agent_name=agent.name, turns_used=turns_used, usage=usage, pending=pending)
                yield InterruptionEvent(interruptions=interruptions)
                self.result = RunResult(None, session_id, agent, interruptions, state, self.items, usage, self.steps, False)
                return

            if turns_used >= options.max_turns:
                raise MaxTurnsExceededError(options.max_turns, session_id)

            handoff_to: List[Agent[Any]] = []

            async def settle(action: Dict[str, Any]) -> Dict[str, Any]:
                call_id, tool_name, arguments = action["action_id"], action["tool"], action.get("arguments") or ""
                target = handoffs_by_name.get(tool_name)
                if target is not None:
                    if handoff_to and handoff_to[0] is not target:
                        return {"action": action, "output": f"Not transferred: the conversation already went to {handoff_to[0].name}."}
                    if not handoff_to:
                        handoff_to.append(target)
                    return {"action": action, "output": f"Transferred to {target.name}. You are now {target.name}; continue the conversation."}
                decision = resumed._decision(call_id) if resumed else None
                if decision and not decision.get("approved"):
                    note = f": {decision['message']}" if decision.get("message") else "."
                    return {"action": action, "output": f"The user rejected this call{note} Don't retry it."}
                # Approved, and Cencori's to run: sending no result is the approval.
                if action.get("runs_on") == "cencori":
                    return {"action": action, "output": "", "on_cencori": True}
                t = tools_by_name.get(tool_name)
                if t is None:
                    return {"action": action, "output": f"Error: there is no tool named {tool_name}."}
                return {"action": action, "output": await t.invoke(run_context, arguments, call_id)}

            results = await asyncio.gather(*(settle(a) for a in pending["actions"]))
            for result in results:
                action = result["action"]
                if action["tool"] in handoffs_by_name or result.get("on_cencori"):
                    continue
                finished = ToolResult(action["action_id"], action["tool"], action.get("arguments") or "", result["output"], agent.name)
                self.tool_results.append(finished)
                if options.on_tool_end is not None:
                    await maybe_await(options.on_tool_end(finished, run_context))
                self.items.append(ToolOutputItem(agent.name, finished.call_id, finished.tool_name, finished.output))
                yield ToolOutputEvent(finished.call_id, finished.tool_name, finished.output, agent.name)
                if action["tool"] == HUMAN_HANDOFF_TOOL and not finished.output.startswith("Error"):
                    try:
                        reason = str(json.loads(finished.arguments or "{}").get("reason") or "")
                    except (json.JSONDecodeError, AttributeError):
                        reason = ""
                    yield HumanHandoffEvent(reason=reason, agent_name=agent.name)

            next_: Optional[Dict[str, Any]] = None
            if handoff_to:
                from_name = agent.name
                agent = handoff_to[0]
                next_ = await self._next_for(agent, session_id)
                self.items.append(HandoffItem(from_name, agent.name))
                yield HandoffEvent(from_agent=from_name, to_agent=agent.name)
                yield AgentUpdatedEvent(agent=agent)

            turns_used += 1
            resumed = None
            response = await transport.resume(
                session_id,
                pending["actionId"],
                [{"action_id": r["action"]["action_id"], "output": r["output"]} for r in results if not r.get("on_cencori")],
                next_,
            )
            pending = None


# --- entry points ------------------------------------------------------------------------


def _options(
    context: Any,
    session_id: Optional[str],
    max_turns: int,
    memory: Optional[Dict[str, Any]],
    user: Optional[str],
    metadata: Optional[Dict[str, str]],
    on_tool_end: Optional[Callable[[ToolResult, RunContext[Any]], Union[None, Awaitable[None]]]],
    api_key: Optional[str],
    base_url: Optional[str],
    http_client: Optional[httpx.AsyncClient],
) -> _RunOptions:
    return _RunOptions(context, session_id, max_turns, memory, user, metadata, on_tool_end, api_key, base_url, http_client)


async def run(
    agent: Agent[Ctx],
    input: Union[AgentInput, RunState],
    *,
    context: Any = None,
    session_id: Optional[str] = None,
    max_turns: int = DEFAULT_MAX_TURNS,
    memory: Optional[Dict[str, Any]] = None,
    user: Optional[str] = None,
    metadata: Optional[Dict[str, str]] = None,
    on_tool_end: Optional[Callable[[ToolResult, RunContext[Any]], Union[None, Awaitable[None]]]] = None,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    http_client: Optional[httpx.AsyncClient] = None,
) -> RunResult[Ctx]:
    """
    Run an agent until it answers, running its tools in your process::

        result = await run(support, "Where is order 1042?")
        result.final_output  # "It shipped yesterday..."

    Args:
        agent: The agent to start with.
        input: Text, a list of messages (see ``image`` / ``file``), or a
            ``RunState`` to resume after approvals.
        context: Your value for tools, guardrails and dynamic instructions.
            Stays in your process.
        session_id: Continue an earlier conversation (``result.session_id``).
        max_turns: Most model calls this run may make (each tool round is one).
        memory: Turn on Cencori memory for a user: ``{"userId": "u_123"}``.
        user: Your end user's id, for per-user quotas, billing and memory.
        metadata: Extra metadata on the session (strings).
        on_tool_end: Called with each finished tool call before its result
            goes back to the model. An exception it raises stops the run.
        api_key: Secret project key (csk_...). Default: CENCORI_API_KEY.
        base_url: Default: CENCORI_BASE_URL, then https://cencori.com.
        http_client: Your own ``httpx.AsyncClient`` (proxies, tests).
    """
    loop = _Loop(agent, input, _options(context, session_id, max_turns, memory, user, metadata, on_tool_end, api_key, base_url, http_client))
    async for _ in loop.events():
        pass
    assert loop.result is not None
    return loop.result


def run_sync(agent: Agent[Ctx], input: Union[AgentInput, RunState], **kwargs: Any) -> RunResult[Ctx]:
    """``run()`` for code without an event loop (scripts, Django views, notebooks need ``await run``)."""
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return asyncio.run(run(agent, input, **kwargs))
    raise AgentsError("run_sync() can't be called inside a running event loop; use `await run(...)` instead.")


class StreamedRunResult(Generic[Ctx]):
    """
    ``run_streamed()``: iterate events as they happen, then get the result::

        streamed = run_streamed(agent, "Plan my trip")
        async for event in streamed:
            if event.type == "text_delta":
                print(event.delta, end="")
        result = await streamed.result()
    """

    def __init__(self, loop: _Loop) -> None:
        self._loop = loop
        self._started = False
        self._done = asyncio.Event()
        self._error: Optional[BaseException] = None

    def __aiter__(self) -> AsyncIterator[RunStreamEvent]:
        if self._started:
            raise AgentsError("A streamed run can be iterated once.")
        self._started = True
        return self._iterate()

    async def _iterate(self) -> AsyncIterator[RunStreamEvent]:
        try:
            async for event in self._loop.events():
                yield event
        except BaseException as error:
            self._error = error
            raise
        finally:
            self._done.set()

    async def result(self) -> RunResult[Ctx]:
        """The result once the run ends. Without iterating first, this runs it to the end."""
        if not self._started:
            async for _ in self:
                pass
        await self._done.wait()
        if self._error is not None:
            raise self._error
        if self._loop.result is None:
            raise AgentsError("The run stopped before it finished.")
        return self._loop.result

    async def text_stream(self) -> AsyncIterator[str]:
        """Only the text deltas."""
        async for event in self:
            if isinstance(event, TextDeltaEvent):
                yield event.delta


def run_streamed(
    agent: Agent[Ctx],
    input: Union[AgentInput, RunState],
    *,
    context: Any = None,
    session_id: Optional[str] = None,
    max_turns: int = DEFAULT_MAX_TURNS,
    memory: Optional[Dict[str, Any]] = None,
    user: Optional[str] = None,
    metadata: Optional[Dict[str, str]] = None,
    on_tool_end: Optional[Callable[[ToolResult, RunContext[Any]], Union[None, Awaitable[None]]]] = None,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    http_client: Optional[httpx.AsyncClient] = None,
) -> StreamedRunResult[Ctx]:
    """Like ``run()``, but streams events (text deltas, tool calls, handoffs, approvals) as they happen."""
    return StreamedRunResult(
        _Loop(agent, input, _options(context, session_id, max_turns, memory, user, metadata, on_tool_end, api_key, base_url, http_client))
    )
