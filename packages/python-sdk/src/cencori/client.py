"""Cencori SDK client."""

import asyncio
import math
import re
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Dict, Optional, cast

import httpx

from .agents import AgentsModule
from .ai import AIModule
from .api_keys import APIKeysModule
from .errors import (
    AuthenticationError,
    CencoriError,
    InsufficientCreditsError,
    ProviderError,
    RateLimitError,
    SafetyError,
)
from .memory import MemoryModule
from .metrics import MetricsModule
from .projects import ProjectsModule
from .sessions import SessionsModule
from .telemetry import TelemetryModule
from .vision import VisionModule
from .voice import VoiceModule
from .documents import DocumentsModule
from .embedded import EmbeddedModule
from .judgment import JudgmentModule
from .web import WebModule


class ComputeModule:
    """
    Compute module - Serverless functions & GPU access.

    🚧 Coming Soon
    """

    def run(self, function_name: str, **kwargs: Any) -> Any:
        """Run a serverless function."""
        raise NotImplementedError("Compute module coming soon")


class WorkflowModule:
    """
    Workflow module - AI pipelines & orchestration.

    🚧 Coming Soon
    """

    def trigger(self, workflow_id: str, **kwargs: Any) -> Any:
        """Trigger a workflow."""
        raise NotImplementedError("Workflow module coming soon")


class StorageModule:
    """
    Storage module - Vector database, knowledge base, RAG.

    🚧 Coming Soon
    """

    def __init__(self) -> None:
        self.vectors = VectorsSubmodule()


class VectorsSubmodule:
    """Vector storage submodule."""

    def search(self, query: str, **kwargs: Any) -> Any:
        """Search vectors."""
        raise NotImplementedError("Storage module coming soon")

    def upsert(self, vectors: Any, **kwargs: Any) -> Any:
        """Upsert vectors."""
        raise NotImplementedError("Storage module coming soon")


