/**
 * Agents on a project's own provider keys.
 *
 * A project that brought its own key (console, or provider_connections through
 * the API) should get that provider's models without asking: a new agent with
 * no model named starts on one of them instead of Cencori's managed default, and
 * a plan's model lock never applies to them (the call costs Cencori nothing).
 */
import { ProviderRouter } from '@/lib/providers/router';
import { resolveProviderKeyRow } from '@/lib/providers/byok-store';
import type { createAdminClient } from '@/lib/supabaseAdmin';

type Admin = ReturnType<typeof createAdminClient>;

/** A sensible agent model per provider, used when the key names no default of its own. */
const PROVIDER_AGENT_MODEL: Record<string, string> = {
    openai: 'gpt-5.4-mini',
    anthropic: 'claude-haiku-5-5',
    google: 'gemini-3.5-flash',
};

/** Preferred order when a project holds several keys. */
const PROVIDER_ORDER = ['openai', 'anthropic', 'google'];

/** Whether `model` would run on a key this project brought rather than Cencori's. */
export async function modelRunsOnOwnKey(db: Admin, projectId: string, model: string | null | undefined): Promise<boolean> {
    const id = (model ?? '').trim();
    if (!id) return false;
    try {
        const provider = new ProviderRouter().detectProvider(id);
        const key = await resolveProviderKeyRow(db as never, { projectId, provider });
        return Boolean(key?.row.encrypted_key);
    } catch {
        return false;
    }
}

/**
 * The model a new agent starts on when the project has its own key: the key's
 * own default model if it set one, else that provider's agent model. Null when
 * the project has no key for a provider we know an agent model for.
 */
export async function ownKeyDefaultModel(db: Admin, projectId: string): Promise<string | null> {
    try {
        const { data } = await db.from('provider_keys')
            .select('provider, default_model')
            .eq('project_id', projectId)
            .eq('is_active', true);
        const rows = ((data ?? []) as Array<{ provider: string | null; default_model: string | null }>)
            .filter((row) => row.provider && (row.default_model || PROVIDER_AGENT_MODEL[row.provider]))
            .sort((a, b) => rank(a.provider!) - rank(b.provider!));
        const first = rows[0];
        if (first) return first.default_model || PROVIDER_AGENT_MODEL[first.provider!];
        // A key added through the API (provider_connections) rather than the console.
        for (const provider of PROVIDER_ORDER) {
            const key = await resolveProviderKeyRow(db as never, { projectId, provider });
            if (key?.row.encrypted_key) return PROVIDER_AGENT_MODEL[provider];
        }
        return null;
    } catch {
        return null;
    }
}

function rank(provider: string): number {
    const at = PROVIDER_ORDER.indexOf(provider);
    return at === -1 ? PROVIDER_ORDER.length : at;
}
