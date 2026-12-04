"""
Cencori Observe: traces of your AI app in Cencori → Observability, from one call.

Install with ``pip install "cencori[observe]"``, then, first thing in your app::

    from cencori.observe import observe
    observe()  # reads CENCORI_API_KEY

Model calls through the OpenAI and Anthropic SDKs are recorded with their
prompts, responses, tokens and timing; LangChain's chains and tools too when
``openinference-instrumentation-langchain`` is installed. Everything is sent as
OpenTelemetry to Cencori's /v1/traces with your Cencori key.

Add who a request is for, and steps of your own::

    with with_context(user_id="u_123", session_id="chat_9", tags=["beta"]):
        answer = answer_ticket(ticket)

    @trace("answer-ticket", type="agent")
    def answer_ticket(ticket): ...

The Python counterpart of the TypeScript ``cencori/observe``.
"""

from __future__ import annotations

import contextvars
import functools
import inspect
import json
import logging
import os
import sys
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, Iterator, List, Literal, Optional, TypeVar, Union

try:
    from opentelemetry import trace as otel_trace
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import ReadableSpan, Span, SpanProcessor, TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.trace import Status, StatusCode
except ImportError as error:  # pragma: no cover - only without the extra
    raise ImportError(
        'cencori.observe needs OpenTelemetry: pip install "cencori[observe]"'
    ) from error

from .exporter import CencoriSpanExporter, _OFF, content_capture_default, to_otlp_json

__all__ = [
    "observe",
    "with_context",
    "trace",
    "flush",
    "shutdown",
    "CencoriSpanExporter",
    "to_otlp_json",
    "ObserveContext",
]

logger = logging.getLogger("cencori.observe")
F = TypeVar("F", bound=Callable[..., Any])
StepType = Literal["agent", "chain", "tool", "retriever", "llm", "embedding"]


@dataclass
class ObserveContext:
    """Who and what a stretch of work is for, put on every span started inside it."""

    user_id: Optional[str] = None
    session_id: Optional[str] = None
    tags: List[str] = field(default_factory=list)
    metadata: Dict[str, Union[str, int, float, bool]] = field(default_factory=dict)


_context: contextvars.ContextVar[Optional[ObserveContext]] = contextvars.ContextVar("cencori_observe_context", default=None)


class _ContextSpanProcessor(SpanProcessor):
    """Puts with_context's values (user, session, tags, metadata) on every span as it starts."""

    def on_start(self, span: Span, parent_context: Any = None) -> None:
        values = _context.get()
        if values is None:
            return
        if values.user_id:
            span.set_attribute("user.id", values.user_id)
        if values.session_id:
            span.set_attribute("session.id", values.session_id)
        if values.tags:
            span.set_attribute("tag.tags", list(values.tags))
        if values.metadata:
            span.set_attribute("metadata", json.dumps(values.metadata))

    def on_end(self, span: ReadableSpan) -> None:
        pass

    def shutdown(self) -> None:
        pass

    def force_flush(self, timeout_millis: int = 30_000) -> bool:
        return True


# (instrumentation module, class, the library it records) for each OpenInference
# instrumentation, tried in order. One whose library isn't installed is skipped quietly
# (instrumenting it anyway only logs a warning).
_INSTRUMENTORS = [
    ("openinference.instrumentation.openai", "OpenAIInstrumentor", "openai"),
    ("openinference.instrumentation.anthropic", "AnthropicInstrumentor", "anthropic"),
    ("openinference.instrumentation.langchain", "LangChainInstrumentor", "langchain_core"),
    ("openinference.instrumentation.llama_index", "LlamaIndexInstrumentor", "llama_index.core"),
    ("openinference.instrumentation.openai_agents", "OpenAIAgentsInstrumentor", "agents"),
]


class _State:
    def __init__(self, provider: TracerProvider, exporter: CencoriSpanExporter, instrumented: List[str], owns_global: bool) -> None:
        self.provider = provider
        self.exporter = exporter
        self.instrumented = instrumented
        self.owns_global = owns_global


