"""Tests for cencori.observe: spans reach Cencori as OTLP/JSON."""

import asyncio
import gzip
import json
from typing import Any, Dict, List

import httpx
import pytest

pytest.importorskip("opentelemetry.sdk")

from cencori import observe as obs  # noqa: E402


@pytest.fixture()
def cencori() -> Any:
    """observe() against a fake Cencori; yields the requests it received."""
    received: List[Dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = request.content
        if request.headers.get("Content-Encoding") == "gzip":
            body = gzip.decompress(body)
        received.append({"path": request.url.path, "auth": request.headers["Authorization"], "body": json.loads(body)})
        return httpx.Response(200, json={})

    assert obs.observe(api_key="csk_test", base_url="https://cencori.test", service_name="tests")
    state = obs._state
    state.exporter._http = httpx.Client(transport=httpx.MockTransport(handler))
    yield received
    obs.flush()
    state.exporter.configure(capture_content=True)


def spans_of(received: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out = []
    for request in received:
        for resource in request["body"]["resourceSpans"]:
            for scope in resource["scopeSpans"]:
                out.extend(scope["spans"])
    return out


def attrs(span: Dict[str, Any]) -> Dict[str, Any]:
    return {a["key"]: next(iter(a["value"].values()), None) for a in span["attributes"]}


def test_trace_and_context_reach_cencori(cencori: List[Dict[str, Any]]) -> None:
    @obs.trace("answer", type="agent")
    def answer(question: str) -> str:
        with obs.trace("lookup", type="tool", input=question):
            return "42"

    with obs.with_context(user_id="u_1", session_id="s_1", tags=["beta"], metadata={"plan": "pro"}):
        assert answer("meaning of life?") == "42"
    assert obs.flush()

    assert cencori[0]["path"] == "/api/v1/traces"
    assert cencori[0]["auth"] == "Bearer csk_test"
    resource = {a["key"]: a["value"]["stringValue"] for a in cencori[0]["body"]["resourceSpans"][0]["resource"]["attributes"] if "stringValue" in a["value"]}
    assert resource["service.name"] == "tests"

    spans = {s["name"]: s for s in spans_of(cencori)}
    outer, inner = spans["answer"], spans["lookup"]
    assert inner["parentSpanId"] == outer["spanId"]
    assert inner["traceId"] == outer["traceId"] and len(outer["traceId"]) == 32
    a = attrs(outer)
    assert a["openinference.span.kind"] == "AGENT"
    assert json.loads(a["input.value"]) == {"question": "meaning of life?"}
    assert a["output.value"] == "42"
    assert a["user.id"] == "u_1" and a["session.id"] == "s_1"
    assert attrs(inner)["openinference.span.kind"] == "TOOL"


def test_async_steps_and_errors(cencori: List[Dict[str, Any]]) -> None:
    @obs.trace(type="chain")
    async def fails() -> None:
        raise ValueError("boom")

    with pytest.raises(ValueError):
        asyncio.run(fails())
    obs.flush()
    span = next(s for s in spans_of(cencori) if s["name"].endswith("fails"))
    assert span["status"]["code"] == 2
    assert any(e["name"] == "exception" for e in span["events"])


def test_content_off_drops_prompts(cencori: List[Dict[str, Any]]) -> None:
    obs.observe(capture_content=False)
    with obs.trace("secret-step", input="my password is hunter2"):
        pass
    obs.flush()
    span = next(s for s in spans_of(cencori) if s["name"] == "secret-step")
    assert "input.value" not in attrs(span)
    assert attrs(span)["openinference.span.kind"] == "CHAIN"
