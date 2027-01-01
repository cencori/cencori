import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const said: Array<{ chatId: string; content: string; role: string }> = [];
vi.mock("@/lib/tensor-chats", () => ({ addPlainMessage: async (_: unknown, message: { chatId: string; content: string; role: string }) => void said.push(message) }));
vi.mock("@/lib/tensor-chat-reads", () => ({ glanceChats: async (_: unknown, __: string, ids: string[]) => new Map(ids.map((id) => [id, { last: { text: "Found three papers", at: "2026-12-28T10:00:00Z", fromBot: true }, unread: 2 }])) }));

const picked = vi.fn<(name: string) => Promise<string | null>>(async () => null);
vi.mock("@/lib/tensor-channel-icon-pick", () => ({ iconFor: (name: string) => picked(name) }));

const { channelNote, channelOf, cleanChannelIcon, cleanChannelName, cleanChannelRole, findChannel, listChannels, makeChannel } = await import("@/lib/tensor-chat-channels");

type Row = { id: string; title: string; channel_icon: string | null; created_at: string; updated_at: string; user_id: string };

/** Their chats, as a table that answers the two things asked of it. */
function table(rows: Row[] = []) {
  const from = () => {
    let theirs = "";
    const read = {
      select: () => read, not: () => read, is: () => read, order: () => read,
      eq: (_: string, value: string) => ((theirs = value), read),
      limit: async () => ({ data: rows.filter((row) => row.user_id === theirs && row.channel_icon), error: null }),
      insert: (row: Partial<Row>) => ({
        select: () => ({
          single: async () => {
            const made = { id: `c${rows.length}`, created_at: "2026-12-28T10:00:00Z", updated_at: "2026-12-28T10:00:00Z", ...row } as Row;
            rows.push(made);
            return { data: made, error: null };
          },
        }),
      }),
    };
    return read;
  };
  return { rows, admin: { from } as never };
}

describe("a channel's name and icon", () => {
  it("keeps a plain name, without the # some put before it", () => {
    expect(cleanChannelName("  # Thesis\n research ")).toBe("Thesis research");
    expect(cleanChannelName("   ")).toBeNull();
    expect(cleanChannelName(7)).toBeNull();
    expect([...cleanChannelName("🧪".repeat(60))!]).toHaveLength(40);
  });
  it("takes one emoji, however it is made up, and nothing else", () => {
    for (const icon of ["🧪", "👩🏽‍🔬", "🇳🇬", "❤️"]) expect(cleanChannelIcon(icon)).toBe(icon);
    for (const not of ["", "a", "7", "🧪🧪", "<b>", null]) expect(cleanChannelIcon(not)).toBeNull();
  });
  it("keeps a role in their words, and takes it away when it is empty", () => {
    expect(cleanChannelRole("  Keep my   invoices.\n\n\n\nBe strict. ")).toBe("Keep my invoices.\n\nBe strict.");
    expect(cleanChannelRole(" ")).toBeNull();
    expect(cleanChannelRole(null)).toBeNull();
    expect(cleanChannelRole(7)).toBeUndefined();
    expect([...cleanChannelRole("a".repeat(900))!]).toHaveLength(600);
  });
  it("has no role and no face of its own until they give it one", () => {
    const row = { id: "c", title: "Thesis", channel_icon: "🧪", created_at: "", updated_at: "" };
    expect(channelOf(row)).toMatchObject({ role: null, avatar: null });
    const avatar = { person: "Owl", tone: "Default", background: "#a8dcc4" };
    expect(channelOf({ ...row, channel_role: "Find papers", channel_avatar: avatar })).toMatchObject({ role: "Find papers", avatar });
    expect(channelOf({ ...row, channel_avatar: { person: "<script>" } })).toMatchObject({ avatar: null });
  });
  it("is only a chat that has an icon", () => {
    const row = { id: "c", title: "Thesis", created_at: "", updated_at: "" };
    expect(channelOf(row)).toBeNull();
    expect(channelOf({ ...row, channel_icon: "🧪" })).toMatchObject({ name: "Thesis", icon: "🧪" });
  });
});

