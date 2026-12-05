import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * The people a business deals with, by WhatsApp number (studio_people): whoever wrote to it, bought
 * from its sites, was booked or invoiced. The owner groups them ("VIP buyers", "JSS2 parents"),
 * and Tensor writes to a group (lib/studio/broadcast.ts). When each last wrote decides how: within
 * 24 hours a message of the business's own words; after that only an approved WhatsApp template.
 */

const TABLE = "studio_people";
/** WhatsApp's free-form window is 24 hours from the person's last message; a little margin. */
export const FREE_WINDOW_MS = 23.5 * 3_600_000;
const TAG_MAX = 40;

export type Person = {
  id: string;
  project_id: string;
  phone: string;
  name: string | null;
  tags: string[];
  sources: string[];
  last_wrote_at: string | null;
  opted_out_at: string | null;
  created_at: string;
  updated_at: string;
};

export type PersonSource = "whatsapp" | "site" | "booking" | "invoice";

export const cleanTag = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().toLowerCase().slice(0, TAG_MAX) : "");

/**
 * A message that is only a STOP ("STOP.", "Stop please", "unsubscribe") or a START, never one with
 * the word inside a sentence ("can I stop by Friday?").
 */
export function stopOrStart(text: string): "stop" | "start" | null {
  const said = text.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(stop|stop please|please stop|stop it|unsubscribe|stop messages|stop all)$/.test(said)) return "stop";
  if (/^(start|start again|resubscribe)$/.test(said)) return "start";
  return null;
}

/** Whether the business can write to them now in its own words (they wrote within 24 hours). */
export function canWriteFreely(person: Pick<Person, "last_wrote_at">, now = Date.now()): boolean {
  return Boolean(person.last_wrote_at && now - Date.parse(person.last_wrote_at) < FREE_WINDOW_MS);
}

/** Keeps a person the business dealt with: their name when it is new, where they came from, when they wrote. */
export async function notePerson(
  db: Admin,
  projectId: string,
  input: { phone: string | null | undefined; name?: string | null; source: PersonSource; wrote?: boolean },
): Promise<void> {
  const phone = (input.phone ?? "").replace(/\D/g, "");
  if (phone.length < 8 || phone.length > 15) return;
  const now = new Date().toISOString();
  const name = input.name?.replace(/\s+/g, " ").trim().slice(0, 120) || null;
  const { data: existing } = await db.from(TABLE).select("id, name, sources").eq("project_id", projectId).eq("phone", phone).maybeSingle();
  if (!existing) {
    const { error } = await db.from(TABLE).insert({
      project_id: projectId,
      phone,
      name,
      sources: [input.source],
      ...(input.wrote ? { last_wrote_at: now } : {}),
    });
    // Written at the same moment by another request: carry on as an update of theirs.
    if (!error || error.code !== "23505") return;
  }
  const { data: current } = existing ? { data: existing } : await db.from(TABLE).select("id, name, sources").eq("project_id", projectId).eq("phone", phone).maybeSingle();
  const sources = new Set<string>((current?.sources as string[] | undefined) ?? []);
  sources.add(input.source);
  await db
    .from(TABLE)
    .update({
      ...(name && !current?.name ? { name } : {}),
      sources: [...sources],
      ...(input.wrote ? { last_wrote_at: now } : {}),
      updated_at: now,
    })
    .eq("project_id", projectId)
    .eq("phone", phone);
}

export async function listPeople(db: Admin, projectId: string, filter: { tag?: string; search?: string; phones?: string[]; limit?: number } = {}): Promise<Person[]> {
  let query = db.from(TABLE).select("*").eq("project_id", projectId).order("updated_at", { ascending: false }).limit(Math.min(filter.limit ?? 500, 2000));
  const tag = cleanTag(filter.tag);
  if (tag) query = query.contains("tags", [tag]);
  if (filter.phones?.length) query = query.in("phone", filter.phones.map((phone) => phone.replace(/\D/g, "")));
  // Searched in the database, before the limit, so a name is found among everyone.
  const search = (filter.search ?? "").replace(/[^\p{L}\p{N}' -]/gu, "").trim().slice(0, 60);
  if (search) {
    const digits = search.replace(/\D/g, "");
    query = digits.length >= 4 ? query.or(`name.ilike.%${search}%,phone.like.%${digits}%`) : query.ilike("name", `%${search}%`);
  }
  const { data } = await query;
  return (data ?? []) as Person[];
}

/** Puts people in a group, or takes them out. */
export async function tagPeople(db: Admin, projectId: string, phones: string[], tagInput: string, remove = false): Promise<number> {
  const tag = cleanTag(tagInput);
  if (!tag) return 0;
  const people = await listPeople(db, projectId, { phones });
  let changed = 0;
  for (const found of people) {
    let person: Person | null = found;
    // Written only if nobody changed them since they were read (updated_at is their version): two
    // groups changed at once both land, rather than one writing over the other.
    for (let attempt = 0; person && attempt < 4; attempt += 1) {
      const has = person.tags.includes(tag);
      if (has !== remove) break;
      const tags = remove ? person.tags.filter((item) => item !== tag) : [...person.tags, tag].slice(-30);
      const { data, error } = await db
        .from(TABLE)
        .update({ tags, updated_at: new Date().toISOString() })
        .eq("id", person.id)
        .eq("updated_at", person.updated_at)
        .select("id");
      if (error) break;
      if (data?.length) {
        changed += 1;
        break;
      }
      const reread: { data: unknown } = await db.from(TABLE).select("*").eq("id", person.id).maybeSingle();
      person = (reread.data as Person | null) ?? null;
    }
  }
  return changed;
}

/** "STOP": they get no more news from the business (replies to what they ask are not news). */
export async function setOptedOut(db: Admin, projectId: string, phoneInput: string, out: boolean): Promise<void> {
  const phone = phoneInput.replace(/\D/g, "");
  await notePerson(db, projectId, { phone, source: "whatsapp", wrote: true });
  await db.from(TABLE).update({ opted_out_at: out ? new Date().toISOString() : null }).eq("project_id", projectId).eq("phone", phone);
}

/** The groups a business has, with how many are in each. */
export async function groupsOf(db: Admin, projectId: string): Promise<Array<{ group: string; people: number }>> {
  const people = await listPeople(db, projectId, { limit: 2000 });
  const counts = new Map<string, number>();
  for (const person of people) for (const tag of person.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([group, count]) => ({ group, people: count }));
}
