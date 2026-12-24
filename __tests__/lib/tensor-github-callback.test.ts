import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const SECRET = "s".repeat(40);
let owners: unknown[] | null = [];
let viewer = "user-1";
const saved = vi.fn();

vi.mock("@/lib/tensor-cloud", async (original) => ({ ...(await original<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: SECRET }) }));
vi.mock("@/lib/auth/get-auth-user", () => ({ getAuthUser: async () => ({ data: { user: { id: viewer } } }) }));
vi.mock("@/lib/supabaseServer", () => ({ createServerClient: async () => ({}) }));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/tensor-cloud-github", () => ({
  readGithubApp: () => ({ clientId: "c", clientSecret: "x", slug: "tensor", own: null }),
  exchangeGithubCode: async () => ({ accessToken: "t" }),
  githubViewer: async () => ({ id: 7, login: "ada" }),
  listInstalledOwners: async () => owners,
  saveGithubAccount: (...args: unknown[]) => saved(...args),
}));

import { finishTensorGithubSignIn } from "@/lib/tensor-cloud-github-callback";

const state = { userId: "user-1", site: "https://tensorade.app", path: "/connected/chat" };
const back = async (query: string) => (await finishTensorGithubSignIn(new NextRequest(`https://cencori.com/api/tensor/cloud/github/callback?${query}`), state, null)).headers.get("location")!;

describe("coming back from GitHub", () => {
  beforeEach(() => {
    owners = [];
    viewer = "user-1";
    saved.mockClear();
  });

  it("goes on to choosing repositories when the app is on no account of theirs", async () => {
    expect(await back("code=abc")).toContain("https://github.com/apps/tensor/installations/new?state=");
    expect(saved).toHaveBeenCalledOnce();
  });

  it("does not go round again once they are back from there", async () => {
    expect(await back("code=abc&setup_action=request")).toBe("https://tensorade.app/connected/chat?github=connected");
    expect(await back("code=abc&installation_id=9&setup_action=install")).toBe("https://tensorade.app/connected/chat?github=connected");
  });

  it("is done when the app is installed, or GitHub could not say", async () => {
    for (const known of [[{ login: "ada" }], null]) {
      owners = known;
      expect(await back("code=abc")).toBe("https://tensorade.app/connected/chat?github=connected");
    }
  });

  it("keeps nothing for a browser signed in as someone else", async () => {
    viewer = "user-2";
    expect(await back("code=abc")).toContain("github=signin");
    expect(saved).not.toHaveBeenCalled();
  });
});
