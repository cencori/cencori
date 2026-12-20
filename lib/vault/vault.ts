/**
 * Vaults: secrets an agent uses on someone's behalf without seeing them
 * (database/brimble/9700_agent_vaults.sql).
 *
 * The model only ever sees `{{vault.<name>}}`. A tool that acts in the world
 * (the browser tool, lib/browser) calls `revealSecret` with where the value is
 * going; it gets the value only when that host is one the secret allows, and
 * every attempt is recorded. Values are encrypted with the organization's key
 * and no API returns them.
 *
 * Scope: a run or session for an end user sees that user's vault plus the
 * project's shared vault (the user's secret wins on a name clash); one with no
 * end user sees only the shared vault.
 */
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';

type Db = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const SECRET_NAME_RE = /^[a-z][a-z0-9_]{0,63}$/;
export const SECRET_VALUE_MAX = 4096;
export const SECRET_HOSTS_MAX = 16;
export const SECRETS_PER_VAULT_MAX = 100;

/** `{{vault.name}}`, spaces allowed inside the braces. */
export const PLACEHOLDER_RE = /\{\{\s*vault\.([a-z][a-z0-9_]{0,63})\s*\}\}/g;

export function placeholderFor(name: string): string {
    return `{{vault.${name}}}`;
}

/** The secret names a text refers to, in order, without repeats. */
export function placeholderNames(text: string): string[] {
    const names: string[] = [];
    for (const match of text.matchAll(PLACEHOLDER_RE)) {
        if (!names.includes(match[1])) names.push(match[1]);
    }
    return names;
}

export class VaultError extends Error {
    constructor(public code: 'invalid_name' | 'invalid_value' | 'invalid_hosts' | 'too_many_secrets' | 'not_found' | 'host_not_allowed', message: string) {
        super(message);
    }
}

/**
 * Hostnames as stored: lowercase, no scheme, path, port or wildcard. A URL is
 * accepted and reduced to its host, so "https://www.linkedin.com/login" is
 * "www.linkedin.com". A leading "*." is dropped (a host already covers its
 * subdomains).
 */
export function normalizeHosts(input: unknown): string[] {
    const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,]+/) : [];
    const hosts: string[] = [];
    for (const item of raw) {
        if (typeof item !== 'string' || !item.trim()) continue;
        let value = item.trim().toLowerCase();
        if (/^[a-z][a-z0-9+.-]*:\/\//.test(value)) {
            try { value = new URL(value).hostname; } catch { throw new VaultError('invalid_hosts', `"${item}" isn't a hostname.`); }
        }
        value = value.replace(/^\*\./, '').replace(/\.$/, '');
        if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value)) {
            throw new VaultError('invalid_hosts', `"${item}" isn't a hostname. Use one like linkedin.com.`);
        }
        if (!hosts.includes(value)) hosts.push(value);
    }
    if (hosts.length === 0) throw new VaultError('invalid_hosts', 'Say which sites the secret may be used on, such as linkedin.com.');
    if (hosts.length > SECRET_HOSTS_MAX) throw new VaultError('invalid_hosts', `A secret can be allowed on up to ${SECRET_HOSTS_MAX} sites.`);
    return hosts;
}

/** A host may use a secret allowed on it or on a parent domain of it. */
export function hostAllowed(host: string, allowedHosts: readonly string[]): boolean {
    const h = host.toLowerCase().replace(/\.$/, '');
    return allowedHosts.some((allowed) => h === allowed || h.endsWith(`.${allowed}`));
}

export function validateSecretName(name: unknown): string {
    if (typeof name !== 'string' || !SECRET_NAME_RE.test(name)) {
        throw new VaultError('invalid_name', 'A secret name is 1–64 lowercase letters, digits and underscores, starting with a letter, like linkedin_password.');
    }
    return name;
}

export function validateSecretValue(value: unknown): string {
    if (typeof value !== 'string' || value.length === 0) throw new VaultError('invalid_value', 'A secret needs a value.');
    if (value.length > SECRET_VALUE_MAX) throw new VaultError('invalid_value', `A secret's value can be up to ${SECRET_VALUE_MAX} characters.`);
    return value;
}

export interface VaultRow {
    id: string;
    project_id: string;
    external_user_id: string | null;
    name: string | null;
    created_at: string;
    updated_at: string;
}

