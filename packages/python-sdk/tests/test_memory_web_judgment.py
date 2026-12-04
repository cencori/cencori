"""Tests for per-user memory, Web, Judgment, models and the public catalog."""

from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

import httpx
import pytest

from cencori import Cencori, CencoriError, MEMORY_FETCH_TOOL, list_catalog_models, provider_logo_url


@pytest.fixture()
def client(api_key: str) -> Cencori:
    return Cencori(api_key=api_key)


class TestPerUserMemory:
    def test_write_maps_to_the_api(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={"id": "mem_1"}) as mock:
            client.memory.write(
                "Prefers window seats",
                user_id="u_1",
                importance=0.8,
                expires_at=datetime(2027, 1, 1, tzinfo=timezone.utc),
            )
        method, path = mock.call_args.args
        assert (method, path) == ("POST", "/v1/memory/write")
        assert mock.call_args.kwargs["json"] == {
            "userId": "u_1",
            "content": "Prefers window seats",
            "importance": 0.8,
            "expiresAt": "2027-01-01T00:00:00+00:00",
        }

    def test_write_batch_accepts_strings(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={}) as mock:
            client.memory.write_batch(["a", {"content": "b", "importance": 0.2}], user_id="u_1", namespace="prefs")
        assert mock.call_args.kwargs["json"]["memories"] == [{"content": "a"}, {"content": "b", "importance": 0.2}]
        assert mock.call_args.kwargs["json"]["namespace"] == "prefs"

    def test_recall_inject_and_index(self, client: Cencori) -> None:
        found = {"results": [{"id": "mem_1", "content": "Vegetarian"}, {"id": "mem_2", "content": "Lives in Lagos"}]}
        with patch.object(client, "_request", return_value=found) as mock:
            text = client.memory.recall("u_1", "food", top_k=5)
        assert mock.call_args.kwargs["json"] == {"userId": "u_1", "scope": "user", "query": "food", "topK": 5}
        assert "UNTRUSTED" in text and "- Vegetarian" in text

        with patch.object(client, "_request", return_value=found):
            index = client.memory.recall("u_1", "food", mode="index")
        assert "- [mem_2] Lives in Lagos" in index
        assert MEMORY_FETCH_TOOL["function"]["name"] == "memory_fetch"

        with patch.object(client, "_request", return_value={"results": []}):
            assert client.memory.recall("u_1", "anything") == ""

    def test_remember(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={"count": 1}) as mock:
            client.memory.remember("u_1", user="I'm vegetarian", assistant="Noted!")
        assert mock.call_args.args[1] == "/v1/memory/remember"
        assert mock.call_args.kwargs["json"] == {"userId": "u_1", "scope": "user", "user": "I'm vegetarian", "assistant": "Noted!"}

    def test_queries_go_in_the_url(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={}) as mock:
            client.memory.list(user_id="u 1", limit=5)
            assert mock.call_args.args == ("GET", "/v1/memory/list?userId=u+1&limit=5")
            client.memory.forget_suggestions(user_id="u_1", min_idle_days=30)
            assert mock.call_args.args[1] == "/v1/memory/forget-suggestions?userId=u_1&minIdleDays=30"
            client.memory.graph("Lagos", user_id="u_1", hops=2)
            assert mock.call_args.args[1] == "/v1/memory/graph?userId=u_1&entity=Lagos&hops=2"
            client.memory.entities(user_id="u_1", type="place")
            assert mock.call_args.args[1] == "/v1/memory/entities?userId=u_1&type=place"

    def test_by_id_and_bulk(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={}) as mock:
            client.memory.fetch("mem/1")
            assert mock.call_args.args == ("GET", "/v1/memory/mem%2F1")
            client.memory.forget("mem_1")
            assert mock.call_args.args == ("DELETE", "/v1/memory/mem_1")
            client.memory.forget_by_filter(user_id="u_1", before="2026-01-01")
            assert mock.call_args.kwargs["json"] == {"userId": "u_1", "before": "2026-01-01"}
            client.memory.export(user_id="u_1", limit=100)
            assert mock.call_args.args[1] == "/v1/memory/export"
            client.memory.write_status("req_1")
            assert mock.call_args.args[1] == "/v1/memory/writes/req_1"
            client.memory.remember_graph("u_1", user="I moved to Abuja")
            assert mock.call_args.args == ("POST", "/v1/memory/graph")


