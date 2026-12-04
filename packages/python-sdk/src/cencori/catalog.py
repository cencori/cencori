"""
Public catalog: Cencori's models and providers, with logos. No key needed.

This is the marketing catalog (display pricing, no per-project availability),
for showing Cencori's model shelf inside your own product. For what your
project can call, with its own pricing and keys, use ``cencori.models.list()``.

Example:
    >>> from cencori.catalog import list_catalog_models, provider_logo_url
    >>> models = list_catalog_models(type="chat", capability="vision")
    >>> for m in models["data"][:5]:
    ...     print(m["id"], m["provider_name"], m["pricing"]["input_display"])
"""

from typing import Any, Dict, List, Optional, Tuple, Union
from urllib.parse import quote, urlencode

import httpx

DEFAULT_CATALOG_BASE_URL = "https://cencori.com"


def _get(url: str, timeout: float) -> Dict[str, Any]:
    response = httpx.get(url, timeout=timeout)
    if not response.is_success:
        raise RuntimeError(f"Catalog request failed ({response.status_code} {url}): {response.text[:200]}")
    data: Dict[str, Any] = response.json()
    return data


def list_catalog_models(
    *,
    provider: Optional[str] = None,
    type: Optional[str] = None,
    search: Optional[str] = None,
    capability: Union[str, List[str], None] = None,
    base_url: str = DEFAULT_CATALOG_BASE_URL,
    timeout: float = 30.0,
) -> Dict[str, Any]:
    """
    Every model in the catalog: {"data": [model], "providers": [provider], "total", ...}.

    Args:
        provider: Only this provider's models, e.g. "anthropic".
        type: Only models of this type, e.g. "chat", "image", "embedding".
        search: Free-text filter on names and ids.
        capability: Only models with this capability (or all of several), e.g. "vision".
    """
    query: List[Tuple[str, str]] = []
    for key, value in (("provider", provider), ("type", type), ("search", search)):
        if value:
            query.append((key, value))
    for cap in [capability] if isinstance(capability, str) else (capability or []):
        query.append(("capability", cap))
    suffix = f"?{urlencode(query)}" if query else ""
    return _get(f"{base_url.rstrip('/')}/api/models{suffix}", timeout)


def list_catalog_providers(*, base_url: str = DEFAULT_CATALOG_BASE_URL, timeout: float = 30.0) -> Dict[str, Any]:
    """Every provider in the catalog: {"data": [provider], "total", ...}."""
    return _get(f"{base_url.rstrip('/')}/api/providers", timeout)


def provider_logo_url(provider_id: str, base_url: str = DEFAULT_CATALOG_BASE_URL) -> str:
    """A provider's logo, ready for an <img src>."""
    return f"{base_url.rstrip('/')}/api/providers/{quote(provider_id, safe='')}/logo"
