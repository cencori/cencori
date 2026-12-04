"""
Schemas for tool parameters and structured output.

A tool's parameters come from its function signature (type hints, defaults and
a Google-style docstring's ``Args:`` section). With pydantic installed they are
built and checked by pydantic, so models, ``Literal``, ``Enum`` and nested
types all work; without it, plain types (str, int, float, bool, list, dict,
Optional, Literal) still get a schema and arguments go through unchecked.
Structured output (``output_type``) takes a pydantic model or a JSON Schema
dict.
"""

from __future__ import annotations

import enum
import inspect
import re
import types
import typing
from typing import Any, Callable, Dict, List, Optional, Tuple, Union

from .errors import SchemaValidationError

JsonSchema = Dict[str, Any]

try:  # pydantic is optional
    import pydantic

    _PYDANTIC = True
except ImportError:  # pragma: no cover - exercised without pydantic
    pydantic = None  # type: ignore[assignment]
    _PYDANTIC = False


def is_pydantic_model(value: Any) -> bool:
    return _PYDANTIC and isinstance(value, type) and issubclass(value, pydantic.BaseModel)


def _strip(schema: JsonSchema) -> JsonSchema:
    # Providers want the bare schema; $schema and title only add noise.
    return {k: v for k, v in schema.items() if k not in ("$schema", "title")}


def to_json_schema(schema: Any) -> JsonSchema:
    """JSON Schema for an output type or explicit tool parameters."""
    if schema is None:
        return {"type": "object", "properties": {}, "additionalProperties": False}
    if is_pydantic_model(schema):
        return _strip(schema.model_json_schema())
    if isinstance(schema, dict):
        return _strip(schema)
    raise TypeError("A schema must be a pydantic model or a JSON Schema dict.")


def validate(schema: Any, value: Any, what: str) -> Any:
    """Check a value against a pydantic model; JSON Schema dicts pass it through unchecked."""
    if is_pydantic_model(schema):
        try:
            return schema.model_validate(value)
        except pydantic.ValidationError as error:
            raise SchemaValidationError(what, _pydantic_issues(error)) from error
    return value


def _pydantic_issues(error: Any) -> str:
    parts = []
    for issue in error.errors():
        path = ".".join(str(p) for p in issue.get("loc", ()))
        parts.append(f"{path}: {issue.get('msg')}" if path else str(issue.get("msg")))
    return "; ".join(parts)


# --- docstrings -------------------------------------------------------------

_ARGS_HEADER = re.compile(r"^\s*(Args|Arguments|Parameters)\s*:\s*$")
_SECTION = re.compile(r"^\s*[A-Z][A-Za-z ]+:\s*$")


def parse_docstring(fn: Callable[..., Any]) -> Tuple[str, Dict[str, str]]:
    """The summary of a docstring and the descriptions in its ``Args:`` section."""
    doc = inspect.getdoc(fn) or ""
    lines = doc.splitlines()
    summary: List[str] = []
    params: Dict[str, str] = {}
    i = 0
    while i < len(lines) and not _ARGS_HEADER.match(lines[i]):
        if _SECTION.match(lines[i]):
            break
        summary.append(lines[i])
        i += 1
    if i < len(lines) and _ARGS_HEADER.match(lines[i]):
        i += 1
        current: Optional[str] = None
        while i < len(lines):
            line = lines[i]
            if _SECTION.match(line) and not line.startswith(" "):
                break
            match = re.match(r"^\s{2,}(\*{0,2}\w+)\s*(\([^)]*\))?\s*:\s*(.*)$", line)
            if match:
                current = match.group(1).lstrip("*")
                params[current] = match.group(3).strip()
            elif current and line.strip():
                params[current] = f"{params[current]} {line.strip()}".strip()
            i += 1
    return " ".join(s.strip() for s in summary if s.strip()), params


# --- function signatures ------------------------------------------------------


def _is_run_context(annotation: Any) -> bool:
    from .context import RunContext

    origin = typing.get_origin(annotation) or annotation
    return origin is RunContext


