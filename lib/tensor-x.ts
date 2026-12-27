/**
 * X (Twitter) in Tensor's connectors: a person's own account, through Cencori's own X developer app
 * (nobody shares one any more: X suspended the catalog's, February 2026). Signing in and keeping it
 * renewed is what every app with its own sign-in uses (lib/tensor-remote-connectors.ts); what it can
 * do is here, called on X's API itself, because X's own MCP server cannot post.
 *
 * X charges Cencori for each call, by what it returned, and exactly that is charged to the person's
 * turn: allowance, then credits (decided 2026-12-27). The prices are X's own (docs.x.com,
 * x-api/getting-started/pricing, read 2026-12-27); when X changes one, it changes here.
 *
 * Not here because X does not let apps like ours do it: liking, following, quoting, and answering
 * people who have not mentioned them. Nor private messages, which X began moving to end-to-end
 * encryption on 2027-01-01.
 */
import type { ConnectorOperation } from "@/lib/embedded/connector-ops";
import { safeOutboundFetch } from "@/lib/security/outbound-url";

export const X_SLUG = "twitter";
/** Its address in the catalog (connectors.mcp_url), and where its calls go. */
export const X_API = "https://api.x.com/2";
const AUTHORIZE = "https://x.com/i/oauth2/authorize";
export const X_TOKEN_ENDPOINT = `${X_API}/oauth2/token`;
const SCOPES = [
  "tweet.read", "tweet.write", "tweet.moderate.write", "users.read", "follows.read", "like.read",
  "bookmark.read", "bookmark.write", "list.read", "list.write", "mute.read", "mute.write", "media", "offline.access",
];

/** X's prices, in micro-USD: reads for each thing returned, the rest for each request. */
export const X_PRICE = {
  post: 5_000,
  user: 10_000,
  list: 5_000,
  create: 15_000,
  createWithLink: 200_000,
  /** Answering someone who mentioned them. */
  reply: 10_000,
  /** Reposting, muting. */
  interact: 15_000,
  /** Undoing: a post deleted, a repost taken back. */
  undo: 10_000,
  unmute: 5_000,
  bookmark: 5_000,
  /** Hiding a reply. */
  manage: 5_000,
  listCreate: 10_000,
  listManage: 5_000,
  trends: 10_000,
} as const;

