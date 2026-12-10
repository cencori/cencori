/**
 * One GitHub for a person's bots: the GitHub they connected as an app (Composio) is also what git
 * uses on their bots' computers, so a push, a pull or a clone of a private repository just works.
 * The token is handed only to their own bot's computer, when git there asks (git-credential route),
 * and is never kept on the computer by Tensor.
 */

type Admin = Parameters<typeof import("@/lib/tensor-connectors").servedTensorConnections>[0];

/** Their connected GitHub's access token, or null when they have not connected it. */
export async function githubToken(admin: Admin, userId: string): Promise<string | null> {
  const { servedTensorConnections } = await import("@/lib/tensor-connectors");
  const connections = await servedTensorConnections(admin, userId);
  const github = connections.find((one) => one.state.toolkit.toLowerCase() === "github");
  if (!github?.state.account_id) return null;
  const { ownerAccessToken } = await import("@/lib/integrations/composio");
  return ownerAccessToken(github.owner, github.state.account_id);
}
