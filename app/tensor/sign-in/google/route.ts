import { NextRequest, NextResponse } from "next/server";
import { isBetterAuthEnabled } from "@/lib/auth/flags";
import { resolvePublicOrigin } from "@/lib/public-origin";
import {
  isTensorChallenge,
  isTensorRedirectUri,
  isTensorState,
  noStoreHeaders,
  TENSOR_CALLBACK_URL,
  tensorSignInPath,
} from "@/lib/tensor-auth";

/**
 * Goes straight to Google for an app that asked for it (the Tensor phone app's Continue with
 * Google), skipping Cencori's own sign-in choices. Google sends the browser back to the Tensor
 * sign-in page, signed in, where the person confirms and returns to the app.
 *
 * A redirect from the server, not a page that calls sign-in/social from a script and then moves
 * on: on iPhones the state cookie set that way, with no tap on the page, was often missing when
 * Google came back, and the sign-in failed with state_mismatch. Here the cookie arrives on the
 * redirect itself.
 */
export async function GET(request: NextRequest): Promise<Response> {
  const origin = resolvePublicOrigin(request);
  const go = (path: string) => NextResponse.redirect(new URL(path, origin), { status: 302, headers: noStoreHeaders() });

  const params = request.nextUrl.searchParams;
  const challenge = params.get("code_challenge");
  const state = params.get("state");
  const redirectUri = params.get("redirect_uri") ?? TENSOR_CALLBACK_URL;
  // The sign-in page says what is wrong with a request like this.
  if (!isTensorChallenge(challenge) || !isTensorState(state) || !isTensorRedirectUri(redirectUri)) {
    return go("/tensor/sign-in");
  }

  const returnTo = tensorSignInPath(challenge, state, redirectUri);
  const login = `/login?redirect=${encodeURIComponent(returnTo)}`;
  if (!isBetterAuthEnabled()) return go(login);

  try {
    const { auth } = await import("@/lib/auth/better-auth");
    // Through the handler, as the browser's own call would go, so its rate limit still applies.
    const headers = new Headers(request.headers);
    headers.delete("content-length");
    headers.set("content-type", "application/json");
    headers.set("origin", origin);
    const started = await auth.handler(
      new Request(new URL("/api/auth/sign-in/social", origin), {
        method: "POST",
        headers,
        body: JSON.stringify({ provider: "google", callbackURL: returnTo, errorCallbackURL: login }),
      }),
    );
    const { url } = (await started.json().catch(() => ({}))) as { url?: string };
    if (!started.ok || !url) throw new Error(`sign-in/social answered ${started.status}`);

    const response = NextResponse.redirect(url, { status: 302, headers: noStoreHeaders() });
    for (const cookie of started.headers.getSetCookie()) response.headers.append("set-cookie", cookie);
    return response;
  } catch (error) {
    console.error("[Tensor sign-in] Google could not start:", error);
    return go(`${login}&error=${encodeURIComponent("Google sign-in could not start. Try again.")}`);
  }
}
