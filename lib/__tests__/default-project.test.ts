import { describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureDefaultProject } from "@/lib/default-project";

type Result = { data: unknown; error: { message: string } | null };
const none: Result = { data: null, error: null };
const made = { id: "p1", name: "Default project", slug: "default" };

function fakeDb(reads: Result[], insertResult: Result = none) {
    const insert = vi.fn((row: Record<string, unknown>) => {
        void row;
        return { select: () => ({ single: async () => insertResult }) };
    });
    const query = {
        select: () => query, eq: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => reads.shift() ?? none,
        insert,
    };
    return { db: { from: () => query } as unknown as SupabaseClient, insert };
}

describe("ensureDefaultProject", () => {
    it("creates a private project in an empty organization", async () => {
        const { db, insert } = fakeDb([none], { data: made, error: null });
        expect(await ensureDefaultProject(db, "org1")).toEqual(made);
        expect(insert).toHaveBeenCalledWith(expect.objectContaining({
            organization_id: "org1", name: "Default project", slug: "default", visibility: "private",
        }));
    });

    it("keeps the project an organization already has", async () => {
        const mine = { id: "p0", name: "Mine", slug: "mine" };
        const { db, insert } = fakeDb([{ data: mine, error: null }]);
        expect(await ensureDefaultProject(db, "org1")).toEqual(mine);
        expect(insert).not.toHaveBeenCalled();
    });

    it("returns the winner's project when two creates race", async () => {
        const { db } = fakeDb([none, { data: made, error: null }], { data: null, error: { message: "project_limit_reached" } });
        expect(await ensureDefaultProject(db, "org1")).toEqual(made);
    });

    it("creates nothing when the lookup fails", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { db, insert } = fakeDb([{ data: null, error: { message: "timeout" } }]);
        expect(await ensureDefaultProject(db, "org1")).toBeNull();
        expect(insert).not.toHaveBeenCalled();
    });

    it("returns null when the organization needs Pro first", async () => {
        vi.spyOn(console, "error").mockImplementation(() => {});
        const { db } = fakeDb([none, none], { data: null, error: { message: "pro_required" } });
        expect(await ensureDefaultProject(db, "org1")).toBeNull();
    });
});