/** Cencori's X app, once it is set (TENSOR_X_CLIENT_ID, TENSOR_X_CLIENT_SECRET). */
export function xApp(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.TENSOR_X_CLIENT_ID?.trim();
  const clientSecret = process.env.TENSOR_X_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export const isX = (url: string | null | undefined) => url === X_API;

export function xAuthorizeUrl(opts: { clientId: string; redirectUri: string; challenge: string; state: string }): string {
  const url = new URL(AUTHORIZE);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: SCOPES.join(" "),
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/** Their sign-in ended at X too, when they disconnect it. Best effort. */
export async function revokeX(token: string): Promise<void> {
  const app = xApp();
  if (!app) return;
  await fetch(`${X_API}/oauth2/revoke`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${Buffer.from(`${encodeURIComponent(app.clientId)}:${encodeURIComponent(app.clientSecret)}`).toString("base64")}` },
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------
// What it can do

/** The most of anything one call reads: each is charged. */
const MAX_READ = 50;
const FEW = 10;
const MAX_THREAD = 10;
const MAX_PICTURES = 4;
const MAX_PICTURE_BYTES = 5 * 1024 * 1024;

type Schema = Record<string, unknown>;
const text = (description: string): Schema => ({ type: "string", description });
const many = (what: string): Schema => ({ type: "integer", description: `How many (at most ${MAX_READ}). ${FEW} when left out: X charges for each ${what}, so read only what is needed.` });
const next = text("From the last answer's next, for the ones after it.");
const postId = text("The post's id, or its link.");
const who = text("Their @username. Leave out for the person's own.");
const pictures: Schema = { type: "array", maxItems: MAX_PICTURES, items: { type: "string" }, description: `Up to ${MAX_PICTURES} pictures, by their web addresses (PNG, JPEG, GIF or WebP, 5 MB each), such as the ones they sent in the conversation.` };

const op = (name: string, method: ConnectorOperation["method"], description: string, properties: Schema = {}, required: string[] = []): ConnectorOperation => ({
  name, method, path: "", description, pathParams: [], parameters: { type: "object", properties, ...(required.length ? { required } : {}) },
});

const OPERATIONS: ConnectorOperation[] = [
  op("create_post", "POST", "Post on X as them: words, up to 4 pictures, or a poll. $0.015; with a link in it, X charges $0.20, so say so before posting one. 280 characters, unless they have X Premium. To answer someone's post, reply_to (X only allows it when that person mentioned them, or on their own posts).", {
    text: text("The post, exactly as it will read."),
    pictures,
    poll: { type: "object", description: "A poll, in place of pictures.", properties: { options: { type: "array", minItems: 2, maxItems: 4, items: { type: "string" }, description: "2 to 4 answers, 25 characters each." }, hours: { type: "number", description: "How long it runs; 24 when left out, a week at most." } }, required: ["options"] },
    reply_to: text("The id or link of the post it answers."),
    who_can_reply: { type: "string", enum: ["everyone", "following", "mentioned", "verified"], description: "Everyone when left out." },
  }),
  op("create_thread", "POST", `Post a thread as them: 2 to ${MAX_THREAD} posts, one under another. $0.015 for each post, $0.20 for each with a link in it.`, {
    posts: { type: "array", minItems: 2, maxItems: MAX_THREAD, items: { type: "string" }, description: "Each post, in order, exactly as it will read." },
    pictures: { ...pictures, description: `${pictures.description as string} They go on the first post.` },
  }, ["posts"]),
  op("delete_post", "DELETE", "Delete one of their posts. It cannot be brought back. $0.01.", { post: postId }, ["post"]),
  op("repost", "POST", "Repost someone's post as them. $0.015.", { post: postId }, ["post"]),
  op("undo_repost", "POST", "Take back a repost of theirs. $0.01.", { post: postId }, ["post"]),
  op("hide_reply", "POST", "Hide a reply under one of their posts, or show it again. $0.005.", { post: text("The reply's id or link."), hidden: { type: "boolean", description: "false shows it again." } }, ["post"]),
  op("my_profile", "GET", "Their own X profile: name, bio, followers, how many posts. $0.01."),
  op("find_person", "GET", "Someone's X profile, by their @username. $0.01.", { username: text("Their @username.") }, ["username"]),
  op("search_people", "GET", "People on X matching some words. $0.01 each.", { words: text("A name, or what they do."), count: many("person"), next }, ["words"]),
  op("read_posts", "GET", "Their latest posts, or someone else's, newest first, with how each is doing (likes, reposts, replies, views). $0.005 each.", { username: who, count: many("post"), replies: { type: "boolean", description: "true to have their replies and reposts too." }, next }),
  op("read_timeline", "GET", "Their home timeline: the latest from the people they follow. About $0.015 each, with who wrote it.", { count: many("post"), next }),
  op("read_mentions", "GET", "The latest posts mentioning them. About $0.015 each, with who wrote it.", { count: many("post"), next }),
  op("search_posts", "GET", "Posts from the last 7 days matching a search, by anyone. X's own search words work: from:name, \"exact words\", -word, lang:en, min_likes:10. About $0.015 each, with who wrote it.", { search: text("What to look for."), latest: { type: "boolean", description: "true for the newest first, not the most relevant." }, count: many("post"), next }, ["search"]),
  op("read_post", "GET", "One post, with how it is doing. About $0.015.", { post: postId }, ["post"]),
  op("read_replies", "GET", "Replies to a post from the last 7 days. About $0.015 each, with who wrote it.", { post: postId, count: many("reply"), next }, ["post"]),
  op("post_stats", "GET", "How their own posts from the last 30 days are doing in detail: views, engagements, profile visits, link clicks. $0.005 each.", { posts: { type: "array", maxItems: MAX_READ, items: { type: "string" }, description: "The posts' ids or links." } }, ["posts"]),
  op("read_followers", "GET", "Who follows them, or someone else, newest first. $0.01 each.", { username: who, count: many("person"), next }),
  op("read_following", "GET", "Who they, or someone else, follow. $0.01 each.", { username: who, count: many("person"), next }),
  op("read_liked", "GET", "Posts they liked, newest first. About $0.015 each.", { count: many("post"), next }),
  op("read_bookmarks", "GET", "Posts they bookmarked. About $0.015 each.", { count: many("post"), next }),
  op("bookmark", "POST", "Bookmark a post for them; only they see it. $0.005.", { post: postId }, ["post"]),
  op("remove_bookmark", "POST", "Take a post out of their bookmarks. $0.005.", { post: postId }, ["post"]),
  op("mute", "POST", "Mute someone for them; the person is not told. $0.015.", { username: text("Their @username.") }, ["username"]),
  op("unmute", "POST", "Unmute someone for them. $0.005.", { username: text("Their @username.") }, ["username"]),
  op("read_lists", "GET", "The lists they made. $0.005 each.", { next }),
  op("read_list", "GET", "The latest posts from a list. About $0.015 each.", { list: text("The list's id."), count: many("post"), next }, ["list"]),
  op("create_list", "POST", "Make a list for them, private unless they say otherwise. $0.01.", { name: text("Its name, 25 characters at most."), description: text("What it is for, 100 characters at most."), public: { type: "boolean", description: "true for anyone to see it." } }, ["name"]),
  op("add_to_list", "POST", "Put someone on one of their lists. $0.005.", { list: text("The list's id."), username: text("Their @username.") }, ["list", "username"]),
  op("remove_from_list", "POST", "Take someone off one of their lists. $0.005.", { list: text("The list's id."), username: text("Their @username.") }, ["list", "username"]),
  op("read_trends", "GET", "What is trending for them on X now. $0.01."),
];

export const xOperations = (): ConnectorOperation[] => OPERATIONS;

/** What others can see, done as them: never without their yes. */
export const X_ASKS_FIRST = ["create_post", "create_thread", "delete_post", "repost", "hide_reply"];

/** What Tensor is told with X's actions. */
export const X_ABOUT =
  "Each action's price is what X charges, and it comes off their allowance, then their credits. Say what it will cost before a post with a link, or before reading more than 25 of anything. X does not let any app like this one like, follow, quote, or reply to someone who has not mentioned them; and private messages are not here. Say so plainly if asked, and offer what can be done.";

// ---------------------------------------------------------------------------------------------
// Before it is done

const LINK = /\bhttps?:\/\/\S+|(?<![@\w.])(?:[a-z0-9-]+\.)+(?:com|org|net|io|app|dev|ai|co|ng|xyz|me|gg|tv|info|biz|shop|store|site|online|tech|africa|uk|us|ca|eu|de|fr|za|ke|gh|in|ly|to|so|sh|fm)\b(?:\/\S*)?/gi;
export const hasLink = (value: string) => new RegExp(LINK.source, "i").test(value);

/** Its length as X counts it: a link is 23 whatever its length, an emoji or CJK letter is 2. */
export function xLength(value: string): number {
  const links = value.match(LINK)?.length ?? 0;
  let count = links * 23;
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  for (const { segment } of segments.segment(value.replace(LINK, "").normalize("NFC"))) {
    count += /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(segment) ? 2 : [...segment].reduce((sum, letter) => sum + (narrow(letter.codePointAt(0)!) ? 1 : 2), 0);
  }
  return count;
}
const narrow = (code: number) => code <= 0x10ff || (code >= 0x2000 && code <= 0x200d) || (code >= 0x2010 && code <= 0x201f) || (code >= 0x2032 && code <= 0x2037);

const words = (value: unknown) => (typeof value === "string" ? value.trim() : "");
const list = (value: unknown) => (Array.isArray(value) ? value.map(words).filter(Boolean) : []);
const dollars = (micro: number) => `$${(micro / 1_000_000).toFixed(3).replace(/0$/, "")}`;

const postPrice = (value: string, reply = false) => (reply ? X_PRICE.reply : hasLink(value) ? X_PRICE.createWithLink : X_PRICE.create);

/**
 * Before they are asked: what is wrong with it, or what they are to be shown (every word of it, and
 * its price). A yes to something X then refuses is worse than none.
 */
export function beforeX(action: string, input: Record<string, unknown>): { problem: string } | { note: string } {
  if (action === "create_post") {
    const post = words(input.text);
    const shots = list(input.pictures);
    const poll = input.poll as { options?: unknown } | undefined;
    if (!post && !shots.length) return { problem: "There is nothing to post: give its text, or a picture." };
    if (poll && shots.length) return { problem: "X takes pictures or a poll in a post, not both." };
    if (poll && (list(poll.options).length < 2 || list(poll.options).length > 4 || list(poll.options).some((one) => one.length > 25))) return { problem: "A poll takes 2 to 4 answers of at most 25 characters each." };
    if (!post && poll) return { problem: "A poll needs its question as the text." };
    if (input.reply_to && !idOf(input.reply_to)) return { problem: "reply_to is a post's id or its link." };
    return { note: `Show them the post word for word${shots.length ? ", and which pictures go with it" : ""}, say it costs ${dollars(postPrice(post, Boolean(input.reply_to)))}${hasLink(post) && !input.reply_to ? " (X charges more for a link)" : ""}, and ask.${tooLong([post])}` };
  }
  if (action === "create_thread") {
    const posts = list(input.posts);
    if (posts.length < 2 || posts.length > MAX_THREAD) return { problem: `A thread is 2 to ${MAX_THREAD} posts.` };
    return { note: `Show them every post of the thread word for word, in order, say it costs ${dollars(posts.reduce((sum, one) => sum + postPrice(one), 0))} in all, and ask.${tooLong(posts)}` };
  }
  if (!idOf(input.post)) return { problem: "Give the post's id, or its link." };
  return { note: "Say plainly what it will do and to which post, and ask." };
}

function tooLong(posts: string[]): string {
  const over = posts.map((one, index) => ({ at: index + 1, length: xLength(one) })).filter((one) => one.length > 280);
  if (!over.length) return "";
  return ` ${posts.length > 1 ? `Post ${over.map((one) => `${one.at} (${one.length})`).join(", ")}` : `It is ${over[0]!.length} characters, which`} is over the 280 X allows without X Premium: unless they have it, shorten it first.`;
}

/** A post's id, given as it or as the post's link. */
export function idOf(value: unknown): string | null {
  const given = typeof value === "number" ? String(value) : words(value);
  return /^\d{1,19}$/.test(given) ? given : (/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d{1,19})/i.exec(given)?.[1] ?? null);
}

function handleOf(value: unknown): string | null {
  const name = words(value).replace(/^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\//i, "").replace(/^@/, "").split(/[/?]/)[0]!;
  return /^\w{1,15}$/.test(name) ? name : null;
}

// ---------------------------------------------------------------------------------------------
// Doing it

/** X said no, or could not be reached: what the person is to know. */
class XError extends Error {}
class XUnauthorized extends Error {
  readonly httpStatus = 401;
}

type Json = Record<string, unknown>;
type Answer = { data?: unknown; includes?: { users?: Json[] }; meta?: { next_token?: string; result_count?: number } };
export type XAccount = { id: string; username: string };
type Context = {
  /** Their sign-in: renewed when X turns it away. */
  token: (force: boolean) => Promise<string>;
  /** What X charged, taken from their allowance as it happens: a call that then fails is charged still, as X did. */
  charge: (microUsd: number) => Promise<void>;
  /** Their own account, kept with the connection once it is known. */
  account: XAccount | null;
  keepAccount: (account: XAccount) => Promise<void>;
  userId: string;
};

async function call(context: Context, method: string, path: string, opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<Answer> {
  const url = new URL(`${X_API}${path}`);
  for (const [key, value] of Object.entries(opts.query ?? {})) if (value !== undefined && value !== "") url.searchParams.set(key, String(value));
  const send = async (force: boolean) =>
    fetch(url, {
      method,
      headers: { Authorization: `Bearer ${await context.token(force)}`, ...(opts.body ? { "Content-Type": "application/json" } : {}) },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  let response = await send(false);
  if (response.status === 401) response = await send(true);
  const body = (await response.json().catch(() => null)) as (Answer & { title?: string; detail?: string; errors?: Array<{ detail?: string; message?: string }> }) | null;
  if (response.ok) {
    // Asked for one thing that is not there: X answers well, with an error and no data.
    if (body?.data === undefined && body?.errors?.length) throw new XError(body.errors[0]?.detail ?? "X has nothing by that.");
    return body ?? {};
  }
  if (response.status === 401) throw new XUnauthorized("signed out");
  if (response.status === 402) {
    // Ours to fix: every person's X stops until the balance is topped up.
    console.error("[Tensor X] X has stopped answering: Cencori's X credit is used up or its spending limit reached (console.x.com)");
    throw new XError("X can't be used through Tensor for the moment. It is on Tensor's side, not theirs, and nothing was done; try again later.");
  }
  if (response.status === 429) {
    const wait = Number(response.headers.get("retry-after"));
    throw new XError(`X says too much was asked too quickly.${wait > 0 ? ` It can be tried again in about ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.` : " Try again in a while."}`);
  }
  if (response.status >= 500) throw new XError("X is not answering just now.");
  const why = body?.errors?.map((one) => one.detail ?? one.message).find(Boolean) ?? body?.detail ?? body?.title ?? `refused (${response.status})`;
  throw new XError(`X refused this and did not do it. Its reason: ${String(why).slice(0, 400)}`);
}

/** What each person was charged for reading today: X charges for the same thing once a day (UTC). */
const readToday = new Map<string, { day: string; ids: Set<string> }>();

/** What reading these costs now: only what they have not read today already. */
export function readingCost(userId: string, items: Array<{ kind: "post" | "user" | "list"; id: string }>, now = new Date()): number {
  const day = now.toISOString().slice(0, 10);
  let mine = readToday.get(userId);
  if (!mine || mine.day !== day) {
    // Yesterday's are gone for everyone.
    for (const [one, kept] of readToday) if (kept.day !== day) readToday.delete(one);
    mine = { day, ids: new Set() };
    readToday.set(userId, mine);
  }
  let cost = 0;
  for (const { kind, id } of items) {
    const key = `${kind}:${id}`;
    if (mine.ids.has(key)) continue;
    mine.ids.add(key);
    cost += X_PRICE[kind];
  }
  return cost;
}

const arrayOf = (data: unknown): Json[] => (Array.isArray(data) ? (data as Json[]) : data && typeof data === "object" ? [data as Json] : []);

async function chargeRead(context: Context, answer: Answer, kind: "post" | "user" | "list") {
  const items = [
    ...arrayOf(answer.data).map((one) => ({ kind, id: String(one.id) })),
    // Who wrote each, asked for with it.
    ...(answer.includes?.users ?? []).map((one) => ({ kind: "user" as const, id: String(one.id) })),
  ];
  await context.charge(readingCost(context.userId, items));
}

const POST_FIELDS = "created_at,public_metrics,note_post,conversation_id,entities";
const USER_FIELDS = "description,public_metrics,verified,created_at,location,url";

function personOf(user: Json): Json {
  const counts = (user.public_metrics ?? {}) as Json;
  return {
    username: `@${user.username as string}`,
    name: user.name,
    ...(user.description ? { bio: user.description } : {}),
    ...(user.location ? { location: user.location } : {}),
    ...(user.verified ? { verified: true } : {}),
    ...(counts.followers_count !== undefined ? { followers: counts.followers_count, following: counts.following_count, posts: counts.tweet_count ?? counts.post_count } : {}),
    link: `https://x.com/${user.username as string}`,
  };
}

export function postOf(post: Json, users: Map<string, Json>, own: XAccount | null): Json {
  const counts = (post.public_metrics ?? {}) as Json;
  const inside = (post.non_public_metrics ?? {}) as Json;
  const author = users.get(String(post.author_id)) as { username?: string; name?: string } | undefined;
  const username = author?.username ?? (own && (!post.author_id || post.author_id === own.id) ? own.username : undefined);
  // Its links as they really are, not X's shortened ones.
  let body = String((post.note_post as { text?: string } | undefined)?.text ?? post.text ?? "");
  for (const link of ((post.entities as { urls?: Array<{ url?: string; expanded_url?: string }> } | undefined)?.urls ?? [])) if (link.url && link.expanded_url) body = body.replaceAll(link.url, link.expanded_url);
  return {
    id: post.id,
    ...(username ? { by: author?.name ? `${author.name} (@${username})` : `@${username}` } : {}),
    text: body,
    at: post.created_at,
    likes: counts.like_count,
    reposts: counts.retweet_count ?? counts.repost_count,
    replies: counts.reply_count,
    quotes: counts.quote_count,
    views: counts.impression_count,
    ...(inside.engagements !== undefined ? { engagements: inside.engagements } : {}),
    ...(inside.user_profile_clicks !== undefined ? { profile_visits: inside.user_profile_clicks } : {}),
    ...(inside.url_link_clicks !== undefined ? { link_clicks: inside.url_link_clicks } : {}),
    link: `https://x.com/${username ?? "i"}/status/${post.id as string}`,
  };
}

function postsFrom(answer: Answer, own: XAccount | null): Json {
  const users = new Map((answer.includes?.users ?? []).map((one) => [String(one.id), one]));
  return { posts: arrayOf(answer.data).map((one) => postOf(one, users, own)), ...(answer.meta?.next_token ? { next: answer.meta.next_token } : {}) };
}

async function me(context: Context): Promise<XAccount> {
  if (context.account) return context.account;
  const answer = await call(context, "GET", "/users/me");
  await chargeRead(context, answer, "user");
  const user = answer.data as { id: string; username: string };
  context.account = { id: user.id, username: user.username };
  await context.keepAccount(context.account);
  return context.account;
}

async function person(context: Context, value: unknown, fields?: string): Promise<Json & { id: string }> {
  const username = handleOf(value);
  if (!username) throw new XError("Give their @username.");
  const answer = await call(context, "GET", `/users/by/username/${username}`, { query: { "user.fields": fields } });
  await chargeRead(context, answer, "user");
  return answer.data as Json & { id: string };
}

/** Theirs, or the account named. */
async function theirs(context: Context, value: unknown): Promise<string> {
  const mine = await me(context);
  const username = handleOf(value);
  return !words(value) || username?.toLowerCase() === mine.username.toLowerCase() ? mine.id : (await person(context, value)).id;
}

function countOf(value: unknown, least: number): number {
  const asked = Math.floor(Number(value));
  return Math.max(least, Math.min(MAX_READ, asked > 0 ? asked : FEW));
}

function needId(value: unknown, what = "the post's id, or its link"): string {
  const id = idOf(value);
  if (!id) throw new XError(`Give ${what}.`);
  return id;
}

const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The picture's kind, by its first bytes: never by what its address says. */
export function pictureKind(bytes: Uint8Array): string | null {
  const start = Buffer.from(bytes.subarray(0, 12)).toString("latin1");
  if (start.startsWith("\x89PNG")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF8")) return "image/gif";
  if (start.startsWith("RIFF") && start.slice(8) === "WEBP") return "image/webp";
  return null;
}

async function putPicture(context: Context, address: string): Promise<string> {
  const response = await safeOutboundFetch(address, { signal: AbortSignal.timeout(20_000) }, { maxRedirects: 3 }).catch(() => null);
  if (!response?.ok) throw new XError("A picture could not be opened, so nothing was posted. Check its address.");
  if (Number(response.headers.get("content-length") ?? 0) > MAX_PICTURE_BYTES) throw new XError("A picture is over the 5 MB X takes, so nothing was posted.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_PICTURE_BYTES) throw new XError("A picture is over the 5 MB X takes, so nothing was posted.");
  const kind = pictureKind(bytes);
  if (!kind || !PICTURES.has(kind)) throw new XError("X takes PNG, JPEG, GIF and WebP pictures, so nothing was posted.");
  const answer = await call(context, "POST", "/media/upload", { body: { media: Buffer.from(bytes).toString("base64"), media_category: kind === "image/gif" ? "tweet_gif" : "tweet_image" } });
  const id = (answer.data as { id?: string } | undefined)?.id;
  if (!id) throw new XError("X did not take a picture, so nothing was posted.");
  return id;
}

async function putPictures(context: Context, value: unknown): Promise<string[]> {
  const addresses = list(value);
  if (addresses.length > MAX_PICTURES) throw new XError(`X takes at most ${MAX_PICTURES} pictures in a post.`);
  return Promise.all(addresses.map((address) => putPicture(context, address)));
}

const WHO_REPLIES: Record<string, string> = { following: "following", mentioned: "mentionedUsers", verified: "verified" };

async function post(context: Context, body: Json, price: number): Promise<string> {
  const answer = await call(context, "POST", "/tweets", { body });
  await context.charge(price);
  return (answer.data as { id: string }).id;
}

async function run(context: Context, action: string, input: Record<string, unknown>): Promise<unknown> {
  const read = async (path: string, query: Record<string, string | number | undefined>, kind: "post" | "user" | "list" = "post", page = "pagination_token") => {
    const answer = await call(context, "GET", path, { query: { ...query, [page]: words(input.next) || undefined } });
    await chargeRead(context, answer, kind);
    return answer;
  };
  const posts = (least: number) => ({ max_results: countOf(input.count, least), "post.fields": POST_FIELDS, expansions: "author_id", "user.fields": "username,name" });
  const people = (answer: Answer) => ({ people: arrayOf(answer.data).map(personOf), ...(answer.meta?.next_token ? { next: answer.meta.next_token } : {}) });

  switch (action) {
    case "create_post": {
      const checked = beforeX(action, input);
      if ("problem" in checked) throw new XError(checked.problem);
      const mine = await me(context);
      const said = words(input.text);
      const media = await putPictures(context, input.pictures);
      const poll = input.poll as { options?: unknown; hours?: unknown } | undefined;
      const reply = input.reply_to ? needId(input.reply_to) : null;
      const settings = WHO_REPLIES[words(input.who_can_reply)];
      const id = await post(context, {
        ...(said ? { text: said } : {}),
        ...(media.length ? { media: { media_ids: media } } : {}),
        ...(poll ? { poll: { options: list(poll.options), duration_minutes: Math.max(5, Math.min(10_080, Math.round((Number(poll.hours) || 24) * 60))) } } : {}),
        ...(reply ? { reply: { in_reply_to_tweet_id: reply } } : {}),
        ...(settings ? { reply_settings: settings } : {}),
      }, postPrice(said, Boolean(reply)));
      return { posted: true, id, link: `https://x.com/${mine.username}/status/${id}` };
    }
    case "create_thread": {
      const checked = beforeX(action, input);
      if ("problem" in checked) throw new XError(checked.problem);
      const mine = await me(context);
      const media = await putPictures(context, input.pictures);
      const wanted = list(input.posts);
      const done: string[] = [];
      const links = () => done.map((id) => `https://x.com/${mine.username}/status/${id}`);
      for (const [index, said] of wanted.entries()) {
        try {
          done.push(await post(context, { text: said, ...(index === 0 && media.length ? { media: { media_ids: media } } : {}), ...(index ? { reply: { in_reply_to_tweet_id: done.at(-1)! } } : {}) }, postPrice(said)));
        } catch (error) {
          if (!done.length) throw error;
          // Part of it is up: said as that, never as done or as nothing.
          return { posted: false, problem: `Only the first ${done.length} of ${wanted.length} posts went up. ${error instanceof XError ? error.message : "X stopped answering."}`, up_now: links(), still_to_post: wanted.slice(done.length), note: "Tell them exactly this. The rest can go on as replies to the last one that is up, or those that are up can be deleted: ask which." };
        }
      }
      return { posted: true, posts: links() };
    }
    case "delete_post": {
      const answer = await call(context, "DELETE", `/tweets/${needId(input.post)}`);
      await context.charge(X_PRICE.undo);
      if ((answer.data as { deleted?: boolean } | undefined)?.deleted === false) throw new XError("X did not delete it.");
      return { deleted: true };
    }
    case "repost":
      await call(context, "POST", `/users/${(await me(context)).id}/retweets`, { body: { tweet_id: needId(input.post) } });
      await context.charge(X_PRICE.interact);
      return { reposted: true };
    case "undo_repost":
      await call(context, "DELETE", `/users/${(await me(context)).id}/retweets/${needId(input.post)}`);
      await context.charge(X_PRICE.undo);
      return { reposted: false };
    case "hide_reply": {
      const hidden = input.hidden !== false;
      await call(context, "PUT", `/tweets/${needId(input.post)}/hidden`, { body: { hidden } });
      await context.charge(X_PRICE.manage);
      return { hidden };
    }
    case "my_profile": {
      const answer = await call(context, "GET", "/users/me", { query: { "user.fields": USER_FIELDS } });
      await chargeRead(context, answer, "user");
      return personOf(answer.data as Json);
    }
    case "find_person":
      return personOf(await person(context, input.username, USER_FIELDS));
    case "search_people":
      return people(await read("/users/search", { query: words(input.words).slice(0, 50), max_results: countOf(input.count, 1), "user.fields": USER_FIELDS }, "user", "next_token"));
    case "read_posts": {
      const id = await theirs(context, input.username);
      const mine = context.account!;
      const own = id === mine.id ? mine : { id, username: handleOf(input.username) ?? "i" };
      const answer = await read(`/users/${id}/tweets`, { max_results: countOf(input.count, 5), "post.fields": POST_FIELDS, ...(input.replies === true ? {} : { exclude: "replies,retweets" }) });
      return postsFrom(answer, own);
    }
    case "read_timeline":
      return postsFrom(await read(`/users/${(await me(context)).id}/timelines/reverse_chronological`, posts(1)), context.account);
    case "read_mentions":
      return postsFrom(await read(`/users/${(await me(context)).id}/mentions`, posts(5)), context.account);
    case "search_posts":
      if (!words(input.search)) throw new XError("Say what to look for.");
      return postsFrom(await read("/tweets/search/recent", { query: words(input.search).slice(0, 512), ...posts(10), sort_order: input.latest === true ? "recency" : "relevancy" }, "post", "next_token"), context.account);
    case "read_post":
      return (postsFrom(await read(`/tweets/${needId(input.post)}`, { ...posts(1), max_results: undefined }), context.account).posts as Json[])[0];
    case "read_replies":
      return postsFrom(await read("/tweets/search/recent", { query: `conversation_id:${needId(input.post)}`, ...posts(10) }, "post", "next_token"), context.account);
    case "post_stats": {
      const ids = (Array.isArray(input.posts) ? input.posts : [input.posts]).map(idOf).filter((id): id is string => Boolean(id)).slice(0, MAX_READ);
      if (!ids.length) throw new XError("Give the posts' ids or links.");
      const mine = await me(context);
      return postsFrom(await read("/tweets", { ids: ids.join(","), "post.fields": `${POST_FIELDS},non_public_metrics` }), mine);
    }
    case "read_followers":
    case "read_following":
      return people(await read(`/users/${await theirs(context, input.username)}/${action === "read_followers" ? "followers" : "following"}`, { max_results: countOf(input.count, 1), "user.fields": USER_FIELDS }, "user"));
    case "read_liked":
      return postsFrom(await read(`/users/${(await me(context)).id}/liked_tweets`, posts(5)), context.account);
    case "read_bookmarks":
      return postsFrom(await read(`/users/${(await me(context)).id}/bookmarks`, posts(1)), context.account);
    case "bookmark":
      await call(context, "POST", `/users/${(await me(context)).id}/bookmarks`, { body: { tweet_id: needId(input.post) } });
      await context.charge(X_PRICE.bookmark);
      return { bookmarked: true };
    case "remove_bookmark":
      await call(context, "DELETE", `/users/${(await me(context)).id}/bookmarks/${needId(input.post)}`);
      await context.charge(X_PRICE.bookmark);
      return { bookmarked: false };
    case "mute":
      await call(context, "POST", `/users/${(await me(context)).id}/muting`, { body: { target_user_id: (await person(context, input.username)).id } });
      await context.charge(X_PRICE.interact);
      return { muted: true };
    case "unmute":
      await call(context, "DELETE", `/users/${(await me(context)).id}/muting/${(await person(context, input.username)).id}`);
      await context.charge(X_PRICE.unmute);
      return { muted: false };
    case "read_lists": {
      const answer = await read(`/users/${(await me(context)).id}/owned_lists`, { max_results: MAX_READ, "list.fields": "description,member_count,private" }, "list");
      return { lists: arrayOf(answer.data), ...(answer.meta?.next_token ? { next: answer.meta.next_token } : {}) };
    }
    case "read_list":
      return postsFrom(await read(`/lists/${needId(input.list, "the list's id")}/tweets`, posts(1)), context.account);
    case "create_list": {
      const answer = await call(context, "POST", "/lists", { body: { name: words(input.name).slice(0, 25), ...(words(input.description) ? { description: words(input.description).slice(0, 100) } : {}), private: input.public !== true } });
      await context.charge(X_PRICE.listCreate);
      return { created: true, list: (answer.data as Json).id, name: (answer.data as Json).name };
    }
    case "add_to_list":
    case "remove_from_list": {
      const id = needId(input.list, "the list's id");
      const member = (await person(context, input.username)).id;
      if (action === "add_to_list") await call(context, "POST", `/lists/${id}/members`, { body: { user_id: member } });
      else await call(context, "DELETE", `/lists/${id}/members/${member}`);
      await context.charge(X_PRICE.listManage);
      return { on_list: action === "add_to_list" };
    }
    case "read_trends": {
      const answer = await call(context, "GET", "/users/personalized_trends", { query: { "personalized_trend.fields": "category,post_count,trend_name,trending_since" } });
      await context.charge(X_PRICE.trends);
      return { trends: arrayOf(answer.data) };
    }
    default:
      throw new XError(`X has no action called ${action}.`);
  }
}

/** Does one action on X as them. `signedOut`: X has ended their sign-in. */
export async function runX(context: Context, action: string, input: Record<string, unknown>): Promise<{ ok: true; data: unknown } | { ok: false; error: string; signedOut?: true }> {
  try {
    return { ok: true, data: await run(context, action, input) };
  } catch (error) {
    if (error instanceof XError) return { ok: false, error: error.message };
    if (error instanceof XUnauthorized || (error instanceof Error && error.message === "signed_out")) return { ok: false, error: "signed_out", signedOut: true };
    console.error("[Tensor X] An action failed", { action, why: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
    // The line dropped as it was being posted: it may be up.
    const unsure = action.startsWith("create_") || action === "repost";
    return { ok: false, error: unsure ? "X did not answer, so it may or may not have gone up. Look at their latest posts (read_posts) before trying again, so it is not posted twice." : "X did not answer. Try again in a moment." };
  }
}
