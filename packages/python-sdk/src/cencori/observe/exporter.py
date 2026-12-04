"""
Sends spans to Cencori (POST /api/v1/traces) as OTLP/JSON, authenticated with the
project's Cencori key. Written here rather than taken from OpenTelemetry's OTLP
exporter, which brings protobuf and grpc with it.

The key is read when a batch is sent, not when the exporter is made, so
``observe()`` can run before a .env file is loaded.
"""

from __future__ import annotations

import gzip
import json
import logging
import os
import re
import time
from typing import Any, Dict, List, Optional, Sequence

import httpx
from opentelemetry import context as otel_context
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult

try:
    from opentelemetry.context import _SUPPRESS_INSTRUMENTATION_KEY
except ImportError:  # pragma: no cover - older opentelemetry-api
    _SUPPRESS_INSTRUMENTATION_KEY = "suppress_instrumentation"

logger = logging.getLogger("cencori.observe")

DEFAULT_BASE_URL = "https://cencori.com"
TIMEOUT_SECONDS = 10.0
MAX_RETRY_WAIT_SECONDS = 10.0
_OFF = re.compile(r"^(0|false|off)$", re.IGNORECASE)

#: Attributes and events that carry what was said: prompts, replies, tool arguments and
#: results, as each instrumentation library names them. Removed when content capture is off.
CONTENT_ATTRIBUTE = re.compile(
    r"^(gen_ai\.(prompt|completion)\.\d+\.|gen_ai\.(input|output)\.messages$|gen_ai\.tool\.call\.(arguments|result)$"
    r"|gen_ai\.system_instructions$|llm\.(input|output)_messages\.|llm\.prompts?\b|llm\.prompt_template\."
    r"|input\.value$|output\.value$|ai\.prompt|ai\.response\.(text|object|toolCalls|reasoning)"
    r"|ai\.toolCall\.(args|input|result|output)$|traceloop\.entity\.(input|output)$)"
)
CONTENT_EVENT = re.compile(r"^gen_ai\.(system|user|assistant|tool)\.message$|^gen_ai\.choice$")


def content_capture_default() -> bool:
    return not _OFF.match(os.environ.get("CENCORI_OBSERVE_CONTENT", ""))


def _any_value(value: Any) -> Dict[str, Any]:
    if value is None:
        return {}
    if isinstance(value, bool):
        return {"boolValue": value}
    if isinstance(value, int):
        return {"intValue": str(value)}
    if isinstance(value, float):
        return {"doubleValue": value}
    if isinstance(value, str):
        return {"stringValue": value}
    if isinstance(value, (list, tuple)):
        return {"arrayValue": {"values": [_any_value(v) for v in value]}}
    return {"stringValue": str(value)}


def _key_values(attributes: Optional[Any], drop_content: bool = False) -> List[Dict[str, Any]]:
    return [
        {"key": key, "value": _any_value(value)}
        for key, value in dict(attributes or {}).items()
        if not (drop_content and CONTENT_ATTRIBUTE.match(key))
    ]


def _scope(span: ReadableSpan) -> Any:
    return getattr(span, "instrumentation_scope", None) or getattr(span, "instrumentation_info", None)


def to_otlp_json(
    spans: Sequence[ReadableSpan], *, service_name: Optional[str] = None, capture_content: bool = True
) -> Dict[str, Any]:
    """Spans as an OTLP/JSON ExportTraceServiceRequest, grouped by resource and scope."""
    drop = not capture_content
    by_resource: Dict[int, Dict[str, Any]] = {}
    for span in spans:
        resource = span.resource
        entry = by_resource.setdefault(id(resource), {"resource": resource, "scopes": {}})
        scope = _scope(span)
        key = (getattr(scope, "name", ""), getattr(scope, "version", None) or "")
        entry["scopes"].setdefault(key, []).append(span)

    resource_spans = []
    for entry in by_resource.values():
        attributes = dict(entry["resource"].attributes) if entry["resource"] is not None else {}
        if service_name:
            attributes["service.name"] = service_name
        scope_spans = []
        for (name, version), items in entry["scopes"].items():
            scope_spans.append({
                "scope": {"name": name, **({"version": version} if version else {})},
                "spans": [_span(span, drop) for span in items],
            })
        resource_spans.append({"resource": {"attributes": _key_values(attributes)}, "scopeSpans": scope_spans})
    return {"resourceSpans": resource_spans}


