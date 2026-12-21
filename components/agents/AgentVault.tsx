"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HugeiconsIcon } from "@hugeicons/react";
import Loading03Icon from "@hugeicons/core-free-icons/Loading03Icon";
import { Plus, Settings, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { toast } from "@/components/ui/toast";
import { DockedPanel } from "@/components/agents/DockedPanel";
import { cn } from "@/lib/utils";

interface Secret {
    name: string;
    placeholder: string;
    allowed_hosts: string[];
    description: string | null;
    updated_at: string;
    last_used_at: string | null;
}

interface VaultData {
    can_manage: boolean;
    shared: { vault_id: string | null; secrets: Secret[] };
    user_vaults: Array<{ vault_id: string; external_user_id: string; updated_at: string; secrets: string[]; files?: string[] }>;
    uses: Array<{ secret_name: string; external_user_id: string | null; agent_id: string | null; surface: string | null; tool: string; host: string; allowed: boolean; used_at: string }>;
}

type Draft = { name: string; value: string; sites: string; description: string; editing: boolean };

const inputClass = "w-full rounded-md border border-border/50 bg-background px-3 py-2 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-ring disabled:cursor-not-allowed disabled:opacity-60";
const EMPTY: Draft = { name: "", value: "", sites: "", description: "", editing: false };

function when(value: string | null): string {
    if (!value) return "Never";
    const date = new Date(value);
    const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
    if (minutes < 1) return "Just now";
    if (minutes < 60) return `${minutes}m ago`;
    if (minutes < 60 * 24) return `${Math.round(minutes / 60)}h ago`;
    return date.toLocaleDateString(undefined, { day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

/**
 * The project's vault: secrets agents use to sign in on people's behalf
 * without seeing them (lib/vault). Shared secrets are set here; each end
 * user's come from the developer's app through the API.
 */
export function AgentVault({ projectId }: { projectId: string }) {
    const queryClient = useQueryClient();
    const key = ["agent-vault", projectId];
    const { data, isLoading, error, refetch } = useQuery({
        queryKey: key,
        queryFn: async (): Promise<VaultData> => {
            const res = await fetch(`/api/projects/${projectId}/vault`, { cache: "no-store" });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error((body as { error?: string }).error ?? "We couldn't load the vault.");
            return body as VaultData;
        },
    });
    const [draft, setDraft] = useState<Draft | null>(null);
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);
    const canManage = !!data?.can_manage;

    const save = async () => {
        if (!draft) return;
        setSaving(true);
        setFormError(null);
        try {
            const res = await fetch(`/api/projects/${projectId}/vault`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: draft.name.trim(),
                    value: draft.value,
                    allowed_hosts: draft.sites.split(/[\s,]+/).map((site) => site.trim()).filter(Boolean),
                    description: draft.description.trim(),
                }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error((body as { error?: string }).error ?? "We couldn't save the secret.");
            toast.success(draft.editing ? `${draft.name} saved` : `${draft.name.trim()} added`);
            setDraft(null);
            await queryClient.invalidateQueries({ queryKey: key });
        } catch (cause) {
            setFormError(cause instanceof Error ? cause.message : "We couldn't save the secret.");
        } finally {
            setSaving(false);
        }
    };

    const remove = async (name: string) => {
        setDeleting(name);
        try {
            const res = await fetch(`/api/projects/${projectId}/vault?name=${encodeURIComponent(name)}`, { method: "DELETE" });
            if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "We couldn't delete it.");
            toast.success(`${name} deleted`);
            await queryClient.invalidateQueries({ queryKey: key });
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : "We couldn't delete it.");
        } finally {
            setDeleting(null);
        }
    };

    if (isLoading) return <VaultSkeleton />;
    if (error || !data) {
        return (
            <div className="flex flex-col items-center py-16 text-center">
                <p className="text-sm font-medium">Vault unavailable</p>
                <p className="mt-1 text-xs text-muted-foreground">{error instanceof Error ? error.message : "We couldn't load the vault."}</p>
                <Button size="sm" className="mt-4 h-7 text-xs" onClick={() => void refetch()}>Try again</Button>
            </div>
        );
    }

    return (
        <div className="space-y-10">
            <section>
                <div className="flex items-end justify-between gap-4">
                    <div>
                        <h2 className="text-sm font-medium">Shared secrets</h2>
                        <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground">
                            Logins and keys your agents use to sign in, without ever seeing them. An agent types a placeholder like <code className="font-mono text-[11px]">{"{{vault.linkedin_password}}"}</code>, and Cencori fills in the real value, only on the sites you allow. Turn on <span className="text-foreground">Browse the web</span> in an agent&apos;s tools to use them.
                        </p>
                    </div>
                    {canManage && (
                        <Button size="sm" className="h-7 shrink-0 gap-1 text-xs" onClick={() => { setFormError(null); setDraft({ ...EMPTY }); }}>
                            <Plus className="h-3.5 w-3.5" /> Add secret
                        </Button>
                    )}
                </div>
                {data.shared.secrets.length === 0 ? (
                    <p className="mt-3 rounded-lg border border-dashed border-border/60 px-5 py-8 text-center text-xs text-muted-foreground">No shared secrets yet.</p>
                ) : (
                    <div className="mt-3 overflow-x-auto rounded-lg border border-border/60">
                        <table className="w-full text-left text-xs">
                            <thead className="border-b border-border/60 text-muted-foreground">
                                <tr>
                                    <th className="px-4 py-2 font-normal">Secret</th>
                                    <th className="px-4 py-2 font-normal">Sites</th>
                                    <th className="px-4 py-2 font-normal">Last used</th>
                                    <th className="px-4 py-2 font-normal">Updated</th>
                                    <th className="w-20 px-4 py-2" />
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                                {data.shared.secrets.map((secret) => (
                                    <tr key={secret.name}>
                                        <td className="px-4 py-2.5">
                                            <span className="font-mono text-[12px]">{secret.placeholder}</span>
                                            {secret.description && <p className="mt-0.5 text-[11px] text-muted-foreground">{secret.description}</p>}
                                        </td>
                                        <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">{secret.allowed_hosts.join(", ")}</td>
                                        <td className="px-4 py-2.5 text-muted-foreground">{when(secret.last_used_at)}</td>
                                        <td className="px-4 py-2.5 text-muted-foreground">{when(secret.updated_at)}</td>
                                        <td className="px-4 py-2.5">
                                            {canManage && (
                                                <div className="flex justify-end gap-1">
                                                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-foreground" aria-label={`Edit ${secret.name}`} onClick={() => { setFormError(null); setDraft({ name: secret.name, value: "", sites: secret.allowed_hosts.join(", "), description: secret.description ?? "", editing: true }); }}>
                                                        <Settings className="h-3.5 w-3.5" />
                                                    </Button>
                                                    <Button variant="ghost" size="icon" className="h-7 w-7 text-muted-foreground hover:text-destructive" aria-label={`Delete ${secret.name}`} disabled={deleting === secret.name} onClick={() => void remove(secret.name)}>
                                                        {deleting === secret.name ? <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                                                    </Button>
                                                </div>
                                            )}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section>
                <h2 className="text-sm font-medium">Your users&apos; vaults</h2>
                <p className="mt-0.5 max-w-2xl text-xs text-muted-foreground">
                    Each person your agent works for keeps their own logins and files, like a CV the agent attaches to applications. Your app saves them with the API (<code className="font-mono text-[11px]">POST /v1/vaults</code>, then <code className="font-mono text-[11px]">/secrets</code> or <code className="font-mono text-[11px]">/files</code>), and a run or session for that person can use only theirs and the shared ones.
                </p>
                {data.user_vaults.length === 0 ? (
                    <p className="mt-3 rounded-lg border border-dashed border-border/60 px-5 py-8 text-center text-xs text-muted-foreground">No user vaults yet.</p>
                ) : (
                    <div className="mt-3 overflow-x-auto rounded-lg border border-border/60">
                        <table className="w-full text-left text-xs">
                            <thead className="border-b border-border/60 text-muted-foreground">
                                <tr>
                                    <th className="px-4 py-2 font-normal">User</th>
                                    <th className="px-4 py-2 font-normal">Secrets</th>
                                    <th className="px-4 py-2 font-normal">Files</th>
                                    <th className="px-4 py-2 font-normal">Vault ID</th>
                                    <th className="px-4 py-2 font-normal">Updated</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                                {data.user_vaults.map((vault) => (
                                    <tr key={vault.vault_id}>
                                        <td className="px-4 py-2.5 font-mono text-[12px]">{vault.external_user_id}</td>
                                        <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">{vault.secrets.length ? vault.secrets.join(", ") : "None yet"}</td>
                                        <td className="px-4 py-2.5 text-[11px] text-muted-foreground">{vault.files?.length ? vault.files.join(", ") : "None"}</td>
                                        <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">{vault.vault_id}</td>
                                        <td className="px-4 py-2.5 text-muted-foreground">{when(vault.updated_at)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <section>
                <h2 className="text-sm font-medium">Recent use</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">Every time an agent used a secret, or was stopped from using one on a site it isn&apos;t allowed on.</p>
                {data.uses.length === 0 ? (
                    <p className="mt-3 rounded-lg border border-dashed border-border/60 px-5 py-8 text-center text-xs text-muted-foreground">No secrets used yet.</p>
                ) : (
                    <div className="mt-3 overflow-x-auto rounded-lg border border-border/60">
                        <table className="w-full text-left text-xs">
                            <thead className="border-b border-border/60 text-muted-foreground">
                                <tr>
                                    <th className="px-4 py-2 font-normal">When</th>
                                    <th className="px-4 py-2 font-normal">Secret</th>
                                    <th className="px-4 py-2 font-normal">Site</th>
                                    <th className="px-4 py-2 font-normal">User</th>
                                    <th className="px-4 py-2 font-normal">Result</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-border/60">
                                {data.uses.map((use, index) => (
                                    <tr key={`${use.used_at}-${index}`}>
                                        <td className="px-4 py-2.5 text-muted-foreground">{when(use.used_at)}</td>
                                        <td className="px-4 py-2.5 font-mono text-[12px]">{use.secret_name}</td>
                                        <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">{use.host}</td>
                                        <td className="px-4 py-2.5 font-mono text-[11px] text-muted-foreground">{use.external_user_id ?? "Shared"}</td>
                                        <td className={cn("px-4 py-2.5", use.allowed ? "text-muted-foreground" : "text-destructive")}>{use.allowed ? "Used" : "Refused: site not allowed"}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>

            <DockedPanel open={!!draft} onOpenChange={(next) => { if (!next && !saving) setDraft(null); }}>
                {draft && (
                    <>
                        <SheetHeader className="border-b border-border/60 px-5 py-4">
                            <SheetTitle className="text-base font-medium">{draft.editing ? draft.name : "Add a secret"}</SheetTitle>
                            <SheetDescription className="text-xs">Saved encrypted. Nobody can read the value back, including you.</SheetDescription>
                        </SheetHeader>
                        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium">Name</span>
                                <input value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "_") })} disabled={draft.editing || saving} placeholder="linkedin_password" className={cn(inputClass, "font-mono text-[13px]")} />
                                <span className="mt-1 block text-[11px] text-muted-foreground">The agent types <code className="font-mono">{`{{vault.${draft.name || "name"}}}`}</code>.</span>
                            </label>
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium">Value</span>
                                <input type="password" autoComplete="new-password" value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} disabled={saving} placeholder={draft.editing ? "Saved · type to replace" : "The password, email or token"} className={inputClass} />
                            </label>
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium">Sites it may be used on</span>
                                <input value={draft.sites} onChange={(event) => setDraft({ ...draft, sites: event.target.value })} disabled={saving} placeholder="linkedin.com" className={cn(inputClass, "font-mono text-[13px]")} />
                                <span className="mt-1 block text-[11px] text-muted-foreground">Separate with commas. Each covers its subdomains, so linkedin.com covers www.linkedin.com.</span>
                            </label>
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium">Note <span className="font-normal text-muted-foreground">(optional)</span></span>
                                <input value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} disabled={saving} placeholder="The careers account's password" className={inputClass} />
                            </label>
                            {formError && <p role="alert" className="text-xs text-destructive">{formError}</p>}
                        </div>
                        <SheetFooter className="flex-row justify-end gap-2 border-t border-border/60 px-5 py-3">
                            <Button variant="outline" size="sm" className="h-7 text-xs" onClick={() => setDraft(null)} disabled={saving}>Cancel</Button>
                            <Button size="sm" className="h-7 gap-1.5 text-xs" onClick={() => void save()} disabled={saving || !draft.name.trim() || !draft.sites.trim() || (!draft.editing && !draft.value)}>
                                {saving && <HugeiconsIcon icon={Loading03Icon} className="h-3.5 w-3.5 animate-spin" />}
                                Save
                            </Button>
                        </SheetFooter>
                    </>
                )}
            </DockedPanel>
        </div>
    );
}

export function VaultSkeleton() {
    return (
        <div className="space-y-4">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-32 w-full rounded-lg" />
            <Skeleton className="h-32 w-full rounded-lg" />
        </div>
    );
}
