"use client";

/**
 * Model Catalog
 * 
 * Searchable, filterable table of all AI models available through Cencori.
 * Uses @lobehub/icons for provider logos.
 */

import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import {
    OpenAI, Anthropic, Google, Mistral, Cohere,
    Perplexity, Groq, XAI, Together,
    Meta, HuggingFace, Qwen, DeepSeek,
    Ai21, Cerebras,
    Cloudflare, DeepInfra, Fireworks, Nvidia,
    SambaNova, Upstage, Minimax, Moonshot,
    Stepfun, Baseten, Alibaba, Baidu, ZAI, Microsoft,
} from "@/components/icons/provider-icons";
import { SUPPORTED_PROVIDERS, type AIModel, type ModelCapabilities } from "@/lib/providers/config";
import { getProviderLogoMark, ProviderMonogram } from "@/components/dashboard/ProviderLogo";
import { hasZeroRetention } from "@/lib/providers/zero-retention";
import { formatContextWindow, getModelDisplayPrice } from "@/lib/providers/display-pricing";
import { CENCORI_PROVIDER_LABEL, publicProviderDisplayName, publicProviderLabel } from "@/lib/providers/branding";
import { Search, ChevronDown, ChevronUp, Copy, Check, Brain, Command, Eye, Code, Globe, Image, Wrench, FileJson, FileInput, Video, Mic, Zap, ShieldCheck } from "lucide-react";
import { HugeiconsIcon } from "@hugeicons/react";
import {
    ChatIcon,
    AiIdeaIcon,
    AiProgrammingIcon,
    AiSearchIcon,
    AiNetworkIcon,
    AiImageIcon,
    AiVideoIcon,
    BotIcon,
    CheckmarkCircle02Icon,
    EyeIcon,
    JusticeScale01Icon,
} from "@hugeicons/core-free-icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
 
// ─── Custom Icons ───────────────────────────────────────────────────────────
 
const AmazonIcon = ({ size }: { size: number }) => (
    <svg width={size} height={size} viewBox="0 0 128 128">
        <path fill="#f90" d="M108.59 26.148c-1.852 0-3.622.211-5.305.715-1.684.504-3.117 1.223-4.379 2.188a10.829 10.829 0 0 0-3.031 3.453c-.757 1.348-1.137 2.906-1.137 4.676 0 2.187.716 4.25 2.106 6.105 1.386 1.895 3.66 3.324 6.734 4.293l6.106 1.895c2.062.675 3.496 1.391 4.254 2.191.757.801 1.136 1.765 1.136 2.945 0 1.726-.758 3.074-2.191 4-1.43.925-3.492 1.391-6.145 1.391-1.687 0-3.328-.168-5.011-.504a23.102 23.102 0 0 1-4.633-1.476c-.421-.168-.801-.336-1.051-.418a2.357 2.357 0 0 0-.758-.13c-.634 0-.969.423-.969 1.305v2.149a2.919 2.919 0 0 0 .254 1.18c.168.38.629.8 1.305 1.18 1.094.628 2.734 1.179 4.84 1.683 2.105.504 4.297.758 6.484.758 2.15 0 4.129-.297 6.024-.883 1.808-.551 3.367-1.309 4.672-2.36 1.304-1.01 2.316-2.273 3.074-3.707.714-1.429 1.094-3.07 1.094-4.882 0-2.188-.633-4.168-1.938-5.895-1.304-1.727-3.491-3.074-6.523-4.043l-5.98-1.895c-2.23-.713-3.79-1.516-4.634-2.316-.84-.797-1.261-1.808-1.261-2.988 0-1.726.671-2.95 1.98-3.746 1.305-.801 3.199-1.18 5.598-1.18 2.988 0 5.683.547 8.086 1.64.714.337 1.261.508 1.597.508.633 0 .969-.463.969-1.347v-1.98c0-.59-.125-1.051-.379-1.391-.25-.378-.672-.715-1.262-1.051-.422-.254-1.011-.504-1.77-.758a32.528 32.528 0 0 0-2.398-.676c-.886-.168-1.769-.336-2.738-.46a21.347 21.347 0 0 0-2.82-.169zm-86.822.082c-2.316 0-4.508.254-6.57.801-2.063.505-3.831 1.137-5.303 1.895-.59.297-.97.59-1.18.883-.211.296-.293.8-.293 1.476v2.063c0 .882.293 1.304.883 1.304.168 0 .378-.043.674-.125.293-.086.796-.254 1.472-.547a33.416 33.416 0 0 1 4.547-1.433A19.176 19.176 0 0 1 20.547 32c3.242 0 5.513.633 6.863 1.938 1.304 1.303 1.98 3.534 1.98 6.734v3.074c-1.683-.379-3.283-.715-4.843-.926-1.558-.21-3.031-.336-4.461-.336-4.34 0-7.75 1.094-10.316 3.286-2.571 2.187-3.832 5.093-3.832 8.671 0 3.368 1.05 6.063 3.113 8.086 2.066 2.02 4.887 3.032 8.422 3.032 4.97 0 9.097-1.938 12.379-5.813a34.153 34.153 0 0 0 1.304 2.484 13.28 13.28 0 0 0 1.516 1.98c.422.38.844.59 1.266.59.334 0 .714-.128 1.093-.378l2.653-1.77c.546-.42.8-.843.8-1.261a1.86 1.86 0 0 0-.293-.97 22.469 22.469 0 0 1-1.347-3.03c-.297-.925-.465-2.19-.465-3.75h-.086V40c0-4.633-1.176-8.086-3.492-10.36-2.36-2.273-6.025-3.41-11.033-3.41zm19.58 1.012c-.676 0-1.012.379-1.012 1.051 0 .297.129.844.379 1.687l9.894 32.547c.254.8.547 1.387.887 1.641.336.297.84.422 1.598.422h3.62c.759 0 1.347-.125 1.684-.422.34-.293.591-.84.801-1.684l6.485-27.117 6.527 27.16c.168.84.46 1.387.8 1.684.337.292.883.422 1.684.422h3.621c.715 0 1.262-.167 1.598-.422.34-.253.633-.8.887-1.64L90.949 30.02c.168-.46.25-.797.293-1.051.043-.254.086-.466.086-.676 0-.715-.379-1.05-1.055-1.05H86.36c-.757 0-1.308.166-1.644.421-.293.25-.59.8-.84 1.64L76.59 57.517l-6.653-28.211c-.166-.8-.464-1.39-.8-1.64-.336-.298-.884-.423-1.684-.423h-3.367c-.758 0-1.348.167-1.688.422-.335.25-.588.8-.796 1.64l-6.57 27.876-7.075-27.875c-.25-.8-.504-1.39-.84-1.64-.297-.298-.844-.423-1.644-.423h-4.125zM21.64 47.496a31.816 31.816 0 0 1 3.96.25 34.401 34.401 0 0 1 3.872.719v1.765c0 1.435-.168 2.653-.422 3.665-.25 1.01-.758 1.895-1.43 2.695-1.137 1.262-2.484 2.187-4 2.695-1.516.504-2.949.758-4.336.758-1.937 0-3.41-.508-4.422-1.559-1.054-1.01-1.558-2.484-1.558-4.464 0-2.106.675-3.704 2.062-4.84 1.391-1.137 3.454-1.684 6.274-1.684zM118 73.348c-4.432.063-9.664 1.052-13.621 3.832-1.223.883-1.012 2.062.336 1.894 4.508-.547 14.44-1.726 16.21.547 1.77 2.23-1.976 11.62-3.663 15.79-.504 1.26.59 1.769 1.726.8 7.41-6.231 9.348-19.242 7.832-21.137-.757-.925-4.388-1.79-8.82-1.726zM1.63 75.859c-.926.116-1.347 1.236-.368 2.121 16.508 14.902 38.359 23.872 62.613 23.872 17.305 0 37.43-5.43 51.281-15.66 2.273-1.689.298-4.254-2.02-3.204-15.533 6.57-32.421 9.77-47.788 9.77-22.778 0-44.8-6.273-62.653-16.633-.39-.231-.755-.304-1.064-.266z" />
    </svg>
);
 
