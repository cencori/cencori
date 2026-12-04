"""HTTP to Cencori: sessions, turns, approvals, Web and human handoff."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx

from .errors import CencoriRunError

DEFAULT_BASE_URL = "https://cencori.com"
# A turn streams for as long as the model writes; only connecting has a short limit.
_TIMEOUT = httpx.Timeout(connect=15.0, read=300.0, write=60.0, pool=15.0)


@dataclass
class SessionStreamEvent:
    event: str
    data: Dict[str, Any]


class Transport:
    def __init__(
        self,
        *,
        api_key: Optional[str] = None,
        base_url: Optional[str] = None,
        http_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        key = api_key or os.environ.get("CENCORI_API_KEY")
        if not key:
            raise CencoriRunError(
                "No Cencori API key. Pass api_key or set CENCORI_API_KEY (a secret project key, csk_...).",
                code="missing_api_key",
            )
        self.api_key = key
        self.base_url = (base_url or os.environ.get("CENCORI_BASE_URL") or DEFAULT_BASE_URL).rstrip("/")
        self._client = http_client
        self._owns_client = http_client is None

    @property
    def client(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = httpx.AsyncClient(timeout=_TIMEOUT)
        return self._client

    async def aclose(self) -> None:
        if self._owns_client and self._client is not None:
            await self._client.aclose()
            self._client = None

    def _headers(self, stream: bool = True) -> Dict[str, str]:
        return {
            "CENCORI_API_KEY": self.api_key,
            "Content-Type": "application/json",
            "Accept": "text/event-stream, application/json" if stream else "application/json",
        }

    async def _send(self, method: str, path: str, body: Any = None, session_id: Optional[str] = None) -> httpx.Response:
        request = self.client.build_request(
            method,
            f"{self.base_url}{path}",
            headers=self._headers(),
            content=json.dumps(body).encode() if body is not None else None,
        )
        response = await self.client.send(request, stream=True)
        if response.status_code >= 400:
            header_id = response.headers.get("X-Cencori-Session-Id")
            raise await _error_from(response, session_id or header_id)
        return response

    async def create_session_with_turn(
        self, metadata: Dict[str, Any], body: Dict[str, Any], agent_id: Optional[str] = None
    ) -> Tuple[str, httpx.Response]:
        """
        Create a session and run its first turn in one request. Servers that
        predate this answer with the plain session JSON; the turn then goes in
        a second request.
        """
        turn = {**body, "stream": True, "pause_on_tool_calls": True}
        payload: Dict[str, Any] = {"metadata": metadata, "turn": turn}
        if agent_id:
            payload["agent_id"] = agent_id
        response = await self._send("POST", "/v1/sessions", payload)
        header_id = response.headers.get("X-Cencori-Session-Id")
        if header_id:
            return header_id, response
        await response.aread()
        created = response.json()
        await response.aclose()
        session_id = created.get("id") if isinstance(created, dict) else None
        if not session_id:
            raise CencoriRunError("Cencori did not return a session id.")
        return session_id, await self.turn(session_id, body)

    async def turn(self, session_id: str, body: Dict[str, Any]) -> httpx.Response:
        return await self._send(
            "POST",
            f"/v1/sessions/{quote(session_id, safe='')}/turns",
            {**body, "stream": True, "pause_on_tool_calls": True},
            session_id,
        )

    async def resume(
        self,
        session_id: str,
        action_id: str,
        tool_results: List[Dict[str, str]],
        next_: Optional[Dict[str, Any]] = None,
    ) -> httpx.Response:
        body: Dict[str, Any] = {"action_id": action_id, "tool_results": tool_results}
        if next_:
            body["next"] = next_
        return await self._send("POST", f"/v1/sessions/{quote(session_id, safe='')}/approve", body, session_id)

    async def _json(self, method: str, path: str, body: Any = None, session_id: Optional[str] = None) -> Any:
        response = await self._send(method, path, body, session_id)
        try:
            await response.aread()
            return response.json()
        finally:
            await response.aclose()

    async def web(self, endpoint: str, body: Dict[str, Any]) -> Any:
        """Cencori Web: search or read pages (POST /api/v1/web/search | extract)."""
        return await self._json("POST", f"/api/v1/web/{endpoint}", body)

    async def human(self, session_id: str, body: Dict[str, Any]) -> Any:
        """Human handoff: hand over, reply as a person, or release (POST /v1/sessions/:id/human)."""
        return await self._json("POST", f"/v1/sessions/{quote(session_id, safe='')}/human", body, session_id)

    async def human_status(self, session_id: str, after: Optional[str] = None) -> Any:
        query = f"?after={quote(after, safe='')}" if after else ""
        return await self._json("GET", f"/v1/sessions/{quote(session_id, safe='')}/human{query}", None, session_id)


async def _error_from(response: httpx.Response, session_id: Optional[str]) -> CencoriRunError:
    message = f"Cencori returned {response.status_code}"
    code: Optional[str] = None
    try:
        await response.aread()
        body = response.json()
        error = body.get("error") if isinstance(body, dict) else None
        if isinstance(error, str):
            message = error
        elif isinstance(error, dict) and error.get("message"):
            message = str(error["message"])
            code = error.get("code")
    except Exception:
        pass
    finally:
        await response.aclose()
    return CencoriRunError(message, status=response.status_code, code=code, session_id=session_id)


async def read_session_events(response: httpx.Response) -> AsyncIterator[SessionStreamEvent]:
    """Parse a session turn's server-sent events. Closes the response when done."""
    event = "message"
    data: List[str] = []

    def flush() -> Optional[SessionStreamEvent]:
        nonlocal event, data
        if not data:
            event = "message"
            return None
        raw = "\n".join(data)
        name = event
        data = []
        event = "message"
        try:
            parsed = json.loads(raw)
            return SessionStreamEvent(name, parsed if isinstance(parsed, dict) else {"value": parsed})
        except json.JSONDecodeError:
            return SessionStreamEvent(name, {"raw": raw})

    try:
        async for line in response.aiter_lines():
            line = line.rstrip("\r")
            if line == "":
                parsed = flush()
                if parsed:
                    yield parsed
            elif line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                value = line[5:]
                data.append(value[1:] if value.startswith(" ") else value)
        last = flush()
        if last:
            yield last
    finally:
        await response.aclose()
