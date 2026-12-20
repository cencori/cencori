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
 * // Runs and sessions with external_user_id: user.id can now sign in to LinkedIn with the browser tool.
 */
export class VaultsNamespace {
    private config: Required<CencoriConfig>;
    readonly secrets: VaultSecretsNamespace;

    constructor(config: Required<CencoriConfig>) {
        this.config = config;
        this.secrets = new VaultSecretsNamespace((method, path, body) => this.request(method, path, body));
    }

    private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const response = await fetch(`${this.config.baseUrl}${path}`, {
            method,
            headers: {
                'CENCORI_API_KEY': this.config.apiKey,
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

    /** The vault with its secrets (names and sites, never values). */
    async retrieve(vaultId: string): Promise<Vault> {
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
