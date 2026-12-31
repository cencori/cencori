import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/*
 * A whole answer, through the route itself, with a model that does the shopping and forgets the
 * card: they always see the basket without asking for it, and never hear about paying before it.
 */

const CHAT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const USER = "3f2504e0-4f89-41d3-9a0c-0305e82c3302";
type Part = { type: string; name?: string; status?: string; input?: Record<string, string>; text?: string };
type Turn = { say?: string; calls?: [string, Record<string, unknown>][] };

let script: Turn[] = [];
let asked: { messages: { role: string; content: unknown }[]; tool_choice: unknown }[] = [];
let history: { id: string; role: string; content: string }[] = [];
let traces = new Map<string, Part[]>();
const runTensorTool = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("@vercel/functions", () => ({ waitUntil: () => undefined }));
vi.mock("@/lib/tensor-cloud", async (real) => ({ ...(await real<object>()), readTensorCloudConfig: () => ({ taskTokenSecret: "only-for-this-test" }) }));
vi.mock("@/lib/tensor-orders", async (real) => ({ ...(await real<object>()), followOrder: async (_: unknown, order: { orderId: string; app: string }) => ({ id: "row-1", app: order.app, place: "Chicken Republic" }) }));
/** A database with nothing in it: every question is answered with no rows. */
const nothing = (): unknown =>
  new Proxy(() => undefined, {
    get: (_, key) => (key === "rpc" ? async () => ({ data: { allowed: true, reservation_id: "r1", plan: "pro", model_policy: "frontier" }, error: null }) : key === "then" ? (done: (value: unknown) => void) => done({ data: null, error: null, count: 0 }) : nothing()),
    apply: () => nothing(),
  });
