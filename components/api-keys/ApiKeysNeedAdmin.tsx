import type { ApiKeyManager } from "@/lib/api-key-access";

/** Shown to a member in place of a project's API keys: who can create one, and what to ask for. */
export function ApiKeysNeedAdmin({ managers }: { managers: ApiKeyManager[] }) {
    return (
        <div className="space-y-3 rounded-lg border border-border/35 bg-muted/30 p-4">
            <div>
                <p className="text-xs font-medium">Only owners and admins can manage API keys</p>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    Ask {managers.length > 0 ? "one of these people" : "an owner or admin"} to create a key for you, or to make you an admin in Teams.
                </p>
            </div>
            {managers.length > 0 && (
                <ul className="divide-y divide-border/30 border-t border-border/30">
                    {managers.map((person, index) => (
                        <li key={index} className="flex items-center justify-between gap-4 py-2 text-xs">
                            <span className="truncate">{person.name}</span>
                            <span className="shrink-0 capitalize text-muted-foreground">{person.role}</span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
