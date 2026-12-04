"""Tools: Python functions the agent can call, run in your process."""

from __future__ import annotations

import asyncio
import inspect
import json
import re
from typing import Any, Awaitable, Callable, Dict, Optional, Union, overload

from .context import RunContext
from .errors import SchemaValidationError
from .schema import FunctionSignature, JsonSchema, is_pydantic_model, parse_docstring, to_json_schema, validate

TOOL_NAME_PATTERN = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

#: Whether a call needs a human's approval: a bool, or a function of (run_context, args, call_id).
NeedsApproval = Union[bool, Callable[[RunContext[Any], Dict[str, Any], str], Union[bool, Awaitable[bool]]]]


async def maybe_await(value: Any) -> Any:
    return await value if inspect.isawaitable(value) else value


def stringify(value: Any) -> str:
    """What the model is given back: strings as they are, anything else as JSON."""
    if isinstance(value, str):
        return value
    if value is None:
        return ""
    if is_pydantic_model(type(value)):
        return str(value.model_dump_json())
    try:
        return json.dumps(value, default=_json_default, ensure_ascii=False)
    except (TypeError, ValueError):
        return str(value)


def _json_default(value: Any) -> Any:
    if is_pydantic_model(type(value)):
        return value.model_dump(mode="json")
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if hasattr(value, "__dict__"):
        return vars(value)
    return str(value)


class FunctionTool:
    """A tool an agent can call. Make one with ``@tool``."""

    type = "function"

    def __init__(
        self,
        *,
        name: str,
        description: str,
        parameters: JsonSchema,
        invoke: Callable[[RunContext[Any], Dict[str, Any], str], Awaitable[Any]],
        parse: Callable[[Dict[str, Any]], Dict[str, Any]],
        needs_approval: NeedsApproval = False,
        error_function: Optional[Callable[[BaseException, RunContext[Any]], Union[str, Awaitable[str]]]] = None,
    ) -> None:
        if not TOOL_NAME_PATTERN.match(name):
            raise TypeError(f'Tool name "{name}" must be 1-64 letters, digits, _ or -.')
        self.name = name
        self.description = description
        self.parameters = parameters
        self.needs_approval = needs_approval
        self._invoke = invoke
        self._parse = parse
        self._error_function = error_function

    def __repr__(self) -> str:
        return f"FunctionTool(name={self.name!r})"

    def parse_arguments(self, raw_arguments: str) -> Dict[str, Any]:
        """Parse and check the model's arguments (used to decide on approval before running)."""
        parsed: Any = {}
        if raw_arguments and raw_arguments.strip():
            try:
                parsed = json.loads(raw_arguments)
            except json.JSONDecodeError as error:
                raise SchemaValidationError(f"The arguments for {self.name}", "not valid JSON") from error
        if not isinstance(parsed, dict):
            raise SchemaValidationError(f"The arguments for {self.name}", "expected a JSON object")
        return self._parse(parsed)

    async def invoke(self, run_context: RunContext[Any], raw_arguments: str, call_id: str) -> str:
        """Check the model's arguments, run the tool, and return what the model sees."""
        try:
            args = self.parse_arguments(raw_arguments)
            return stringify(await self._invoke(run_context, args, call_id))
        except Exception as error:  # the model is told, and can try again
            if self._error_function is not None:
                return str(await maybe_await(self._error_function(error, run_context)))
            return f"Error running {self.name}: {error}"


@overload
def tool(fn: Callable[..., Any]) -> FunctionTool: ...


@overload
def tool(
    fn: None = None,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    parameters: Any = None,
    needs_approval: NeedsApproval = False,
    error_function: Optional[Callable[[BaseException, RunContext[Any]], Union[str, Awaitable[str]]]] = None,
) -> Callable[[Callable[..., Any]], FunctionTool]: ...


def tool(
    fn: Optional[Callable[..., Any]] = None,
    *,
    name: Optional[str] = None,
    description: Optional[str] = None,
    parameters: Any = None,
    needs_approval: NeedsApproval = False,
    error_function: Optional[Callable[[BaseException, RunContext[Any]], Union[str, Awaitable[str]]]] = None,
) -> Union[FunctionTool, Callable[[Callable[..., Any]], FunctionTool]]:
    """
    Turn a function into a tool the agent can call. It runs in your process,
    with your credentials and data; Cencori only sees its name, arguments and
    result.

    The name is the function's, the description its docstring, and the
    parameters its type hints (with ``Args:`` descriptions from the
    docstring). Sync and async functions both work. A parameter annotated
    ``RunContext`` receives the run context instead of a model argument.

    Example::

        @tool
        async def get_order(order_id: str) -> dict:
            \"\"\"Look up an order by id.

            Args:
                order_id: The order number, like 1042.
            \"\"\"
            return await db.orders.find(order_id)

        @tool(needs_approval=True)
        def refund(order_id: str, amount: float) -> str:
            \"\"\"Refund an order.\"\"\"
            ...

    Args:
        name: Override the tool's name (letters, digits, _ and -, at most 64).
        description: Override the docstring as the description the model reads.
        parameters: A pydantic model or JSON Schema dict to use instead of the
            signature. The function then gets the arguments as keywords.
        needs_approval: Ask a human before running it. ``True`` also records
            the request and decision in your project's governance ledger; a
            function ``(run_context, args, call_id) -> bool`` decides per call.
        error_function: What the model sees when the tool raises. Default:
            ``"Error running <name>: <message>"``.
    """

    def wrap(func: Callable[..., Any]) -> FunctionTool:
        summary, docs = parse_docstring(func)
        signature = FunctionSignature(func, docs)
        tool_name = name or func.__name__
        what = f"Invalid arguments for {tool_name}"

        if parameters is not None:
            schema = to_json_schema(parameters)

            def parse(args: Dict[str, Any]) -> Dict[str, Any]:
                checked = validate(parameters, args, what)
                result: Dict[str, Any] = checked.model_dump() if is_pydantic_model(type(checked)) else checked
                return result

        else:
            schema = signature.schema

            def parse(args: Dict[str, Any]) -> Dict[str, Any]:
                return signature.parse(args, what)

        async def invoke(run_context: RunContext[Any], args: Dict[str, Any], call_id: str) -> Any:
            kwargs = dict(args)
            if signature.context_param:
                kwargs[signature.context_param] = run_context
            if inspect.iscoroutinefunction(func):
                return await func(**kwargs)
            result = await asyncio.to_thread(func, **kwargs)
            return await maybe_await(result)

        return FunctionTool(
            name=tool_name,
            description=description or summary or f"Calls {tool_name}.",
            parameters=schema,
            invoke=invoke,
            parse=parse,
            needs_approval=needs_approval,
            error_function=error_function,
        )

    if fn is not None:
        return wrap(fn)
    return wrap


def function_tool(
    *,
    name: str,
    description: str,
    parameters: JsonSchema,
    execute: Callable[[Dict[str, Any], RunContext[Any]], Any],
    needs_approval: NeedsApproval = False,
) -> FunctionTool:
    """A tool from a JSON Schema and a function of (args, run_context): for tools built at runtime."""

    async def invoke(run_context: RunContext[Any], args: Dict[str, Any], call_id: str) -> Any:
        return await maybe_await(execute(args, run_context))

    return FunctionTool(
        name=name,
        description=description,
        parameters=to_json_schema(parameters),
        invoke=invoke,
        parse=lambda args: args,
        needs_approval=needs_approval,
    )
