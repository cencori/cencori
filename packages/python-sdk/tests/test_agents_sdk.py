"""Tests for cencori.agents_sdk: the run loop against a fake Cencori."""

import asyncio
import json
from typing import Any, Dict, List, Optional, Tuple, Union

import httpx
import pytest
from pydantic import BaseModel

from cencori.agents_sdk import (
    Agent,
    CencoriRunError,
    GuardrailResult,
    GuardrailTripwireTriggered,
    MaxTurnsExceededError,
    RunContext,
    RunState,
    input_guardrail,
    output_guardrail,
    run,
    run_streamed,
    run_sync,
    tool,
)

Sse = List[Tuple[str, Dict[str, Any]]]


def sse(events: Sse) -> bytes:
    return "".join(f"event: {name}\ndata: {json.dumps(data)}\n\n" for name, data in events).encode()


def completed(text: str) -> Sse:
    return [
        ("turn.started", {"turn_number": 1}),
        ("output_text.delta", {"delta": text}),
        ("turn.completed", {
            "turn_number": 1,
            "output": {"output": []},
            "usage": {"input_tokens": 10, "output_tokens": 5, "total_tokens": 15},
            "trace": {"model": "gpt-5.6-luna", "provider": "openai", "used_fallback": False, "cost_usd": 0, "provider_cost_usd": 0.002},
        }),
    ]


def paused(actions: List[Dict[str, Any]]) -> Sse:
    return [
        ("turn.started", {"turn_number": 1}),
        ("turn.paused", {
            "action_id": actions[0]["id"],
            "tool": actions[0]["tool"],
            "actions": [
                {
                    "action_id": a["id"],
                    "tool": a["tool"],
                    "arguments": json.dumps(a.get("args", {})),
                    "needs_approval": a.get("approval", False),
                    **({"runs_on": a["runs_on"]} if a.get("runs_on") else {}),
                }
                for a in actions
            ],
            "usage": {"input_tokens": 100, "output_tokens": 20, "total_tokens": 120},
        }),
    ]


