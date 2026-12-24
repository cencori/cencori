import { type NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth/get-auth-user";
import { createAdminClient } from "@/lib/supabaseAdmin";
import { createServerClient } from "@/lib/supabaseServer";
import { type GithubState, readTensorCloudConfig, signGithubState, type TensorCloudConfig, verifyGithubState } from "@/lib/tensor-cloud";
import { exchangeGithubCode, type GithubApp, githubViewer, listInstalledOwners, readGithubApp, saveGithubAccount } from "@/lib/tensor-cloud-github";

/** Where GitHub returns a person who signed in for Tensor. Registered on the GitHub App. */
export const TENSOR_GITHUB_CALLBACK_URL =
  process.env.TENSOR_CLOUD_GITHUB_CALLBACK_URL?.trim() || "https://cencori.com/api/tensor/cloud/github/callback";

/** Where a person signs in with GitHub for Tensor, and where they choose the repositories it reaches. */
export function githubSignInUrls(app: GithubApp, config: TensorCloudConfig, state: GithubState): { authorizeUrl: string; installUrl: string } {
  const signed = signGithubState(state, config.taskTokenSecret);
  const authorize = new URL("https://github.com/login/oauth/authorize");
  authorize.searchParams.set("client_id", app.clientId);
  authorize.searchParams.set("redirect_uri", TENSOR_GITHUB_CALLBACK_URL);
  authorize.searchParams.set("state", signed);
  const install = new URL(`https://github.com/apps/${app.slug}/installations/new`);
  install.searchParams.set("state", signed);
  return { authorizeUrl: authorize.toString(), installUrl: install.toString() };
}

/** The state GitHub came back with, when it is one this app signed for a Tensor sign-in. */
export function tensorGithubState(request: NextRequest): GithubState | null {
  const config = readTensorCloudConfig();
  return config ? verifyGithubState(request.nextUrl.searchParams.get("state"), config.taskTokenSecret) : null;
}

/**
 * A person comes back from GitHub, having signed in (and perhaps installed the app) for Tensor.
 *
 * `state` says who set out and where to send them back; that it is signed says it was this app
 * that sent them. It does not say that whoever is returning is that person: a link with someone
 * else's state in it can be handed to anyone. So the browser must also be signed in to Cencori,
 * as the person the state names. Without that check, a stranger's link would tie the GitHub
 * account of whoever followed it to the stranger's account here.
 *
 * `redirectUri` is what was sent to GitHub when the sign-in began, which it wants repeated; null
 * for a sign-in that began as an installation, where none was sent.
 */
export async function finishTensorGithubSignIn(request: NextRequest, state: GithubState, redirectUri: string | null): Promise<NextResponse> {
  const back = (outcome: "connected" | "failed" | "signin" | "cancelled") => {
    const url = new URL(state.path, state.site);
    url.searchParams.set("github", outcome);
    return NextResponse.redirect(url);
  };

  const config = readTensorCloudConfig();
  const app = readGithubApp();
  if (!config || !app) return back("failed");

  // GitHub says so itself when the person declined.
  if (request.nextUrl.searchParams.get("error")) return back("cancelled");
  const code = request.nextUrl.searchParams.get("code");
  if (!code || code.length > 200) return back("failed");

  try {
    const { data } = await getAuthUser(await createServerClient());
    if (!data.user || data.user.id !== state.userId) return back("signin");

    const tokens = await exchangeGithubCode(app, code, redirectUri);
    if (!tokens) return back("failed");
    const viewer = await githubViewer(tokens.accessToken);
    if (!viewer) return back("failed");

    await saveGithubAccount(createAdminClient(), config, state.userId, viewer, tokens);
    // Signed in, but the app is on none of their accounts, so there is nothing it can push to:
    // straight on to choosing repositories, in the same visit. Not when they are back from there
    // already (an organization's owner may still have to approve it), or it would go round.
    const fromInstalling = request.nextUrl.searchParams.has("installation_id") || request.nextUrl.searchParams.has("setup_action");
    if (!fromInstalling) {
      const owners = await listInstalledOwners(tokens.accessToken);
      if (owners && owners.length === 0) return NextResponse.redirect(githubSignInUrls(app, config, state).installUrl);
    }
    return back("connected");
  } catch (error) {
    console.error("[Tensor Cloud] Finishing a GitHub sign-in failed", error);
    return back("failed");
  }
}
