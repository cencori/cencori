"use client";

import { useQuery } from "@tanstack/react-query";
import type { ApiKeyManager } from "@/lib/api-key-access";

/** Whether the signed-in person can manage this project's keys and, when they can't, who can. */
export function useApiKeyAccess(projectId: string | undefined, enabled = true) {
    const { data } = useQuery<{ canManage: boolean; managers: ApiKeyManager[] }>({
        queryKey: ["apiKeyAccess", projectId],
        queryFn: async () => {
            const response = await fetch(`/api/projects/${projectId}/api-keys/access`);
            if (!response.ok) throw new Error("Could not check access to API keys");
            return response.json();
        },
        enabled: enabled && Boolean(projectId),
        staleTime: 60 * 1000,
    });
    // Until the answer is in, the screen stays as it is for someone who can: the server decides.
    return { blocked: data?.canManage === false, managers: data?.managers ?? [] };
}
