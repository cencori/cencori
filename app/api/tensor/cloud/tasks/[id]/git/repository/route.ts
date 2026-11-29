import { NextRequest, NextResponse } from "next/server";
import { noStoreHeaders } from "@/lib/tensor-auth";
import { authenticateProjectRequest } from "@/lib/tensor-cloud-project-auth";
import { readTensorCloudConfig } from "@/lib/tensor-cloud";
import {
  connectionJson,
  createUserRepository,
  listInstalledOwners,
  pushableRepository,
  readGithubAccount,
  readGithubApp,
  repositoryName,
  saveGitConnection,
} from "@/lib/tensor-cloud-github";
import { readCloudAccess, readTaskWithRole } from "@/lib/tensor-cloud-tasks";
import { canManage } from "@/lib/tensor-teams";

// POST { name, owner? }: make a new repository on one of the accounts the app is installed on (the
// person's own, or an organization's) and connect this project to it, in one step (v0's "Create
// Repository"). Private on plans that include private
// repositories, public otherwise.

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { headers: noStoreHeaders(), status });
}

type Context = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, context: Context) {
  try {
    const id = (await context.params).id;
    const session = await authenticateProjectRequest(request, id, []);
    if (session === "forbidden") return json({ error: "Ask the project's owner to do this in its settings." }, 403);
    if (!session) return json({ error: "Your Cencori session is invalid." }, 401);
    const config = readTensorCloudConfig();
    const app = readGithubApp();
    if (!config || !app) return json({ error: "GitHub is not available yet." }, 503);
    const found = await readTaskWithRole(session.admin, session.user.id, id);
    const task = found?.task ?? null;
    // A repository is made in the project owner's GitHub: their owner and admins only.
    if (found && !canManage(found.role)) return json({ error: "Only the team's owner or an admin can create this project's repository." }, 403);
    if (!task || !task.project_name) return json({ error: "That project does not exist." }, 404);

    const body = (await request.json().catch(() => null)) as { name?: unknown; owner?: unknown } | null;
    const name = repositoryName(body?.name);
    if (!name) return json({ error: "Use letters, numbers, hyphens, underscores and periods." }, 400);

    const access = await readCloudAccess(session.admin, task.user_id);
    if (!access.tasks) {
      return json({ error: "Pushing to GitHub is part of Tensor's paid plans. Choose a plan to continue.", code: "plan_required" }, 402);
    }
    const account = await readGithubAccount(session.admin, config, app, task.user_id);
    if (!account?.token) return json({ error: "Sign in with GitHub again to continue.", code: "github_signin" }, 401);

    // Where it goes: an account the app is installed on, which this person can reach. GitHub asks
    // the same of the request; asking first gives a plain answer instead of a refusal.
    const owners = await listInstalledOwners(account.token);
    const wanted = typeof body?.owner === "string" && body.owner.trim() ? body.owner.trim() : account.login;
    const owner = owners?.find((one) => one.login.toLowerCase() === wanted.toLowerCase());
    if (owners && !owner) {
      return json(
        {
          error: `Tensor's GitHub app is not installed on ${wanted}. Install it there, then try again.`,
          code: "github_not_installed",
        },
        403,
      );
    }
    const made = await createUserRepository(
      account.token,
      name,
      access.privateRepositories,
      fetch,
      owner?.organization ? owner.login : null,
    );
    if (!made.ok) {
      if (made.reason === "exists") return json({ error: `${owner?.login ?? account.login} already has a repository called ${name}. Choose another name.` }, 409);
      if (made.reason === "not_allowed") {
        return json(
          { error: `GitHub did not let Tensor create the repository. Install Tensor's GitHub app (github.com/apps/${app.slug}) on your account with access to all repositories, then try again, or create one on GitHub and choose it here.`, code: "github_cannot_create" },
          403,
        );
      }
      return json({ error: "GitHub could not create the repository. Try again shortly." }, 502);
    }
    // Pushed to through the Cencori app, so it must be within the app's reach: the account's
    // installation covers it when set to all repositories, or once it is added there.
    const repo = (await pushableRepository(account.token, made.repository.id)) ?? made.repository;
    const branch = repo.defaultBranch || "main";
    const connection = await saveGitConnection(session.admin, task, repo, branch);
    return json({ connection: connectionJson(connection), repository: repo });
  } catch (error) {
    console.error("[Tensor Cloud] Creating a repository failed", error);
    return json({ error: "Tensor could not create the repository. Try again shortly." }, 503);
  }
}
