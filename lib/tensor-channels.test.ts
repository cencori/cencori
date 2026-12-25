import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const sent = vi.hoisted(() => [] as Array<{ to: string; text: string }>);
const broken = vi.hoisted(() => ({ on: false }));
vi.mock("@/lib/channels/whatsapp", () => ({
  sendText: async (_channel: unknown, _token: string, to: string, text: string) => {
    if (broken.on) throw new Error("Meta said no");
    sent.push({ to, text });
    return 1;
  },
}));
vi.mock("@/lib/tensor-shared-whatsapp", () => ({ liveSharedNumber: async () => ({ phone: "2340000000000", phoneNumberId: "number" }) }));
vi.mock("@/lib/tensor-cloud", async (original) => ({
  ...(await original<object>()),
  readTensorCloudConfig: () => ({ taskTokenSecret: "secret" }),
  signScheduleToken: () => "tsr_token",
}));
vi.mock("@/app/api/tensor/chats/[chatId]/messages/route", () => ({
  POST: async () => new Response(`${JSON.stringify({ type: "done", message: { id: "answer", content: "Three emails need you.\n\nThe rest can wait." } })}\n`),
}));

const { channelsNote, followOnWhatsApp, reachOnWhatsApp, whatsAppReach, withChannelNotes } = await import("@/lib/tensor-channels");
const { runDueSchedules, scheduleInstructions } = await import("@/lib/tensor-schedules");

const HOUR = 60 * 60_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();
const linked = (over: object = {}) => ({ phone: "2348000000000", bot_id: null, chat_id: "home", task_id: null, last_message_at: ago(1), ...over });

type Tables = Record<string, unknown>;
/** Each table answers with one row (or a list, when awaited as one); what is written is kept. */
function database(tables: Tables) {
  const wrote: Array<{ table: string; patch: Record<string, unknown> }> = [];
  const from = (table: string) => {
    const query: Record<string, unknown> = {};
    for (const name of ["select", "eq", "neq", "lte", "or", "order", "limit"]) query[name] = () => query;
    query.update = (patch: Record<string, unknown>) => (wrote.push({ table, patch }), query);
    query.maybeSingle = async () => ({ data: tables[table] ?? null, error: null });
    query.then = (done: (value: unknown) => unknown) => Promise.resolve({ data: tables[table] ? [tables[table]] : [], error: null }).then(done);
    return query;
  };
  return { admin: { from } as never, wrote };
}

beforeEach(() => {
  sent.length = 0;
  broken.on = false;
  process.env.META_SYSTEM_USER_TOKEN = "token";
});

describe("a scheduled task set up in the conversation their WhatsApp is linked to", () => {
  const schedule = { id: "job", user_id: "them", chat_id: "home", task_id: null, cloud_chat_id: null, title: "Morning emails", task: "Go through my email", repeat: "daily", at_time: "08:00", days: null, day_of_month: null, on_date: null, time_zone: "Africa/Lagos", email: false, status: "active", next_run_at: ago(0), runs: 1, last_message_id: null };

  it("reaches their WhatsApp, and is shown in the app as sent there", async () => {
    const { admin, wrote } = database({ tensor_chat_schedules: schedule, tensor_whatsapp_links: linked({ last_message_at: ago(21) }) });
    expect(await runDueSchedules(admin)).toBe(1);
    await vi.waitFor(() => expect(wrote).toContainEqual({ table: "tensor_chat_messages", patch: { via: "whatsapp" } }));
    expect(sent.map((one) => one.text)).toEqual(["Three emails need you.", "The rest can wait."]);
    expect(sent[0]!.to).toBe("2348000000000");
  });
});

describe("writing first on their WhatsApp", () => {
  const say = (admin: never) => reachOnWhatsApp(admin, { userId: "them", chatId: "home", messageId: "answer", text: "Morning.", why: "test" });

  it("waits for them once a day has passed, as WhatsApp asks", async () => {
    expect(await say(database({ tensor_whatsapp_links: linked({ last_message_at: ago(25) }) }).admin)).toBe(false);
    expect(await say(database({ tensor_whatsapp_links: linked({ last_message_at: null }) }).admin)).toBe(false);
    expect(sent).toEqual([]);
  });

  it("never sends what was said in another conversation, or when none is linked", async () => {
    for (const link of [linked({ chat_id: "other" }), linked({ task_id: "shop" }), linked({ chat_id: null, bot_id: "eve" }), null]) {
      expect(await say(database({ tensor_whatsapp_links: link, tensor_bots: { plain_chat_id: "eves" } }).admin)).toBe(false);
    }
    expect(sent).toEqual([]);
  });

  it("does not claim it went when WhatsApp refused it", async () => {
    broken.on = true;
    const { admin, wrote } = database({ tensor_whatsapp_links: linked() });
    expect(await say(admin)).toBe(false);
    expect(wrote).toEqual([]);
  });

  it("tells finished work there only when that is where they last wrote", async () => {
    const work = { userId: "them", chatId: "home", messageId: "answer", text: "The site is up." };
    expect(await followOnWhatsApp(database({ tensor_whatsapp_links: linked(), tensor_chat_messages: { via: null } }).admin, work)).toBe(false);
    expect(await followOnWhatsApp(database({ tensor_whatsapp_links: linked(), tensor_chat_messages: { via: "whatsapp" } }).admin, work)).toBe(true);
    expect(sent.map((one) => one.text)).toEqual(["The site is up."]);
  });
});

describe("what Tensor is told of its channels", () => {
  const clock = (at: Date) => at.toISOString();
  const note = async (place: "app" | "whatsapp" | "first", link: unknown) => channelsNote({ place, reach: await whatsAppReach(database({ tensor_whatsapp_links: link }).admin, "them", "home"), clock, phoneTold: true });

  it("knows whether they are in the app or on WhatsApp", async () => {
    expect(await note("whatsapp", linked())).toContain("they are writing on WhatsApp");
    expect(await note("app", linked())).toContain("This answer shows in the app only");
    expect(await note("first", linked())).toContain("and to their WhatsApp too");
    expect(await note("first", linked({ last_message_at: ago(30) }))).toContain("and not to WhatsApp");
  });

  it("knows what reaches WhatsApp, and until when", async () => {
    const open = await note("app", linked());
    expect(open).toContain("within 24 hours of their last message");
    expect(open).toContain("You can write there until");
    expect(await note("app", linked({ last_message_at: ago(30) }))).toContain("That ran out");
    expect(await note("app", null)).toContain("not linked");
    expect(await note("app", linked({ chat_id: "other" }))).toContain("does not go to WhatsApp");
    expect(channelsNote({ place: "app", reach: null, clock, phoneTold: false })).toContain("could not be checked");
  });

  it("does not leave a schedule's place to be guessed", () => {
    expect(scheduleInstructions([], { kind: "plain", chatId: "home" }, "Africa/Lagos")).toContain('is under "Your channels"');
  });

  it("marks only their own messages from WhatsApp", () => {
    const [theirs, app, mine] = withChannelNotes([
      { role: "user", content: "Hi", via: "whatsapp" },
      { role: "user", content: "Hi", via: null },
      { role: "assistant", content: "Hello", via: "whatsapp" },
    ]);
    expect(theirs!.content).toContain("they wrote this on WhatsApp");
    expect([app!.content, mine!.content]).toEqual(["Hi", "Hello"]);
  });
});