const AzureIcon = ({ size }: { size: number }) => (
    <svg width={size} height={size} viewBox="0 0 128 128">
        <defs>
            <linearGradient id="azure-grad-a" x1="60.919" y1="9.602" x2="18.667" y2="134.423" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#114A8B" />
                <stop offset="1" stopColor="#0669BC" />
            </linearGradient>
            <linearGradient id="azure-grad-b" x1="74.117" y1="67.772" x2="64.344" y2="71.076" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopOpacity=".3" />
                <stop offset=".071" stopOpacity=".2" />
                <stop offset=".321" stopOpacity=".1" />
                <stop offset=".623" stopOpacity=".05" />
                <stop offset="1" stopOpacity="0" />
            </linearGradient>
            <linearGradient id="azure-grad-c" x1="68.742" y1="5.961" x2="115.122" y2="129.525" gradientUnits="userSpaceOnUse">
                <stop offset="0" stopColor="#3CCBF4" />
                <stop offset="1" stopColor="#2892DF" />
            </linearGradient>
        </defs>
        <path d="M46.09.002h40.685L44.541 125.137a6.485 6.485 0 01-6.146 4.413H6.733a6.482 6.482 0 01-5.262-2.699 6.474 6.474 0 01-.876-5.848L39.944 4.414A6.488 6.488 0 0146.09 0z" fill="url(#azure-grad-a)" transform="translate(.587 4.468) scale(.91904)" />
        <path d="M97.28 81.607H37.987a2.743 2.743 0 00-1.874 4.751l38.1 35.562a5.991 5.991 0 004.087 1.61h33.574z" fill="#0078d4" />
        <path d="M46.09.002A6.434 6.434 0 0039.93 4.5L.644 120.897a6.469 6.469 0 006.106 8.653h32.48a6.942 6.942 0 005.328-4.531l7.834-23.089 27.985 26.101a6.618 6.618 0 004.165 1.519h36.396l-15.963-45.616-46.533.011L86.922.002z" fill="url(#azure-grad-b)" transform="translate(.587 4.468) scale(.91904)" />
        <path d="M98.055 4.408A6.476 6.476 0 0091.917.002H46.575a6.478 6.478 0 016.137 4.406l39.35 116.594a6.476 6.476 0 01-6.137 8.55h45.344a6.48 6.48 0 006.136-8.55z" fill="url(#azure-grad-c)" transform="translate(.587 4.468) scale(.91904)" />
    </svg>
);

const MaximoIcon = ({ size }: { size: number }) => (
    <img src="/partners/max.jpeg" alt="Maximo AI" width={size} height={size} className="rounded-sm object-cover" style={{ width: size, height: size }} />
);

const HelixIcon = ({ size }: { size: number }) => (
    <img src="/providers/helix.svg" alt="Helix" width={size} height={size} style={{ width: size, height: size }} />
);

const TypeSafeIcon = ({ size }: { size: number }) => (
    <img src="/providers/typesafe.png" alt="TypeSafe" width={size} height={size} className="rounded-[5px] object-cover" style={{ width: size, height: size }} />
);

const MukenIcon = ({ size }: { size: number }) => (
    <img src="/providers/muken.png" alt="Muken" width={size} height={size} className="rounded-[5px] object-cover" style={{ width: size, height: size }} />
);

const BAIIcon = ({ size }: { size: number }) => (
    <img src="/providers/bai.png" alt="B.AI" width={size} height={size} className="rounded-[5px] object-cover" style={{ width: size, height: size }} />
);

// Models Cencori serves on its own accounts carry Cencori's mark rather than the
// upstream's — see lib/providers/branding.ts. Two files so the logo stays legible
// on either background. Rendered at 75% of the slot: the wordmark asset reads
// oversized next to vendor glyphs at full size.
const CencoriIcon = ({ size }: { size: number }) => {
    const s = Math.max(10, Math.round(size * 0.75));
    return (
        <>
            <img src="/logo%20black.svg" alt="Cencori" width={s} height={s}
                 className="dark:hidden" style={{ width: s, height: s }} />
            <img src="/logo%20white.svg" alt="Cencori" width={s} height={s}
                 className="hidden dark:block" style={{ width: s, height: s }} />
        </>
    );
};

// ─── Provider icon mapping ──────────────────────────────────────────────────