describe("making one", () => {
  it("says Tensor's opening in it, and lists it with what was said and what is unread", async () => {
    const { admin } = table();
    const made = await makeChannel(admin, "u", { name: "Thesis", icon: "🧪", opening: "Where we are: three papers in." });
    expect(made).toMatchObject({ ok: true, existed: false, channel: { name: "Thesis", icon: "🧪" } });
    expect(said.at(-1)).toMatchObject({ role: "assistant", content: "Where we are: three papers in." });
    expect(await listChannels(admin, "u")).toMatchObject([{ name: "Thesis", unread: 2, last: { fromBot: true } }]);
    expect(await listChannels(admin, "someone else")).toEqual([]);
  });
  it("keeps the role and face it was given", async () => {
    const { admin, rows } = table();
    const avatar = { person: "Owl", tone: "Default", background: "#a8dcc4" };
    expect(await makeChannel(admin, "u", { name: "Ada", icon: "🧾", role: " Keep my invoices ", avatar })).toMatchObject({ channel: { role: "Keep my invoices", avatar } });
    expect(rows[0]).toMatchObject({ channel_role: "Keep my invoices", channel_avatar: avatar });
  });
  it("gives back the one they have rather than a second of the same name", async () => {
    const { admin, rows } = table();
    await makeChannel(admin, "u", { name: "Thesis", icon: "🧪" });
    said.length = 0;
    expect(await makeChannel(admin, "u", { name: "thesis", opening: "Again" })).toMatchObject({ ok: true, existed: true });
    expect(rows).toHaveLength(1);
    expect(said).toHaveLength(0);
  });
  it("needs a name, and has an icon even when none is given", async () => {
    const { admin } = table();
    expect(await makeChannel(admin, "u", { name: "" })).toMatchObject({ ok: false });
    expect(await makeChannel(admin, "u", { name: "Trip", icon: "nope" })).toMatchObject({ channel: { icon: "💬" } });
  });
  it("chooses the icon from the name, only when none was given and the channel is new", async () => {
    const { admin } = table();
    picked.mockClear().mockResolvedValue("✈️");
    expect(await makeChannel(admin, "u", { name: "Accra" })).toMatchObject({ channel: { icon: "✈️" } });
    expect(await makeChannel(admin, "u", { name: "accra" })).toMatchObject({ existed: true });
    expect(await makeChannel(admin, "u", { name: "Thesis", icon: "🎓" })).toMatchObject({ channel: { icon: "🎓" } });
    expect(picked.mock.calls).toEqual([["Accra"]]);
    picked.mockResolvedValue(null);
  });
});

describe("what Tensor is told", () => {
  const thesis = { id: "1", name: "Thesis", icon: "🧪", role: null, avatar: null, createdAt: "", updatedAt: "" };
  const trip = { ...thesis, id: "2", name: "Trip", icon: "✈️" };
  it("is its role, in a bot that has one, and how to give it one otherwise", () => {
    const ada = { ...thesis, name: "Ada", role: "Keep my invoices in order" };
    expect(channelNote([ada, trip], ada, true)).toContain("<role>Keep my invoices in order</role>");
    expect(channelNote([ada, trip], trip, true)).toContain("Ada (Keep my invoices in order)");
    expect(channelNote([trip], trip, true)).toContain("It has no role yet");
  });
  it("is where it is, in a channel, and never that it is someone else there", () => {
    const note = channelNote([thesis, trip], thesis, true);
    expect(note).toContain('You are in "Thesis"');
    expect(note).toContain("what was said in their main chat and with their other bots");
    expect(note).toContain("Trip");
    expect(note).toContain("make_channel");
    expect(channelNote([thesis, trip], thesis, false)).not.toContain("make_channel");
  });
  it("offers one only where the app can open it", () => {
    expect(channelNote([], null, true)).toContain("make_channel");
    expect(channelNote([], null, false)).toBe("");
    expect(channelNote([thesis], null, false)).not.toContain("make_channel");
  });
  it("finds one by its name or its id", () => {
    expect(findChannel([thesis, trip], " trip ")).toBe(trip);
    expect(findChannel([thesis, trip], "1")).toBe(thesis);
    expect(findChannel([thesis, trip], "Tri")).toBeNull();
  });
});
