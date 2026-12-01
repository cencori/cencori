import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/admin-users", () => ({
  adminUsers: {
    getUserById: vi.fn(async (id: string) => ({
      data: { user: { email: "bola@example.com", id, user_metadata: { full_name: "Bola Banjo" } } },
      error: null,
    })),
  },
}));
vi.mock("@/lib/tensor-profile", () => ({
  profileJson: (_row: unknown, user: { email: string }) => ({
    avatarUrl: null,
    email: user.email,
    firstName: "Bola",
    lastName: "Banjo",
    username: null,
  }),
  readProfileRow: vi.fn(async () => null),
}));

const config = { apiOrigin: "https://quality.test", clientId: "qlo_client", clientSecret: "qlo_secret_x" };
const USER = "11111111-1111-4111-8111-111111111111";
const TASK = "22222222-2222-4222-8222-222222222222";

type Call = { url: string; method: string; headers: Record<string, string>; body: string | undefined };

/** A stand-in for Quality: answers per path, and keeps every call. */
function quality(answers: Record<string, (call: Call) => Response>) {
  const calls: Call[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const call: Call = {
      body: typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : undefined,
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      method: init?.method ?? "GET",
      url,
    };
    calls.push(call);
    const key = Object.keys(answers).find((path) => url.includes(path));
    return key ? answers[key](call) : new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  });
  return { calls, fetcher: fetcher as unknown as typeof fetch };
}

/** The database, for a team with these members besides its owner. */
/** The owner's projects (one) and the people it is shared with, as lib/tensor-teams.ts reads them. */
/**
 * An owner with two projects: task-1 has Quality on (unless `withQuality` says otherwise), task-2
 * does not. People are on task-1 unless they say which.
 */
const teamOf = (
  members: Array<{ user_id: string; role: "admin" | "member"; task_id?: string }> = [],
  withQuality: string[] = ["task-1"],
) =>
  ({
    from: (table: string) => ({
      select: () =>
        table === "tensor_cloud_tasks"
          ? { eq: () => ({ neq: async () => ({ data: [{ id: "task-1" }, { id: "task-2" }], error: null }) }) }
          : table === "tensor_cloud_quality"
            ? { eq: async () => ({ data: withQuality.map((task_id) => ({ task_id })), error: null }) }
            : {
                in: async (_column: string, ids: string[]) => ({
                  data: members.filter((member) => ids.includes(member.task_id ?? "task-1")),
                  error: null,
                }),
              },
    }),
  }) as never;

const tokenAnswer = (value = "qlo_pt_one") => () =>
  Response.json({ access_token: value, expires_in: 3600, scope: "partner", token_type: "Bearer" });