/** A secret as the API and console show it: never the value. */
export interface SecretInfo {
    name: string;
    allowed_hosts: string[];
    description: string | null;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

const SECRET_INFO_COLUMNS = 'name, allowed_hosts, description, created_at, updated_at, last_used_at';

export async function findVault(db: Db, projectId: string, externalUserId: string | null): Promise<VaultRow | null> {
    let query = db.from('agent_vaults').select('*').eq('project_id', projectId);
    query = externalUserId ? query.eq('external_user_id', externalUserId) : query.is('external_user_id', null);
    const { data, error } = await query.maybeSingle();
    if (error) throw new Error(`Could not read the vault: ${error.message}`);
    return (data as VaultRow | null) ?? null;
}

/** The project's shared vault, or an end user's: made the first time it's asked for. */
export async function getOrCreateVault(db: Db, projectId: string, externalUserId: string | null, name?: string | null): Promise<VaultRow> {
    const existing = await findVault(db, projectId, externalUserId);
    if (existing) return existing;
    const { data, error } = await db.from('agent_vaults')
        .insert({ project_id: projectId, external_user_id: externalUserId, name: name?.trim().slice(0, 128) || null })
        .select('*')
        .single();
    if (!error && data) return data as VaultRow;
    // Made at the same moment by another request: read theirs.
    const raced = await findVault(db, projectId, externalUserId);
    if (raced) return raced;
    throw new Error(`Could not create the vault: ${error?.message ?? 'unknown error'}`);
}

export async function getVaultById(db: Db, projectId: string, vaultId: string): Promise<VaultRow | null> {
    const { data, error } = await db.from('agent_vaults').select('*').eq('project_id', projectId).eq('id', vaultId).maybeSingle();
    if (error) throw new Error(`Could not read the vault: ${error.message}`);
    return (data as VaultRow | null) ?? null;
}

export async function listSecrets(db: Db, vaultId: string): Promise<SecretInfo[]> {
    const { data, error } = await db.from('agent_vault_secrets').select(SECRET_INFO_COLUMNS).eq('vault_id', vaultId).order('name');
    if (error) throw new Error(`Could not list secrets: ${error.message}`);
    return (data ?? []) as SecretInfo[];
}

/**
 * Create or change a secret. A new secret needs a value and its hosts; an
 * existing one can change any of value, hosts and description (the value is
 * only replaced when one is given).
 */
export async function putSecret(
    db: Db,
    args: { organizationId: string; vault: VaultRow; name: unknown; value?: unknown; allowedHosts?: unknown; description?: unknown },
): Promise<{ secret: SecretInfo; created: boolean }> {
    const name = validateSecretName(args.name);
    const { data: existing, error: readError } = await db.from('agent_vault_secrets').select('id').eq('vault_id', args.vault.id).eq('name', name).maybeSingle();
    if (readError) throw new Error(`Could not read the secret: ${readError.message}`);
    const description = typeof args.description === 'string' ? args.description.trim().slice(0, 500) || null : undefined;
    const now = new Date().toISOString();

    if (existing) {
        const patch: Record<string, unknown> = { updated_at: now };
        if (args.value !== undefined) patch.value_encrypted = encryptApiKey(validateSecretValue(args.value), args.organizationId);
        if (args.allowedHosts !== undefined) patch.allowed_hosts = normalizeHosts(args.allowedHosts);
        if (description !== undefined) patch.description = description;
        const { data, error } = await db.from('agent_vault_secrets').update(patch).eq('id', (existing as { id: string }).id).select(SECRET_INFO_COLUMNS).single();
        if (error || !data) throw new Error(`Could not update the secret: ${error?.message ?? 'unknown error'}`);
        return { secret: data as SecretInfo, created: false };
    }

    const value = validateSecretValue(args.value);
    const allowedHosts = normalizeHosts(args.allowedHosts);
    const { count } = await db.from('agent_vault_secrets').select('id', { count: 'exact', head: true }).eq('vault_id', args.vault.id);
    if ((count ?? 0) >= SECRETS_PER_VAULT_MAX) throw new VaultError('too_many_secrets', `A vault holds up to ${SECRETS_PER_VAULT_MAX} secrets.`);
    const { data, error } = await db.from('agent_vault_secrets').insert({
        vault_id: args.vault.id,
        project_id: args.vault.project_id,
        name,
        value_encrypted: encryptApiKey(value, args.organizationId),
        allowed_hosts: allowedHosts,
        description: description ?? null,
    }).select(SECRET_INFO_COLUMNS).single();
    if (error || !data) throw new Error(`Could not save the secret: ${error?.message ?? 'unknown error'}`);
    await db.from('agent_vaults').update({ updated_at: now }).eq('id', args.vault.id);
    return { secret: data as SecretInfo, created: true };
}

export async function deleteSecret(db: Db, vaultId: string, name: string): Promise<boolean> {
    const { data, error } = await db.from('agent_vault_secrets').delete().eq('vault_id', vaultId).eq('name', name).select('id');
    if (error) throw new Error(`Could not delete the secret: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
}

export async function deleteVault(db: Db, vaultId: string): Promise<boolean> {
    const { data, error } = await db.from('agent_vaults').delete().eq('id', vaultId).select('id');
    if (error) throw new Error(`Could not delete the vault: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
}

/** A secret a conversation may use: its name and where, never its value. */
export interface UsableSecret {
    name: string;
    allowed_hosts: string[];
    description: string | null;
    /** Whose vault it's in. */
    scope: 'user' | 'shared';
}

interface SecretRow {
    id: string;
    vault_id: string;
    name: string;
    value_encrypted: string;
    allowed_hosts: string[];
    description: string | null;
}

async function scopedSecretRows(db: Db, projectId: string, externalUserId: string | null): Promise<Array<SecretRow & { scope: 'user' | 'shared' }>> {
    const shared = await findVault(db, projectId, null);
    const own = externalUserId ? await findVault(db, projectId, externalUserId) : null;
    const vaultIds = [own?.id, shared?.id].filter((id): id is string => Boolean(id));
    if (vaultIds.length === 0) return [];
    const { data, error } = await db.from('agent_vault_secrets')
        .select('id, vault_id, name, value_encrypted, allowed_hosts, description')
        .in('vault_id', vaultIds);
    if (error) throw new Error(`Could not read the vault: ${error.message}`);
    const rows = (data ?? []) as SecretRow[];
    const byName = new Map<string, SecretRow & { scope: 'user' | 'shared' }>();
    // The user's own secret wins over a shared one with the same name.
    for (const row of rows) if (row.vault_id === shared?.id) byName.set(row.name, { ...row, scope: 'shared' });
    for (const row of rows) if (own && row.vault_id === own.id) byName.set(row.name, { ...row, scope: 'user' });
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** What a conversation for this end user (or none) may use. */
export async function usableSecrets(db: Db, projectId: string, externalUserId: string | null): Promise<UsableSecret[]> {
    return (await scopedSecretRows(db, projectId, externalUserId)).map(({ name, allowed_hosts, description, scope }) => ({ name, allowed_hosts, description, scope }));
}

export interface RevealContext {
    organizationId: string;
    projectId: string;
    externalUserId: string | null;
    agentId?: string | null;
    conversationId?: string | null;
    surface?: string | null;
    /** The tool using it, e.g. browser_type. */
    tool: string;
}

/**
 * A secret's value, for use on `host`. Throws when the conversation can't see
 * a secret by that name, or the host isn't one it allows. Both outcomes are
 * recorded in the uses log.
 */
export async function revealSecret(db: Db, name: string, host: string, ctx: RevealContext): Promise<string> {
    const rows = await scopedSecretRows(db, ctx.projectId, ctx.externalUserId);
    const row = rows.find((r) => r.name === name);
    if (!row) throw new VaultError('not_found', `There's no saved secret called ${name}.`);
    const allowed = hostAllowed(host, row.allowed_hosts);
    await db.from('agent_vault_secret_uses').insert({
        project_id: ctx.projectId,
        vault_id: row.vault_id,
        secret_id: row.id,
        secret_name: name,
        external_user_id: ctx.externalUserId,
        agent_id: ctx.agentId ?? null,
        conversation_id: ctx.conversationId ?? null,
        surface: ctx.surface ?? null,
        tool: ctx.tool,
        host: host.slice(0, 253),
        allowed,
    });
    if (!allowed) {
        throw new VaultError('host_not_allowed', `${name} can only be used on ${row.allowed_hosts.join(', ')}, not ${host}.`);
    }
    await db.from('agent_vault_secrets').update({ last_used_at: new Date().toISOString() }).eq('id', row.id);
    return decryptApiKey(row.value_encrypted, ctx.organizationId);
}

/**
 * Every value this conversation could use, by name, to mask in what a tool
 * reads back (a page that shows the email you signed in with, a form echoing a
 * token). Not a use: nothing leaves Cencori, so nothing is recorded.
 */
export async function secretValuesForMasking(db: Db, ctx: { organizationId: string; projectId: string; externalUserId: string | null }): Promise<Map<string, string>> {
    const values = new Map<string, string>();
    for (const row of await scopedSecretRows(db, ctx.projectId, ctx.externalUserId)) {
        try { values.set(row.name, decryptApiKey(row.value_encrypted, ctx.organizationId)); } catch { /* unreadable: nothing to mask */ }
    }
    return values;
}

/** Text with every given value replaced by its placeholder, for anything the model reads back. */
export function redactSecrets(text: string, revealed: ReadonlyMap<string, string>): string {
    let out = text;
    // Longest first, so a value that contains another is replaced whole.
    const entries = [...revealed.entries()].filter(([, value]) => value.length >= 4).sort((a, b) => b[1].length - a[1].length);
    for (const [name, value] of entries) out = out.split(value).join(placeholderFor(name));
    return out;
}

export function serializeVault(row: VaultRow, secrets?: SecretInfo[]) {
    return {
        id: `vault_${row.id}`,
        object: 'vault',
        external_user_id: row.external_user_id,
        name: row.name,
        created_at: row.created_at,
        updated_at: row.updated_at,
        ...(secrets ? { secrets: secrets.map(serializeSecret) } : {}),
    };
}

export function serializeSecret(secret: SecretInfo) {
    return {
        object: 'vault.secret',
        name: secret.name,
        placeholder: placeholderFor(secret.name),
        allowed_hosts: secret.allowed_hosts,
        description: secret.description,
        created_at: secret.created_at,
        updated_at: secret.updated_at,
        last_used_at: secret.last_used_at,
    };
}

/** `vault_<uuid>` or a bare uuid → the uuid, or null. */
export function parseVaultId(value: string): string | null {
    const bare = value.replace(/^vault_/, '');
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bare) ? bare.toLowerCase() : null;
}