class FakeCencori:
    """Answers sessions, turns and approvals in order, recording each request."""

    def __init__(self, script: List[Union[Sse, httpx.Response]], legacy: bool = False) -> None:
        self.script = list(script)
        self.legacy = legacy
        self.requests: List[Tuple[str, Dict[str, Any]]] = []
        self.sessions = 0

    def _answer(self, headers: Optional[Dict[str, str]] = None) -> httpx.Response:
        if not self.script:
            raise AssertionError("unexpected request")
        nxt = self.script.pop(0)
        if isinstance(nxt, httpx.Response):
            return nxt
        return httpx.Response(200, content=sse(nxt), headers={"Content-Type": "text/event-stream", **(headers or {})})

    def handler(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        self.requests.append((request.url.path, body))
        assert request.headers["CENCORI_API_KEY"] == "csk_test"
        if request.url.path == "/v1/sessions":
            self.sessions += 1
            if body.get("turn") and not self.legacy:
                return self._answer({"X-Cencori-Session-Id": f"ses_{self.sessions}"})
            return httpx.Response(201, json={"id": f"ses_{self.sessions}"})
        return self._answer()

    @property
    def options(self) -> Dict[str, Any]:
        return {
            "api_key": "csk_test",
            "base_url": "https://cencori.test",
            "http_client": httpx.AsyncClient(transport=httpx.MockTransport(self.handler)),
        }

    def paths(self) -> List[str]:
        return [p for p, _ in self.requests]


@tool
async def get_order(order_id: str) -> dict:
    """Look up an order.

    Args:
        order_id: The order number.
    """
    return {"id": order_id, "status": "shipped"}


def go(coro: Any) -> Any:
    return asyncio.run(coro)


class TestRun:
    def test_answers_in_one_turn(self) -> None:
        cencori = FakeCencori([completed("Hello!")])
        agent = Agent(name="Greeter", instructions="Be kind.", model="gpt-4o")
        result = go(run(agent, "Hi", **cencori.options))

        assert result.final_output == "Hello!"
        assert result.session_id == "ses_1"
        assert result.last_agent is agent
        assert result.usage.total_tokens == 15
        assert result.steps[0].model == "gpt-5.6-luna"
        assert result.steps[0].provider_cost_usd == 0.002
        path, body = cencori.requests[0]
        assert path == "/v1/sessions"
        assert body["turn"]["instructions"] == "Be kind."
        assert body["turn"]["model"] == "gpt-4o"
        assert body["turn"]["pause_on_tool_calls"] is True
        assert body["metadata"]["agent"] == "Greeter"
        assert body["metadata"]["sdk"] == "cencori/agents"  # what the console files as "SDK"
        assert body["turn"]["metadata"] == {"sdk": "cencori/agents", "agent": "Greeter"}

    def test_falls_back_for_servers_without_turn_on_create(self) -> None:
        cencori = FakeCencori([completed("Hi")], legacy=True)
        result = go(run(Agent(name="A"), "Hi", **cencori.options))
        assert result.final_output == "Hi"
        assert cencori.paths() == ["/v1/sessions", "/v1/sessions/ses_1/turns"]

    def test_runs_tools_locally_and_resumes(self) -> None:
        cencori = FakeCencori([paused([{"id": "a1", "tool": "get_order", "args": {"order_id": "1042"}}]), completed("It shipped.")])
        seen: List[str] = []
        agent = Agent(name="Support", tools=[get_order])
        result = go(run(agent, "Where is 1042?", on_tool_end=lambda r, ctx: seen.append(r.output), **cencori.options))

        assert result.final_output == "It shipped."
        assert cencori.paths() == ["/v1/sessions", "/v1/sessions/ses_1/approve"]
        approve = cencori.requests[1][1]
        assert approve["action_id"] == "a1"
        assert json.loads(approve["tool_results"][0]["output"]) == {"id": "1042", "status": "shipped"}
        assert seen and "shipped" in seen[0]
        assert [i.type for i in result.new_items] == ["tool_call", "tool_output", "message"]
        assert result.usage.total_tokens == 135
        assert len(result.steps) == 2
        wired = cencori.requests[0][1]["turn"]["tools"][0]["function"]
        assert wired["name"] == "get_order"
        assert wired["parameters"]["required"] == ["order_id"]

    def test_sync_tools_and_run_context(self) -> None:
        @tool
        def whoami(ctx: RunContext, loud: bool = False) -> str:
            """Who is asking."""
            return ctx.context["user"].upper() if loud else ctx.context["user"]

        cencori = FakeCencori([paused([{"id": "a1", "tool": "whoami", "args": {"loud": True}}]), completed("Ada")])
        go(run(Agent(name="A", tools=[whoami]), "Who am I?", context={"user": "ada"}, **cencori.options))
        assert cencori.requests[1][1]["tool_results"][0]["output"] == "ADA"

    def test_bad_arguments_go_back_to_the_model(self) -> None:
        cencori = FakeCencori([paused([{"id": "a1", "tool": "get_order", "args": {"wrong": 1}}]), completed("Sorry")])
        go(run(Agent(name="A", tools=[get_order]), "?", **cencori.options))
        output = cencori.requests[1][1]["tool_results"][0]["output"]
        assert output.startswith("Error running get_order")

    def test_approval_pauses_then_resumes_from_state(self) -> None:
        @tool(needs_approval=True)
        def refund(order_id: str) -> str:
            """Refund an order."""
            return f"refunded {order_id}"

        cencori = FakeCencori([paused([{"id": "a1", "tool": "refund", "args": {"order_id": "7"}, "approval": True}]), completed("Done.")])
        agent = Agent(name="Support", tools=[refund])
        options = cencori.options
        first = go(run(agent, "Refund 7", **options))
        assert first.final_output is None
        assert [i.tool_name for i in first.interruptions] == ["refund"]
        assert cencori.requests[0][1]["turn"]["tools"][0]["needsApproval"] is True

        # Through JSON, as if decided later in another process.
        state = RunState.from_json(first.state.to_json())
        state.approve(first.interruptions[0])
        second = go(run(agent, state, **options))
        assert second.final_output == "Done."
        assert cencori.requests[1][1]["tool_results"][0]["output"] == "refunded 7"

    def test_rejected_call_tells_the_model(self) -> None:
        @tool(needs_approval=lambda ctx, args, call_id: float(args["amount"]) > 100)
        def pay(amount: float) -> str:
            """Pay."""
            return "paid"

        cencori = FakeCencori([paused([{"id": "a1", "tool": "pay", "args": {"amount": 500}}]), completed("OK, not paid.")])
        agent = Agent(name="A", tools=[pay])
        options = cencori.options
        first = go(run(agent, "Pay 500", **options))
        assert first.interruptions
        first.state.reject(first.interruptions[0], message="too much")
        go(run(agent, first.state, **options))
        assert "rejected this call: too much" in cencori.requests[1][1]["tool_results"][0]["output"]

    def test_handoff_switches_agent(self) -> None:
        billing = Agent(name="Billing", instructions="Handle bills.", model="claude-sonnet-4-5")
        triage = Agent(name="Triage", handoffs=[billing])
        cencori = FakeCencori([paused([{"id": "h1", "tool": "transfer_to_billing"}]), completed("Your bill is $5.")])
        result = go(run(triage, "My bill?", **cencori.options))

        assert result.last_agent is billing
        nxt = cencori.requests[1][1]["next"]
        assert nxt["instructions"] == "Handle bills."
        assert nxt["model"] == "claude-sonnet-4-5"
        assert any(i.type == "handoff" for i in result.new_items)

    def test_structured_output(self) -> None:
        class Answer(BaseModel):
            city: str
            days: int

        cencori = FakeCencori([completed('{"city": "Lagos", "days": 3}')])
        result = go(run(Agent(name="Planner", output_type=Answer), "Plan", **cencori.options))
        assert result.final_output == Answer(city="Lagos", days=3)
        fmt = cencori.requests[0][1]["turn"]["response_format"]
        assert fmt["json_schema"]["schema"]["required"] == ["city", "days"]

    def test_guardrails(self) -> None:
        @input_guardrail
        def no_secrets(ctx: RunContext, agent: Agent, text: str) -> bool:
            return "password" in text

        cencori = FakeCencori([])
        with pytest.raises(GuardrailTripwireTriggered):
            go(run(Agent(name="A", input_guardrails=[no_secrets]), "my password is x", **cencori.options))
        assert cencori.requests == []

        @output_guardrail
        async def no_cats(ctx: RunContext, agent: Agent, output: Any) -> GuardrailResult:
            return GuardrailResult(tripwire_triggered="cat" in output, output_info="cats")

        cencori = FakeCencori([completed("a cat")])
        with pytest.raises(GuardrailTripwireTriggered) as caught:
            go(run(Agent(name="A", output_guardrails=[no_cats]), "hi", **cencori.options))
        assert caught.value.output_info == "cats"

    def test_max_turns(self) -> None:
        cencori = FakeCencori([paused([{"id": "a1", "tool": "get_order", "args": {"order_id": "1"}}])])
        with pytest.raises(MaxTurnsExceededError):
            go(run(Agent(name="A", tools=[get_order]), "?", max_turns=1, **cencori.options))

    def test_errors(self) -> None:
        cencori = FakeCencori([httpx.Response(402, json={"error": {"message": "Out of credits", "code": "insufficient_credits"}})])
        with pytest.raises(CencoriRunError) as caught:
            go(run(Agent(name="A"), "hi", **cencori.options))
        assert caught.value.status == 402
        assert caught.value.code == "insufficient_credits"

        cencori = FakeCencori([[("turn.failed", {"output": {"error": "Blocked by policy"}})]])
        with pytest.raises(CencoriRunError, match="Blocked by policy"):
            go(run(Agent(name="A"), "hi", **cencori.options))

    def test_with_human(self) -> None:
        cencori = FakeCencori([[("owner.handling", {})]])
        result = go(run(Agent(name="A"), "hello?", session_id="ses_9", **cencori.options))
        assert result.with_human is True
        assert cencori.paths() == ["/v1/sessions/ses_9/turns"]

    def test_streaming(self) -> None:
        cencori = FakeCencori([paused([{"id": "a1", "tool": "get_order", "args": {"order_id": "1"}}]), completed("Shipped.")])

        async def main() -> Tuple[List[str], Any]:
            streamed = run_streamed(Agent(name="A", tools=[get_order]), "?", **cencori.options)
            kinds = [event.type async for event in streamed]
            return kinds, await streamed.result()

        kinds, result = go(main())
        assert kinds == ["agent_updated", "tool_call", "tool_output", "text_delta"]
        assert result.final_output == "Shipped."

    def test_run_sync(self) -> None:
        cencori = FakeCencori([completed("sync!")])
        assert run_sync(Agent(name="A"), "hi", **cencori.options).final_output == "sync!"


class TestTools:
    def test_signature_schema(self) -> None:
        assert get_order.description == "Look up an order."
        assert get_order.parameters["properties"]["order_id"]["description"] == "The order number."

    def test_duplicate_tool_names(self) -> None:
        with pytest.raises(TypeError):
            Agent(name="A", tools=[get_order, get_order])

    def test_as_tool_runs_a_child_session(self) -> None:
        researcher = Agent(name="Researcher", handoff_description="Finds facts.")
        lead = Agent(name="Lead", tools=[researcher.as_tool()])
        cencori = FakeCencori([
            paused([{"id": "a1", "tool": "researcher", "args": {"input": "capital of Nigeria?"}}]),
            completed("Abuja"),
            completed("The capital is Abuja."),
        ])
        result = go(run(lead, "?", **cencori.options))
        assert result.final_output == "The capital is Abuja."
        child = cencori.requests[1][1]
        assert child["metadata"]["parent_session_id"] == "ses_1"
        assert cencori.requests[2][1]["tool_results"][0]["output"] == "Abuja"