describe("Tensor x Quality", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("replies, edits, resolves and reacts in a thread as Tensor", async () => {
    const { editQualityReply, reactToQualityComment, replyInQualityThread, setQualityProfile, setQualityThreadStatus } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      "/api/v1/partner": (call) => (call.url.endsWith("/reactions") ? new Response(null, { status: 204 }) : Response.json({ id: "r_1" })),
    });
    const at = { taskId: TASK, threadId: "th_1", userId: USER };
    await setQualityProfile(config, { avatarUrl: "https://tensorade.app/logo.png", name: "Tensor" }, fetcher);
    await replyInQualityThread(config, at, { content: "On it.", id: "r_1" }, fetcher);
    await editQualityReply(config, at, { content: "Done.", id: "r_1" }, fetcher);
    await setQualityThreadStatus(config, at, "resolved", fetcher);
    await reactToQualityComment(config, at, "c_1", "👍", fetcher);

    const base = `https://quality.test/api/v1/partner/teams/${USER}/projects/${TASK}/threads/th_1`;
    const partnerCalls = calls.filter((call) => call.url.includes("/api/v1/partner"));
    expect(partnerCalls.map((call) => [call.method, call.url, call.body && JSON.parse(call.body)])).toEqual([
      ["PUT", "https://quality.test/api/v1/partner/profile", { avatar_url: "https://tensorade.app/logo.png", name: "Tensor" }],
      ["POST", `${base}/comments`, { content: "On it.", id: "r_1" }],
      ["PATCH", `${base}/comments/r_1`, { content: "Done." }],
      ["PATCH", base, { status: "resolved" }],
      ["POST", `${base}/comments/c_1/reactions`, { emoji: "👍" }],
    ]);
  });

  it("registers a project as an app with one token, and returns its site id", async () => {
    const { upsertQualityApp } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      [`/projects/${TASK}`]: () => Response.json({ project_id: "p", site_id: "qs_live_abc" }),
    });
    const input = { mode: "members" as const, name: "Bakery", productionUrl: "https://bakery.cencori.app", taskId: TASK, userId: USER };
    expect(await upsertQualityApp(config, input, fetcher)).toBe("qs_live_abc");
    expect(await upsertQualityApp(config, input, fetcher)).toBe("qs_live_abc");

    const tokens = calls.filter((call) => call.url.endsWith("/oauth/apps/token"));
    expect(tokens).toHaveLength(1);
    expect(tokens[0].headers.authorization).toBe(`Basic ${Buffer.from("qlo_client:qlo_secret_x").toString("base64")}`);
    const put = calls.find((call) => call.method === "PUT");
    expect(put?.url).toBe(`https://quality.test/api/v1/partner/teams/${USER}/projects/${TASK}`);
    expect(put?.headers.authorization).toBe("Bearer qlo_pt_one");
    expect(JSON.parse(put?.body ?? "{}")).toEqual({
      name: "Bakery",
      production_mode: "members",
      production_url: "https://bakery.cencori.app",
    });
  });

  it("asks for a new token once when Quality turns the kept one down", async () => {
    const { qualityThreads } = await import("@/lib/tensor-quality");
    let issued = 0;
    let first = true;
    const { fetcher } = quality({
      "/oauth/apps/token": () => Response.json({ access_token: `qlo_pt_${++issued}`, expires_in: 3600 }),
      "/threads": () => {
        if (first) {
          first = false;
          return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
        }
        return Response.json({ data: [], next_cursor: null });
      },
    });
    expect(await qualityThreads(config, USER, TASK, {}, fetcher)).toEqual({ data: [], next_cursor: null });
    expect(issued).toBe(2);
  });

  it("says plainly when Quality has not switched partner access on", async () => {
    const { QualityError, removeQualityApp } = await import("@/lib/tensor-quality");
    const { fetcher } = quality({
      "/oauth/apps/token": () => new Response(JSON.stringify({ error: "unauthorized_client" }), { status: 400 }),
    });
    await expect(removeQualityApp(config, USER, TASK, fetcher)).rejects.toThrow(QualityError);
    await expect(removeQualityApp(config, USER, TASK, fetcher)).rejects.toThrow(/unauthorized_client/);
  });

  it("brings the owner's team up to date with them as its owner", async () => {
    const { syncQualityTeam } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      [`/teams/${USER}/members`]: () => Response.json({ members: [] }),
      [`/teams/${USER}`]: () => Response.json({ id: USER, status: "active" }),
    });
    await syncQualityTeam(teamOf(), config, USER, fetcher);
    const team = calls.find((call) => call.url.endsWith(`/teams/${USER}`));
    expect(JSON.parse(team?.body ?? "{}")).toEqual({
      name: "Bola Banjo",
      owner: { email: "bola@example.com", first_name: "Bola", id: USER, last_name: "Banjo" },
    });
    const members = calls.find((call) => call.url.endsWith("/members"));
    expect(JSON.parse(members?.body ?? "{}").members).toEqual([
      { email: "bola@example.com", first_name: "Bola", id: USER, last_name: "Banjo", role: "owner" },
    ]);
  });

  it("tells the gateway the site id with a ticket for the project's Quality setting", async () => {
    const { setGatewayQuality } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({ "/v1/sites/quality": () => Response.json({ ok: true, on: true }) });
    await setGatewayQuality(
      { gatewayUrl: "wss://gateway.test", ticketSecret: "s3cret" } as never,
      { id: TASK, user_id: USER },
      "bakery",
      "qs_live_abc",
      fetcher,
    );
    const call = calls[0];
    expect(call.method).toBe("PUT");
    expect(JSON.parse(call.body ?? "{}")).toEqual({ siteId: "qs_live_abc" });
    const ticket = new URL(call.url).searchParams.get("ticket") ?? "";
    const claims = JSON.parse(Buffer.from(ticket.split(".")[1], "base64url").toString());
    expect(claims).toMatchObject({ action: "quality", name: "bakery", sub: USER, task: TASK });
  });
  it("puts the team right and changes the app, but not the gateway, when Quality is already on", async () => {
    const { enableQuality } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      [`/projects/${TASK}`]: () => Response.json({ site_id: "qs_live_abc" }),
      [`/teams/${USER}/members`]: () => Response.json({ members: [] }),
      [`/teams/${USER}`]: () => Response.json({ id: USER }),
    });
    const upsert = vi.fn(async () => ({ error: null }));
    const team = teamOf() as unknown as { from: (table: string) => object };
    const admin = { from: (table: string) => ({ ...team.from(table), upsert }) } as never;
    const existing = { mode: "members" as const, site_id: "qs_live_abc", task_id: TASK, user_id: USER };
    const link = await enableQuality(
      admin,
      { gatewayUrl: "wss://gateway.test", ticketSecret: "s3cret" } as never,
      config,
      { existing, mode: "anyone", siteName: "bakery", sitesDomain: "cencori.app", task: { id: TASK, user_id: USER }, title: "Bakery" },
      fetcher,
    );
    expect(link.mode).toBe("anyone");
    const sent = calls.filter((call) => !call.url.endsWith("/oauth/apps/token")).map((call) => new URL(call.url).pathname);
    // Its people are brought up to date every time; the gateway already has the site id.
    expect(sent).toEqual([
      `/api/v1/partner/teams/${USER}`,
      `/api/v1/partner/teams/${USER}/members`,
      `/api/v1/partner/teams/${USER}/projects/${TASK}`,
    ]);
  });
  it("opens the app signed in with a one-time link from Quality, on a page of that app only", async () => {
    const { qualitySignInUrl } = await import("@/lib/tensor-quality");
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      "/embed/launch": (call) =>
        Response.json({
          expires_at: "2026-11-26T10:05:00Z",
          url: `${JSON.parse(call.body ?? "{}").url}#quality-signin=qls_one`,
        }),
    });
    const link = { mode: "members" as const, site_id: "qs_live_abc", task_id: TASK, user_id: USER };
    const input = { link, siteName: "bakery", sitesDomain: "cencori.app", title: "Bakery" };
    expect(await qualitySignInUrl({} as never, config, { ...input, path: "/menu?x=1#top" }, fetcher)).toBe(
      "https://bakery.cencori.app/menu?x=1#quality-signin=qls_one",
    );
    expect(await qualitySignInUrl({} as never, config, { ...input, path: "//evil.test/x" }, fetcher)).toBe(
      "https://bakery.cencori.app/#quality-signin=qls_one",
    );
    const launch = calls.find((call) => call.url.includes("/embed/launch"));
    expect(launch?.method).toBe("POST");
    expect(new URL(launch?.url ?? "").pathname).toBe(
      `/api/v1/partner/teams/${USER}/projects/${TASK}/members/${USER}/embed/launch`,
    );
  });

  it("registers the owner and app again when Quality does not know them, then asks once more", async () => {
    const { qualitySignInUrl } = await import("@/lib/tensor-quality");
    let launches = 0;
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      "/embed/launch": () =>
        ++launches === 1
          ? Response.json({ error: "Member not found." }, { status: 404 })
          : Response.json({ url: "https://bakery.cencori.app/#quality-signin=qls_two" }),
      [`/teams/${USER}/members`]: () => Response.json({ members: [] }),
      [`/projects/${TASK}`]: () => Response.json({ site_id: "qs_live_abc" }),
      [`/teams/${USER}`]: () => Response.json({ id: USER }),
    });
    const link = { mode: "members" as const, site_id: "qs_live_abc", task_id: TASK, user_id: USER };
    const url = await qualitySignInUrl(teamOf(), config, { link, siteName: "bakery", sitesDomain: "cencori.app", title: "Bakery" }, fetcher);
    expect(url).toBe("https://bakery.cencori.app/#quality-signin=qls_two");
    const sent = calls.filter((call) => !call.url.endsWith("/oauth/apps/token")).map((call) => `${call.method} ${new URL(call.url).pathname}`);
    expect(sent).toEqual([
      `POST /api/v1/partner/teams/${USER}/projects/${TASK}/members/${USER}/embed/launch`,
      `PUT /api/v1/partner/teams/${USER}`,
      `PUT /api/v1/partner/teams/${USER}/members`,
      `PUT /api/v1/partner/teams/${USER}/projects/${TASK}`,
      `POST /api/v1/partner/teams/${USER}/projects/${TASK}/members/${USER}/embed/launch`,
    ]);
  });

  it("refuses a link Quality made for another site", async () => {
    const { qualitySignInUrl, QualityError } = await import("@/lib/tensor-quality");
    const { fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      "/embed/launch": () => Response.json({ url: "https://elsewhere.test/#quality-signin=qls_x" }),
    });
    const link = { mode: "members" as const, site_id: "qs_live_abc", task_id: TASK, user_id: USER };
    await expect(
      qualitySignInUrl({} as never, config, { link, siteName: "bakery", sitesDomain: "cencori.app", title: "Bakery" }, fetcher),
    ).rejects.toThrow(QualityError);
  });

  it("brings a team's members to Quality with their roles, so they too land signed in", async () => {
    const { syncQualityTeam } = await import("@/lib/tensor-quality");
    const MEMBER = "33333333-3333-4333-8333-333333333333";
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      [`/teams/${USER}/members`]: () => Response.json({ members: [] }),
      [`/teams/${USER}`]: () => Response.json({ id: USER }),
    });
    await syncQualityTeam(teamOf([{ role: "admin", user_id: MEMBER }]), config, USER, fetcher);
    const members = JSON.parse(calls.find((call) => call.url.endsWith("/members"))?.body ?? "{}").members;
    expect(members.map((member: { id: string; role: string }) => [member.id, member.role])).toEqual([
      [USER, "owner"],
      [MEMBER, "admin"],
    ]);
  });

  it("brings to Quality only the people on projects with Quality on", async () => {
    // Shared tmstyles (no Quality) with someone: they must not see Portfolio's threads (Quality on).
    const { syncQualityTeam } = await import("@/lib/tensor-quality");
    const ON = "33333333-3333-4333-8333-333333333333";
    const OFF = "55555555-5555-4555-8555-555555555555";
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      [`/teams/${USER}/members`]: () => Response.json({ members: [] }),
      [`/teams/${USER}`]: () => Response.json({ id: USER }),
    });
    const people = [
      { role: "member" as const, task_id: "task-1", user_id: ON },
      { role: "member" as const, task_id: "task-2", user_id: OFF },
    ];
    await syncQualityTeam(teamOf(people), config, USER, fetcher);
    const ids = (call: { body?: string }) => JSON.parse(call.body ?? "{}").members.map((member: { id: string }) => member.id);
    expect(ids(calls.filter((call) => call.url.endsWith("/members")).at(-1) ?? {})).toEqual([USER, ON]);

    // Turning Quality on for task-2 brings its people in, before its link is kept.
    await syncQualityTeam(teamOf(people, ["task-1"]), config, USER, fetcher, "task-2");
    expect(ids(calls.filter((call) => call.url.endsWith("/members")).at(-1) ?? {})).toEqual([USER, ON, OFF]);

    // No project with Quality: only the owner.
    await syncQualityTeam(teamOf(people, []), config, USER, fetcher);
    expect(ids(calls.filter((call) => call.url.endsWith("/members")).at(-1) ?? {})).toEqual([USER]);
  });

  it("signs in whichever member opens the app, not only its owner", async () => {
    const { qualitySignInUrl } = await import("@/lib/tensor-quality");
    const MEMBER = "33333333-3333-4333-8333-333333333333";
    const { calls, fetcher } = quality({
      "/oauth/apps/token": tokenAnswer(),
      "/embed/launch": () => Response.json({ url: "https://bakery.cencori.app/#quality-signin=qls_m" }),
    });
    const link = { mode: "members" as const, site_id: "qs_live_abc", task_id: TASK, user_id: USER };
    await qualitySignInUrl(teamOf(), config, { link, memberId: MEMBER, siteName: "bakery", sitesDomain: "cencori.app", title: "Bakery" }, fetcher);
    expect(new URL(calls.find((call) => call.url.includes("/embed/launch"))?.url ?? "").pathname).toBe(
      `/api/v1/partner/teams/${USER}/projects/${TASK}/members/${MEMBER}/embed/launch`,
    );
  });
});
