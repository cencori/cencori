/**
 * What git signs in to GitHub with on a person's own computer in Tensor (a bot's): Tensor's GitHub
 * App, for the one repository git is asking about, for an hour. Handed only to that computer, when
 * git there asks (git-credential route), and never kept on it by Tensor.
 */

type Admin = Parameters<typeof import("@/lib/tensor-connectors").servedTensorConnections>[0];

export async function githubPassword(admin: Admin, userId: string, repository: string | null): Promise<string | null> {
  if (repository) {
    const { repositoryPassword } = await import("@/lib/tensor-github-work");
    const password = await repositoryPassword(admin, userId, repository);
    if (password) return password;
  }
  // Connected before Tensor's own app was the one GitHub, or a computer whose git does not say
  // which repository yet: what worked for them goes on working.
  return earlierToken(admin, userId);
}

/** The token of a GitHub connected the earlier way (Composio), or null when there is none. */
async function earlierToken(admin: Admin, userId: string): Promise<string | null> {
  const { servedTensorConnections } = await import("@/lib/tensor-connectors");
  const connections = await servedTensorConnections(admin, userId);
  const github = connections.find((one) => one.state.toolkit.toLowerCase() === "github" && one.state.account_id);
  if (!github?.state.account_id) return null;
  const { ownerAccessToken } = await import("@/lib/integrations/composio");
  return ownerAccessToken(github.owner, github.state.account_id);
}
