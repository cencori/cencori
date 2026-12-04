"""
Cencori Python SDK

Official Python SDK for Cencori - AI Infrastructure for Production.

One SDK for the AI Gateway, agents, memory, web, judgment and observability.
Every operation is secured, logged, and tracked.
"""

from .client import Cencori
from .embedded import EmbeddedModule
from .vision import VisionModule
from .voice import VoiceModule
from .documents import DocumentsModule
from .judgment import JudgmentModule
from .memory import MEMORY_FETCH_TOOL, MemoryScope, format_recall
from .web import WEB_FETCH_TOOL, WEB_SEARCH_TOOL, WebModule
from .catalog import list_catalog_models, list_catalog_providers, provider_logo_url
from .errors import (
    AuthenticationError,
    CencoriError,
    InsufficientCreditsError,
    ProviderError,
    RateLimitError,
    SafetyError,
)
from .types import (
    Agent,
    AgentConfig,
    AgentKey,
    AgentListItem,
    APIKey,
    Breakdown,
    ChatParams,
    ChatResponse,
    CompletionRequest,
    CostMetrics,
    CreateAgentKeyParams,
    CreateAgentParams,
    CreateAPIKeyParams,
    CreateNamespaceOptions,
    CreateProjectParams,
    DailyStat,
    EmbeddingRequest,
    EmbeddingResponse,
    EmbeddingUsage,
    GenerateObjectRequest,
    GenerateObjectResponse,
    GeneratedImage,
    ImageGenerationRequest,
    ImageGenerationResponse,
    KeyUsageStats,
    LatencyMetrics,
    Memory,
    MemoryNamespace,
    Message,
    MetricsResponse,
    Project,
    RagRequest,
    RagResponse,
    RagSource,
    RagStreamChunk,
    RequestMetrics,
    ResponseContentPart,
    ResponseInputItem,
    ResponsesOutputItem,
    ResponsesRequest,
    ResponsesResponse,
    ResponsesTool,
    ResponsesUsage,
    SearchMemoryOptions,
    SearchResult,
    Session,
    SessionEvent,
    Stats,
    StoreMemoryOptions,
    StreamChunk,
    TokenMetrics,
    ToolCall,
    ToolCallFunction,
    ToolChoice,
    ToolDefinition,
    ToolFunction,
    UpdateAgentParams,
    Usage,
    WebTelemetryPayload,
)

__version__ = "1.6.0"
__all__ = [
    "Cencori",
    "EmbeddedModule",
    "VisionModule",
    "VoiceModule",
    "DocumentsModule",
    "WebModule",
    "JudgmentModule",
    # Tools and helpers
    "MEMORY_FETCH_TOOL",
    "MemoryScope",
    "format_recall",
    "WEB_SEARCH_TOOL",
    "WEB_FETCH_TOOL",
    # Public catalog (no key)
    "list_catalog_models",
    "list_catalog_providers",
    "provider_logo_url",
    # Errors
    "CencoriError",
    "AuthenticationError",
    "RateLimitError",
    "SafetyError",
    "InsufficientCreditsError",
    "ProviderError",
    # Chat / AI types
    "Message",
    "ChatParams",
    "ChatResponse",
    "StreamChunk",
    "Usage",
    "ToolDefinition",
    "ToolCall",
    "ToolCallFunction",
    "ToolChoice",
    "ToolFunction",
    # Completion
    "CompletionRequest",
    # Embedding
    "EmbeddingRequest",
    "EmbeddingResponse",
    "EmbeddingUsage",
    # Generate Object
    "GenerateObjectRequest",
    "GenerateObjectResponse",
    # Image Generation
    "ImageGenerationRequest",
    "ImageGenerationResponse",
    "GeneratedImage",
    # RAG
    "RagRequest",
    "RagResponse",
    "RagSource",
    "RagStreamChunk",
    # Responses API
    "ResponsesRequest",
    "ResponsesResponse",
    "ResponsesTool",
    "ResponsesUsage",
    "ResponsesOutputItem",
    "ResponseInputItem",
    "ResponseContentPart",
    # Agents
    "Agent",
    "AgentConfig",
    "AgentListItem",
    "AgentKey",
    "CreateAgentParams",
    "UpdateAgentParams",
    "CreateAgentKeyParams",
    # Memory
    "Memory",
    "MemoryNamespace",
    "CreateNamespaceOptions",
    "StoreMemoryOptions",
    "SearchMemoryOptions",
    "SearchResult",
    # Sessions
    "Session",
    "SessionEvent",
    # Telemetry
    "WebTelemetryPayload",
    # Projects / API Keys / Metrics
    "Project",
    "CreateProjectParams",
    "Stats",
    "APIKey",
    "CreateAPIKeyParams",
    "DailyStat",
    "KeyUsageStats",
    "MetricsResponse",
    "RequestMetrics",
    "CostMetrics",
    "TokenMetrics",
    "LatencyMetrics",
    "Breakdown",
]