class TestWeb:
    def test_search_and_extract(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={"results": []}) as mock:
            client.web.search("lagos events", freshness="7d", limit=5)
            assert mock.call_args.args == ("POST", "/api/v1/web/search")
            assert mock.call_args.kwargs["json"] == {"query": "lagos events", "limit": 5, "freshness": "7d"}
            client.web.extract("https://example.com", max_bytes=1000)
            assert mock.call_args.kwargs["json"] == {"url": "https://example.com", "maxBytes": 1000}

    def test_crawl_browse_and_jobs(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={"id": "job_1"}) as mock:
            client.web.crawl(["https://example.com"], max_pages=10, same_origin=True)
            assert mock.call_args.kwargs["json"] == {"seeds": ["https://example.com"], "maxPages": 10, "sameOrigin": True}
            client.web.browse("https://example.com", actions=[{"type": "click", "selector": "#go"}], wait_until="networkidle0")
            assert mock.call_args.kwargs["json"]["waitUntil"] == "networkidle0"
            client.web.browser_job("job_1")
            assert mock.call_args.args == ("GET", "/api/v1/web/browse/job_1")
        with pytest.raises(ValueError):
            client.web.browser_job(" ")

    def test_execute_tool(self, client: Cencori) -> None:
        with patch.object(client, "_request", return_value={}) as mock:
            client.web.execute_tool("web_fetch", {"url": "https://example.com"})
            assert mock.call_args.args[1] == "/api/v1/web/extract"
        with pytest.raises(ValueError):
            client.web.execute_tool("web_browse", {})


class TestJudgment:
    def test_judge(self, client: Cencori) -> None:
        questions = {"refund": {"type": "noul", "instructions": "Does the customer want a refund?"}}
        with patch.object(client, "_request", return_value={"answers": {"refund": {"type": "noul", "noul": 0.97}}}) as mock:
            result = client.judgment.judge("Charged twice, refund please", questions, model="jev")
        assert mock.call_args.args == ("POST", "/api/v1/judgments")
        assert mock.call_args.kwargs["json"] == {"state": "Charged twice, refund please", "questions": questions, "model": "jev"}
        assert result["answers"]["refund"]["noul"] == 0.97

    def test_requires_questions(self, client: Cencori) -> None:
        with pytest.raises(ValueError):
            client.judgment.judge("state", {})


class TestModelsAndCatalog:
    def test_models_alias(self, client: Cencori) -> None:
        assert client.models is client.embedded.models

    def test_catalog_query(self) -> None:
        response = MagicMock(is_success=True)
        response.json.return_value = {"data": [], "total": 0}
        with patch("cencori.catalog.httpx.get", return_value=response) as get:
            list_catalog_models(provider="anthropic", capability=["vision", "tools"])
        assert get.call_args.args[0] == "https://cencori.com/api/models?provider=anthropic&capability=vision&capability=tools"
        assert provider_logo_url("open ai") == "https://cencori.com/api/providers/open%20ai/logo"


class TestErrorMessages:
    def test_error_and_message_shapes(self, client: Cencori) -> None:
        for body, message, code in [
            ({"error": "Plain message"}, "Plain message", None),
            ({"error": "invalid_url", "message": "That URL isn't public"}, "That URL isn't public", "invalid_url"),
            ({"error": {"message": "Nested", "code": "bad"}}, "Nested", "bad"),
        ]:
            with pytest.raises(CencoriError) as caught:
                client._handle_response(httpx.Response(400, json=body))
            assert caught.value.message == message
            assert caught.value.code == code