_state: Optional[_State] = None


def _service_name(name: Optional[str]) -> str:
    if name:
        return name
    for env in ("CENCORI_SERVICE_NAME", "OTEL_SERVICE_NAME"):
        if os.environ.get(env):
            return os.environ[env]
    script = os.path.basename(sys.argv[0]) if sys.argv and sys.argv[0] else ""
    return os.path.splitext(script)[0] or "app"


def _instrument(provider: TracerProvider, capture_content: bool) -> List[str]:
    """Instrument every supported AI library that is installed, bound to Cencori's provider."""
    import importlib
    import importlib.util

    config = None
    if not capture_content:
        try:
            from openinference.instrumentation import TraceConfig

            config = TraceConfig(hide_inputs=True, hide_outputs=True, hide_input_messages=True, hide_output_messages=True)
        except ImportError:
            config = None
    done: List[str] = []
    for module_name, class_name, library in _INSTRUMENTORS:
        try:
            if importlib.util.find_spec(library.split(".")[0]) is None or importlib.util.find_spec(library) is None:
                continue
        except (ImportError, ValueError):
            continue
        try:
            instrumentor = getattr(importlib.import_module(module_name), class_name)()
        except Exception:
            continue  # not installed
        try:
            kwargs: Dict[str, Any] = {"tracer_provider": provider}
            if config is not None:
                kwargs["config"] = config
            instrumentor.instrument(**kwargs)
            done.append(class_name.replace("Instrumentor", ""))
        except Exception as error:  # its library isn't installed, or already instrumented
            logger.debug("[cencori] observe: %s skipped: %s", class_name, error)
    return done


def observe(
    *,
    api_key: Optional[str] = None,
    base_url: Optional[str] = None,
    service_name: Optional[str] = None,
    capture_content: Optional[bool] = None,
    debug: bool = False,
) -> bool:
    """
    Start sending traces to Cencori, and record the AI libraries that are
    installed (OpenAI, Anthropic, LangChain, LlamaIndex, OpenAI Agents, through
    their OpenInference instrumentations). Safe to call more than once: later
    calls change the options. Returns False when turned off (CENCORI_OBSERVE=false).

    Args:
        api_key: Default: CENCORI_API_KEY, read when each batch is sent.
        base_url: Default: CENCORI_BASE_URL, then https://cencori.com.
        service_name: Shown on every trace. Default: CENCORI_SERVICE_NAME,
            OTEL_SERVICE_NAME, or the script's name.
        capture_content: Record prompts and responses (default True;
            CENCORI_OBSERVE_CONTENT=false turns it off). Off, Cencori still gets
            the model, tokens, timing and errors of each call.
        debug: Log what happens to each batch (also CENCORI_OBSERVE_DEBUG=1).
    """
    global _state
    if _OFF.match(os.environ.get("CENCORI_OBSERVE", "")):
        return False
    if _state is not None:
        _state.exporter.configure(api_key=api_key, base_url=base_url, service_name=service_name, capture_content=capture_content, debug=debug or None)
        return True

    capture = capture_content if capture_content is not None else content_capture_default()
    exporter = CencoriSpanExporter(api_key=api_key, base_url=base_url, service_name=service_name, capture_content=capture_content, debug=debug)
    provider = TracerProvider(resource=Resource.create({
        "service.name": _service_name(service_name),
        "telemetry.sdk.name": "cencori-observe",
    }))
    provider.add_span_processor(_ContextSpanProcessor())
    provider.add_span_processor(BatchSpanProcessor(exporter))

    owns_global = isinstance(otel_trace.get_tracer_provider(), otel_trace.ProxyTracerProvider)
    if owns_global:
        otel_trace.set_tracer_provider(provider)
    else:
        logger.warning(
            "[cencori] observe: another OpenTelemetry setup is already running. AI calls are still sent to Cencori; "
            "to send your other spans too, add BatchSpanProcessor(CencoriSpanExporter()) to that setup."
        )

    instrumented = _instrument(provider, capture)
    _state = _State(provider, exporter, instrumented, owns_global)
    if debug:
        logger.warning("[cencori] observe: started; recording %s", ", ".join(instrumented) or "only your own trace() steps")
    return True


