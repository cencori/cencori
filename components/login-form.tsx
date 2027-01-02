"use client";

import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/lib/supabaseClient";
import { isBetterAuthEnabled } from "@/lib/auth/flags";
import { authClient } from "@/lib/auth/auth-client";
import {
  isAuthFormTarget,
  resolveAuthRedirectTargets,
  getOAuthCallbackBase,
  getOAuthDefaultNext,
  absoluteOnStudio,
  getPostLoginDefault,
  resolvePostAuthDestination,
  sanitizeAuthRedirectTarget,
} from "@/lib/auth-redirect";
import { clearSignupWelcomeEmailPending, markSignupWelcomeEmailPending } from "@/lib/auth-welcome";
import Link from "next/link";
import { AuthMark } from "@/components/auth/auth-mark";

function isNetworkError(err: unknown): boolean {
  if (!(err instanceof TypeError)) return false;
  const msg = err.message.toLowerCase();
  return msg === "failed to fetch" || msg.includes("networkerror") || msg.includes("network error") || msg.includes("load failed");
}

function friendlyError(err: unknown): string {
  if (isNetworkError(err)) {
    return "Unable to reach the authentication service. Check your internet connection, disable ad-blockers for this site, or try again.";
  }
  if (err instanceof Error) return err.message;
  return "Unexpected error";
}

/**
 * Supabase rate-limits /auth/v1/token per *IP*, not per user, so everyone
 * behind one office NAT shares a single bucket. Raw GoTrue copy ("Request rate
 * limit reached") reads like the site is broken, when the fix is just to wait.
 */
function authErrorMessage(code: string | undefined, message: string): string {
  if (code === "over_request_rate_limit" || /rate limit/i.test(message)) {
    return "Too many sign-in attempts from your network. Please wait a minute and try again.";
  }
  if (code === "invalid_credentials") {
    return "That email and password don't match. Check them and try again.";
  }
  return message;
}

/** What a failed Google or GitHub return says. Better Auth sends its own codes, which mean nothing to a person. */
function providerErrorMessage(code: string): string {
  if (code === "state_mismatch" || code === "state_not_found" || code === "state_invalid") {
    return "That sign-in didn't finish. Please try again.";
  }
  return code;
}

type LoginFormProps = React.ComponentProps<"form">;

