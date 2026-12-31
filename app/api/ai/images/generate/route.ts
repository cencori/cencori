import { NextRequest, NextResponse } from 'next/server';
import { gateEndUser } from '@/lib/end-user-billing';
import { GoogleGenAI } from '@google/genai';
import { decryptApiKey } from '@/lib/encryption';
import { mapProviderErrorToHttpResponse } from '@/lib/gateway-reliability';
import { openAICaller, type OpenAICaller } from '@/lib/providers/managed-openai';
import {
    validateGatewayRequest,
    addGatewayHeaders,
    handleCorsPreFlight,
    logGatewayRequest,
    incrementUsage,
} from '@/lib/gateway-middleware';
import { promptPayload, redactBinaryRef } from '@/lib/gateway/log-payload';
import { runGatewayInputPipeline } from '@/lib/gateway/input-guard';
import { runGatewayOutputGuard } from '@/lib/gateway/output-guard';
import { deTokenize } from '@/lib/safety/custom-data-rules';
import type { SubscriptionTier } from '@/lib/entitlements';
import { createAdminClient } from '@/lib/supabaseAdmin';
import { mapOpenAIQuality, openAIImageParams } from '@/lib/images/openai-params';
import { withUsageMarkup } from '@/lib/billing/usage-markup';
import { vercelImage } from '@/lib/providers/vercel-media';
import { vercelModel, vercelModelsOf } from '@/lib/providers/vercel-models';
import { vercelKey } from '@/lib/providers/vercel-routed';

// Supported image generation providers
type ImageProvider = 'openai' | 'google';

interface ImageGenerationRequest {
    prompt: string;
    model?: string;
    n?: number;
    size?: '256x256' | '512x512' | '1024x1024' | '1024x1792' | '1792x1024' | '1536x1024' | '1024x1536';
    quality?: 'low' | 'medium' | 'high' | 'standard' | 'hd';
    style?: 'vivid' | 'natural';
    responseFormat?: 'url' | 'b64_json';
}

interface GeneratedImage {
    url?: string;
    b64_json?: string;
    revisedPrompt?: string;
}

interface ImageGenerationResponse {
    images: GeneratedImage[];
    model: string;
    provider: string;
}

// Supported models with metadata
const IMAGE_MODELS = {
    'gpt-image-2': { provider: 'openai' as const, apiModel: 'gpt-image-2', description: 'State-of-the-art image generation model' },
    'gemini-3-pro-image': { provider: 'google' as const, apiModel: 'gemini-3-pro-image', description: 'High photorealism' },
    'gemini-3.1-flash-image': { provider: 'google' as const, apiModel: 'gemini-3.1-flash-image', description: 'Nano Banana 2 — reasoning-guided' },
} as const;

/**
 * Other names for the models above. `gpt-image-1` is here because every published SDK sends it
 * when the caller names no model, and OpenAI stopped serving it on 23 October 2026: the reply and
 * the bill both say gpt-image-2.
 */
const IMAGE_ALIASES: Record<string, SupportedModel> = {
    'gpt-image-1': 'gpt-image-2',
    'gpt-image-2.0': 'gpt-image-2',
    'gpt-image-2-2026-04-21': 'gpt-image-2',
    'nano-banana-pro': 'gemini-3-pro-image',
    'nano-banana-2': 'gemini-3.1-flash-image',
};

type SupportedModel = keyof typeof IMAGE_MODELS;

function normalizeModelName(model: string): { normalized: string; apiModel: string } {
    const requested = model.trim().toLowerCase().replace(/\s+/g, '-');
    const name = IMAGE_ALIASES[requested] ?? requested;
    if (name in IMAGE_MODELS) return { normalized: name, apiModel: IMAGE_MODELS[name as SupportedModel].apiModel };
    return { normalized: model, apiModel: model };
}

/** Removed by their providers: DALL·E 2 and 3, GPT Image 1.5 and 1 Mini, and Imagen 3. */
function isRetiredImageModel(model: string): boolean {
    return /^(dall-?e|imagen-3|gpt-image-1\.5|gpt-image-1-mini)/i.test(model.trim().replace(/\s+/g, '-'));
}

async function generateWithOpenAI(openai: OpenAICaller, request: ImageGenerationRequest, apiModel: string): Promise<ImageGenerationResponse> {
    const response = await openai.client.images.generate({ ...openAIImageParams(request, apiModel), model: openai.upstreamModel(apiModel) } as never) as { data?: Array<{ url?: string; b64_json?: string; revised_prompt?: string }> };
    return {
        images: (response.data ?? []).map(item => ({
            url: item.url,
            b64_json: item.b64_json,
            revisedPrompt: item.revised_prompt,
        })),
        model: apiModel,
        provider: 'openai',
    };
}