const PROVIDER_ICONS: Record<string, (size: number) => React.ReactNode> = {
    openai: (s) => <OpenAI size={s} />,
    anthropic: (s) => <Anthropic size={s} />,
    google: (s) => <Google.Color size={s} />,
    mistral: (s) => <Mistral.Color size={s} />,
    cohere: (s) => <Cohere.Color size={s} />,
    perplexity: (s) => <Perplexity.Color size={s} />,
    groq: (s) => <Groq size={s} />,
    together: (s) => <Together.Color size={s} />,
    xai: (s) => <XAI size={s} />,
    meta: (s) => <Meta.Avatar size={s} />,
    huggingface: (s) => <HuggingFace.Color size={s} />,
    qwen: (s) => <Qwen.Avatar size={s} />,
    deepseek: (s) => <DeepSeek.Color size={s} />,
    ai21: (s) => <Ai21.Avatar size={s} />,
    bedrock: (s) => <AmazonIcon size={s} />,
    nova: (s) => <AmazonIcon size={s} />,
    azure: (s) => <AzureIcon size={s} />,
    cerebras: (s) => <Cerebras.Color size={s} />,
    cloudflare: (s) => <Cloudflare.Color size={s} />,
    deepinfra: (s) => <DeepInfra.Color size={s} />,
    fireworks: (s) => <Fireworks.Color size={s} />,
    nvidia: (s) => <Nvidia.Color size={s} />,
    sambanova: (s) => <SambaNova.Color size={s} />,
    upstage: (s) => <Upstage.Avatar size={s} />,
    minimax: (s) => <Minimax.Avatar size={s} />,
    moonshot: (s) => <Moonshot.Avatar size={s} />,
    stepfun: (s) => <Stepfun.Avatar size={s} />,
    baseten: (s) => <Baseten.Avatar size={s} />,
    alibaba: (s) => <Alibaba.Color size={s} />,
    baidu: (s) => <Baidu.Color size={s} />,
    amazon: (s) => <AmazonIcon size={s} />,
    microsoft: (s) => <Microsoft.Color size={s} />,
    zai: (s) => <ZAI size={s} />,
    bai: (s) => <BAIIcon size={s} />,
    // Judgment provider (TypeSafe Jev) — no brand icon in the set, brand asset
    typesafe: (s) => <TypeSafeIcon size={s} />,
    muken: (s) => <MukenIcon size={s} />,
    [CENCORI_PROVIDER_LABEL]: (s) => <CencoriIcon size={s} />,
    maximo: (s) => <MaximoIcon size={s} />,
    helix: (s) => <HelixIcon size={s} />,
};

function ProviderIcon({ providerId, size = 16 }: { providerId: string; size?: number }) {
    const Icon = PROVIDER_ICONS[providerId as keyof typeof PROVIDER_ICONS];
    if (!Icon) return getProviderLogoMark(providerId, size) ?? <ProviderMonogram providerId={providerId} size={size} />;
    return Icon(size);
}

// ─── Type badge colors ──────────────────────────────────────────────────────

const TYPE_COLORS: Record<string, string> = {
    chat: "bg-blue-500/10 text-blue-400 border-blue-500/20",
    reasoning: "bg-purple-500/10 text-purple-400 border-purple-500/20",
    code: "bg-emerald-500/10 text-emerald-400 border-emerald-500/20",
    search: "bg-amber-500/10 text-amber-400 border-amber-500/20",
    vision: "bg-teal-500/10 text-teal-400 border-teal-500/20",
    embedding: "bg-cyan-500/10 text-cyan-400 border-cyan-500/20",
    image: "bg-pink-500/10 text-pink-400 border-pink-500/20",
    video: "bg-rose-500/10 text-rose-400 border-rose-500/20",
    reranking: "bg-cyan-500/10 text-cyan-400 border-cyan-500/20",
    judgment: "bg-orange-500/10 text-orange-400 border-orange-500/20",
};

const CAPABILITY_ICONS: Record<string, React.ComponentProps<typeof HugeiconsIcon>["icon"]> = {
    chat: ChatIcon,
    reasoning: AiIdeaIcon,
    code: AiProgrammingIcon,
    search: AiSearchIcon,
    embedding: AiNetworkIcon,
    reranking: AiSearchIcon,
    image: AiImageIcon,
    video: AiVideoIcon,
    vision: EyeIcon,
    judgment: JusticeScale01Icon,
};

const CAPABILITY_LABELS: Record<string, string> = {
    chat: "Chat",
    reasoning: "Reasoning",
    code: "Code",
    search: "Search",
    vision: "Vision",
    embedding: "Embedding",
    reranking: "Reranking",
    video: "Video Generation",
    image: "Image Generation",
    judgment: "Judgment",
};

// ─── Feature filters (Vercel-style capabilities menu) ───────────────────────
// Type-derived capabilities (reasoning, vision, code, search, image, free)
// plus the curated `capabilities` flags on each catalog row (tool use,
// structured output, file/video/audio input, caching). A listed feature always
// has data behind it; capabilities with no row-level signal stay out until the
// catalog expansion lands them.
type FeatureId = "reasoning" | "vision" | "code" | "search" | "image" | "video"
    | "tools" | "structuredOutput" | "fileInput" | "videoInput" | "audioInput" | "caching" | "zeroRetention";

interface FeatureFilter {
    id: FeatureId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    match: (model: { id: string; providerId: string; type: string | string[]; free?: boolean; capabilities?: ModelCapabilities }) => boolean;
}

function modelTypes(model: { type: string | string[] }): string[] {
    return Array.isArray(model.type) ? model.type : [model.type];
}

