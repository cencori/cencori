import type { CencoriConfig } from '../types';

/** A vault: the project's shared one (`external_user_id: null`) or one end user's. */
export interface Vault {
    id: string;
    object: 'vault';
    external_user_id: string | null;
    name: string | null;
    created_at: string;
    updated_at: string;
    /** Present on `retrieve`. */
    secrets?: VaultSecret[];
}

/** A secret as the API returns it: never its value. */
export interface VaultSecret {
    object: 'vault.secret';
    name: string;
    /** What the agent types, e.g. `{{vault.linkedin_password}}`. */
    placeholder: string;
    /** Sites the value may be used on (each covers its subdomains). */
    allowed_hosts: string[];
    description: string | null;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

export interface VaultSecretUse {
    object: 'vault.secret_use';
    secret: string;
    agent_id: string | null;
    conversation_id: string | null;
    surface: string | null;
    tool: string;
    host: string;
    /** False when the agent tried it on a site the secret doesn't allow. */
    allowed: boolean;
    used_at: string;
}

/** A saved file (a CV, a cover letter) as the API returns it: never its contents. */
export interface VaultFile {
    object: 'vault.file';
    /** What the agent asks for, e.g. `cv`. */
    name: string;
    filename: string;
    content_type: string;
    size_bytes: number;
    /** Null: any site the browser may open. */
    allowed_hosts: string[] | null;
    description: string | null;
    created_at: string;
    updated_at: string;
    last_used_at: string | null;
}

export interface UploadVaultFileParams {
    /** 1–64 lowercase letters, digits and underscores, starting with a letter, e.g. `cv`. */
    name: string;
    /** With its extension: pdf, doc, docx, odt, rtf, txt, png, jpg, jpeg or webp. */
    filename: string;
    /** The file: bytes, a Blob, or base64. Up to 5 MB. */
    file: Uint8Array | ArrayBuffer | Blob | string;
    /** Only these sites (and their subdomains). Leave out for any site the browser may open. */
    allowed_hosts?: string[];
    description?: string;
}

async function toBase64(file: UploadVaultFileParams['file']): Promise<string> {
    if (typeof file === 'string') return file;
    const bytes = file instanceof Uint8Array ? file : file instanceof ArrayBuffer ? new Uint8Array(file) : new Uint8Array(await file.arrayBuffer());
    const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
    if (B) return B.from(bytes).toString('base64');
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

export interface SetVaultSecretParams {
    /** 1–64 lowercase letters, digits and underscores, starting with a letter. */
    name: string;
    value: string;
    /** Hostnames, e.g. `['linkedin.com']`. URLs are reduced to their host. */
    allowed_hosts: string[];
    description?: string;
}

/**
 * Vaults: logins and keys your agents use on people's behalf without ever
 * seeing them. The model types `{{vault.<name>}}`; Cencori fills in the value
 * only on a site the secret allows, and records each use.
 *
 * @example
 * // When a user connects their job-board account in your app:
 * const vault = await cencori.vaults.forUser(user.id);
 * await cencori.vaults.secrets.set(vault.id, { name: 'linkedin_email', value: email, allowed_hosts: ['linkedin.com'] });
 * await cencori.vaults.secrets.set(vault.id, { name: 'linkedin_password', value: password, allowed_hosts: ['linkedin.com'] });
 * // And their CV, for the browser to attach to applications:
 * await cencori.vaults.files.upload(vault.id, { name: 'cv', filename: 'Ada CV.pdf', file: pdfBytes });
 * // Runs and sessions with external_user_id: user.id can now sign in to LinkedIn and attach the CV.
 */
export class VaultsNamespace {
    private config: Required<CencoriConfig>;
    readonly secrets: VaultSecretsNamespace;
    readonly files: VaultFilesNamespace;

    constructor(config: Required<CencoriConfig>) {
        this.config = config;
        this.secrets = new VaultSecretsNamespace((method, path, body) => this.request(method, path, body));
        this.files = new VaultFilesNamespace((method, path, body) => this.request(method, path, body));
    }

    private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const response = await fetch(`${this.config.baseUrl}${path}`, {
            method,
            headers: {
                'Cencori-Api-Key': this.config.apiKey,
                'Content-Type': 'application/json',
                ...this.config.headers,
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        if (!response.ok) {
            const errorData = await response.json().catch(() => ({ error: 'Unknown error' })) as { error?: { message?: string } };
            throw new Error(`Cencori API error: ${errorData.error?.message || response.statusText}`);
        }
        return response.json() as Promise<T>;
    }

    /** The vault for `external_user_id`, or the project's shared vault. Made the first time; the same one after. */
    async create(params: { external_user_id?: string | null; name?: string } = {}): Promise<Vault> {
        return this.request<Vault>('POST', '/v1/vaults', params);
    }

    /** One end user's vault, made if they don't have one yet. */
    async forUser(externalUserId: string): Promise<Vault> {
        return this.create({ external_user_id: externalUserId });
    }

    /** Newest first. `external_user_id: 'shared'` finds the project's shared vault. */
    async list(params?: { external_user_id?: string; cursor?: string; limit?: number }): Promise<{ data: Vault[]; next_cursor: string | null }> {
        const search = new URLSearchParams();
        if (params?.external_user_id) search.set('external_user_id', params.external_user_id);
        if (params?.cursor) search.set('cursor', params.cursor);
        if (params?.limit) search.set('limit', String(params.limit));
        const query = search.toString();
        return this.request('GET', `/v1/vaults${query ? `?${query}` : ''}`);
    }

    /** The vault with its secrets (names and sites, never values) and files (never contents). */
    async retrieve(vaultId: string): Promise<Vault & { files?: VaultFile[] }> {
        return this.request<Vault>('GET', `/v1/vaults/${encodeURIComponent(vaultId)}`);
    }

    /** The vault and every secret in it. */
    async delete(vaultId: string): Promise<{ id: string; object: 'vault'; deleted: boolean }> {
        return this.request('DELETE', `/v1/vaults/${encodeURIComponent(vaultId)}`);
    }

    /** Each time an agent used, or was refused, a secret from this vault. Newest first; `limit` ≤ 100. */
    async uses(vaultId: string, params?: { limit?: number }): Promise<{ data: VaultSecretUse[]; next_cursor: null }> {
        const query = params?.limit ? `?limit=${params.limit}` : '';
        return this.request('GET', `/v1/vaults/${encodeURIComponent(vaultId)}/uses${query}`);
    }
}

type Request = <T>(method: string, path: string, body?: unknown) => Promise<T>;

export class VaultSecretsNamespace {
    constructor(private request: Request) {}

    /** Save a secret; saving a name that exists replaces it (rotate the value, change the sites). */
    async set(vaultId: string, params: SetVaultSecretParams): Promise<VaultSecret> {
        return this.request<VaultSecret>('POST', `/v1/vaults/${encodeURIComponent(vaultId)}/secrets`, params);
    }

    async list(vaultId: string): Promise<{ data: VaultSecret[]; next_cursor: null }> {
        return this.request('GET', `/v1/vaults/${encodeURIComponent(vaultId)}/secrets`);
    }

    async get(vaultId: string, name: string): Promise<VaultSecret> {
        return this.request<VaultSecret>('GET', `/v1/vaults/${encodeURIComponent(vaultId)}/secrets/${encodeURIComponent(name)}`);
    }

    /** Change any of the value, the sites and the description of an existing secret. */
    async update(vaultId: string, name: string, params: Partial<Omit<SetVaultSecretParams, 'name'>>): Promise<VaultSecret> {
        return this.request<VaultSecret>('PATCH', `/v1/vaults/${encodeURIComponent(vaultId)}/secrets/${encodeURIComponent(name)}`, params);
    }

    async delete(vaultId: string, name: string): Promise<{ object: 'vault.secret'; name: string; deleted: boolean }> {
        return this.request('DELETE', `/v1/vaults/${encodeURIComponent(vaultId)}/secrets/${encodeURIComponent(name)}`);
    }
}

export class VaultFilesNamespace {
    constructor(private request: Request) {}

    /** Save a file for the browser to attach to forms; saving a name that exists replaces it. */
    async upload(vaultId: string, params: UploadVaultFileParams): Promise<VaultFile> {
        const { file, ...rest } = params;
        return this.request<VaultFile>('POST', `/v1/vaults/${encodeURIComponent(vaultId)}/files`, { ...rest, data: await toBase64(file) });
    }

    async list(vaultId: string): Promise<{ data: VaultFile[]; next_cursor: null }> {
        return this.request('GET', `/v1/vaults/${encodeURIComponent(vaultId)}/files`);
    }

    async get(vaultId: string, name: string): Promise<VaultFile> {
        return this.request<VaultFile>('GET', `/v1/vaults/${encodeURIComponent(vaultId)}/files/${encodeURIComponent(name)}`);
    }

    async delete(vaultId: string, name: string): Promise<{ object: 'vault.file'; name: string; deleted: boolean }> {
        return this.request('DELETE', `/v1/vaults/${encodeURIComponent(vaultId)}/files/${encodeURIComponent(name)}`);
    }
}