@contextmanager
def with_context(
    *,
    user_id: Optional[str] = None,
    session_id: Optional[str] = None,
    tags: Optional[List[str]] = None,
    metadata: Optional[Dict[str, Union[str, int, float, bool]]] = None,
) -> Iterator[ObserveContext]:
    """Put a user, session, tags or metadata on every span started inside (model calls included)."""
    current = _context.get() or ObserveContext()
    merged = ObserveContext(
        user_id=user_id or current.user_id,
        session_id=session_id or current.session_id,
        tags=list(dict.fromkeys([*current.tags, *(tags or [])])),
        metadata={**current.metadata, **(metadata or {})},
    )
    token = _context.set(merged)
    try:
        yield merged
    finally:
        _context.reset(token)


def _text(value: Any) -> str:
    if isinstance(value, str):
        return value
    try:
        return json.dumps(value, default=str)
    except (TypeError, ValueError):
        return str(value)


class trace:
    """
    Record a step of your own (an agent run, a tool, a pipeline stage) as a
    span, with the model calls made inside it as its children. Errors are
    recorded and re-raised. Use it as a decorator (sync or async; the
    arguments and return value are recorded) or a ``with`` block::

        @trace("answer-ticket", type="agent")
        async def answer_ticket(ticket): ...

        with trace("retrieve", type="retriever", input=query) as span:
            docs = search(query)
    """

    def __init__(self, name: Optional[str] = None, *, type: StepType = "chain", input: Any = None) -> None:
        self.name = name
        self.type = type
        self.input = input
        self._span: Any = None
        self._cm: Any = None

    @staticmethod
    def _tracer() -> Any:
        provider = _state.provider if _state is not None else otel_trace.get_tracer_provider()
        return provider.get_tracer("cencori")

    def _attributes(self, input: Any) -> Dict[str, Any]:
        attributes: Dict[str, Any] = {"openinference.span.kind": self.type.upper()}
        if input is not None:
            attributes["input.value"] = _text(input)
        return attributes

    def __enter__(self) -> Any:
        self._cm = self._tracer().start_as_current_span(self.name or "step", attributes=self._attributes(self.input))
        self._span = self._cm.__enter__()
        return self._span

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> Any:
        if exc is not None and self._span is not None:
            self._span.set_status(Status(StatusCode.ERROR, str(exc)))
        return self._cm.__exit__(exc_type, exc, tb)

    def __call__(self, fn: F) -> F:
        name = self.name or getattr(fn, "__qualname__", "step")
        signature = inspect.signature(fn)

        def inputs(args: Any, kwargs: Any) -> Any:
            if self.input is not None:
                return self.input
            try:
                bound = signature.bind_partial(*args, **kwargs)
                return {k: v for k, v in bound.arguments.items() if k not in ("self", "cls")}
            except TypeError:
                return None

        def finish(span: Any, result: Any) -> Any:
            if result is not None:
                span.set_attribute("output.value", _text(result))
            return result

        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def run_async(*args: Any, **kwargs: Any) -> Any:
                with self._tracer().start_as_current_span(name, attributes=self._attributes(inputs(args, kwargs))) as span:
                    return finish(span, await fn(*args, **kwargs))

            return run_async  # type: ignore[return-value]

        @functools.wraps(fn)
        def run(*args: Any, **kwargs: Any) -> Any:
            with self._tracer().start_as_current_span(name, attributes=self._attributes(inputs(args, kwargs))) as span:
                return finish(span, fn(*args, **kwargs))

        return run  # type: ignore[return-value]


def flush(timeout_millis: int = 30_000) -> bool:
    """Send every span recorded so far. Call it before a serverless function returns."""
    return _state.provider.force_flush(timeout_millis) if _state is not None else True


def shutdown() -> None:
    """Flush and stop sending traces."""
    global _state
    if _state is None:
        return
    _state.provider.shutdown()
    _state = None