export function LoginForm({ className, ...props }: LoginFormProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  // Sanitize single-use OAuth residue out of an inherited redirect (a bounced
  // provider return embeds ?code=, which is dead on reuse — see
  // sanitizeAuthRedirectTarget). Legit targets (invite tokens, …) pass through.
  const redirectParam = sanitizeAuthRedirectTarget(searchParams.get("redirect"));
  const errorParam = searchParams.get("error");
  const isTensorSignIn = redirectParam?.startsWith("/tensor/sign-in?") ?? false;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ssoInfo, setSsoInfo] = useState<{ sso: boolean; enforce?: boolean; organization?: string; domain?: string } | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  const checkSSO = async (email: string) => {
    const domain = email.split("@")[1];
    if (!domain || domain.length < 3) {
      setSsoInfo(null);
      return;
    }
    try {
      const res = await fetch("/api/auth/sso/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      setSsoInfo(data);
    } catch {
      setSsoInfo(null);
    }
  };

  const handleSSOLogin = async (email: string) => {
    setLoading(true);
    setError(null);
    try {
      const domain = email.split("@")[1];
      const { error: ssoError } = await supabase.auth.signInWithSSO({ domain });
      if (ssoError) {
        setError(ssoError.message);
        setLoading(false);
      }
    } catch (err) {
      setError(friendlyError(err));
      setLoading(false);
    }
  };

  const navigateAfterAuth = (target: string, options?: { hard?: boolean }) => {
    if (options?.hard || /^https?:\/\//i.test(target)) {
      window.location.assign(target);
      return;
    }
    router.push(target);
  };

  // Already signed in (e.g. in another tab) → skip the form entirely.
  // getSession() returns null when the session is expired, so expired
  // sessions correctly stay on the form.
  useEffect(() => {
    let cancelled = false;
    // A provider return that landed here instead of /auth/callback (Site-URL
    // fallback, stale bookmark) strands its single-use code on a page that
    // never exchanges it. Forward it to the callback instead of leaving the
    // user staring at the form.
    const params = new URLSearchParams(window.location.search);
    if (params.has("code") || params.has("token_hash")) {
      const callbackUrl = new URL("/auth/callback", window.location.origin);
      for (const key of ["code", "token_hash", "type"] as const) {
        const value = params.get(key);
        if (value) callbackUrl.searchParams.set(key, value);
      }
      callbackUrl.searchParams.set(
        "next",
        resolvePostAuthDestination(redirectParam, window.location.origin),
      );
      window.location.replace(callbackUrl.toString());
      return () => {
        cancelled = true;
      };
    }
    // OAuth failures redirect here with ?error= — surface it instead of
    // showing a pristine form with no explanation.
    if (errorParam) {
      setError(providerErrorMessage(errorParam));
    }
    const redirectIfSignedIn = async () => {
      try {
        const signedIn = isBetterAuthEnabled()
          ? Boolean((await authClient.getSession()).data?.user)
          : Boolean((await supabase.auth.getSession()).data.session?.user);
        if (!cancelled && signedIn) {
          const navigationTarget = resolvePostAuthDestination(redirectParam, window.location.origin);
          const destination = isAuthFormTarget(navigationTarget)
            ? getPostLoginDefault(window.location.origin)
            : navigationTarget;
          window.location.assign(destination);
        }
      } catch {
        // Stay on the form — the user can still sign in manually.
      }
    };
    void redirectIfSignedIn();
    // Better Auth sign-ins here always end in a full navigation (password via
    // /api/auth/login, social via the provider redirect), so there is no
    // in-page auth event to listen for.
    if (isBetterAuthEnabled()) {
      return () => {
        cancelled = true;
      };
    }
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (!cancelled && event === "SIGNED_IN" && session?.user) {
        const navigationTarget = resolvePostAuthDestination(redirectParam, window.location.origin);
        const destination = isAuthFormTarget(navigationTarget)
          ? getPostLoginDefault(window.location.origin)
          : navigationTarget;
        window.location.assign(destination);
      }
    });
    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [redirectParam, errorParam]);

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const form = e.currentTarget;
    const formData = new FormData(form);
    const email = String(formData.get("email") ?? "").trim();
    const password = String(formData.get("password") ?? "").trim();

    if (!email) {
      setError("Please provide a valid email.");
      setLoading(false);
      return;
    }

    if (ssoInfo?.sso && ssoInfo.enforce) {
      await handleSSOLogin(email);
      return;
    }

    try {
      // Sign in on the server so the session arrives as a Set-Cookie header.
      // Cookies written by document.cookie are capped at 7 days by Safari's
      // ITP; header-set cookies are not. See app/api/auth/login/route.ts.
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, redirect: redirectParam }),
      });
      const data = await res.json();

      if (!res.ok) {
        setError(authErrorMessage(data?.code, data?.error ?? "Unable to sign in."));
        setLoading(false);
        return;
      }

      // Full navigation, not router.push: the browser client's in-memory auth
      // state predates the cookies the server just set, and a hard load lets
      // both the middleware and a fresh client read them.
      navigateAfterAuth(data.redirectTo, { hard: true });
    } catch (err) {
      setError(friendlyError(err));
      setLoading(false);
    }
  }
  async function handleOAuth(provider: "github" | "google") {
    setError(null);
    setLoading(true);
    try {
      // Default to the absolute console home (not a relative `/home`) so the
      // destination survives even if Supabase returns to the main host
      // instead of the console callback. Explicit ?redirect= targets are
      // honored as-is via resolveAuthRedirectTargets.
      const defaultNext = redirectParam ? getPostLoginDefault(window.location.origin) : getOAuthDefaultNext(window.location.origin);
      // On Studio the return must name Studio's host, or it can land on the console.
      const navigationTarget = absoluteOnStudio(resolveAuthRedirectTargets(redirectParam, {
        defaultPath: defaultNext,
      }).navigationTarget, window.location.origin);
      // Default sign-ins run the server callback on the console host so the
      // session is exchanged and cookie-set where it will be used (prevents
      // the login bounce and the cencori.com landing). Explicit redirect
      // flows (tensor, invite, scan, …) keep the current host so their
      // destination host is preserved — the callback still bounces
      // console-only paths via getConsoleAwareNavigationTarget.
      const callbackBase = redirectParam ? window.location.origin : getOAuthCallbackBase(window.location.origin);
      const redirectTo = `${callbackBase}/auth/callback?next=${encodeURIComponent(navigationTarget)}`;

      markSignupWelcomeEmailPending();
      // Better Auth handles the provider callback itself (/api/auth/callback/
      // <provider>), sets the session cookie, then sends the browser to
      // callbackURL; failures come back to the login page with ?error=.
      const { error: oauthError } = isBetterAuthEnabled()
        ? await authClient.signIn.social({
            provider,
            callbackURL: navigationTarget,
            errorCallbackURL: `${window.location.origin}/login`,
          })
        : await supabase.auth.signInWithOAuth({
            provider,
            options: { redirectTo },
          });
      if (oauthError) {
        clearSignupWelcomeEmailPending();
        setError(oauthError.message ?? "Unable to sign in.");
        setLoading(false);
      }
    } catch (err) {
      clearSignupWelcomeEmailPending();
      setError(friendlyError(err));
      setLoading(false);
    }
  }

  return (
    <form className={cn("flex flex-col gap-6", className)} onSubmit={handleSubmit} {...props}>
      <div className="flex justify-center mb-2">
        <AuthMark brand={isTensorSignIn ? "tensor" : "cencori"} />
      </div>
      <div className="text-center">
        <h1 className="text-lg font-medium">
          {isTensorSignIn ? "Sign in to Tensor" : "Welcome back!"}
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {isTensorSignIn
            ? "Welcome back. Enter your email to continue."
            : "Enter your email below to login to your account"}
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="email" className="text-sm font-medium">
            Email
          </label>
          <Input
            id="email"
            name="email"
            type="email"
            placeholder="bola@example.com"
            required
            onBlur={(e) => checkSSO(e.target.value)}
          />
        </div>

        {ssoInfo?.sso && (
          <div className="text-sm">
            <p className="text-muted-foreground">
              SSO is {ssoInfo.enforce ? "required" : "available"} for {ssoInfo.organization}.
            </p>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="mt-1.5"
              onClick={() => {
                const emailInput = document.getElementById("email") as HTMLInputElement;
                if (emailInput?.value) handleSSOLogin(emailInput.value);
              }}
              disabled={loading}
            >
              {loading ? "Redirecting..." : `Log in with ${ssoInfo.organization} SSO`}
            </Button>
          </div>
        )}

        {(!ssoInfo?.enforce) && (
          <>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between">
                <label htmlFor="password" className="text-sm font-medium">
                  Password
                </label>
                <Link
                  href={redirectParam ? `/forgot?redirect=${encodeURIComponent(redirectParam)}` : "/forgot"}
                  className="text-sm text-primary underline underline-offset-4"
                >
                  Forgot your password?
                </Link>
              </div>
              <div className="relative">
                <Input id="password" name="password" type={showPassword ? "text" : "password"} className="pr-10" />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
                  tabIndex={-1}
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>

            <Button type="submit" disabled={loading}>
              {loading ? "Working\u2026" : isTensorSignIn ? "Continue with email" : "Login"}
            </Button>
          </>
        )}

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-border" />
          </div>
          <div className="relative flex justify-center">
            <span className="bg-background px-2 text-xs text-muted-foreground">
              Or continue with
            </span>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <Button
            variant="outline"
            type="button"
            onClick={() => void handleOAuth("github")}
            disabled={loading}
            className="justify-center"
          >
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" className="shrink-0">
              <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
            GitHub
          </Button>

          <Button
            variant="outline"
            type="button"
            onClick={() => void handleOAuth("google")}
            disabled={loading}
            className="justify-center"
          >
            <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 48 48" className="shrink-0">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.29 1.46 8.18 2.69l6-5.84C34.28 3.64 29.52 2 24 2 14.64 2 6.61 7.86 3.24 15.81l7.36 5.72C12.23 14.55 17.56 9.5 24 9.5z" />
              <path fill="#34A853" d="M46.14 24.5c0-1.62-.15-3.18-.42-4.69H24v9.01h12.55a10.78 10.78 0 0 1-4.68 7.09l7.36 5.7C43.62 37.1 46.14 31.3 46.14 24.5z" />
              <path fill="#4A90E2" d="M10.6 28.49a14.32 14.32 0 0 1 0-8.98l-7.36-5.7A23.94 23.94 0 0 0 0 24c0 3.9.94 7.58 2.6 10.89l7.36-5.7z" />
              <path fill="#FBBC05" d="M24 46c5.52 0 10.16-1.82 13.55-4.94l-7.36-5.7C28.1 36.3 26.13 37 24 37a13.46 13.46 0 0 1-12.4-8.51l-7.36 5.7C6.61 40.14 14.64 46 24 46z" />
            </svg>
            Google
          </Button>

          <p className="mt-1 text-center text-sm text-muted-foreground">
            Don&apos;t have an account?{" "}
            <Link
              href={redirectParam ? `/signup?redirect=${encodeURIComponent(redirectParam)}` : "/signup"}
              className="text-primary underline underline-offset-4"
            >
              Sign up
            </Link>
          </p>
        </div>
      </div>
    </form>
  );
}
