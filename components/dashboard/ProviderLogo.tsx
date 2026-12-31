"use client";

import Image from "next/image";
import { AudioLines } from "lucide-react";
import { OpenAI, Anthropic, Google, Mistral, Cohere, Cerebras, Perplexity, Groq, XAI, Together, Meta, HuggingFace, Qwen, DeepSeek, ZAI, Cloudflare, ElevenLabs, AssemblyAI, Kimi, Aws, Baseten, Fireworks, LangChain, Microsoft, Minimax, Nvidia, Stepfun, Upstage, Bfl, ByteDance, Ling, Inference, Kling, Liquid, LongCat, Morph, Recraft, Reflection, Tencent, Voyage, XiaomiMiMo } from "@/components/icons/provider-icons";
import { getProvider } from "@/lib/providers/config";

/** Marks taken from the companies' own sites. Two files where one shade would vanish on the other theme. */
const LOGO_FILES: Record<string, string | { light: string; dark: string }> = {
    callstack: "callstack.png",
    convaiinnovations: "convaiinnovations.png",
    elorian: { light: "elorian.svg", dark: "elorian-dark.svg" },
    heygen: "heygen.png",
    humansand: "humansand.png",
    interfaze: "interfaze.svg",
    juice: "juice.svg",
    mixedbread: "mixedbread.png",
    modaic: "modaic.png",
    "nace-ai": "nace-ai.svg",
    ordina: "ordina.svg",
    paperinstruments: "paperinstruments.svg",
    particle: "particle.png",
    quiverai: "quiverai.svg",
    recursive: { light: "recursive.png", dark: "recursive-dark.png" },
    subquadratic: "subquadratic.svg",
    thinkingmachines: "thinkingmachines.png",
};

function LogoFile({ file, size, className }: { file: string; size: number; className?: string }) {
    return (
        <img
            src={`/providers/${file}`}
            alt=""
            width={size}
            height={size}
            className={`rounded-[3px] object-contain ${className ?? ""}`}
            style={{ width: size, height: size }}
        />
    );
}

/** The first letter of a provider's name, for the many with no mark in our set. */
export function ProviderMonogram({ providerId, size = 16 }: { providerId: string; size?: number }) {
    return (
        <span
            aria-hidden
            className="inline-flex shrink-0 items-center justify-center rounded-sm bg-muted font-medium text-muted-foreground"
            style={{ width: size, height: size, fontSize: Math.round(size * 0.6), lineHeight: 1 }}
        >
            {(getProvider(providerId)?.name ?? providerId).charAt(0).toUpperCase()}
        </span>
    );
}

/**
 * Brand mark for a provider id (as stored on ai_requests.provider and in
 * SUPPORTED_PROVIDERS), or null when there is no mark. Shared by the BYOK list
 * and the overview's cost-by-provider chart.
 */
export function getProviderLogoMark(providerId: string, size = 20): React.ReactNode | null {
    const small = Math.max(size - 2, 10);
    const file = Object.hasOwn(LOGO_FILES, providerId) ? LOGO_FILES[providerId] : undefined;
    if (typeof file === "string") return <LogoFile file={file} size={size} />;
    if (file) {
        return (
            <>
                <LogoFile file={file.light} size={size} className="dark:hidden" />
                <LogoFile file={file.dark} size={size} className="hidden dark:block" />
            </>
        );
    }
    switch (providerId) {
        case "openai": return <OpenAI size={size} />;
        case "anthropic": return <Anthropic size={size} />;
        case "google":
        case "gemini": return <Google.Color size={size} />;
        case "mistral": return <Mistral.Color size={size} />;
        case "cohere": return <Cohere.Color size={size} />;
        case "perplexity": return <Perplexity.Color size={size} />;
        case "groq": return <Groq size={size} />;
        case "together": return <Together.Color size={size} />;
        case "xai": return <XAI size={size} />;
        case "meta": return <Meta.Color size={size} />;
        case "huggingface": return <HuggingFace.Color size={size} />;
        case "qwen": return <Qwen.Color size={size} />;
        case "deepseek": return <DeepSeek.Color size={size} />;
        case "moonshot":
        case "kimi": return <Kimi size={size} />;
        case "bfl": return <Bfl size={size} />;
        case "bytedance": return <ByteDance.Color size={size} />;
        case "inclusionai": return <Ling.Color size={size} />;
        case "inference-net": return <Inference size={size} />;
        case "klingai": return <Kling.Color size={size} />;
        case "liquid": return <Liquid size={size} />;
        case "meituan": return <LongCat.Color size={size} />;
        case "morph": return <Morph.Color size={size} />;
        case "recraft": return <Recraft size={size} />;
        case "reflection": return <Reflection size={size} />;
        case "tencent": return <Tencent.Color size={size} />;
        case "voyage": return <Voyage size={size} />;
        case "xiaomi": return <XiaomiMiMo size={size} />;
        case "amazon": return <Aws.Color size={size} />;
        case "baseten": return <Baseten size={size} />;
        case "fireworks": return <Fireworks.Color size={size} />;
        case "langchain": return <LangChain.Color size={size} />;
        case "microsoft": return <Microsoft.Color size={size} />;
        case "minimax": return <Minimax.Color size={size} />;
        case "nvidia": return <Nvidia.Color size={size} />;
        case "stepfun": return <Stepfun.Color size={size} />;
        case "upstage": return <Upstage.Color size={size} />;
        case "zai": return <ZAI size={size} />;
        case "cerebras": return <Cerebras.Color size={size} />;
        case "cloudflare": return <Cloudflare.Color size={size} />;
        case "maximo": return <Image src="/partners/max.jpeg" alt="Maximo AI" width={size} height={size} className="rounded-sm object-cover" />;
        case "helix": return <Image src="/providers/helix.svg" alt="Helix" width={size} height={size} className="rounded-sm" />;
        // eslint-disable-next-line @next/next/no-img-element
        case "bai": return <img src="/providers/bai.png" alt="B.AI" width={size} height={size} className="rounded-[5px] object-cover" style={{ width: size, height: size }} />;
        // Judgment provider (TypeSafe Jev) — decision models, no brand icon in the set
        case "typesafe": return <Image src="/providers/typesafe.png" alt="TypeSafe" width={small} height={small} className="rounded-[5px]" />;
        case "muken": return <Image src="/providers/muken.png" alt="Muken" width={small} height={small} className="rounded-[5px]" />;
        // Voice providers (no brand icons in the icon set) — neutral voice glyph
        case "deepgram":
        case "cartesia": return <AudioLines size={small} />;
        case "spitch": return <Image src="/providers/spitch.png" alt="Spitch" width={size} height={size} className="rounded-[5px] object-cover" />;
        case "assemblyai": return <AssemblyAI.Color size={size} />;
        case "elevenlabs": return <ElevenLabs size={size} />;
        default: return null;
    }
}
