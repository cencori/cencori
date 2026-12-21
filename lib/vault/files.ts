/**
 * Files in a vault (database/brimble/9720_agent_vault_files.sql): a user's CV,
 * cover letter or ID, attached to a form by the browser tool (browser_upload).
 * The model only ever sees a file's name; its bytes go from here straight into
 * the page. Encrypted with the organization's key, never returned by the API.
 *
 * Scope is the same as secrets (lib/vault/vault.ts): the user's own files and
 * the project's shared ones, the user's winning on a name clash.
 */
import { decryptApiKey, encryptApiKey } from '@/lib/encryption';
import { findVault, hostAllowed, normalizeHosts, validateSecretName, VaultError, type RevealContext, type VaultRow } from './vault';

type Db = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export const FILE_MAX_BYTES = 5 * 1024 * 1024;
export const FILES_PER_VAULT_MAX = 10;

/** What a form may be given: documents and images, nothing executable. */
const CONTENT_TYPES: Record<string, string> = {
    pdf: 'application/pdf',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    odt: 'application/vnd.oasis.opendocument.text',
    rtf: 'application/rtf',
    txt: 'text/plain',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
};

export interface VaultFileInfo {
    name: string;
    filename: string;
    content_type: string;
    size_bytes: number;
    allowed_hosts: string[] | null;
    description: string | null;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

const INFO_COLUMNS = 'name, filename, content_type, size_bytes, allowed_hosts, description, created_at, updated_at, last_used_at';

/** The filename as stored, and its type from the extension. */
export function validateFilename(filename: unknown): { filename: string; contentType: string } {
    const raw = typeof filename === 'string' ? filename.trim().split(/[\\/]/).pop() ?? '' : '';
    const clean = raw.replace(/[\u0000-\u001f"<>|*?:]/g, '').slice(0, 255);
    const ext = clean.includes('.') ? clean.split('.').pop()!.toLowerCase() : '';
    const contentType = CONTENT_TYPES[ext];
    if (!clean || !contentType) {
        throw new VaultError('invalid_value', `Give the file's name with its extension. Accepted: ${Object.keys(CONTENT_TYPES).join(', ')}.`);
    }
    return { filename: clean, contentType };
}

export function validateFileBytes(bytes: Uint8Array): Uint8Array {
    if (bytes.byteLength === 0) throw new VaultError('invalid_value', 'The file is empty.');
    if (bytes.byteLength > FILE_MAX_BYTES) throw new VaultError('invalid_value', 'A file can be up to 5 MB.');
    return bytes;
}

/** Base64 (plain or a data: URL) to bytes, or a clear error. */
export function bytesFromBase64(value: unknown): Uint8Array {
    if (typeof value !== 'string' || !value.trim()) throw new VaultError('invalid_value', 'Send the file, as multipart form data or base64 in "data".');
    const b64 = value.trim().replace(/^data:[^;,]*;base64,/, '').replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) throw new VaultError('invalid_value', '"data" isn\'t base64.');
    return new Uint8Array(Buffer.from(b64, 'base64'));
}

export async function listVaultFiles(db: Db, vaultId: string): Promise<VaultFileInfo[]> {
    const { data, error } = await db.from('agent_vault_files').select(INFO_COLUMNS).eq('vault_id', vaultId).order('name');
    if (error) throw new Error(`Could not read the files: ${error.message}`);
    return (data ?? []) as VaultFileInfo[];
}

export async function getVaultFile(db: Db, vaultId: string, name: string): Promise<VaultFileInfo | null> {
    const { data } = await db.from('agent_vault_files').select(INFO_COLUMNS).eq('vault_id', vaultId).eq('name', name).maybeSingle();
    return (data as VaultFileInfo | null) ?? null;
}

/** Save a file; a name that exists is replaced. */
export async function putVaultFile(db: Db, args: {
    organizationId: string;
    vault: VaultRow;
    name: unknown;
    filename: unknown;
    bytes: Uint8Array;
    allowedHosts?: unknown;
    description?: unknown;
}): Promise<{ file: VaultFileInfo; created: boolean }> {
    const name = validateSecretName(args.name);
    const { filename, contentType } = validateFilename(args.filename);
    const bytes = validateFileBytes(args.bytes);
    const hostsGiven = args.allowedHosts !== undefined && args.allowedHosts !== null && !(Array.isArray(args.allowedHosts) && args.allowedHosts.length === 0) && args.allowedHosts !== '';
    const allowedHosts = hostsGiven ? normalizeHosts(args.allowedHosts) : null;
    const description = typeof args.description === 'string' && args.description.trim() ? args.description.trim().slice(0, 500) : null;

    const existing = await getVaultFile(db, args.vault.id, name);
    if (!existing) {
        const { count } = await db.from('agent_vault_files').select('id', { count: 'exact', head: true }).eq('vault_id', args.vault.id);
        if ((count ?? 0) >= FILES_PER_VAULT_MAX) throw new VaultError('too_many_secrets', `A vault holds up to ${FILES_PER_VAULT_MAX} files. Delete one first.`);
    }
    const row = {
        vault_id: args.vault.id,
        project_id: args.vault.project_id,
        name,
        filename,
        content_type: contentType,
        size_bytes: bytes.byteLength,
        content_encrypted: encryptApiKey(Buffer.from(bytes).toString('base64'), args.organizationId),
        allowed_hosts: allowedHosts,
        description,
        updated_at: new Date().toISOString(),
    };
    const { data, error } = await db.from('agent_vault_files').upsert(row, { onConflict: 'vault_id,name' }).select(INFO_COLUMNS).single();
    if (error || !data) throw new Error(`Could not save the file: ${error?.message ?? 'unknown error'}`);
    return { file: data as VaultFileInfo, created: !existing };
}

export async function deleteVaultFile(db: Db, vaultId: string, name: string): Promise<boolean> {
    const { data, error } = await db.from('agent_vault_files').delete().eq('vault_id', vaultId).eq('name', name).select('id');
    if (error) throw new Error(`Could not delete the file: ${error.message}`);
    return Array.isArray(data) && data.length > 0;
}

interface FileRow extends VaultFileInfo { id: string; vault_id: string }

async function scopedFileRows(db: Db, projectId: string, externalUserId: string | null): Promise<Array<FileRow & { scope: 'user' | 'shared' }>> {
    const shared = await findVault(db, projectId, null);
    const own = externalUserId ? await findVault(db, projectId, externalUserId) : null;
    const vaultIds = [own?.id, shared?.id].filter((id): id is string => Boolean(id));
    if (vaultIds.length === 0) return [];
    const { data, error } = await db.from('agent_vault_files').select(`id, vault_id, ${INFO_COLUMNS}`).in('vault_id', vaultIds);
    if (error) throw new Error(`Could not read the vault's files: ${error.message}`);
    const byName = new Map<string, FileRow & { scope: 'user' | 'shared' }>();
    for (const row of (data ?? []) as FileRow[]) if (row.vault_id === shared?.id) byName.set(row.name, { ...row, scope: 'shared' });
    for (const row of (data ?? []) as FileRow[]) if (own && row.vault_id === own.id) byName.set(row.name, { ...row, scope: 'user' });
    return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Files a conversation for this end user (or none) may attach: names, never contents. */
export async function usableFiles(db: Db, projectId: string, externalUserId: string | null): Promise<Array<Pick<VaultFileInfo, 'name' | 'filename' | 'size_bytes' | 'allowed_hosts' | 'description'> & { scope: 'user' | 'shared' }>> {
    return (await scopedFileRows(db, projectId, externalUserId)).map(({ name, filename, size_bytes, allowed_hosts, description, scope }) => ({ name, filename, size_bytes, allowed_hosts, description, scope }));
}

/**
 * A file's bytes, for attaching to a form on `host`. Allowed when the file has
 * no site limit or the host is one it allows; every attempt is recorded with
 * the secrets' uses.
 */
export async function readVaultFile(db: Db, name: string, host: string, ctx: RevealContext): Promise<{ filename: string; contentType: string; bytes: Buffer }> {
    const row = (await scopedFileRows(db, ctx.projectId, ctx.externalUserId)).find((r) => r.name === name);
    if (!row) throw new VaultError('not_found', `There's no saved file called ${name}. list_saved_logins lists what's saved.`);
    const allowed = !row.allowed_hosts || hostAllowed(host, row.allowed_hosts);
    await db.from('agent_vault_secret_uses').insert({
        project_id: ctx.projectId,
        vault_id: row.vault_id,
        secret_name: name,
        external_user_id: ctx.externalUserId,
        agent_id: ctx.agentId ?? null,
        conversation_id: ctx.conversationId ?? null,
        surface: ctx.surface ?? null,
        tool: ctx.tool,
        host: host.slice(0, 253),
        allowed,
    });
    if (!allowed) throw new VaultError('host_not_allowed', `${name} can only be attached on ${row.allowed_hosts!.join(', ')}, not ${host}.`);
    const { data } = await db.from('agent_vault_files').select('content_encrypted').eq('id', row.id).maybeSingle();
    const encrypted = (data as { content_encrypted?: string } | null)?.content_encrypted;
    if (!encrypted) throw new VaultError('not_found', `${name} is gone.`);
    await db.from('agent_vault_files').update({ last_used_at: new Date().toISOString() }).eq('id', row.id);
    return { filename: row.filename, contentType: row.content_type, bytes: Buffer.from(decryptApiKey(encrypted, ctx.organizationId), 'base64') };
}

export function serializeVaultFile(file: VaultFileInfo) {
    return {
        object: 'vault.file' as const,
        name: file.name,
        filename: file.filename,
        content_type: file.content_type,
        size_bytes: file.size_bytes,
        allowed_hosts: file.allowed_hosts,
        description: file.description,
        created_at: file.created_at,
        updated_at: file.updated_at,
        last_used_at: file.last_used_at,
    };
}
