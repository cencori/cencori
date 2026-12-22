/**
 * The model id a request really runs on, from the id someone typed: without
 * the "cencori/" prefix some clients add, and with older names resolved.
 */
const ALIASES: Record<string, string> = {
    'gpt-5.4-thinking': 'gpt-5.4',
    'gpt-5.3': 'gpt-5.3-chat-latest',
    'gpt-5.3-instant': 'gpt-5.3-chat-latest',
};

export function normalizeGatewayModelId(modelId: string): string {
    const stripped = modelId.startsWith('cencori/') ? modelId.slice('cencori/'.length) : modelId;
    return ALIASES[stripped] || stripped;
}

/**
 * Whether a customer plan's model list includes a model. An empty list means
 * every model. Both sides are normalized, so a plan listing "gpt-5.3" or
 * "cencori/gpt-5.4" allows the model those names run on.
 */
export function planAllowsModel(allowedModels: string[] | null | undefined, model: string): boolean {
    if (!allowedModels?.length) return true;
    const key = (id: string) => normalizeGatewayModelId(id.trim().toLowerCase());
    const wanted = key(model);
    return allowedModels.some((allowed) => key(allowed) === wanted);
}