def _plain_schema(annotation: Any) -> JsonSchema:
    """JSON Schema for plain types, used when pydantic isn't installed."""
    if annotation is inspect.Parameter.empty or annotation is Any:
        return {}
    origin = typing.get_origin(annotation)
    args = typing.get_args(annotation)
    if origin is typing.Annotated:
        inner = _plain_schema(args[0])
        for extra in args[1:]:
            if isinstance(extra, str):
                inner = {**inner, "description": extra}
        return inner
    if origin is Union or isinstance(annotation, types.UnionType):
        options = [a for a in args if a is not type(None)]
        schemas = [_plain_schema(a) for a in options]
        if type(None) in args:
            schemas.append({"type": "null"})
        return schemas[0] if len(schemas) == 1 else {"anyOf": schemas}
    if origin is typing.Literal:
        return {"enum": list(args)}
    if origin in (list, List, tuple, set, frozenset):
        return {"type": "array", "items": _plain_schema(args[0]) if args else {}}
    if origin in (dict, Dict):
        return {"type": "object", "additionalProperties": _plain_schema(args[1]) if len(args) == 2 else {}}
    if isinstance(annotation, type) and issubclass(annotation, enum.Enum):
        return {"enum": [m.value for m in annotation]}
    simple = {str: "string", int: "integer", float: "number", bool: "boolean", list: "array", dict: "object"}
    if annotation in simple:
        return {"type": simple[annotation]}
    if annotation is type(None):
        return {"type": "null"}
    raise TypeError(
        f"Can't build a JSON Schema for {annotation!r} without pydantic. "
        "Install pydantic, or pass parameters= a JSON Schema dict."
    )


class FunctionSignature:
    """A tool function's parameters: its JSON Schema, and how to call it with the model's arguments."""

    def __init__(self, fn: Callable[..., Any], descriptions: Dict[str, str]) -> None:
        self.context_param: Optional[str] = None
        self.names: List[str] = []
        self._model: Any = None
        try:
            hints = typing.get_type_hints(fn, include_extras=True)
        except Exception:
            hints = {}
        signature = inspect.signature(fn)
        fields: Dict[str, Any] = {}
        properties: Dict[str, JsonSchema] = {}
        required: List[str] = []
        for index, (name, param) in enumerate(signature.parameters.items()):
            if param.kind in (inspect.Parameter.VAR_POSITIONAL, inspect.Parameter.VAR_KEYWORD):
                continue
            annotation = hints.get(name, param.annotation)
            if _is_run_context(annotation) or (index == 0 and name in ("ctx", "run_context") and annotation is inspect.Parameter.empty):
                self.context_param = name
                continue
            self.names.append(name)
            default = param.default
            if _PYDANTIC:
                field_type = Any if annotation is inspect.Parameter.empty else annotation
                info = pydantic.Field(
                    default=... if default is inspect.Parameter.empty else default,
                    description=descriptions.get(name),
                )
                fields[name] = (field_type, info)
            else:
                prop = _plain_schema(annotation)
                if descriptions.get(name):
                    prop = {**prop, "description": descriptions[name]}
                properties[name] = prop
                if default is inspect.Parameter.empty:
                    required.append(name)

        if _PYDANTIC:
            self._model = pydantic.create_model(
                f"{getattr(fn, '__name__', 'tool')}_args",
                __config__=pydantic.ConfigDict(extra="forbid", arbitrary_types_allowed=True),
                **fields,
            )
            schema = _strip(self._model.model_json_schema())
            schema.setdefault("properties", {})
            self.schema: JsonSchema = schema
        else:
            self.schema = {"type": "object", "properties": properties, "additionalProperties": False}
            if required:
                self.schema["required"] = required

    def parse(self, args: Dict[str, Any], what: str) -> Dict[str, Any]:
        """Check the model's arguments; returns keyword arguments for the function."""
        if self._model is None:
            return args
        try:
            parsed = self._model.model_validate(args)
        except pydantic.ValidationError as error:
            raise SchemaValidationError(what, _pydantic_issues(error)) from error
        # Field by field, so nested models stay models.
        return {name: getattr(parsed, name) for name in self.names}
