"""
What run() can take besides text: messages with images and files::

    await run(agent, [
        {"role": "user", "content": [
            input_text("What does this invoice owe?"),
            file("invoice.pdf", pdf_bytes),
            image("https://example.com/receipt.jpg"),
        ]},
    ])

Same shape as OpenAI's Responses input. Images reach models that can see
them (a text-only model is swapped for one that can, for that turn); PDFs and
text files are read on Cencori and given to the model as text.
"""

from __future__ import annotations

import base64
import mimetypes
from typing import Any, Dict, List, Optional, Union

InputContentPart = Dict[str, Any]
AgentInputItem = Dict[str, Any]
AgentInput = Union[str, List[AgentInputItem]]

_TYPES = {
    "pdf": "application/pdf",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
    "csv": "text/csv",
    "json": "application/json",
    "md": "text/markdown",
    "txt": "text/plain",
}


def input_text(text: str) -> InputContentPart:
    """A text part."""
    return {"type": "input_text", "text": text}


def image(url: str, detail: Optional[str] = None) -> InputContentPart:
    """An image part from a URL or a data URL. ``detail``: "auto", "low" or "high"."""
    part: InputContentPart = {"type": "input_image", "image_url": url}
    if detail:
        part["detail"] = detail
    return part


def file(filename: str, data: Union[str, bytes], mime_type: Optional[str] = None) -> InputContentPart:
    """A file part from bytes or a data URL."""
    if isinstance(data, str):
        return {"type": "input_file", "filename": filename, "file_data": data}
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    kind = mime_type or _TYPES.get(ext) or mimetypes.guess_type(filename)[0] or "application/octet-stream"
    encoded = base64.b64encode(data).decode("ascii")
    return {"type": "input_file", "filename": filename, "file_data": f"data:{kind};base64,{encoded}"}


def text_of(value: AgentInput) -> str:
    """The text in an input, for guardrails and anything else that reads words."""
    if isinstance(value, str):
        return value
    parts: List[str] = []
    for item in value:
        content = item.get("content")
        if isinstance(content, str):
            parts.append(content)
        elif isinstance(content, list):
            parts.extend(str(p.get("text", "")) for p in content if isinstance(p, dict) and p.get("type") == "input_text")
    return "\n".join(parts)