const placed = vi.hoisted(() => ({ said: [] as { on: string; said: string }[] }));
vi.mock("@/lib/tensor-delivery-address", async (real) => ({ ...(await real<object>()), whereTheyAre: async () => placed.said }));
vi.mock("@/lib/supabaseAdmin", () => ({ createAdminClient: nothing }));
vi.mock("@/lib/tensor-data", async (real) => ({ ...(await real<object>()), authenticateTensorDataRequest: async () => ({ admin: nothing(), user: { id: USER, email: "a@b.c", user_metadata: {} } }) }));
vi.mock("@/lib/tensor-billing", async (real) => ({ ...(await real<object>()), getTensorBillingSnapshot: async () => ({}) }));
vi.mock("@/lib/tensor-chats", async (real) => ({
  ...(await real<object>()),
  readPlainChat: async () => ({ id: CHAT, user_id: USER, title: "Food", model: null, project_task_id: null, bot_id: null }),
  readPlainMessages: async () => history,
  readTraces: async () => traces,
  addPlainMessage: async (_: unknown, message: object) => ({ id: "m-new", status: "complete", created_at: new Date().toISOString(), ...message }),
  updatePlainChat: async () => undefined,
  saveTrace: async () => undefined,
}));
vi.mock("@/lib/tensor-connectors", async (real) => ({
  ...(await real<object>()),
  signedOutApps: async () => [],
  servedTensorConnections: async () => [
    {
      id: "c1", slug: "chowdeck", name: "Chowdeck", owner: {}, state: { toolkit: "chowdeck", account_id: null }, version: null, remote: { url: "https://x", organizationId: "o" }, asksFirst: ["confirm_checkout"],
      operations: ["get_saved_addresses", "search_restaurants", "get_cart", "create_cart", "update_cart", "get_payment_options", "prepare_checkout", "confirm_checkout"].map((name) => ({ name, method: name.startsWith("get") ? "GET" : "POST", path: "", pathParams: [], parameters: { type: "object", properties: {} } })),
    },
  ],
  runTensorTool,
}));
vi.mock("@/app/api/tensor/inference/v1/[...path]/route", () => ({
  POST: async (request: Request) => {
    asked.push(await request.json());
    const { say, calls } = script.shift() ?? { say: "Anything else?" };
    const chunks = [
      ...(say ? [{ choices: [{ delta: { content: say } }] }] : []),
      ...(calls ?? []).map(([name, args], index) => ({ choices: [{ delta: { tool_calls: [{ index, id: `t${asked.length}_${index}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] })),
      { choices: [{ delta: {}, finish_reason: calls ? "tool_calls" : "stop" }] },
    ];
    return new Response(`${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("")}data: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  },
}));
const { POST } = await import("@/app/api/tensor/chats/[chatId]/messages/route");

const CART = { status: "success", data: { id: 5, vendor_id: 77, currency: "NGN", total_price: 430000, cart_items: [{ item_id: 9, name: "Refuel Max Combo", quantity: 1, price_per_quantity: 390000, discount_price: null }, { item_id: 4, name: "Take-away pack", quantity: 1, price_per_quantity: 40000, discount_price: null }] } };
const PICKS: Part = { type: "action", name: "show_picks", status: "done", input: { card: JSON.stringify({ currency: "NGN", picks: [{ name: "Refuel Max Combo", place: "Chicken Republic - Idi iroko", price: 3900, id: "9", image: "https://c.com/a.jpg" }] }) } };
const use = (action: string, input: object = {}): [string, Record<string, unknown>] => ["use_app", { app: "Chowdeck", action, input }];

async function send(content: string, cards = ["show_picks", "show_basket", "show_approval", "show_order"]) {
  const response = await POST(
    new NextRequest(`https://cencori.test/api/tensor/chats/${CHAT}/messages`, { method: "POST", headers: { authorization: "Bearer x", "content-type": "application/json" }, body: JSON.stringify({ content, cards }) }),
    { params: Promise.resolve({ chatId: CHAT }) },
  );
  const body = await response.text();
  expect(response.status, body).toBe(200);
  expect(body).toContain('"type":"done"');
  const lines = body.split("\n").filter(Boolean).map((line) => JSON.parse(line) as Part & { error?: string });
  const shown = lines.filter((line) => line.type === "action_done" && line.status === "done" && line.name?.startsWith("show_"));
  return { lines, shown, body, ran: runTensorTool.mock.calls.map((call) => call[3 - 1].name as string) };
}

describe("the basket, whatever the model does", () => {
  beforeEach(() => {
    asked = [];
    history = [{ id: "u1", role: "user", content: "I'm hungry" }, { id: "a1", role: "assistant", content: "Their menu, in meals." }].map((one) => ({ ...one, chat_id: CHAT, status: "complete", created_at: new Date(Date.now() - 60_000).toISOString() }));
    traces = new Map([["a1", [{ type: "text", text: "Their menu, in meals." }, PICKS]]]);
    runTensorTool.mockReset().mockImplementation(async (_admin: unknown, _user: unknown, tool: { name: string }) => (/cart/.test(tool.name) ? { ok: true, data: CART } : { ok: true, data: { status: "success", data: { checkout_id: "co_1" } } }));
  });

  it("is shown when it was only read and the model went on in words", async () => {
    script = [{ say: "Checking the basket and your wallet again.", calls: [use("get_cart", { vendor_id: 77 })] }, { calls: [use("get_payment_options")] }, { say: "The wallet can't cover it." }];
    const { shown, ran, body } = await send("This one: Refuel Max Combo, from Chicken Republic - Idi iroko.");
    expect(shown.map((one) => one.name), body).toEqual(["show_basket"]);
    expect(JSON.parse(shown[0]!.input!.card!)).toMatchObject({ place: "Chicken Republic - Idi iroko", total: 4300, items: [{ name: "Refuel Max Combo", price: 3900, image: "https://c.com/a.jpg" }, { name: "Take-away pack", price: 400 }] });
    // Kept with the answer, so it is there when they come back.
    expect(body.slice(body.indexOf('"type":"done"'))).toContain("show_basket");
    // Paying is not looked at before they saw it.
    expect(ran).toEqual(["get_cart"]);
  });

  it("is shown when it was built, and asked for when the shop did not say what is in it", async () => {
    runTensorTool.mockImplementation(async (_admin: unknown, _user: unknown, tool: { name: string }) => ({ ok: true, data: tool.name === "get_cart" ? CART : { status: "success", message: "Cart created" } }));
    script = [{ calls: [use("create_cart", { vendor_id: 77, items: [] })] }, { say: "Added." }];
    const { shown, ran } = await send("This one: Refuel Max Combo.");
    expect(shown.map((one) => one.name)).toEqual(["show_basket"]);
    expect(ran).toEqual(["create_cart", "get_cart"]);
  });

  it("is shown once, and as the shop has it when the model gets it wrong", async () => {
    script = [{ say: "Here.", calls: [use("get_cart", { vendor_id: 77 })] }, { calls: [["show_basket", { place: "Chicken Republic", items: [{ name: "Refuel Max Combo", quantity: 1, price: 123 }] }]] }];
    const { shown } = await send("I can't see the basket.");
    expect(shown.map((one) => one.name)).toEqual(["show_basket"]);
    expect(JSON.parse(shown[0]!.input!.card!).total).toBe(4300);
  });

  it("does not stand in the way of checking out, and the price to approve is asked for on a card", async () => {
    runTensorTool.mockImplementation(async (_admin: unknown, _user: unknown, tool: { name: string }) => ({ ok: true, data: tool.name === "get_cart" ? CART : { status: "success", data: { checkout_id: "co_1", quote: { items: 430000, delivery: 150000, total: 580000 } } } }));
    script = [
      { say: "One moment.", calls: [use("get_cart", { vendor_id: 77 })] },
      { calls: [use("prepare_checkout", { cart_id: 5 })] },
      { calls: [use("confirm_checkout", { checkout_id: "co_1" })] },
      { say: "It comes to that, shall I pay?" },
      { calls: [["show_approval", { app: "Chowdeck", place: "Chicken Republic", total: 5800, lines: [{ label: "Food", amount: 4300 }, { label: "Delivery", amount: 1500 }] }]] },
    ];
    const { shown, ran, body, lines } = await send("Check out.");
    expect(ran).toEqual(["get_cart", "prepare_checkout"]);
    expect(shown.map((one) => one.name), body).toEqual(["show_approval"]);
    expect(asked.at(-1)!.tool_choice).toEqual({ type: "function", function: { name: "show_approval" } });

    // They hold to pay, it is paid once, and the order shows though the model only says so.
    const confirm = lines.find((line) => line.type === "action_done" && line.input?.confirm)!.input!.confirm;
    runTensorTool.mockClear().mockResolvedValue({ ok: true, data: { status: "success", data: { order_id: 8812 } } });
    script = [{ calls: [["use_app", { confirm }]] }, { say: "Paid. It's on them now." }];
    const after = await send("Yes, pay ₦5,800 to Chicken Republic.");
    expect(after.ran).toEqual(["confirm_checkout"]);
    expect(after.shown.map((one) => [one.name, JSON.parse(one.input!.card!)])).toEqual([["show_order", { id: "row-1", orderId: "8812", app: "Chowdeck", place: "Chicken Republic" }]]);
  });

  it("is shown when the shop has no total for it yet, whatever else the answer asks or shows", async () => {
    // As Chowdeck answered on 2026-12-27, when the basket did not show.
    const begun = { status: "success", data: { id: 5, vendor_id: 77, cart_items: [{ item_id: 9, type: "menu", name: "Refuel Max Combo", quantity: 1, price_per_quantity: 390000 }], bag_information: null } };
    runTensorTool.mockResolvedValue({ ok: true, data: begun });
    const build = use("create_cart", { vendor_id: 77, address_id: 1, items: [] });
    const questions: [string, Record<string, unknown>] = ["ask_questions", { questions: [{ question: "Which side?", options: ["Coleslaw", "Moi moi"] }] }];
    const picks: [string, Record<string, unknown>] = ["show_picks", { picks: [{ name: "Refuel Max Combo", price: 3900 }] }];
    for (const [after, message, names] of [
      [[{ say: "Added. Which side do you want?" }], "This one: Refuel Max Combo, from Chicken Republic - Idi iroko.", ["show_basket"]],
      [[{ say: "One thing.", calls: [questions] }], "This one: Refuel Max Combo.", ["show_basket"]],
      [[{ say: "And these.", calls: [picks] }], "This one: Refuel Max Combo.", ["show_picks", "show_basket"]],
      [[{ say: "In." }], "I'll order this one", ["show_basket"]],
      // Asked to check out, and it came to no price to approve.
      [[{ say: "The wallet can't cover it." }], "Add the combo and check out", ["show_basket"]],
    ] as [Turn[], string, string[]][]) {
      script = [{ calls: [build] }, ...after];
      const { shown, body } = await send(message, ["show_picks", "show_basket", "show_approval", "show_order", "ask_questions"]);
      expect(shown.map((one) => one.name), `${message} ${body}`).toEqual(names);
      expect(JSON.parse(shown.at(-1)!.input!.card!)).toMatchObject({ total: 3900, items: [{ name: "Refuel Max Combo", image: "https://c.com/a.jpg" }] });
    }
  });

  it("is asked of the model when no card can be made of it here", async () => {
    runTensorTool.mockResolvedValue({ ok: true, data: { data: { vendor_id: 77, cart_items: [{ item_id: 3, name: "Mystery", quantity: 1, cost: { now: 250000 } }] } } });
    script = [{ calls: [use("create_cart", { vendor_id: 77, items: [] })] }, { say: "Added." }, { calls: [["show_basket", { place: "Buka", items: [{ name: "Mystery", quantity: 1, price: 2500 }] }]] }];
    const { shown } = await send("Add the mystery.");
    expect(shown.map((one) => one.name)).toEqual(["show_basket"]);
    expect(asked.some((one) => (one.tool_choice as { function?: { name: string } })?.function?.name === "show_basket")).toBe(true);
  });

  it("stays out of apps that draw no cards, and of an empty basket", async () => {
    script = [{ calls: [use("get_cart", { vendor_id: 77 })] }, { say: "Two things in it." }];
    expect((await send("what is in my basket?", [])).shown).toEqual([]);
    runTensorTool.mockResolvedValue({ ok: true, data: { data: { vendor_id: 77, total_price: 0, cart_items: [] } } });
    script = [{ calls: [use("update_cart", { vendor_id: 77 })] }, { say: "Emptied." }];
    expect((await send("Empty my basket at Buka.")).shown).toEqual([]);
  });

  it("looks for nothing around an address before it is held against where they live", async () => {
    placed.said = [{ on: "2026-12-30", said: "I stay in Ota, Idiroko road" }];
    try {
      runTensorTool.mockImplementation(async (_admin: unknown, _user: unknown, tool: { name: string }) => ({ ok: true, data: tool.name === "get_saved_addresses" ? { data: [{ id: 101, pretty_name: "Ilupeju Road" }, { id: 102, pretty_name: "Idiroko Road, Ota" }] } : { data: [] } }));
      // Straight to an address it knew: not run, and told what they said.
      script = [{ calls: [use("search_restaurants", { query: "chicken", address_id: 101 })] }, { calls: [use("get_saved_addresses")] }, { calls: [use("search_restaurants", { query: "chicken", address_id: 102 })] }, { say: "Around Ota." }];
      const { ran, lines } = await send("I need something to eat");
      expect(ran).toEqual(["get_saved_addresses", "search_restaurants"]);
      expect(runTensorTool.mock.calls.at(-1)![3]).toMatchObject({ address_id: 102 });
      expect(JSON.stringify(asked[1]!.messages.at(-1))).toContain("I stay in Ota, Idiroko road");
      // The address, a number at the shop, is kept with the message.
      expect(lines.filter((line) => line.input?.address).map((line) => line.input!.address)).toEqual(["102"]);

      // Their addresses read first: told with them, and nothing is held up.
      runTensorTool.mockClear();
      asked = [];
      script = [{ calls: [use("get_saved_addresses")] }, { calls: [use("search_restaurants", { query: "chicken", address_id: 102 })] }, { say: "Here." }];
      expect((await send("I need something to eat")).ran).toEqual(["get_saved_addresses", "search_restaurants"]);
      expect(JSON.stringify(asked[1]!.messages.at(-1))).toContain("where_it_goes");
    } finally {
      placed.said = [];
    }
  });
});
