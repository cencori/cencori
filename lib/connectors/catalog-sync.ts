/**
 * Keeps the connector catalog (public.connectors) in step with the managed catalog: every app
 * Cencori can connect and run for a customer (lib/integrations/composio.ts listComposioApps).
 *
 * - A curated row (source 'cencori') keeps its name, OAuth config and scopes. It only gains the
 *   managed app behind it (composio_*), used when neither Cencori nor the customer has an OAuth
 *   app for it, and a description, logo and categories where it had none.
 * - Any other app is a row of its own, source 'composio', its slug the app's own.
 * - An app no longer offered is disabled, not deleted: connections to it keep their history.
 */

import { listComposioApps, type ComposioApp } from '@/lib/integrations/composio';

type Db = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

/** A catalog slug from an app's id: lower case, letters, digits and dashes. */
export function catalogSlug(appId: string): string {
    return appId.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
}

/** The catalog's auth_type for how a managed app signs in. */
export function catalogAuthType(app: Pick<ComposioApp, 'auth'>): 'oauth2' | 'api_key' | 'none' {
    return app.auth === 'none' ? 'none' : app.auth === 'key' ? 'api_key' : 'oauth2';
}

const BATCH = 500;

export async function syncManagedCatalog(db: Db): Promise<{ apps: number; added_or_updated: number; curated: number; disabled: number }> {
    const startedAt = new Date().toISOString();
    const apps = await listComposioApps();
    if (apps.length === 0) throw new Error('The managed catalog came back empty; nothing was changed');

    // Every existing row, paged (the catalog outgrows one response).
    const existing = new Map<string, { slug: string; source: string; description: string | null; logo_url: string | null }>();
    for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from('connectors').select('slug, source, description, logo_url').order('slug').range(from, from + 999);
        if (error) throw new Error(error.message);
        for (const row of (data ?? []) as Array<{ slug: string; source: string; description: string | null; logo_url: string | null }>) existing.set(row.slug, row);
        if (!data || data.length < 1000) break;
    }

    const own: Record<string, unknown>[] = [];
    let curated = 0;
    const offered = new Set<string>();
    for (const app of apps) {
        const slug = catalogSlug(app.id);
        if (!slug) continue;
        offered.add(slug);
        const managed = {
            composio_toolkit: app.id,
            composio_auth: app.auth,
            composio_scheme: app.scheme ?? null,
            tools_count: app.tools,
            categories: app.categories,
            synced_at: startedAt,
        };
        const row = existing.get(slug);
        if (row && row.source !== 'composio') {
            const { error } = await db.from('connectors').update({
                ...managed,
                ...(row.description ? {} : { description: app.description || null }),
                ...(row.logo_url ? {} : { logo_url: app.logo }),
            }).eq('slug', slug);
            if (error) throw new Error(error.message);
            curated += 1;
            continue;
        }
        own.push({
            slug,
            name: app.name,
            source: 'composio',
            auth_type: catalogAuthType(app),
            description: app.description || null,
            logo_url: app.logo,
            status: 'active',
            ...managed,
        });
    }
    for (let i = 0; i < own.length; i += BATCH) {
        const { error } = await db.from('connectors').upsert(own.slice(i, i + BATCH), { onConflict: 'slug' });
        if (error) throw new Error(error.message);
    }

    // Apps no longer offered: their own rows disabled, curated rows lose the managed path.
    const gone = [...existing.values()].filter((row) => !offered.has(row.slug));
    const goneOwn = gone.filter((row) => row.source === 'composio').map((row) => row.slug);
    for (let i = 0; i < goneOwn.length; i += BATCH) {
        await db.from('connectors').update({ status: 'disabled' }).in('slug', goneOwn.slice(i, i + BATCH));
    }
    const goneCurated = gone.filter((row) => row.source !== 'composio').map((row) => row.slug);
    if (goneCurated.length > 0) {
        await db.from('connectors').update({ composio_toolkit: null, composio_auth: null, composio_scheme: null }).in('slug', goneCurated).not('composio_toolkit', 'is', null);
    }
    return { apps: apps.length, added_or_updated: own.length, curated, disabled: goneOwn.length };
}
