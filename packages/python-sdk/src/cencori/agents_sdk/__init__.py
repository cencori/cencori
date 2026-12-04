"""
Cencori Agents SDK: build agents in code, run them on Cencori.

Your tools run in your process; the agent loop, sessions, approvals, memory,
guardrails, billing and traces run on Cencori, with any model in the catalog::

    from cencori.agents_sdk import Agent, run, tool

    @tool
    async def get_order(order_id: str) -> dict:
        \"\"\"Look up an order by id.\"\"\"
        return await db.orders.find(order_id)

    support = Agent(name="Support", instructions="Answer order questions.", tools=[get_order])
    result = await run(support, "Where is order 1042?")
    print(result.final_output)

The Python counterpart of the TypeScript ``cencori/agents``.
"""

from .agent import (
    DEFAULT_MODEL,
    Agent,
    GuardrailResult,
    InputGuardrail,
    ModelSettings,
    OutputGuardrail,
    ToolResult,
    input_guardrail,
    output_guardrail,
)
from .context import RunContext
from .errors import (
    AgentsError,
    CencoriRunError,
    GuardrailTripwireTriggered,
    MaxTurnsExceededError,
    SchemaValidationError,
)
from .human import (
    HUMAN_HANDOFF_TOOL,
    HumanMessage,
    HumanStatus,
    human_handoff,
    human_reply,
    human_status,
    release_to_agent,
)
from .input import file, image, input_text
from .run import (
    AgentUpdatedEvent,
    HandoffEvent,
    HandoffItem,
    HumanHandoffEvent,
    InterruptionEvent,
    MessageItem,
    RunItem,
    RunResult,
    RunState,
    RunStep,
    RunStreamEvent,
    StreamedRunResult,
    TextDeltaEvent,
    ToolApprovalItem,
    ToolCallEvent,
    ToolCallItem,
    ToolOutputEvent,
    ToolOutputItem,
    Usage,
    WidgetEvent,
    WidgetItem,
    WithHumanEvent,
    run,
    run_streamed,
    run_sync,
)
from .tool import FunctionTool, function_tool, tool
from .web import web_fetch, web_search

__all__ = [
    "Agent",
    "DEFAULT_MODEL",
    "ModelSettings",
    "RunContext",
    # Tools
    "tool",
    "function_tool",
    "FunctionTool",
    "web_search",
    "web_fetch",
    # Running
    "run",
    "run_sync",
    "run_streamed",
    "RunResult",
    "StreamedRunResult",
    "RunState",
    "RunStep",
    "Usage",
    "ToolResult",
    "ToolApprovalItem",
    # Items and events
    "RunItem",
    "MessageItem",
    "ToolCallItem",
    "ToolOutputItem",
    "HandoffItem",
    "WidgetItem",
    "RunStreamEvent",
    "AgentUpdatedEvent",
    "TextDeltaEvent",
    "ToolCallEvent",
    "ToolOutputEvent",
    "HandoffEvent",
    "WidgetEvent",
    "InterruptionEvent",
    "HumanHandoffEvent",
    "WithHumanEvent",
    # Guardrails
    "InputGuardrail",
    "OutputGuardrail",
    "GuardrailResult",
    "input_guardrail",
    "output_guardrail",
    # Human handoff
    "human_handoff",
    "human_reply",
    "release_to_agent",
    "human_status",
    "HumanMessage",
    "HumanStatus",
    "HUMAN_HANDOFF_TOOL",
    # Input
    "image",
    "file",
    "input_text",
    # Errors
    "AgentsError",
    "CencoriRunError",
    "GuardrailTripwireTriggered",
    "MaxTurnsExceededError",
    "SchemaValidationError",
]
