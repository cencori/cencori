import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/lib/supabaseClient";
import { type ProjectData } from "./types";

// Hook to fetch project details with caching
export function useProjectDetails(orgSlug: string, projectSlug: string, initialData?: ProjectData) {
  return useQuery({
    queryKey: ["projectDetails", orgSlug, projectSlug],
    queryFn: async () => {
      const { data: organization } = await supabase
        .from("organizations")
        .select("id")
        .eq("slug", orgSlug)
        .single();

      if (!organization) throw new Error("Organization not found");

      const { data: projectData } = await supabase
        .from("projects")
        .select("id, name, slug, organization_id, region, request_timeout_seconds, max_retries, fallback_provider")
        .eq("slug", projectSlug)
        .eq("organization_id", organization.id)
        .single();

      if (!projectData) throw new Error("Project not found");
      return projectData as ProjectData;
    },
    initialData,
    initialDataUpdatedAt: initialData ? 0 : undefined,
    staleTime: 60 * 1000,
  });
}
