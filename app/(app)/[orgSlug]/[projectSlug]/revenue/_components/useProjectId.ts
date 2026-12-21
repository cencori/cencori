import { useProjectIdBySlug } from "@/lib/hooks/useQueries";

export function useProjectId(orgSlug: string, projectSlug: string) {
  return useProjectIdBySlug(orgSlug, projectSlug);
}
