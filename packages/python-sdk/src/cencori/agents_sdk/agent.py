"""Agents: a model, instructions and tools."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Generic, List, Literal, Optional, TypeVar, Union

from .context import RunContext
from .tool import TOOL_NAME_PATTERN, FunctionTool, maybe_await, tool

Ctx = TypeVar("Ctx")

#: The model an agent uses when none is given: GPT OSS 120B on Cerebras, chosen for speed.
DEFAULT_MODEL = "gpt-oss-120b"


@dataclass
class GuardrailResult:
    #: True stops the run with GuardrailTripwireTriggered.
    tripwire_triggered: bool
    #: Anything you want back on the error.
    output_info: Any = None


GuardrailReturn = Union[GuardrailResult, bool]


@dataclass
class InputGuardrail(Generic[Ctx]):
    """Checks the user's input before the first model call: ``execute(run_context, agent, input_text)``."""

    name: str
    execute: Callable[[RunContext[Ctx], "Agent[Ctx]", str], Union[GuardrailReturn, Awaitable[GuardrailReturn]]]


@dataclass
class OutputGuardrail(Generic[Ctx]):
    """
    Checks the final answer before the run returns it: ``execute(run_context, agent, output)``.
    ``run_context.tool_results`` holds what each tool returned in the run, to tell the user's own
    data (which a tool fetched) from something the answer must not say.
    """

    name: str
    execute: Callable[[RunContext[Ctx], "Agent[Ctx]", Any], Union[GuardrailReturn, Awaitable[GuardrailReturn]]]


def input_guardrail(fn: Callable[..., Any]) -> InputGuardrail[Any]:
    """Decorator: ``@input_guardrail`` on ``def check(run_context, agent, input_text) -> GuardrailResult | bool``."""
    return InputGuardrail(name=fn.__name__, execute=fn)


def output_guardrail(fn: Callable[..., Any]) -> OutputGuardrail[Any]:
    """Decorator: ``@output_guardrail`` on ``def check(run_context, agent, output) -> GuardrailResult | bool``."""
    return OutputGuardrail(name=fn.__name__, execute=fn)


async def run_guardrail(guardrail: Any, *args: Any) -> GuardrailResult:
    verdict = await maybe_await(guardrail.execute(*args))
    if isinstance(verdict, GuardrailResult):
        return verdict
    return GuardrailResult(tripwire_triggered=bool(verdict))


@dataclass
class ToolResult:
    """One finished tool call: what the model asked for and what the tool gave back."""

    call_id: str
    tool_name: str
    #: The model's arguments, as JSON text.
    arguments: str
    #: What the model was given back.
    output: str
    agent_name: str


@dataclass
class ModelSettings:
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    #: How hard a reasoning model thinks before answering; "none" skips thinking where allowed.
    reasoning_effort: Optional[Literal["none", "low", "medium", "high"]] = None


def _tool_safe(name: str) -> str:
    safe = re.sub(r"[^a-z0-9_-]+", "_", name.lower()).strip("_")
    return safe or "agent"


