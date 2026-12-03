import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { fetchWebResource } from "@/lib/web/fetch";
import { extractWebDocument } from "@/lib/web/html";
import { liveWebSearch, takeWebSearchSlot } from "@/lib/web/live-search";
import { WEB_PRICES_USD } from "@/lib/web/pricing";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * The web as Tensor's chats read it: a search, and a page. Used by plain chats
 * (app/api/tensor/chats/[chatId]/messages) and by Tensor talking in a Dayroom room with no project
 * (lib/tensor-room-chat.ts).
 */

/** Results a search gives Tensor. */
const SEARCH_RESULTS = 6;
/** Longest page text Tensor reads. */
const PAGE_TEXT_MAX = 12_000;

/**
 * One search of the live web, for Tensor to read. Billed like a model call, against the account's
 * month: Cencori Web's price per search, recorded on this turn. A search that fails costs nothing,
 * and an account searching faster than its per-minute allowance is told to wait.
 */
export async function searchTheWeb(
  admin: Admin,
  userId: string,
  turnKey: string,
  number: number,
  query: string,
): Promise<unknown> {
  const slot = await takeWebSearchSlot(`tensor-chat:${userId}`, "free").catch(() => ({ allowed: true }));
  if (!slot.allowed) return { error: "Too many searches this minute. Answer from what you know, and say so." };
  let results: Awaited<ReturnType<typeof liveWebSearch>>;
  try {
    results = await liveWebSearch(query, { limit: SEARCH_RESULTS });
  } catch (error) {
    console.error("[Tensor Chats] A web search failed", error);
    return { error: "The search did not work. Answer from what you know, and say so." };
  }
  const { error } = await admin.rpc("basecode_record_gateway_usage", {
    p_user_id: userId,
    p_gateway_request_id: `${turnKey}:search:${number}`,
    p_cost_microusd: Math.round(WEB_PRICES_USD["web/search"] * 1_000_000),
  });
  if (error) console.error("[Tensor Chats] Recording a web search failed", error);
  return {
    query,
    results: results.map((result) => ({
      title: result.title,
      url: result.canonicalUrl || result.url,
      snippet: result.snippet,
      published: result.publishedAt,
    })),
  };
}

/**
 * One web page, read for Tensor: its title and text, cut to a length it can use. Billed like a
 * search, at Cencori Web's price for a fetch; a page that cannot be read costs nothing.
 */
export async function readPage(
  admin: Admin,
  userId: string,
  turnKey: string,
  number: number,
  url: string,
): Promise<{ title: string; url: string; content: string } | { error: string }> {
  let document: ReturnType<typeof extractWebDocument>;
  try {
    const resource = await fetchWebResource(url, { timeoutMs: 15_000, maxBytes: 2 * 1024 * 1024 });
    document = extractWebDocument(resource);
  } catch (error) {
    console.error("[Tensor Chats] Reading a page failed", error);
    return { error: "That page could not be read (it may block readers, need a sign-in, or not be a web page). Say so." };
  }
  const { error } = await admin.rpc("basecode_record_gateway_usage", {
    p_user_id: userId,
    p_gateway_request_id: `${turnKey}:read:${number}`,
    p_cost_microusd: Math.round(WEB_PRICES_USD["web/fetch"] * 1_000_000),
  });
  if (error) console.error("[Tensor Chats] Recording a page read failed", error);
  const content = document.content.length > PAGE_TEXT_MAX ? `${document.content.slice(0, PAGE_TEXT_MAX)}\n\n[The rest of the page is not shown.]` : document.content;
  return { title: document.title || document.canonicalUrl, url: document.canonicalUrl || url, content };
}