const FEATURE_FILTERS: FeatureFilter[] = [
    { id: "reasoning", label: "Reasoning", icon: Brain, match: (m) => modelTypes(m).includes("reasoning") },
    { id: "vision", label: "Vision (Image)", icon: Eye, match: (m) => modelTypes(m).includes("vision") },
    { id: "code", label: "Code", icon: Code, match: (m) => modelTypes(m).includes("code") },
    { id: "search", label: "Web Search", icon: Globe, match: (m) => modelTypes(m).includes("search") },
    { id: "image", label: "Image Generation", icon: Image, match: (m) => modelTypes(m).includes("image") },
    { id: "video", label: "Video Generation", icon: Video, match: (m) => modelTypes(m).includes("video") },
    { id: "tools", label: "Tool Use", icon: Wrench, match: (m) => m.capabilities?.tools === true },
    { id: "structuredOutput", label: "Structured Output", icon: FileJson, match: (m) => m.capabilities?.structuredOutput === true },
    { id: "fileInput", label: "File Input", icon: FileInput, match: (m) => m.capabilities?.fileInput === true },
    { id: "videoInput", label: "Video Input", icon: Video, match: (m) => m.capabilities?.videoInput === true },
    { id: "audioInput", label: "Audio Input", icon: Mic, match: (m) => m.capabilities?.audioInput === true },
    { id: "caching", label: "Prompt Caching", icon: Zap, match: (m) => m.capabilities?.caching === true },
    { id: "zeroRetention", label: "Zero Data Retention", icon: ShieldCheck, match: (m) => hasZeroRetention(m.providerId, m.id) },
];

// ─── Pricing Helper ──────────────────────────────────────────────────────────
// Single source of truth lives in lib/providers/display-pricing.ts so the
// public GET /api/models endpoint ships exactly what this page renders.

interface ModelPrice {
    input: string;
    output: string;
}