async function generateWithGoogle(apiKey: string, request: ImageGenerationRequest, apiModel: string): Promise<ImageGenerationResponse> {
    const genAI = new GoogleGenAI({ apiKey });
    const response = await genAI.models.generateContent({
        model: apiModel,
        contents: request.prompt,
        config: {
            responseModalities: ['TEXT', 'IMAGE'],
            ...(apiModel.includes('imagen') ? {} : {}),
        },
    });
    const images: GeneratedImage[] = [];
    if (response.candidates) {
        for (const candidate of response.candidates) {
            if (candidate.content?.parts) {
                for (const part of candidate.content.parts) {
                    if (part.inlineData) {
                        images.push({ b64_json: part.inlineData.data });
                    }
                }
            }
        }
    }
    return { images, model: apiModel, provider: 'google' };
}

export async function OPTIONS() {
    return handleCorsPreFlight();
}

export async function POST(req: NextRequest) {
    // ── Gateway validation ──
    const validation = await validateGatewayRequest(req);
    if (!validation.success) {
        return validation.response;
    }
    const ctx = validation.context;

    // Kept outside the try so the failure path can still log what was sent.
    let promptForLog = '';
    // Set once a provider is about to be called, so its refusals are reported as its own.
    let attempted: { provider: string; model: string } | null = null;

    try {
        const body = await req.json() as ImageGenerationRequest;
        const { prompt, model: requestedModel } = body;
        promptForLog = typeof prompt === 'string' ? prompt : '';

        if (typeof prompt !== 'string' || !prompt.trim()) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Missing required field: prompt' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (requestedModel !== undefined && typeof requestedModel !== 'string') {
            return addGatewayHeaders(
                NextResponse.json({ error: 'model must be a string' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (prompt.length > 32_000) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Prompt exceeds maximum length of 32000 characters' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (body.n !== undefined && (!Number.isInteger(body.n) || body.n < 1 || body.n > 10)) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'n must be an integer between 1 and 10' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        const allowedSizes = new Set(['256x256', '512x512', '1024x1024', '1024x1792', '1792x1024', '1536x1024', '1024x1536']);
        if (body.size !== undefined && (typeof body.size !== 'string' || !allowedSizes.has(body.size))) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Unsupported image size' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (body.quality !== undefined
            && !['low', 'medium', 'high', 'standard', 'hd'].includes(body.quality)) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Unsupported image quality' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        // High quality takes GPT Image 2 over three minutes (208s measured 2026-12-27), and the network
        // in front of this API closes a request long before that. Trying it would cost the caller or
        // Cencori the full price of an image nobody receives.
        if (mapOpenAIQuality(body.quality) === 'high') {
            return addGatewayHeaders(
                NextResponse.json({
                    error: 'unsupported_quality',
                    message: 'High quality images take longer than a request can stay open. Use quality "medium" or "low".',
                }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (body.style !== undefined && !['vivid', 'natural'].includes(body.style)) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Unsupported image style' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (body.responseFormat !== undefined && !['url', 'b64_json'].includes(body.responseFormat)) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'Unsupported responseFormat' }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }

        const inputPipeline = await runGatewayInputPipeline({
            supabase: ctx.supabase,
            projectId: ctx.projectId,
            apiKeyId: ctx.apiKeyId,
            environment: ctx.environment,
            tier: (ctx.tier || 'free') as SubscriptionTier,
            messages: [{ role: 'user', content: prompt }],
        });
        if (!inputPipeline.ok) {
            await logGatewayRequest(ctx, {
                endpoint: 'images/generate',
                model: requestedModel || 'unknown',
                provider: 'unknown',
                status: 'blocked',
                errorMessage: inputPipeline.message,
                requestPayload: promptPayload(prompt, { model: requestedModel }),
            });
            return addGatewayHeaders(
                NextResponse.json(
                    { error: inputPipeline.code, message: inputPipeline.message, reasons: inputPipeline.reasons },
                    { status: inputPipeline.status }
                ),
                { requestId: ctx.requestId }
            );
        }
        body.prompt = inputPipeline.messages[0]?.content ?? prompt;

        // BYOK-only auto-router (`auto` / `cencori-auto`): endpoint-implied
        // `image` task across the project's active BYOK keys. Fails closed
        // with 402 `byok_required` when no priced BYOK image model fits the
        // requested size/quality/options.
        let autoRouted: { provider: string; model: string } | null = null;
        let requestedModelResolved = requestedModel;
        {
            const { isAutoRouterModel, resolveAutoModelForTask } = await import('@/lib/gateway/auto-router');
            if (typeof requestedModelResolved === 'string' && isAutoRouterModel(requestedModelResolved)) {
                const requestedCount = body.n ?? 1;
                const requestedSize = body.size || '1024x1024';
                try {
                    const resolved = await resolveAutoModelForTask({
                        supabase: ctx.supabase as never,
                        projectId: ctx.projectId,
                        task: 'image',
                        verify: async (provider, candidate) => {
                            // One image per request through this endpoint.
                            if (requestedCount > 1) {
                                throw new Error(`${candidate} does not support n>1`);
                            }
                            const qualityForCandidate = candidate.startsWith('gpt-image')
                                ? (mapOpenAIQuality(body.quality) || 'medium')
                                : (body.quality || 'standard');
                            if (provider === 'google'
                                && (requestedSize !== '1024x1024' || qualityForCandidate !== 'standard'
                                    || body.style !== undefined || body.responseFormat === 'url')) {
                                throw new Error(`${candidate} does not support the requested image options`);
                            }
                            const { data, error } = await ctx.supabase
                                .from('gateway_image_pricing')
                                .select('price_per_image')
                                .eq('provider', provider)
                                .eq('model_name', candidate)
                                .eq('size', requestedSize)
                                .eq('quality', qualityForCandidate)
                                .eq('is_active', true)
                                .maybeSingle();
                            const price = Number((data as { price_per_image?: unknown } | null)?.price_per_image);
                            if (error || !data || !Number.isFinite(price) || price < 0) {
                                throw new Error(`pricing_unavailable for ${candidate}`);
                            }
                        },
                    });
                    requestedModelResolved = resolved.model;
                    autoRouted = { provider: resolved.provider, model: resolved.model };
                } catch (autoError) {
                    const failure = mapProviderErrorToHttpResponse(autoError, undefined, requestedModel);
                    return addGatewayHeaders(
                        NextResponse.json({ error: failure.error, message: failure.message }, { status: failure.status }),
                        { requestId: ctx.requestId }
                    );
                }
            }
        }

        if (typeof requestedModelResolved === 'string' && isRetiredImageModel(requestedModelResolved)) {
            return addGatewayHeaders(
                NextResponse.json({
                    error: 'model_retired',
                    message: `${requestedModelResolved} is no longer served by its provider. Use gpt-image-2.`,
                }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        const normalizedName = normalizeModelName(requestedModelResolved || 'gpt-image-2');
        const found = vercelModel(normalizedName.normalized);
        const listed = found?.kind === 'image' ? found : null;
        const model = listed?.id ?? normalizedName.normalized;
        const apiModel = listed?.id ?? normalizedName.apiModel;
        if (!listed && !Object.hasOwn(IMAGE_MODELS, model)) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'unsupported_model', message: `Unsupported image model: ${model}` }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        const provider = listed?.provider ?? IMAGE_MODELS[model as SupportedModel].provider;
        const size = body.size || '1024x1024';
        const quality = apiModel.startsWith('gpt-image')
            ? (mapOpenAIQuality(body.quality) || 'medium')
            : (body.quality || 'standard');
        const requestedImageCount = body.n ?? 1;
        if (requestedImageCount > 1) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'unsupported_n', message: `${model} only supports n=1 through this endpoint.` }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        // Listed models return image data, and only some have a quality or a style to choose.
        if (listed && (body.style !== undefined || body.responseFormat === 'url' || (body.quality !== undefined && provider !== 'openai'))) {
            return addGatewayHeaders(
                NextResponse.json({
                    error: 'unsupported_image_options',
                    message: `${model} returns b64_json images and takes no style${provider === 'openai' ? '' : ' or quality'} option.`,
                }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        if (listed && !vercelKey()) {
            return addGatewayHeaders(
                NextResponse.json({ error: 'provider_not_configured', message: `${model} is not configured on this deployment.` }, { status: 503 }),
                { requestId: ctx.requestId }
            );
        }
        if (!listed && provider === 'google'
            && (size !== '1024x1024' || quality !== 'standard' || body.style !== undefined || body.responseFormat === 'url')) {
            return addGatewayHeaders(
                NextResponse.json({
                    error: 'unsupported_image_options',
                    message: 'Google image models currently support only 1024x1024, standard quality, b64_json output, and no style option.',
                }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }
        const refusal = await gateEndUser(ctx, { bodyUser: (body as { user?: unknown }).user, model });
        if (refusal) {
            const res = addGatewayHeaders(
                NextResponse.json({ error: refusal.code, message: refusal.message }, { status: refusal.status }),
                { requestId: ctx.requestId }
            );
            if (refusal.retryAfterSeconds != null) res.headers.set('Retry-After', String(refusal.retryAfterSeconds));
            return res;
        }
        const sizeAsked = body.size;
        body.size = size;
        body.quality = quality;

        // Image cost varies by model, size, and quality. Require an exact
        // deployed variant row instead of falling back to a guessed flat fee.
        // Listed models are billed what Vercel says the image cost.
        const { data: imagePricing, error: imagePricingError } = listed ? { data: null, error: null } : await ctx.supabase
            .from('gateway_image_pricing')
            .select('price_per_image')
            .eq('provider', provider)
            .eq('model_name', model)
            .eq('size', size)
            .eq('quality', quality)
            .eq('is_active', true)
            .maybeSingle();
        const pricePerImage = Number(imagePricing?.price_per_image);
        if (!listed && (imagePricingError || !imagePricing
            || !Number.isFinite(pricePerImage) || pricePerImage < 0)) {
            return addGatewayHeaders(
                NextResponse.json({
                    error: 'pricing_unavailable',
                    message: `Exact image pricing is not configured for ${model} (${size}, ${quality}).`,
                }, { status: 503 }),
                { requestId: ctx.requestId }
            );
        }

        // Get API key for provider (BYOK or default)
        let providerApiKey: string | undefined;

        const { data: providerKey } = listed ? { data: null } : await ctx.supabase
            .from('provider_keys')
            .select('encrypted_key, is_active')
            .eq('project_id', ctx.projectId)
            .eq('provider', provider)
            .single();

        if (providerKey?.is_active && providerKey.encrypted_key) {
            providerApiKey = decryptApiKey(providerKey.encrypted_key, ctx.organizationId);
        } else if (autoRouted && !listed) {
            // Auto-router is BYOK-only: never fall back to a managed key.
            const { ByokRequiredError } = await import('@/lib/gateway/auto-router');
            const failure = mapProviderErrorToHttpResponse(
                new ByokRequiredError(
                    `Auto-router resolved ${autoRouted.model} but no active BYOK key remains for ${provider}. Add your own key in project settings to use \`auto\`.`
                ),
                undefined,
                requestedModel,
            );
            return addGatewayHeaders(
                NextResponse.json({ error: failure.error, message: failure.message }, { status: failure.status }),
                { requestId: ctx.requestId }
            );
        }
        // OpenAI also runs on Cencori's account. Google's image models need the project's own key.
        const openai = provider === 'openai' && !listed ? openAICaller(providerApiKey, 90_000) : null;

        if (!listed && (provider === 'openai' ? !openai : !providerApiKey)) {
            return addGatewayHeaders(
                NextResponse.json({
                    error: `No API key configured for ${provider}`,
                    message: `Please add your ${provider} API key in project settings.`,
                    supportedModels: Object.entries(IMAGE_MODELS)
                        .filter(([, config]) => config.provider === provider)
                        .map(([name, config]) => ({ name, description: config.description })),
                }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }

        // Generate images
        let result: ImageGenerationResponse;
        let reportedCost: number | null = null;
        attempted = { provider, model };
        if (listed) {
            const made = await vercelImage(
                listed,
                { prompt: body.prompt, size: sizeAsked, quality: provider === 'openai' ? quality : undefined },
                { projectId: ctx.projectId, timeoutMs: 90_000 },
            );
            if (made.images.length === 0) throw new Error(`${model} returned no image`);
            reportedCost = made.costUsd;
            result = { images: made.images.map((b64_json) => ({ b64_json })), model, provider };
        } else if (provider === 'openai') {
            result = await generateWithOpenAI(openai!, body, apiModel);
        } else if (provider === 'google') {
            result = await generateWithGoogle(providerApiKey!, body, apiModel);
        } else {
            return addGatewayHeaders(
                NextResponse.json({ error: `Unsupported provider: ${provider}` }, { status: 400 }),
                { requestId: ctx.requestId }
            );
        }

        attempted = null;

        // Review the provider's raw revised prompt before restoring any
        // tokenized request values.
        const textualOutput = result.images
            .map(image => image.revisedPrompt)
            .filter((value): value is string => Boolean(value))
            .join('\n');
        const outputCheck = textualOutput
            ? await runGatewayOutputGuard({
                supabase: ctx.supabase,
                projectId: ctx.projectId,
                apiKeyId: ctx.apiKeyId,
                environment: ctx.environment,
                outputText: textualOutput,
                inputText: inputPipeline.inputText,
                inputSecurity: inputPipeline.inputSecurity,
                conversationHistory: inputPipeline.messages,
            })
            : { ok: true as const };

        // Cost tracking (fixed per-image pricing)
        const providerCost = reportedCost ?? requestedImageCount * pricePerImage;
        const cencoriCharge = providerKey?.is_active && providerKey.encrypted_key ? 0 : withUsageMarkup(providerCost);

        await logGatewayRequest(ctx, {
            endpoint: 'images/generate',
            model,
            provider,
            status: outputCheck.ok ? 'success' : 'blocked_output',
            costUsd: cencoriCharge,
            providerCostUsd: providerCost,
            cencoriChargeUsd: cencoriCharge,
            markupPercentage: 0,
            metadata: {
                prompt_length: prompt.length, numImages: requestedImageCount, size, quality,
                ...(autoRouted ? { auto_routed: true, auto_requested_model: requestedModel } : {}),
            },
            errorMessage: outputCheck.ok ? undefined : outputCheck.message,
            requestPayload: promptPayload(body.prompt, { model, size, quality, n: requestedImageCount }),
            // Generated images are referenced, never inlined — b64 payloads are
            // megabytes each.
            responsePayload: outputCheck.ok
                ? {
                    content: result.images
                        .map((image, i) => image.url
                            ? `[image ${i + 1}: ${redactBinaryRef(image.url)}]`
                            : `[image ${i + 1}: inline base64, ${image.b64_json?.length ?? 0} chars]`)
                        .join('\n'),
                    revised_prompts: result.images
                        .map(image => image.revisedPrompt)
                        .filter(Boolean),
                }
                : undefined,
        });
        await incrementUsage(ctx, cencoriCharge);

        if (!outputCheck.ok) {
            return addGatewayHeaders(
                NextResponse.json(
                    { error: outputCheck.code, message: outputCheck.message, reasons: outputCheck.reasons },
                    { status: outputCheck.status }
                ),
                { requestId: ctx.requestId }
            );
        }

        result.images = result.images.map(image => ({
            ...image,
            revisedPrompt: image.revisedPrompt
                ? deTokenize(image.revisedPrompt, inputPipeline.tokenMap ?? new Map())
                : image.revisedPrompt,
        }));

        return addGatewayHeaders(
            NextResponse.json(result),
            { requestId: ctx.requestId }
        );

    } catch (error) {
        console.error('[ImageGeneration] Error:', error);
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';

        await logGatewayRequest(ctx, {
            endpoint: 'images/generate',
            model: attempted?.model ?? 'unknown',
            provider: attempted?.provider ?? 'unknown',
            status: 'error',
            errorMessage,
            requestPayload: promptPayload(promptForLog),
        });

        if (attempted) {
            const failure = mapProviderErrorToHttpResponse(error, attempted.provider, attempted.model);
            const res = addGatewayHeaders(
                NextResponse.json({ error: failure.error, message: failure.message, provider: failure.provider }, { status: failure.status }),
                { requestId: ctx.requestId }
            );
            if (failure.retryAfter != null) res.headers.set('Retry-After', String(failure.retryAfter));
            return res;
        }

        return addGatewayHeaders(
            NextResponse.json({ error: 'Image generation failed', message: errorMessage }, { status: 500 }),
            { requestId: ctx.requestId }
        );
    }
}

export async function GET() {
    const supabase = createAdminClient();
    const { data, error } = await supabase
        .from('gateway_image_pricing')
        .select('provider, model_name, size, quality')
        .eq('is_active', true);
    if (error) {
        return NextResponse.json(
            { error: 'image_catalog_unavailable', message: 'Image pricing catalog is unavailable.' },
            { status: 503 },
        );
    }
    const variants = (data || []).filter(row => row.model_name in IMAGE_MODELS && row.quality !== 'high');
    const modelNames = Array.from(new Set(variants.map(row => row.model_name)));
    const models: Array<{ name: string; provider: string; description: string; variants: Array<{ size: string; quality: string }> }> = modelNames.map(name => ({
        name,
        provider: IMAGE_MODELS[name as SupportedModel].provider,
        description: IMAGE_MODELS[name as SupportedModel].description,
        variants: variants
            .filter(row => row.model_name === name)
            .map(row => ({ size: row.size, quality: row.quality })),
    }));
    if (vercelKey()) {
        models.push(...vercelModelsOf('image').map(({ id, provider, description }) => ({ name: id, provider, description, variants: [] })));
    }
    return NextResponse.json({
        models,
        providers: Array.from(new Set(models.map(model => model.provider))),
    });
}
