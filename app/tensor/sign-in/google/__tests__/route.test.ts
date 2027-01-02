import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { handler } = vi.hoisted(() => ({ handler: vi.fn() }));
vi.mock("@/lib/auth/better-auth", () => ({ auth: { handler } }));
vi.mock("@/lib/auth/flags", () => ({ isBetterAuthEnabled: () => true }));
vi.mock("@/lib/public-origin", () => ({ resolvePublicOrigin: () => "https://cencori.com" }));

import { GET } from "../route";

const query = new URLSearchParams({
  code_challenge: "a".repeat(43),
  state: "b".repeat(43),
  redirect_uri: "tensor-mobile://auth/callback",
});
const request = (search: string) => new NextRequest(`http://localhost:8000/tensor/sign-in/google?${search}`);

beforeEach(() => handler.mockReset());

describe("straight to Google", () => {
  it("puts the state cookie on the redirect to Google itself", async () => {
    const google = "https://accounts.google.com/o/oauth2/v2/auth?state=xyz";
    const cookie = "__Secure-better-auth.state=xyz.sig; Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax";
    handler.mockResolvedValue(Response.json({ url: google, redirect: true }, { headers: { "set-cookie": cookie } }));

    const response = await GET(request(query.toString()));
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(google);
    expect(response.headers.getSetCookie()).toEqual([cookie]);

    const sent = handler.mock.calls[0][0] as Request;
    expect(sent.url).toBe("https://cencori.com/api/auth/sign-in/social");
    const body = await sent.json();
    expect(body.callbackURL).toBe(`/tensor/sign-in?${query}`);
    expect(body.errorCallbackURL).toBe(`/login?redirect=${encodeURIComponent(body.callbackURL)}`);
  });

  it("goes to the login page, with words, when Google cannot start", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    handler.mockResolvedValue(Response.json({ message: "no" }, { status: 429 }));
    const location = new URL((await GET(request(query.toString()))).headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("redirect")).toBe(`/tensor/sign-in?${query}`);
    expect(location.searchParams.get("error")).toContain("could not start");
  });

  it("starts nothing for a callback that is not ours", async () => {
    const bad = new URLSearchParams(query);
    bad.set("redirect_uri", "https://evil.example/auth/callback");
    const response = await GET(request(bad.toString()));
    expect(response.headers.get("location")).toBe("https://cencori.com/tensor/sign-in");
    expect(handler).not.toHaveBeenCalled();
  });
});