@dataclass
class Agent(Generic[Ctx]):
    """
    An agent: a model, instructions and tools. It holds no state; ``run()``
    drives it in a Cencori session.

    Example::

        support = Agent(
            name="Support",
            instructions="Answer order questions. Be brief.",
            model="claude-sonnet-4-5",
            tools=[get_order],
        )
    """

    #: Shown in traces, and used for handoff tool names (transfer_to_<name>).
    name: str
    #: System prompt. A function of the run context gives per-user instructions.
    instructions: Union[str, Callable[[RunContext[Ctx]], Union[str, Awaitable[str]]], None] = None
    #: Any model in the Cencori catalog. Default: DEFAULT_MODEL.
    model: str = DEFAULT_MODEL
    tools: List[FunctionTool] = field(default_factory=list)
    #: Agents this one can hand the conversation to.
    handoffs: List["Agent[Ctx]"] = field(default_factory=list)
    #: Tells other agents when to hand off to this one.
    handoff_description: Optional[str] = None
    #: Structured final output: a pydantic model or a JSON Schema dict.
    output_type: Any = None
    model_settings: ModelSettings = field(default_factory=ModelSettings)
    input_guardrails: List[InputGuardrail[Ctx]] = field(default_factory=list)
    output_guardrails: List[OutputGuardrail[Ctx]] = field(default_factory=list)
    #: Give the agent the built-in render_ui tool: it can answer with cards,
    #: tables, charts and forms (rendered by cencori/react's <AgentChat>).
    widgets: bool = False
    #: Run an agent stored in Cencori by its id (see Agent.from_cencori).
    cencori_agent_id: Optional[str] = None

    def __post_init__(self) -> None:
        if not self.name or not self.name.strip():
            raise TypeError("An agent needs a name.")
        if not self.model or not self.model.strip():
            raise TypeError(f'Agent "{self.name}" needs a model.')
        names = set()
        for tool_name in [t.name for t in self.tools] + [Agent.handoff_tool_name(a) for a in self.handoffs]:
            if tool_name in names:
                raise TypeError(f'Agent "{self.name}" has two tools named "{tool_name}".')
            names.add(tool_name)

    def __hash__(self) -> int:
        return id(self)

    def __eq__(self, other: object) -> bool:
        return self is other

    def clone(self, **overrides: Any) -> "Agent[Ctx]":
        """A copy with some fields changed."""
        values = {f: getattr(self, f) for f in self.__dataclass_fields__}
        values.update(overrides)
        return Agent(**values)

    @classmethod
    def from_cencori(cls, agent_id: str, *, name: str = "Agent", **options: Any) -> "Agent[Any]":
        """
        An agent stored in Cencori, run by id. Its model, instructions, stored
        tools and widgets setting come from Cencori; add local tools, guardrails
        or handoffs here as for any agent::

            support = Agent.from_cencori("agent_123", tools=[lookup_order])
            await run(support, "Where is order 1042?")
        """
        if not agent_id or not isinstance(agent_id, str):
            raise TypeError("Agent.from_cencori needs the stored agent's id.")
        return cls(name=name, cencori_agent_id=agent_id, **options)

    @staticmethod
    def handoff_tool_name(agent: "Agent[Any]") -> str:
        """The tool name a handoff to this agent goes by."""
        tool_name = f"transfer_to_{_tool_safe(agent.name)}"[:64]
        if not TOOL_NAME_PATTERN.match(tool_name):
            raise TypeError(f'Can\'t make a handoff tool name for "{agent.name}".')
        return tool_name

    async def resolve_instructions(self, run_context: RunContext[Ctx]) -> Optional[str]:
        if callable(self.instructions):
            resolved = await maybe_await(self.instructions(run_context))
            return None if resolved is None else str(resolved)
        return self.instructions

    def as_tool(
        self,
        *,
        tool_name: Optional[str] = None,
        tool_description: Optional[str] = None,
        max_turns: Optional[int] = None,
    ) -> FunctionTool:
        """
        Use this agent as a tool of another: it runs on its own (in its own
        session) and returns its final answer, while the calling agent keeps
        the conversation. Compare handoffs, where this agent would take it over.
        """
        agent = self

        async def ask(run_context: RunContext[Any], input: str) -> Any:
            from .run import run

            options = run_context._options
            result = await run(
                agent,
                input,
                context=run_context.context,
                max_turns=max_turns or (options.max_turns if options else 10),
                api_key=options.api_key if options else None,
                base_url=options.base_url if options else None,
                http_client=options.http_client if options else None,
                user=options.user if options else None,
                metadata={**((options.metadata if options else None) or {}), "parent_session_id": run_context.session_id},
            )
            return result.final_output

        summary = tool_description or self.handoff_description or f"Ask the {self.name} agent."
        ask.__doc__ = summary + f"\n\nArgs:\n    input: What to ask {self.name}.\n"
        return tool(name=tool_name or _tool_safe(self.name)[:64])(ask)
