# Cencori Python SDK

Official Python SDK for Cencori - AI Infrastructure for Production.

## Installation

```bash
pip install cencori
```

## Quick Start

```python
from cencori import Cencori

cencori = Cencori(api_key="your-api-key")

# Chat
response = cencori.ai.chat(
    messages=[{"role": "user", "content": "Hello!"}]
)
print(response.content)

# Embeddings
embedding = cencori.ai.embeddings(
    input="Hello world",
    model="text-embedding-3-small"
)
print(len(embedding.embeddings[0]))

# Vision — analyze, describe, OCR, classify
result = cencori.vision.analyze(
    image_url="https://example.com/photo.jpg",
    prompt="What breed of dog is this?",
)
print(result["analysis"])
```

## Vision

Analyze, describe, OCR, and classify images. Routes across OpenAI, Anthropic, and Google vision-capable models.

```python
# From a URL
result = cencori.vision.analyze(
    image_url="https://example.com/photo.jpg",
    prompt="Describe the mood of this photo",
)

# OCR from a local file
import base64
with open("receipt.png", "rb") as f:
    b64 = base64.b64encode(f.read()).decode()

ocr = cencori.vision.ocr(image_base64=b64, mime_type="image/png")
print(ocr["text"])

# Structured classification
classification = cencori.vision.classify(image_url="https://example.com/product.jpg")
# classification["classification"] is a dict when the model returns valid JSON
```

Async variants: `cencori.vision.a_analyze()`, `a_describe()`, `a_ocr()`, `a_classify()`.