def _span(span: ReadableSpan, drop: bool) -> Dict[str, Any]:
    ctx = span.context
    out: Dict[str, Any] = {
        "traceId": format(ctx.trace_id, "032x"),
        "spanId": format(ctx.span_id, "016x"),
        "name": span.name,
        # The API's SpanKind starts at INTERNAL = 0; OTLP's at UNSPECIFIED = 0.
        "kind": span.kind.value + 1,
        "startTimeUnixNano": str(span.start_time or 0),
        "endTimeUnixNano": str(span.end_time or span.start_time or 0),
        "attributes": _key_values(span.attributes, drop),
        "events": [
            {"name": e.name, "timeUnixNano": str(e.timestamp), "attributes": _key_values(e.attributes, drop)}
            for e in span.events
            if not (drop and CONTENT_EVENT.match(e.name))
        ],
        "status": {"code": span.status.status_code.value, **({"message": span.status.description} if span.status.description else {})},
    }
    if span.parent is not None:
        out["parentSpanId"] = format(span.parent.span_id, "016x")
    return out


class CencoriSpanExporter(SpanExporter):
    """
    An OpenTelemetry span exporter for Cencori. ``observe()`` sets it up for you;
    use it directly to add Cencori to an OpenTelemetry setup you already have::

        provider.add_span_processor(BatchSpanProcessor(CencoriSpanExporter()))
    """

    def __init__(
        self,
        *,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        service_name: Optional[str] = None,
        capture_content: Optional[bool] = None,
        debug: bool = False,
    ) -> None:
        self.api_key = api_key
        self.base_url = base_url
        self.service_name = service_name
        self.capture_content = capture_content
        self.debug = debug
        self._warned_no_key = False
        self._stopped = False
        self._http = httpx.Client(timeout=TIMEOUT_SECONDS)

    def configure(self, **options: Any) -> None:
        """Change options for batches sent from now on."""
        for key, value in options.items():
            if value is not None and hasattr(self, key):
                setattr(self, key, value)

    def _log(self, message: str) -> None:
        if self.debug or os.environ.get("CENCORI_OBSERVE_DEBUG") == "1":
            logger.warning("[cencori] observe: %s", message)

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        if self._stopped:
            return SpanExportResult.FAILURE
        api_key = self.api_key or os.environ.get("CENCORI_API_KEY")
        if not api_key:
            if not self._warned_no_key:
                self._warned_no_key = True
                logger.warning("[cencori] observe: CENCORI_API_KEY is not set, so traces are not being sent to Cencori.")
            return SpanExportResult.FAILURE
        base = (self.base_url or os.environ.get("CENCORI_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        capture = self.capture_content if self.capture_content is not None else content_capture_default()
        payload = json.dumps(to_otlp_json(spans, service_name=self.service_name, capture_content=capture)).encode()
        headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
        body = payload
        if len(payload) > 1024:
            body = gzip.compress(payload)
            headers["Content-Encoding"] = "gzip"

        # Never trace our own export: an instrumented HTTP client would loop on it.
        token = otel_context.attach(otel_context.set_value(_SUPPRESS_INSTRUMENTATION_KEY, True))
        try:
            for attempt in range(2):
                wait = 1.0
                try:
                    response = self._http.post(f"{base}/api/v1/traces", content=body, headers=headers)
                    if response.is_success:
                        self._log(f"sent {len(spans)} span(s)")
                        return SpanExportResult.SUCCESS
                    # Only a rate limit or Cencori's own failure is worth sending again.
                    if response.status_code != 429 and response.status_code < 500:
                        logger.warning(
                            "[cencori] observe: Cencori refused %d span(s) (%d): %s",
                            len(spans), response.status_code, response.text[:200],
                        )
                        return SpanExportResult.FAILURE
                    retry_after = response.headers.get("retry-after")
                    if retry_after and retry_after.isdigit():
                        wait = min(float(retry_after), MAX_RETRY_WAIT_SECONDS)
                    self._log(f"Cencori answered {response.status_code}; {'retrying' if attempt == 0 else 'dropping the batch'}")
                except httpx.HTTPError as error:
                    self._log(f"sending failed ({error}); {'retrying' if attempt == 0 else 'dropping the batch'}")
                if attempt == 0:
                    time.sleep(wait)
            return SpanExportResult.FAILURE
        finally:
            otel_context.detach(token)

    def force_flush(self, timeout_millis: int = 30_000) -> bool:
        return True

    def shutdown(self) -> None:
        self._stopped = True
        self._http.close()