class Cencori:
    """
    Cencori SDK client.

    One SDK for AI Gateway, Compute, Workflow, and Storage.
    Every operation is secured, logged, and tracked.

    Args:
        api_key: Your Cencori API key (starts with 'csk_')
        base_url: API base URL (default: https://cencori.com)
        timeout: Request timeout in seconds (default: 30)

    Example:
        >>> from cencori import Cencori
        >>> cencori = Cencori(api_key="csk_...")
        >>> response = cencori.ai.chat(
        ...     messages=[{"role": "user", "content": "Hello!"}]
        ... )
        >>> print(response.content)
    """

    def __init__(
        self,
        api_key: Optional[str] = None,
        base_url: str = "https://cencori.com",
        timeout: float = 30.0,
    ) -> None:
        import os

        # Get API key from argument or environment
        resolved_api_key = api_key or os.environ.get("CENCORI_API_KEY")

        if not resolved_api_key:
            raise ValueError(
                "Cencori API key is required. "
                "Pass it via Cencori(api_key='csk_...') or set CENCORI_API_KEY environment variable."
            )

        self._api_key = resolved_api_key
        self._base_url = base_url.rstrip("/")
        self._timeout = timeout
        self._http: Optional[httpx.Client] = None
        self._async_http: Optional[httpx.AsyncClient] = None
        self._async_http_loop: Optional[asyncio.AbstractEventLoop] = None

        # Initialize modules
        self.ai = AIModule(self)
        self.vision = VisionModule(self)
        self.voice = VoiceModule(self)
        self.documents = DocumentsModule(self)
        self.agents = AgentsModule(self)
        self.memory = MemoryModule(self)
        self.sessions = SessionsModule(self)
        self.telemetry = TelemetryModule(self)
        self.projects = ProjectsModule(self)
        self.api_keys = APIKeysModule(self)
        self.metrics = MetricsModule(self)
        self.embedded = EmbeddedModule(self)
        self.web = WebModule(self)
        self.judgment = JudgmentModule(self)
        # The model registry, as cencori.models in the TypeScript SDK.
        self.models = self.embedded.models

        self.compute = ComputeModule()
        self.workflow = WorkflowModule()
        self.storage = StorageModule()

    # =========================================================================
    # Connection pooling
    # =========================================================================

    def _http_client(self) -> httpx.Client:
        """The shared HTTP client. Reusing it keeps connections open, so calls
        after the first skip the TCP and TLS handshakes (two to three round
        trips, which is most of the overhead for callers far from the API)."""
        if self._http is None or self._http.is_closed:
            self._http = httpx.Client(timeout=self._timeout)
        return self._http

    def _async_http_client(self) -> httpx.AsyncClient:
        """The shared async HTTP client for the running event loop. An
        AsyncClient is tied to the loop it first ran on, so a new loop (a
        second asyncio.run, say) gets its own."""
        loop = asyncio.get_running_loop()
        if self._async_http is None or self._async_http.is_closed or self._async_http_loop is not loop:
            self._async_http = httpx.AsyncClient(timeout=self._timeout)
            self._async_http_loop = loop
        return self._async_http

    def close(self) -> None:
        """Close pooled connections. Optional; they also close on exit."""
        if self._http is not None:
            self._http.close()
            self._http = None

    async def aclose(self) -> None:
        """Close pooled connections, sync and async."""
        self.close()
        if self._async_http is not None:
            await self._async_http.aclose()
            self._async_http = None

    def __enter__(self) -> "Cencori":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    async def __aenter__(self) -> "Cencori":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.aclose()

    # =========================================================================
    # Synchronous Request Methods
    # =========================================================================

    def _request(
        self,
        method: str,
        endpoint: str,
        json: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Make a synchronous HTTP request to the Cencori API."""
        url = f"{self._base_url}{endpoint}"

        request_headers = {
            "Content-Type": "application/json",
            "CENCORI_API_KEY": self._api_key,
        }
        if headers:
            request_headers.update(headers)

        response = self._http_client().request(
            method=method,
            url=url,
            json=json,
            headers=request_headers,
        )

        return self._handle_response(response)

    def request(
        self,
        endpoint: str,
        method: str = "GET",
        body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Make a generic API request.

        Args:
            endpoint: API endpoint path (e.g., '/api/v1/custom')
            method: HTTP method (GET, POST, PUT, DELETE)
            body: Request body as dict
            headers: Additional headers

        Returns:
            Response data as dict

        Example:
            >>> data = cencori.request('/api/v1/custom', method='POST', body={'foo': 'bar'})
        """
        return self._request(method, endpoint, json=body, headers=headers)

    # =========================================================================
    # Async Request Methods
    # =========================================================================

    async def _async_request(
        self,
        method: str,
        endpoint: str,
        json: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """Make an async HTTP request to the Cencori API."""
        url = f"{self._base_url}{endpoint}"

        request_headers = {
            "Content-Type": "application/json",
            "CENCORI_API_KEY": self._api_key,
        }
        if headers:
            request_headers.update(headers)

        response = await self._async_http_client().request(
            method=method,
            url=url,
            json=json,
            headers=request_headers,
        )

        return self._handle_response(response)

    async def async_request(
        self,
        endpoint: str,
        method: str = "GET",
        body: Optional[Dict[str, Any]] = None,
        headers: Optional[Dict[str, str]] = None,
    ) -> Dict[str, Any]:
        """
        Make a generic async API request.

        Same as request() but async.
        """
        return await self._async_request(method, endpoint, json=body, headers=headers)

    # =========================================================================
    # Response Handling
    # =========================================================================

    def _handle_response(self, response: httpx.Response) -> Dict[str, Any]:
        """Handle HTTP response and raise appropriate errors."""
        if response.status_code == 401:
            raise AuthenticationError()

        if response.status_code == 429:
            retry_after: Optional[int] = None
            raw = response.headers.get("Retry-After") or response.headers.get("retry-after")
            if raw:
                text = str(raw).strip()
                if re.fullmatch(r"[0-9]+", text or ""):
                    try:
                        parsed = int(text, 10)
                        if parsed >= 0:
                            retry_after = parsed
                    except (TypeError, ValueError):
                        retry_after = None
                else:
                    # HTTP-date form per RFC 9110 §10.2.3.
                    try:
                        dt = parsedate_to_datetime(text)
                        if dt is not None:
                            if dt.tzinfo is None:
                                dt = dt.replace(tzinfo=timezone.utc)
                            delta = (dt - datetime.now(timezone.utc)).total_seconds()
                            retry_after = max(0, int(math.ceil(delta)))
                        else:
                            retry_after = None
                    except (TypeError, ValueError, OverflowError):
                        retry_after = None
            if retry_after is None:
                try:
                    body_hint = response.json()
                    err = body_hint.get("error") if isinstance(body_hint, dict) else None
                    ms_candidates = []
                    sec_candidates = []
                    if isinstance(err, dict):
                        ms_candidates.append(err.get("retry_after_ms"))
                        sec_candidates += [err.get("retry_after_seconds"), err.get("retry_after")]
                    if isinstance(body_hint, dict):
                        ms_candidates.append(body_hint.get("retry_after_ms"))
                        sec_candidates += [body_hint.get("retry_after_seconds"), body_hint.get("retry_after")]
                    for candidate in sec_candidates:
                        if isinstance(candidate, (int, float)) and candidate >= 0:
                            retry_after = int(math.ceil(float(candidate)))
                            break
                    if retry_after is None:
                        for candidate in ms_candidates:
                            if isinstance(candidate, (int, float)) and candidate >= 0:
                                retry_after = int(math.ceil(float(candidate) / 1000))
                                break
                except Exception:
                    retry_after = None
            raise RateLimitError(retry_after_seconds=retry_after)

        if response.status_code == 402:
            raise InsufficientCreditsError()

        if response.status_code == 502:
            raise ProviderError()

        data = cast(Dict[str, Any], response.json())

        if response.status_code == 400 and "reasons" in data:
            raise SafetyError(
                message=data.get("error", "Content safety violation"),
                reasons=data.get("reasons", []),
            )

        if not response.is_success:
            # Endpoints answer {"error": "message"}, {"error": {"message", "code"}}
            # or {"error": "code", "message": "message"}.
            error = data.get("error")
            message = data.get("message") if isinstance(data.get("message"), str) else None
            code: Optional[str] = None
            if isinstance(error, dict):
                message = message or error.get("message")
                code = error.get("code")
            elif isinstance(error, str):
                if message:
                    code = error
                else:
                    message = error
            raise CencoriError(
                message=message or "Request failed",
                status_code=response.status_code,
                code=code,
            )

        return data

    # =========================================================================
    # Utility Methods
    # =========================================================================

    def get_base_url(self) -> str:
        """Get the base URL for API calls."""
        return self._base_url

    def get_api_key(self) -> str:
        """Get the API key."""
        return self._api_key

    def get_config(self) -> Dict[str, str]:
        """Get the current configuration (API key is masked)."""
        return {
            "base_url": self._base_url,
            "api_key_hint": f"{self._api_key[:6]}...{self._api_key[-4:]}",
        }