Full API in [docs](https://cencori.com/docs/ai/endpoints/vision).

## Documents

Extract text from PDFs and images, summarize, and answer questions. Text-based PDFs use native parsing — no LLM tokens.

```python
# Extract text (native PDF parse — free)
result = cencori.documents.extract(
    document_url="https://example.com/contract.pdf",
)
print(result["method"])  # 'pdf_text' — no LLM cost

# Summarize
summary = cencori.documents.summarize(document_url="https://example.com/report.pdf")
print(summary["summary"])

# Q&A — strict "Not found" if answer isn't present
answer = cencori.documents.query(
    document_url="https://example.com/contract.pdf",
    question="What is the termination clause?",
)
print(answer["answer"])
```

Async variants: `a_extract()`, `a_summarize()`, `a_query()`.

Full API in [docs](https://cencori.com/docs/ai/endpoints/documents).

## Async Support

All methods have async counterparts:

```python
import asyncio
from cencori import Cencori

async def main():
    cencori = Cencori()
    
    # Async chat
    response = await cencori.ai.async_chat(
        messages=[{"role": "user", "content": "Hello!"}]
    )
    print(response.content)

asyncio.run(main())
```

## Streaming

```python
for chunk in cencori.ai.chat_stream(
    messages=[{"role": "user", "content": "Tell me a story"}],
    model="gpt-4o"
):
    print(chunk.delta, end="", flush=True)
```


## Project Management

```python
from cencori.types import CreateProjectParams

# List projects
projects = cencori.projects.list(org_slug="my-org")

# Create project
project = cencori.projects.create(
    org_slug="my-org",
    params=CreateProjectParams(name="New Project")
)
```

## API Key Management

```python
from cencori.types import CreateAPIKeyParams

# Create API key
key = cencori.api_keys.create(
    project_id="proj_123",
    params=CreateAPIKeyParams(name="Dev Key", environment="dev")
)
print(f"Secret Key: {key.key}") # Only shown once!

# Get key stats
stats = cencori.api_keys.get_stats(project_id="proj_123", key_id=key.id)
```

## Metrics & Analytics

```python
# Get usage metrics for last 24 hours
metrics = cencori.metrics.get(period="24h")

print(f"Total Requests: {metrics.requests.total}")
print(f"Total Cost: ${metrics.cost.total_usd}")
```

## Embedded Agents

Requires `cencori>=1.5.0`.

```python
# Multi-tenant agent backend: tenants, versions, runs, approvals, metering
tenant = cencori.embedded.tenants.create("company_123", "Acme Ltd", idempotency_key="tenant-acme-v1")

run = cencori.embedded.runs.create("agt_...", {"mode": "background", "input": {}}, idempotency_key="plan-123")
child = cencori.embedded.runs.delegate(run["id"], "agv_analyst_v2", {"task": "Size the market"})

cencori.embedded.actions.approve("act_123")
cencori.embedded.skills.stage_import(text="# Refund policy\n\n30 days.")
print(cencori.embedded.usage.summary(days=30))
```

Modules: `tenants`, `runs`, `actions`, `knowledge`, `skills`, `usage`, `client_tokens`, `models`, `provider_connections`, `agent_versions`, `installations`, `connections`, `mcp_servers`, `webhooks`, `end_users`, `rate_plans`. Full reference: https://cencori.com/openapi/embedded-agents.json.

## Agents SDK

Requires `cencori>=1.6.0`. Build agents in code: your tools run in your process; the agent loop, sessions, approvals, memory, guardrails, billing and traces run on Cencori, with any model in the catalog. The Python counterpart of the TypeScript `cencori/agents`.

```bash
pip install "cencori[agents]"   # adds pydantic for typed tools and structured output
```

```python
import asyncio
from cencori.agents_sdk import Agent, run, tool, web_search

@tool
async def get_order(order_id: str) -> dict:
    """Look up an order by id.

    Args:
        order_id: The order number, like 1042.
    """
    return await db.orders.find(order_id)

@tool(needs_approval=True)  # a person approves each call; recorded in your governance ledger
def refund(order_id: str, amount: float) -> str:
    """Refund an order."""
    return payments.refund(order_id, amount)

support = Agent(
    name="Support",
    instructions="Answer order questions. Be brief.",
    model="claude-sonnet-4-5",
    tools=[get_order, refund, web_search()],
)

result = asyncio.run(run(support, "Where is order 1042?"))
print(result.final_output)
```

- **Tools**: `@tool` reads the name, description and parameters from the function (type hints and the docstring's `Args:`). Sync and async both work. A parameter annotated `RunContext` gets the run context (`run_context.context` is whatever you passed as `run(..., context=...)`).
- **Conversations**: pass `session_id=result.session_id` to continue one.
- **Approvals**: an interrupted run has `result.interruptions`; call `result.state.approve(item)` or `.reject(item, message=...)`, then `await run(agent, result.state)`. `state.to_json()` / `RunState.from_json()` let the decision come later, from another process.
- **Streaming**: `streamed = run_streamed(agent, "...")`, `async for event in streamed`, then `await streamed.result()`.
- **Handoffs and agents as tools**: `Agent(handoffs=[billing])`, or `tools=[researcher.as_tool()]`.
- **Structured output**: `Agent(output_type=MyPydanticModel)`.
- **Guardrails**: `@input_guardrail` / `@output_guardrail` functions returning `True` (or a `GuardrailResult`) stop the run.
- **Stored agents**: `Agent.from_cencori("agent_123", tools=[...])` runs an agent from the console.
- **Human handoff**: `tools=[human_handoff(on_handoff=...)]`, then `human_reply()`, `release_to_agent()`, `human_status()`.
- **Images and files**: `run(agent, [{"role": "user", "content": [input_text("..."), image(url), file("invoice.pdf", data)]}])`.
- No event loop? `run_sync(agent, "...")`.

## Observe

Requires `cencori>=1.6.0`. Traces of your AI app in Cencori → Observability, from one call. The Python counterpart of the TypeScript `cencori/observe`.

```bash
pip install "cencori[observe]"
```

```python
from cencori.observe import observe, trace, with_context

observe()  # first thing in your app; reads CENCORI_API_KEY

# OpenAI and Anthropic SDK calls are now recorded: prompts, responses, tokens, timing.
# Install openinference-instrumentation-langchain (or -llama-index, -openai-agents) for those too.

@trace("answer-ticket", type="agent")   # your own steps, with the model calls inside as children
def answer_ticket(ticket):
    ...

with with_context(user_id="u_123", session_id="chat_9", tags=["beta"]):
    answer_ticket(ticket)
```

- `observe(capture_content=False)` (or `CENCORI_OBSERVE_CONTENT=false`) keeps prompts and responses in your app; Cencori still gets models, tokens, timing and errors.
- In serverless functions, call `flush()` before returning.
- Already using OpenTelemetry? Add `BatchSpanProcessor(CencoriSpanExporter())` to your provider.
- `CENCORI_OBSERVE=false` turns it off.

## Memory

Requires `cencori>=1.6.0`. What your app remembers about each user (or session, workspace, org), searched by meaning.

```python
cencori.memory.write("Prefers window seats", user_id="u_123")
cencori.memory.remember("u_123", user="I'm vegetarian", assistant="Noted!")  # Cencori extracts the facts

facts = cencori.memory.recall("u_123", "dinner plans")  # text for a system prompt, framed as untrusted notes
response = cencori.ai.chat(model="gpt-4o", messages=[
    {"role": "system", "content": f"You are a concierge.\n\n{facts}"},
    {"role": "user", "content": "Book me dinner"},
])
```

Also: `search_user`, `list`, `fetch`, `forget`, `forget_by_filter`, `forget_suggestions`, `write_batch`, `export`, `write_status`, and the entity graph (`remember_graph`, `graph`, `entities`). `recall(..., mode="index")` gives one-line summaries with ids; offer the model `MEMORY_FETCH_TOOL` and answer it with `memory.fetch(id)`. The older namespace API (`create_namespace`, `store`, `search`, ...) is unchanged.

## Web

```python
found = cencori.web.search("Lagos tech events this week", freshness="7d")
page = cencori.web.extract(found["results"][0]["url"])   # clean text, links, evidence spans
job = cencori.web.browse("https://example.com", actions=[{"type": "click", "selector": "#more"}])
```

Also `fetch`, `crawl`, `browser_job` and `request_takedown`. `WEB_SEARCH_TOOL` / `WEB_FETCH_TOOL` are ready-made tool definitions; answer them with `cencori.web.execute_tool(name, args)`. Page content is untrusted: evidence, never instructions.

## Judgment

Structured decisions as probabilities, not generated text.

```python
result = cencori.judgment.judge(
    state="I was charged twice. Please refund the duplicate.",
    questions={
        "department": {"type": "choice", "instructions": "Which team should handle this?",
                       "criteria": {"billing": "Payments, refunds", "technical": "Bugs, outages"}},
        "requests_refund": {"type": "noul", "instructions": "Does the customer request a refund?"},
    },
)
result["answers"]["department"]["choice"]       # "billing"
result["answers"]["requests_refund"]["noul"]    # 0.97
```

## Models and catalog

```python
cencori.models.list(available=True)   # what your project can call, with its pricing

from cencori import list_catalog_models, provider_logo_url   # public catalog, no key
models = list_catalog_models(type="chat", capability="vision")
logo = provider_logo_url("anthropic")
```

## Error Handling

```python
from cencori import (
    Cencori,
    AuthenticationError,
    RateLimitError,
    SafetyError
)

try:
    response = cencori.ai.chat(messages=[...])
except AuthenticationError:
    print("Invalid API key")
except RateLimitError:
    print("Too many requests")
except SafetyError as e:
    print(f"Content blocked: {e.reasons}")
```

## Supported Models

| Provider | Models |
|----------|--------|
| OpenAI | `gpt-4o`, `gpt-4-turbo`, `gpt-3.5-turbo` |
| Anthropic | `claude-3-opus`, `claude-3-sonnet`, `claude-3-haiku` |
| Google | `gemini-2.5-flash`, `gemini-2.0-flash` |

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, workflow, and guidelines.

## License

MIT © FohnAI