function getModelPrice(modelId: string, type: string | string[]): ModelPrice {
    const p = getModelDisplayPrice(modelId, type);
    return { input: p.input, output: p.output };
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function formatContext(tokens: number): string {
    return formatContextWindow(tokens);
}

// ─── Price filter ───────────────────────────────────────────────────────────
// Bands on the input rate, the number people compare models by. Image models
// are priced per image, not per token, so they sit outside every band.
type PriceBandId = "under-025" | "025-1" | "1-5" | "5-up";

const PRICE_BANDS: { id: PriceBandId; label: string; min: number; max: number }[] = [
    { id: "under-025", label: "Under $0.25", min: 0, max: 0.25 },
    { id: "025-1", label: "$0.25 to $1", min: 0.25, max: 1 },
    { id: "1-5", label: "$1 to $5", min: 1, max: 5 },
    { id: "5-up", label: "$5 and up", min: 5, max: Infinity },
];

type SortKey = "name" | "contextWindow" | "provider" | "type" | "inputPrice" | "outputPrice" | "none";
type SortDir = "asc" | "desc";

// ─── Flat model with provider info ──────────────────────────────────────────

interface FlatModel extends AIModel {
    providerId: string;
    providerName: string;
    index: number;
    /** USD per 1M tokens; null for models priced per image. */
    inputPerMillion: number | null;
    outputPerMillion: number | null;
}

function flattenModels(): FlatModel[] {
    const models: FlatModel[] = [];
    for (const provider of SUPPORTED_PROVIDERS) {
        for (const model of provider.models) {
            const displayPrice = getModelDisplayPrice(model.id, model.type);
            models.push({
                ...model,
                inputPerMillion: displayPrice.inputPerMillion,
                outputPerMillion: displayPrice.outputPerMillion,
                // A free-tier model is served on Cencori's own upstream account,
                // so it is listed under Cencori rather than the vendor Cencori
                // happens to route it through. Paid models keep their real
                // provider. Filtering keys off providerId, so branding it here
                // is what puts these rows under the Cencori filter too.
                providerId: publicProviderLabel(provider.id, model.id),
                providerName: publicProviderDisplayName(provider.id, provider.name, model.id),
                index: 0,
            });
        }
    }

    // Newly-added-first: the catalog's default order is vendor release date
    // descending (see `addedAt` in config.ts). Rows without a date sort last;
    // ties break by name for stability.
    const result = [...models].sort((a, b) =>
        (b.addedAt ?? "").localeCompare(a.addedAt ?? "") || a.name.localeCompare(b.name)
    );
    return result.map((m, i) => ({ ...m, index: i }));
}

// ─── Component ──────────────────────────────────────────────────────────────

/**
 * `inConsole`: inside the dashboard. On phones there the filter bar scrolls
 * with the page: stacked, it would pin most of the screen, and the sticky
 * offset (sized for the marketing nav) left a gap under the profile bar.
 */
export function ModelCatalog({ inConsole = false }: { inConsole?: boolean } = {}) {
    const allModels = useMemo(flattenModels, []);

    const [search, setSearch] = useState("");
    const [providerFilter, setProviderFilter] = useState<string>("all");
    const [providerSearch, setProviderSearch] = useState("");
    const [typeFilter, setTypeFilter] = useState<string>("all");
    const [selectedFeatures, setSelectedFeatures] = useState<FeatureId[]>([]);
    const [priceBand, setPriceBand] = useState<PriceBandId | "all">("all");
    const [sortKey, setSortKey] = useState<SortKey>("none");
    const [sortDir, setSortDir] = useState<SortDir>("desc");
    const [copiedId, setCopiedId] = useState<string | null>(null);
    const [isProviderOpen, setIsProviderOpen] = useState(false);
    const [isFeaturesOpen, setIsFeaturesOpen] = useState(false);
    const [isPriceOpen, setIsPriceOpen] = useState(false);
    const priceRef = useRef<HTMLDivElement>(null);
    const providerRef = useRef<HTMLDivElement>(null);
    const featuresRef = useRef<HTMLDivElement>(null);

    // Close dropdowns on outside click
    useEffect(() => {
        function handleClick(e: MouseEvent) {
            if (providerRef.current && !providerRef.current.contains(e.target as Node)) {
                setIsProviderOpen(false);
                setProviderSearch("");
            }
            if (featuresRef.current && !featuresRef.current.contains(e.target as Node)) {
                setIsFeaturesOpen(false);
            }
            if (priceRef.current && !priceRef.current.contains(e.target as Node)) {
                setIsPriceOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClick);
        return () => document.removeEventListener("mousedown", handleClick);
    }, []);

    const copyModelId = useCallback((id: string) => {
        navigator.clipboard.writeText(id);
        setCopiedId(id);
        setTimeout(() => setCopiedId(null), 1500);
    }, []);

    // Provider filter options come from the branded rows, not SUPPORTED_PROVIDERS:
    // `cencori` is not a catalog provider, and a provider whose models are all
    // Cencori-served must not linger in the list with nothing behind it.
    const providerOptions = useMemo(() => {
        const seen = new Map<string, string>();
        for (const m of allModels) {
            if (!seen.has(m.providerId)) seen.set(m.providerId, m.providerName);
        }
        return Array.from(seen, ([id, name]) => ({ id, name })).sort((a, b) =>
            a.id === CENCORI_PROVIDER_LABEL ? -1
                : b.id === CENCORI_PROVIDER_LABEL ? 1
                    : a.name.localeCompare(b.name)
        );
    }, [allModels]);

    // Unique types
    const types = useMemo(() => {
        const set = new Set<string>();
        for (const m of allModels) {
            const t = Array.isArray(m.type) ? m.type : [m.type];
            for (const type of t) set.add(type);
        }
        return Array.from(set).sort();
    }, [allModels]);

    // Filter & sort
    const filtered = useMemo(() => {
        let result = allModels;

        // Search
        if (search) {
            const q = search.toLowerCase();
            result = result.filter(
                (m) =>
                    m.name.toLowerCase().includes(q) ||
                    m.id.toLowerCase().includes(q) ||
                    m.providerName.toLowerCase().includes(q) ||
                    m.description?.toLowerCase().includes(q)
            );
        }

        // Provider filter
        if (providerFilter !== "all") {
            result = result.filter((m) => m.providerId === providerFilter);
        }

        // Type filter
        if (typeFilter !== "all") {
            result = result.filter((m) => {
                const types = Array.isArray(m.type) ? m.type : [m.type];
                return types.includes(typeFilter);
            });
        }
        
        // Feature filters (a model must carry every selected capability)
        if (selectedFeatures.length > 0) {
            result = result.filter((m) =>
                selectedFeatures.every((id) =>
                    FEATURE_FILTERS.find((f) => f.id === id)?.match(m) ?? false
                )
            );
        }

        // Price band, on the input rate per 1M tokens
        if (priceBand !== "all") {
            const band = PRICE_BANDS.find((b) => b.id === priceBand);
            if (band) {
                result = result.filter((m) =>
                    m.inputPerMillion !== null && m.inputPerMillion >= band.min && m.inputPerMillion < band.max
                );
            }
        }

        // Sort. Per-image models have no token rate, so they stay at the
        // bottom of a price sort in either direction.
        if (sortKey === "inputPrice" || sortKey === "outputPrice") {
            const rate = (m: FlatModel) => (sortKey === "inputPrice" ? m.inputPerMillion : m.outputPerMillion);
            return [...result].sort((a, b) => {
                const ra = rate(a);
                const rb = rate(b);
                if (ra === null || rb === null) return (ra === null ? 1 : 0) - (rb === null ? 1 : 0);
                return (sortDir === "asc" ? ra - rb : rb - ra) || a.name.localeCompare(b.name);
            });
        }
        result = [...result].sort((a, b) => {
            let cmp = 0;
            switch (sortKey) {
                case "name":
                    cmp = a.name.localeCompare(b.name);
                    break;
                case "contextWindow":
                    cmp = a.contextWindow - b.contextWindow;
                    break;
                case "provider":
                    cmp = a.providerName.localeCompare(b.providerName) || a.name.localeCompare(b.name);
                    break;
                case "type":
                    const aType = Array.isArray(a.type) ? a.type[0] : a.type;
                    const bType = Array.isArray(b.type) ? b.type[0] : b.type;
                    cmp = aType.localeCompare(bType) || a.name.localeCompare(b.name);
                    break;
                // "none" — no sorting, keep shuffled order
            }
            return sortDir === "asc" ? cmp : -cmp;
        });

        return result;
    }, [allModels, search, providerFilter, typeFilter, selectedFeatures, priceBand, sortKey, sortDir]);

    function toggleFeature(id: FeatureId) {
        setSelectedFeatures((prev) =>
            prev.includes(id) ? prev.filter((f) => f !== id) : [...prev, id]
        );
    }

    function toggleSort(key: SortKey) {
        if (sortKey === key) {
            setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        } else {
            setSortKey(key);
            setSortDir("asc");
        }
    }

    function SortIcon({ column }: { column: SortKey }) {
        if (sortKey !== column) return <ChevronDown className="h-3 w-3 text-muted-foreground/30" />;
        return sortDir === "asc"
            ? <ChevronUp className="h-3 w-3 text-muted-foreground" />
            : <ChevronDown className="h-3 w-3 text-muted-foreground" />;
    }

    return (
        <div className="space-y-5">
            {/* Sticky filter bar: pins below the fixed nav while the table scrolls */}
            <div className={cn("sticky top-20 z-30 -mx-4 border-b border-border/20 bg-background/85 px-4 py-3 backdrop-blur-xl", inConsole && "max-lg:static")}>
            <div className="flex flex-col gap-3">
                {/* Filters: search, type tags and dropdowns on one line */}
                <div className="flex flex-col xl:flex-row xl:items-center gap-3">
                    {/* Search — dashboard sidebar style */}
                    <div className="relative flex-1 min-w-0 xl:flex-none xl:w-60 xl:order-3 xl:ml-auto">
                        <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                        <input
                            type="text"
                            placeholder="Search models..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            className="h-9 w-full rounded-lg border-0 bg-[#f3f3f1] py-2 pl-9 pr-12 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-primary/30 dark:bg-[#181818]"
                        />
                        <span className="pointer-events-none absolute right-3 top-1/2 flex -translate-y-1/2 items-center gap-0.5 text-[10px] text-muted-foreground/60">
                            <Command className="h-2.5 w-2.5" />K
                        </span>
                    </div>

                    {/* Type tags — segmented container */}
                    <div className="flex items-center gap-1 overflow-x-auto no-scrollbar min-w-0 rounded-xl border border-border/40 p-0.5 xl:order-2">
                        <button
                            onClick={() => setTypeFilter("all")}
                            className={cn(
                                "shrink-0 h-7 px-3 rounded-lg text-xs font-medium border transition-all",
                                typeFilter === "all"
                                    ? "bg-foreground/10 text-foreground border-border/50"
                                    : "bg-transparent text-muted-foreground/70 border-transparent hover:text-foreground/80 hover:bg-muted/20"
                            )}
                        >
                            All
                        </button>
                        {types.map((t) => (
                            <button
                                key={t}
                                onClick={() => setTypeFilter(t)}
                                className={cn(
                                    "shrink-0 h-7 px-3 rounded-lg text-xs font-medium border transition-all capitalize",
                                    typeFilter === t
                                        ? "bg-foreground/10 text-foreground border-border/50"
                                        : "bg-transparent text-muted-foreground/70 border-transparent hover:text-foreground/80 hover:bg-muted/20"
                                )}
                            >
                                {t}
                            </button>
                        ))}
                    </div>

                    {/* Filter dropdowns */}
                    <div className="flex gap-2 w-full xl:w-auto shrink-0 xl:order-1">
                        {/* Provider dropdown (custom) */}
                        <div ref={providerRef} className="relative flex-1 sm:flex-none">
                            <button
                                onClick={() => setIsProviderOpen((v) => !v)}
                                className={cn(
                                    "flex items-center gap-2 h-8 px-3 rounded-xl border text-sm cursor-pointer w-full sm:w-auto transition-all",
                                    isProviderOpen
                                        ? "border-border/60 bg-[#f3f3f1] dark:bg-[#212121]"
                                        : "border-transparent bg-[#f3f3f1] hover:bg-[#e9e9e5] dark:bg-[#181818] dark:hover:bg-[#212121]"
                                )}
                            >
                                {providerFilter !== "all" && (
                                    <span className="shrink-0 w-4 h-4 flex items-center justify-center">
                                        <ProviderIcon providerId={providerFilter} size={14} />
                                    </span>
                                )}
                                <span className="truncate text-foreground">
                                    {providerFilter === "all"
                                        ? "All Providers"
                                        : providerOptions.find((p) => p.id === providerFilter)?.name || providerFilter}
                                </span>
                                <ChevronDown className={cn(
                                    "shrink-0 h-3.5 w-3.5 text-muted-foreground/60 transition-transform ml-auto",
                                    isProviderOpen && "rotate-180"
                                )} />
                            </button>

                            {isProviderOpen && (
                                <div className="absolute z-50 top-full mt-1.5 left-0 w-64 max-h-80 overflow-y-auto rounded-xl border border-border/40 bg-card shadow-xl shadow-black/30 pb-1 backdrop-blur-xl">
                                    <div className="sticky top-0 z-10 rounded-t-xl bg-black px-2 py-2">
                                        <div className="relative">
                                            <Search className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                                            <input
                                                autoFocus
                                                value={providerSearch}
                                                onChange={(e) => setProviderSearch(e.target.value)}
                                                placeholder="Search providers..."
                                                className="h-8 w-full rounded-lg border-0 bg-[#f3f3f1] pl-8 pr-2 text-xs text-foreground outline-none placeholder:text-muted-foreground dark:bg-[#181818]"
                                            />
                                        </div>
                                    </div>
                                    {providerFilter !== "all" && (
                                        <button
                                            onClick={() => { setProviderFilter("all"); setProviderSearch(""); setIsProviderOpen(false); }}
                                            className="flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left transition-colors text-muted-foreground hover:bg-foreground/5"
                                        >
                                            <span className="w-5 h-5 flex items-center justify-center rounded bg-muted/40">
                                                <HugeiconsIcon icon={BotIcon} size={12} className="text-muted-foreground/60" />
                                            </span>
                                            All Providers
                                        </button>
                                    )}
                                    {providerOptions
                                        .filter((p) => p.name.toLowerCase().includes(providerSearch.toLowerCase()))
                                        .map((p) => (
                                        <button
                                            key={p.id}
                                            onClick={() => { setProviderFilter(p.id); setProviderSearch(""); setIsProviderOpen(false); }}
                                            className={cn(
                                                "flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left transition-colors",
                                                providerFilter === p.id
                                                    ? "bg-primary/10 text-foreground"
                                                    : "text-muted-foreground hover:bg-foreground/5"
                                            )}
                                        >
                                            <span className="shrink-0 w-5 h-5 flex items-center justify-center">
                                                <ProviderIcon providerId={p.id} size={16} />
                                            </span>
                                            {p.name}
                                        </button>
                                    ))}
                                    {providerOptions.filter((p) => p.name.toLowerCase().includes(providerSearch.toLowerCase())).length === 0 && (
                                        <p className="px-3 py-4 text-center text-xs text-muted-foreground/60">
                                            No providers found.
                                        </p>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Properties filter dropdown (custom) */}
                        <div ref={featuresRef} className="relative flex-1 sm:flex-none">
                            <button
                                onClick={() => setIsFeaturesOpen((v) => !v)}
                                className={cn(
                                    "flex items-center gap-2 h-8 px-3 rounded-xl border text-sm cursor-pointer w-full sm:w-40 transition-all",
                                    isFeaturesOpen
                                        ? "border-border/60 bg-[#f3f3f1] dark:bg-[#212121]"
                                        : "border-transparent bg-[#f3f3f1] hover:bg-[#e9e9e5] dark:bg-[#181818] dark:hover:bg-[#212121]",
                                )}
                            >
                                <span className="truncate text-foreground">
                                    Properties
                                </span>
                                <ChevronDown className={cn(
                                    "shrink-0 h-3.5 w-3.5 transition-transform ml-auto text-muted-foreground/60",
                                    isFeaturesOpen && "rotate-180"
                                )} />
                            </button>

                            {isFeaturesOpen && (
                                <div className="absolute z-50 top-full mt-1.5 right-0 w-56 rounded-xl border border-border/40 bg-card shadow-xl shadow-black/30 py-1 backdrop-blur-xl">
                                    {FEATURE_FILTERS.map((f) => {
                                        const active = selectedFeatures.includes(f.id);
                                        const Icon = f.icon;
                                        return (
                                            <button
                                                key={f.id}
                                                onClick={() => toggleFeature(f.id)}
                                                className={cn(
                                                    "flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left transition-colors",
                                                    active
                                                        ? "text-foreground hover:bg-foreground/5"
                                                        : "text-muted-foreground hover:bg-foreground/5"
                                                )}
                                            >
                                                <Icon className="shrink-0 h-4 w-4" />
                                                <span className="flex-1">{f.label}</span>
                                                {active && <HugeiconsIcon icon={CheckmarkCircle02Icon} size={14} className="shrink-0" />}
                                            </button>
                                        );
                                    })}
                                    {selectedFeatures.length > 0 && (
                                        <button
                                            onClick={() => setSelectedFeatures([])}
                                            className="flex items-center w-full px-3 py-2 text-xs text-muted-foreground/60 text-left transition-colors hover:text-foreground"
                                        >
                                            Clear all
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>

                        {/* Price filter dropdown */}
                        <div ref={priceRef} className="relative flex-1 sm:flex-none">
                            <button
                                onClick={() => setIsPriceOpen((v) => !v)}
                                className={cn(
                                    "flex items-center gap-2 h-8 px-3 rounded-xl border text-sm cursor-pointer w-full sm:w-36 transition-all",
                                    isPriceOpen
                                        ? "border-border/60 bg-[#f3f3f1] dark:bg-[#212121]"
                                        : "border-transparent bg-[#f3f3f1] hover:bg-[#e9e9e5] dark:bg-[#181818] dark:hover:bg-[#212121]",
                                )}
                            >
                                <span className="truncate text-foreground">
                                    {PRICE_BANDS.find((b) => b.id === priceBand)?.label ?? "Price"}
                                </span>
                                <ChevronDown className={cn(
                                    "shrink-0 h-3.5 w-3.5 transition-transform ml-auto text-muted-foreground/60",
                                    isPriceOpen && "rotate-180"
                                )} />
                            </button>

                            {isPriceOpen && (
                                <div className="absolute z-50 top-full mt-1.5 right-0 w-56 rounded-xl border border-border/40 bg-card shadow-xl shadow-black/30 py-1 backdrop-blur-xl">
                                    <p className="px-3 pt-2 pb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground/50">
                                        Input price per 1M tokens
                                    </p>
                                    {[{ id: "all" as const, label: "Any price" }, ...PRICE_BANDS].map((band) => {
                                        const active = priceBand === band.id;
                                        return (
                                            <button
                                                key={band.id}
                                                onClick={() => { setPriceBand(band.id); setIsPriceOpen(false); }}
                                                className={cn(
                                                    "flex items-center gap-2.5 w-full px-3 py-2 text-sm text-left transition-colors hover:bg-foreground/5",
                                                    active ? "text-foreground" : "text-muted-foreground"
                                                )}
                                            >
                                                <span className="flex-1">{band.label}</span>
                                                {active && <HugeiconsIcon icon={CheckmarkCircle02Icon} size={14} className="shrink-0" />}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
            </div>


            {/* ── Mobile cards ── */}
            <div className="md:hidden space-y-2">
                {filtered.length === 0 ? (
                    <div className="rounded-2xl border border-border/30 py-12 px-4 text-center text-sm text-muted-foreground/60">
                        No models found matching your filters.
                    </div>
                ) : (
                    filtered.map((model) => {
                        const price = getModelPrice(model.id, model.type);
                        return (
                            <div
                                key={`${model.providerId}-${model.id}-mobile`}
                                className="rounded-2xl border border-border/30 bg-card/60 p-4 hover:border-border/50 transition-colors"
                            >
                                <div className="flex items-start justify-between gap-3">
                                    <div className="flex items-start gap-3 min-w-0">
                                        <div className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg bg-muted/40">
                                            <ProviderIcon providerId={model.providerId} size={18} />
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-2">
                                                <p className="font-semibold text-foreground truncate leading-tight">{model.name}</p>
                                            </div>
                                            <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                                <p className="text-[11px] text-muted-foreground/60 font-mono truncate">{model.id}</p>
                                                <button
                                                    onClick={() => copyModelId(model.id)}
                                                    className="shrink-0 p-0.5 rounded text-muted-foreground/40 hover:text-foreground active:scale-95 transition-all"
                                                >
                                                    {copiedId === model.id
                                                        ? <Check className="h-3 w-3 text-emerald-500" />
                                                        : <Copy className="h-3 w-3" />}
                                                </button>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-1 shrink-0">
                                        {(Array.isArray(model.type) ? model.type : [model.type]).map(t => {
                                            const Icon = CAPABILITY_ICONS[t];
                                            return Icon ? (
                                                <Tooltip key={t}>
                                                    <TooltipTrigger asChild>
                                                        <span
                                                            className={cn(
                                                                "inline-flex items-center justify-center w-5 h-5 rounded-[4px]",
                                                                TYPE_COLORS[t] || "bg-muted text-muted-foreground"
                                                            )}
                                                        >
                                                            <HugeiconsIcon icon={Icon} size={11} />
                                                        </span>
                                                    </TooltipTrigger>
                                                    <TooltipContent side="top" className="text-xs">
                                                        {CAPABILITY_LABELS[t] || t}
                                                    </TooltipContent>
                                                </Tooltip>
                                            ) : (
                                                <span key={t} className="text-[10px] font-medium px-1.5 py-0.5 rounded-full border bg-muted text-muted-foreground border-border/20">
                                                    {t}
                                                </span>
                                            );
                                        })}
                                    </div>
                                </div>

                                <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground/70">
                                    <span>{model.providerName}</span>
                                    <span className="font-mono text-muted-foreground/50">{formatContext(model.contextWindow)} ctx</span>
                                </div>

                                <div className="mt-3 flex items-center justify-between border-t border-border/10 pt-2.5 text-xs">
                                    <div>
                                        <span className="text-[9px] uppercase tracking-wider text-muted-foreground/40 block mb-0.5">Input Cost</span>
                                        <span className="font-mono text-foreground font-semibold">
                                            {price.input}
                                            {price.output !== "per img" && <span className="text-[9px] text-muted-foreground/50 font-normal"> / 1M</span>}
                                        </span>
                                    </div>
                                    <div className="text-right">
                                        <span className="text-[9px] uppercase tracking-wider text-muted-foreground/40 block mb-0.5">Output Cost</span>
                                        <span className="font-mono text-foreground font-semibold">
                                            {price.output}
                                            {price.output !== "per img" && <span className="text-[9px] text-muted-foreground/50 font-normal"> / 1M</span>}
                                        </span>
                                    </div>
                                </div>
                            </div>
                        );
                    })
                )}
            </div>

            {/* ── Table ── */}
            <div className="hidden md:block border border-border/30 rounded-2xl overflow-hidden bg-black">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm table-fixed">
                        <thead>
                            <tr className="border-b border-border/30">
                                <th
                                    className="text-left px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[32%]"
                                    onClick={() => toggleSort("name")}
                                >
                                    <div className="flex items-center gap-1">
                                        Model <SortIcon column="name" />
                                    </div>
                                </th>
                                <th
                                    className="text-left px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[16%]"
                                    onClick={() => toggleSort("provider")}
                                >
                                    <div className="flex items-center gap-1">
                                        Provider <SortIcon column="provider" />
                                    </div>
                                </th>
                                <th
                                    className="text-left px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[12%]"
                                    onClick={() => toggleSort("type")}
                                >
                                    <div className="flex items-center gap-1">
                                        Type <SortIcon column="type" />
                                    </div>
                                </th>
                                <th
                                    className="text-right px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[12%]"
                                    onClick={() => toggleSort("contextWindow")}
                                >
                                    <div className="flex items-center gap-1 justify-end">
                                        Context <SortIcon column="contextWindow" />
                                    </div>
                                </th>
                                <th
                                    className="text-right px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[14%]"
                                    onClick={() => toggleSort("inputPrice")}
                                >
                                    <div className="flex items-center gap-1 justify-end">
                                        Input <SortIcon column="inputPrice" />
                                    </div>
                                </th>
                                <th
                                    className="text-right px-4 py-3 text-[11px] uppercase tracking-wider font-semibold text-muted-foreground/60 cursor-pointer hover:text-foreground/80 transition-colors select-none w-[14%]"
                                    onClick={() => toggleSort("outputPrice")}
                                >
                                    <div className="flex items-center gap-1 justify-end">
                                        Output <SortIcon column="outputPrice" />
                                    </div>
                                </th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border/10">
                            {filtered.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="text-center py-16 text-muted-foreground/50 text-sm">
                                        No models found matching your filters.
                                    </td>
                                </tr>
                            ) : (
                                filtered.map((model) => {
                                    const price = getModelPrice(model.id, model.type);
                                    return (
                                        <tr
                                            key={`${model.providerId}-${model.id}`}
                                            className="group hover:bg-muted/15 transition-colors"
                                        >
                                            {/* Model name */}
                                            <td className="px-4 py-3.5 overflow-hidden">
                                                <div className="flex items-center gap-3">
                                                    <div className="shrink-0 w-8 h-8 flex items-center justify-center rounded-lg bg-muted/30">
                                                        <ProviderIcon providerId={model.providerId} size={16} />
                                                    </div>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2">
                                                            <div className="font-semibold text-foreground truncate leading-tight">{model.name}</div>
                                                            {hasZeroRetention(model.providerId, model.id) && (
                                                                <Tooltip>
                                                                    <TooltipTrigger asChild>
                                                                        <span className="shrink-0 rounded border border-border/60 px-1 text-[10px] font-medium text-muted-foreground">ZDR</span>
                                                                    </TooltipTrigger>
                                                                    <TooltipContent side="top" className="text-xs">Zero data retention: the provider keeps no prompts or replies</TooltipContent>
                                                                </Tooltip>
                                                            )}
                                                        </div>
                                                        <div className="flex items-center gap-1.5 mt-0.5 min-w-0">
                                                            <span className="text-[11px] text-muted-foreground/50 font-mono truncate">{model.id}</span>
                                                            <button
                                                                onClick={() => copyModelId(model.id)}
                                                                className={cn(
                                                                    "shrink-0 p-0.5 rounded transition-all",
                                                                    copiedId === model.id
                                                                        ? "opacity-100 text-emerald-500"
                                                                        : "opacity-0 group-hover:opacity-100 text-muted-foreground/40 hover:text-foreground"
                                                                )}
                                                            >
                                                                {copiedId === model.id
                                                                    ? <Check className="h-3 w-3" />
                                                                    : <Copy className="h-3 w-3" />}
                                                            </button>
                                                        </div>
                                                    </div>
                                                </div>
                                            </td>

                                            {/* Provider */}
                                            <td className="px-4 py-3.5 text-muted-foreground/70 text-[13px]">
                                                {model.providerName}
                                            </td>

                                            {/* Type badges */}
                                            <td className="px-4 py-3.5">
                                                <div className="flex items-center gap-1">
                                                    {(Array.isArray(model.type) ? model.type : [model.type]).map(t => {
                                                        const Icon = CAPABILITY_ICONS[t];
                                                        return Icon ? (
                                                            <Tooltip key={t}>
                                                                <TooltipTrigger asChild>
                                                                    <span
                                                                        className={cn(
                                                                            "inline-flex items-center justify-center w-6 h-6 rounded-md",
                                                                            TYPE_COLORS[t] || "bg-muted text-muted-foreground"
                                                                        )}
                                                                    >
                                                                        <HugeiconsIcon icon={Icon} size={14} />
                                                                    </span>
                                                                </TooltipTrigger>
                                                                <TooltipContent side="top" className="text-xs">
                                                                    {CAPABILITY_LABELS[t] || t}
                                                                </TooltipContent>
                                                            </Tooltip>
                                                        ) : (
                                                            <span key={t} className="text-[10px] font-medium px-2 py-0.5 rounded-full border bg-muted text-muted-foreground border-border/20">
                                                                {t}
                                                            </span>
                                                        );
                                                    })}
                                                </div>
                                            </td>

                                            {/* Context */}
                                            <td className="px-4 py-3.5 text-right font-mono text-[12px] text-muted-foreground/50">
                                                {formatContext(model.contextWindow)}
                                            </td>

                                            {/* Input Price */}
                                            <td className="px-4 py-3.5 text-right font-mono text-[13px] text-muted-foreground/80">
                                                {price.input}
                                                {price.output !== "per img" && <span className="text-[10px] text-muted-foreground/40 block mt-0.5">/ 1M</span>}
                                            </td>

                                            {/* Output Price */}
                                            <td className="px-4 py-3.5 text-right font-mono text-[13px] text-muted-foreground/80">
                                                {price.output}
                                                {price.output !== "per img" && <span className="text-[10px] text-muted-foreground/40 block mt-0.5">/ 1M</span>}
                                            </td>
                                        </tr>
                                    );
                                })
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
