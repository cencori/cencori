import "server-only";

import type { createAdminClient } from "@/lib/supabaseAdmin";
import { createBusiness, createEmployee } from "@/lib/studio/create-business";
import { BUSINESS_KINDS, setupInstructions, type BusinessKind } from "@/lib/studio/setup";
import { businessBriefing, getBusinessProfile, saveBusinessProfile, type BusinessProfile } from "@/lib/studio/business-profile";
import { applyScheduleChanges } from "@/lib/studio/schedule-change";

type Admin = ReturnType<typeof createAdminClient>;

/*
 * Tensor running a business, as a capability of a project, not new pages (decided 2026-12-04):
 * someone who runs a salon, a clinic, a school or a shop tells Tensor about it in a project's chat,
 * Tensor sets it up (set_up_business), and from then on that project is the business. Tensor reads
 * and changes its appointment book, clients, money, orders and customer chats with one tool
 * (business), and its morning brief comes as a scheduled task in the chat.
 *
 * The engine is Studio's: a business organization with its project and employee
 * (lib/studio/create-business.ts), the same book, clients and money Studio's screens show. This
 * file only joins a Tensor project to it and gives Tensor words and tools for it.
 */

const LINKS = "tensor_project_businesses";

export type ProjectBusiness = {
  task_id: string;
  organization_id: string;
  project_id: string;
  agent_id: string | null;
  user_id: string;
  kind: string;
  name: string;
  slug: string;
};

/** The business a Tensor project is, or null when it is not one. */
export async function readProjectBusiness(admin: Admin, taskId: string): Promise<ProjectBusiness | null> {
  const { data, error } = await admin
    .from(LINKS)
    .select("task_id, organization_id, project_id, agent_id, user_id, kind, organizations(name, slug)")
    .eq("task_id", taskId)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  type Org = { name: string; slug: string };
  const { organizations, ...link } = data as unknown as Omit<ProjectBusiness, "name" | "slug"> & { organizations: Org | Org[] | null };
  const org = Array.isArray(organizations) ? organizations[0] : organizations;
  return { ...link, name: org?.name ?? "the business", slug: org?.slug ?? "" };
}

/** The business's site key (app/api/business/[key]/[action]), made the first time it is needed. */
export async function siteKeyOf(admin: Admin, taskId: string): Promise<string | null> {
  const { data } = await admin.from(LINKS).select("site_key").eq("task_id", taskId).maybeSingle();
  if (!data) return null;
  if (data.site_key) return data.site_key as string;
  const { randomBytes } = await import("crypto");
  const key = `bk_${randomBytes(18).toString("base64url")}`;
  const { error } = await admin.from(LINKS).update({ site_key: key }).eq("task_id", taskId).is("site_key", null);
  if (error) return null;
  const { data: again } = await admin.from(LINKS).select("site_key").eq("task_id", taskId).maybeSingle();
  return (again?.site_key as string | null) ?? null;
}

/** Whether this person may run the business: its owner, or a member of it. */
async function memberOf(admin: Admin, organizationId: string, userId: string): Promise<boolean> {
  const { data } = await admin.from("organization_members").select("role").eq("organization_id", organizationId).eq("user_id", userId).maybeSingle();
  return Boolean(data);
}

/* ---------------------------------------------------------------------------
   Setting it up
   --------------------------------------------------------------------------- */

/** The kinds Tensor sets up, as Studio's setup knows them, and the profile category each starts in. */
const KINDS: Record<string, { kind: BusinessKind; category: string }> = {
  salon: { kind: "salon", category: "Beauty, hair & salon" },
  clinic: { kind: "clinic", category: "Medical & clinic" },
  school: { kind: "services", category: "Education" },
  shop: { kind: "shop", category: "Shopping & retail" },
  restaurant: { kind: "restaurant", category: "Restaurant & food" },
  services: { kind: "services", category: "Professional services" },
  other: { kind: "other", category: "Other business" },
};

const text = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");

export type BusinessResult = { text: string; isError?: boolean; structured?: Record<string, unknown> };

export async function setUpBusiness(
  admin: Admin,
  input: { userId: string; taskId: string; timeZone: string; args: Record<string, unknown>; cloudChatId?: string | null },
): Promise<BusinessResult> {
  const existing = await readProjectBusiness(admin, input.taskId);
  if (existing) return { isError: true, text: `This project is already the business "${existing.name}". Use the business tool for it.` };
  const { args } = input;
  const name = text(args.name, 48);
  const chosen = KINDS[text(args.kind, 20).toLowerCase()] ?? KINDS.other!;
  if (!name) return { isError: true, text: "set_up_business needs the business's name." };
  const offer = text(args.offer, 400);
  const address = text(args.address, 300);
  const phone = text(args.phone, 40);
  const hoursText = text(args.hours_text, 200);

  // The schedule is checked before anything is made, so a bad service is said back to fix.
  const [{ getSchedule, saveSchedule }, slots] = await Promise.all([import("@/lib/studio/schedule"), import("@/lib/studio/schedule-slots")]);
  const wantsBook = Array.isArray(args.services) && args.services.length > 0;
  const book = wantsBook ? applyScheduleChanges(slots.DEFAULT_SETTINGS, { services: args.services, ...(args.opening_hours ? { hours: args.opening_hours } : {}) }) : null;
  if (book && !book.ok) return { isError: true, text: book.error };

  const created = await createBusiness(admin, {
    ownerId: input.userId,
    name,
    profile: {
      categories: [chosen.category],
      hours: { mode: "selected", days: [] },
      address: address || null,
      no_location: !address,
      website: null,
      description: offer || null,
    },
  });
  if (!created.ok) return { isError: true, text: created.message };
  const { organizationId, projectId } = created.business;
  const undo = () => admin.from("organizations").delete().eq("id", organizationId);

  try {
    // What customers call it: the name the owner gives, or Tensor.
    const employeeName = text(args.employee_name, 60) || "Tensor";
    const answers = { name, offer, address, hours: hoursText, phone };
    const employee = await createEmployee(admin, {
      organizationId,
      projectId,
      createdBy: input.userId,
      name: employeeName,
      description: `${name}'s assistant`,
      instructions: setupInstructions(chosen.kind, answers, input.timeZone),
      template: chosen.kind === "restaurant" ? "restaurant" : undefined,
    });
    if (!employee.ok) {
      await undo();
      return { isError: true, text: employee.message };
    }
    // The business's clock. No alert emails: Studio's are fixed lines, and Tensor tells the owner
    // itself, in its own words, in the chat and on WhatsApp (lib/tensor-business-alerts.ts).
    const { saveOwnerAlerts } = await import("@/lib/embedded/owner-alerts");
    await saveOwnerAlerts(admin, {
      projectId,
      agentId: employee.agentId,
      existing: null,
      emails: [],
      timeZone: input.timeZone,
      timeZoneSource: "owner",
    });
    if (book?.ok) await saveSchedule(admin, projectId, book.settings);
    const { error } = await admin.from(LINKS).insert({
      task_id: input.taskId,
      organization_id: organizationId,
      project_id: projectId,
      agent_id: employee.agentId,
      user_id: input.userId,
      kind: text(args.kind, 20).toLowerCase() || "other",
      // Where what needs the owner is said as it happens (lib/tensor-business-alerts.ts).
      ...(input.cloudChatId ? { home_chat_id: input.cloudChatId } : {}),
    });
    if (error) throw error;
    // The project's bot takes on the business: answering its customers and keeping its money.
    const { botForBusiness } = await import("@/lib/tensor-bots");
    await botForBusiness(admin, { userId: input.userId, taskId: input.taskId, chatId: input.cloudChatId ?? null, agentId: employee.agentId, name: employeeName, businessName: name }).catch(
      (failure) => console.error("[Tensor Business] Making the business's bot failed", failure),
    );
    const schedule = book?.ok ? await getSchedule(admin, projectId) : null;
    return {
      text: [
        `Set up: "${name}" is now this project's business, on Tensor's business free trial. Its appointment book ${schedule ? `has ${schedule.settings.services.length} service(s)` : "is empty (add services with the business tool's update_schedule when they tell you them)"}.`,
        "From now on, use the business tool for its bookings, clients, money, orders and customer chats.",
        "Tell them in a few lines, in your own words and in the first person (you run it with them), what is set up. Then offer two things: a morning brief every day at 8 (schedule_task, its task saying to use the business tool's brief action and then today's bookings), and answering their customers yourself, on a chat link and then on WhatsApp, for which you need the WhatsApp number they want you on. If customers pay them by bank transfer, you can give customers their account (set_bank_account).",
      ].join("\n"),
      structured: { name, kind: text(args.kind, 20).toLowerCase() || "other", services: schedule?.settings.services.length ?? 0 },
    };
  } catch (error) {
    console.error("[Tensor Business] Setting up a business failed", error);
    await undo();
    return { isError: true, text: "Setting up the business failed just now. Try again in a moment." };
  }
}

/* ---------------------------------------------------------------------------
   Running it
   --------------------------------------------------------------------------- */

/** What the business tool does, each by its name; the reads are Copilot's own (lib/copilot/business-tools.ts). */
const READS: Record<string, string> = {
  money: "get_money",
  orders: "list_orders",
  bookings: "list_bookings",
  schedule: "get_schedule",
  client: "client_card",
  note_client: "note_client",
  customers: "list_customers",
  chats: "list_chats",
  chat: "read_chat",
};

export const BUSINESS_ACTIONS = [
  ...Object.keys(READS),
  "brief",
  "profile",
  "update_profile",
  "update_schedule",
  "book",
  "move",
  "cancel",
  "done",
  "no_show",
  "assistant",
  "ready_assistant",
  "teach",
  "forget",
  "whatsapp",
  "connect_whatsapp",
  "confirm_whatsapp",
  "owner_whatsapp",
  "owner_link",
  "text_owner",
  "confirm_owner",
  "rename",
  "bank_account",
  "set_bank_account",
  "transfers",
  "confirm_transfer",
  "reject_transfer",
  "message_customer",
  "owe",
  "quote",
  "dues",
  "accept_quote",
  "decline_quote",
  "cancel_due",
  "record_payment",
  "ask_payment",
  "products",
  "set_products",
  "site_connection",
  "people",
  "group",
  "message_people",
  "remind_owed",
  "sends",
  "spent",
  "expenses",
  "remove_expense",
  "month",
];

export async function runBusinessAction(
  admin: Admin,
  input: { userId: string; taskId: string; action: string; args: Record<string, unknown> },
): Promise<BusinessResult> {
  const business = await readProjectBusiness(admin, input.taskId);
  if (!business) {
    return {
      isError: true,
      text: "This project is not a business. If they run one and want Tensor to run its bookings, clients and money, set it up with set_up_business; otherwise there is nothing here for this tool.",
    };
  }
  if (!(await memberOf(admin, business.organization_id, input.userId))) {
    return { isError: true, text: `Only the people of "${business.name}" can see or change it.` };
  }
  const { action, args } = input;
  // extra: what must outlast this turn (a link they were given), kept with the call in the chat's history.
  const done = (result: unknown, line?: string, extra?: Record<string, unknown>): BusinessResult => ({
    text: JSON.stringify(result),
    structured: { action, ...(line ? { line } : {}), ...(extra ?? {}) },
  });
  const failed = (message: string): BusinessResult => ({ isError: true, text: message, structured: { action, error: message } });
  const projectId = business.project_id;

  const read = READS[action];
  if (read) {
    const { runBusinessTool } = await import("@/lib/copilot/business-tools");
    const { data: project } = await admin.from("projects").select("id, name, slug").eq("id", projectId).maybeSingle();
    const result = await runBusinessTool(read, args, {
      admin,
      organization: { id: business.organization_id, name: business.name, slug: business.slug },
      project: project ? { id: project.id as string, name: project.name as string, slug: project.slug as string } : null,
      userId: input.userId,
      business: true,
      ...(business.agent_id ? { employeeId: business.agent_id } : {}),
    });
    const error = result && typeof result === "object" && "error" in result ? String((result as { error: unknown }).error) : null;
    return error ? failed(error) : done(result);
  }

  if (action === "bank_account" || action === "set_bank_account" || action === "transfers" || action === "confirm_transfer" || action === "reject_transfer" || action === "message_customer") {
    const transfers = await import("@/lib/embedded/transfers");
    if (action === "bank_account") {
      const connection = await transfers.getTransfers(admin, projectId);
      return done({ accounts: transfers.accountsOf(connection?.metadata ?? null) });
    }
    if (action === "set_bank_account") {
      const cleaned = transfers.cleanBankAccount({ bank: args.bank, account_number: args.account_number, account_name: args.account_name });
      if (!cleaned.ok) return failed(cleaned.message);
      const saved = await transfers.saveBankAccount(admin, projectId, cleaned.account, { main: true });
      if (!saved || "error" in saved) return failed(saved && "error" in saved ? saved.error : "The account could not be saved.");
      return done(
        {
          saved: cleaned.account,
          next: "Customers can now pay by transfer: when one is ready to pay, you give them this account, the amount and a reference for the narration. Nothing counts as paid until the owner confirms the money is in their account (confirm_transfer).",
        },
        `Customers can pay into ${cleaned.account.bank} ${cleaned.account.account_number}`,
      );
    }
    if (action === "transfers") {
      const history = await transfers.transferHistory(admin, projectId);
      const status = text(args.status, 20);
      const list = (status ? history.filter((transfer) => transfer.status === status) : history).slice(-30).reverse();
      return done({
        transfers: list.map(({ reference, amount, currency, description, customer, status, claimed_at, paid_at, conversation_id }) => ({
          reference,
          amount: `${currency} ${amount}`,
          for: description,
          customer,
          status,
          said_sent_at: claimed_at,
          confirmed_at: paid_at,
          chat_id: conversation_id,
        })),
        meaning: "awaiting: asked for, not yet said sent. claimed: the customer says they sent it; unconfirmed. paid: the owner confirmed it arrived.",
      });
    }
    if (action === "message_customer") {
      const chatId = text(args.chat_id, 64);
      const message = text(args.message, 1000);
      if (!chatId || !message) return failed("Give the chat_id (from chats or transfers) and the message you wrote for them.");
      const { data: chat } = await admin.from("sessions").select("id").eq("id", chatId).eq("project_id", projectId).maybeSingle();
      if (!chat) return failed("That chat is not one of this business's.");
      const sent = await transfers.messageConversation(admin, chatId, message);
      return sent ? done({ sent: true }, "Messaged the customer") : failed("It could not be sent: not a WhatsApp chat, or more than 24 hours since they last wrote.");
    }
    const reference = text(args.reference, 40);
    if (!reference) return failed("Give the transfer's reference (from transfers).");
    if (action === "confirm_transfer") {
      const confirmed = await transfers.confirmTransfer(admin, projectId, reference);
      if (!confirmed) return failed("No transfer has that reference.");
      return done(
        { confirmed: { reference, amount: `${confirmed.currency} ${confirmed.amount}`, for: confirmed.description }, customer_told: Boolean(confirmed.conversation_id) },
        `Confirmed ${confirmed.currency} ${confirmed.amount} from ${confirmed.customer ?? "a customer"}`,
      );
    }
    const rejected = await transfers.rejectTransfer(admin, projectId, reference);
    if (!rejected) return failed("No transfer has that reference.");
    const message = text(args.message, 1000);
    const told = message ? await transfers.messageConversation(admin, rejected.conversation_id, message) : false;
    return done(
      { back_to_awaiting: reference, customer_told: told, ...(message || !rejected.conversation_id ? {} : { note: "The customer was not told; give message to tell them, in your words." }) },
      `Not arrived: ${rejected.currency} ${rejected.amount} from ${rejected.customer ?? "a customer"}`,
    );
  }

  if (["owe", "quote", "dues", "accept_quote", "decline_quote", "cancel_due", "record_payment", "ask_payment"].includes(action)) {
    const dues = await import("@/lib/studio/dues");
    const show = async (due: Awaited<ReturnType<typeof dues.readDue>> & object) => ({
      number: due.number,
      ...(due.quote_number && due.quote_number !== due.number ? { from_quote: due.quote_number } : {}),
      kind: due.kind,
      status: due.status,
      for: due.title,
      person: due.person_name,
      ...(due.person_phone ? { phone: `+${due.person_phone}` } : {}),
      total: `${due.currency} ${due.total}`,
      paid: `${due.currency} ${due.paid}`,
      balance: `${due.currency} ${dues.balanceOf(due)}`,
      ...(due.due_on ? { due_on: due.due_on } : {}),
      link: await dues.dueLink(due),
    });
    if (action === "owe" || action === "quote") {
      const made = await dues.createDue(admin, {
        projectId,
        kind: action === "quote" ? "quote" : "invoice",
        personName: text(args.name, 120),
        personPhone: text(args.phone, 40) || null,
        title: text(args.for, 200),
        items: args.items,
        total: typeof args.total === "number" ? args.total : Number(args.total) || null,
        dueOn: text(args.due_on, 10) || null,
        notes: text(args.notes, 1000) || null,
        createdBy: input.userId,
      });
      if (!made.ok) return failed(made.message);
      return done(
        {
          ...(await show(made.due)),
          next: "Its link is the document to share (the person sees the items, what is paid and left, and the business's account to pay into). Offer to send it to them, or to ask them for payment (ask_payment).",
        },
        `${action === "quote" ? "Quote" : "Invoice"} ${made.due.number} for ${made.due.person_name}`,
      );
    }
    if (action === "dues") {
      const status = text(args.status, 20);
      const list = await dues.listDues(admin, projectId, {
        ...(status === "owed" || status === "quote" || status === "paid" || status === "cancelled" || status === "declined" ? { status } : {}),
        ...(text(args.person, 120) ? { person: text(args.person, 120) } : {}),
      });
      return done({ summary: await dues.owedSummary(admin, projectId), dues: await Promise.all(list.slice(0, 40).map(show)) });
    }
    const due = await dues.readDue(admin, projectId, text(args.number, 64));
    if (!due) return failed("No quote or invoice has that number; look with dues.");
    if (action === "accept_quote") {
      const accepted = await dues.acceptQuote(admin, due);
      return accepted.ok ? done(await show(accepted.due), `${due.number} agreed: now ${accepted.due.number}`) : failed(accepted.message);
    }
    if (action === "decline_quote" || action === "cancel_due") {
      const closed = await dues.closeDue(admin, due, action === "decline_quote" ? "declined" : "cancelled");
      return closed.ok ? done(await show(closed.due), `${due.number} ${action === "decline_quote" ? "declined" : "cancelled"}`) : failed(closed.message);
    }
    if (action === "record_payment") {
      const amount = Number(args.amount);
      const via = args.via === "transfer" ? "transfer" : args.via === "other" ? "other" : "cash";
      const paid = await dues.recordPayment(admin, due, { amount, via, note: text(args.note, 300) || null });
      return paid.ok ? done(await show(paid.due), `Recorded ${due.currency} ${amount} on ${paid.due.number}`) : failed(paid.message);
    }
    // ask_payment: a transfer into the owner's account with a reference tied to this due, so the
    // owner's confirmation lands on it; and the person's chat, when they have written before.
    const balance = dues.balanceOf(due);
    const amount = args.amount === undefined ? balance : Number(args.amount);
    if (!(amount > 0)) return failed("Nothing is left to pay on it.");
    const { studioStaff } = await import("@/lib/studio/owner-chat");
    const [employee] = await studioStaff(admin, projectId);
    if (!employee) return failed("The business has nothing set up to ask with yet.");
    const chat = due.person_phone
      ? (
          await admin
            .from("sessions")
            .select("id")
            .eq("project_id", projectId)
            .eq("metadata->>customer_number", due.person_phone)
            .order("updated_at", { ascending: false })
            .limit(1)
            .maybeSingle()
        ).data
      : null;
    const { startTransfer } = await import("@/lib/embedded/transfers");
    const started = await startTransfer(
      { db: admin, projectId, agentId: employee.id, conversationId: (chat?.id as string | undefined) ?? null },
      { amount, description: `${due.number}: ${due.title}`.slice(0, 200), orderId: `DUE-${due.id}`, customer: due.person_name },
    );
    if (!started.ok) return failed(`${started.message} Set the account they pay into first (set_bank_account).`);
    return done(
      {
        ...(await show(due)),
        asking: started.amount,
        pay_with: started.instructions,
        reference: started.reference,
        ...(chat ? { chat_id: chat.id } : {}),
        next: chat
          ? "Write to them yourself (message_customer with this chat_id): what it is for, the amount, the account and the reference for the narration, and the document's link, in your own words. When they say they've paid, it is a claim until the owner confirms (confirm_transfer)."
          : "They have no WhatsApp chat with the business yet, so you cannot message them first: give the owner the details and the link to send them. When the money is in, the owner confirms it (confirm_transfer, or record_payment when it came another way).",
      },
      `Asked ${due.person_name} for ${started.amount}`,
    );
  }

  if (action === "spent" || action === "expenses" || action === "remove_expense" || action === "month") {
    const expenses = await import("@/lib/studio/expenses");
    const [{ businessTimeZone }, { localDate }] = await Promise.all([import("@/lib/studio/business-zone"), import("@/lib/studio/time")]);
    const zone = await businessTimeZone(admin, projectId);
    const today = localDate(zone, new Date());
    const todayText = `${today.year}-${String(today.month).padStart(2, "0")}-${String(today.day).padStart(2, "0")}`;
    const thisMonth = todayText.slice(0, 7);
    if (action === "spent") {
      const added = await expenses.addExpense(admin, {
        projectId,
        amount: Number(args.amount),
        title: text(args.for, 200),
        category: args.category,
        spentOn: text(args.on, 10) || null,
        via: args.via,
        note: text(args.note, 500) || null,
        createdBy: input.userId,
        today: todayText,
      });
      if (!added.ok) return failed(added.message);
      return done({ kept: added.expense }, `Spent ${added.expense.currency} ${added.expense.amount.toLocaleString("en-NG")} on ${added.expense.title}`);
    }
    if (action === "remove_expense") {
      return (await expenses.removeExpense(admin, projectId, text(args.id, 64))) ? done({ removed: true }, "Took off an expense") : failed("No expense has that id; look with expenses.");
    }
    const month = text(args.month, 7) || thisMonth;
    if (action === "expenses") {
      const range = expenses.monthRange(month);
      if (!range) return failed('Give the month as "2026-12".');
      return done({ month, expenses: await expenses.listExpenses(admin, projectId, range.from, range.to), categories: expenses.EXPENSE_CATEGORIES });
    }
    const picture = await expenses.monthPicture(admin, projectId, month);
    return picture ? done({ ...picture, ...(month === thisMonth ? { so_far: `to ${todayText}` } : {}) }) : failed('Give the month as "2026-12".');
  }

  if (["people", "group", "message_people", "remind_owed", "sends"].includes(action)) {
    const people = await import("@/lib/studio/people");
    const sends = await import("@/lib/tensor-business-sends");
    const phonesOf = async (list: unknown): Promise<string[]> => {
      // Each by number, or by a name that matches one person.
      const out: string[] = [];
      for (const raw of Array.isArray(list) ? list.slice(0, 500) : []) {
        const said = typeof raw === "string" ? raw.trim() : "";
        if (!said) continue;
        const digits = said.replace(/\D/g, "");
        if (digits.length >= 8) {
          out.push(digits.replace(/^0(\d{10})$/, "234$1"));
          continue;
        }
        const found = await people.listPeople(admin, projectId, { search: said, limit: 3 });
        if (found.length === 1) out.push(found[0]!.phone);
      }
      return [...new Set(out)];
    };
    if (action === "people") {
      const list = await people.listPeople(admin, projectId, { tag: text(args.group, 40) || undefined, search: text(args.search, 120) || undefined, limit: 200 });
      return done({
        groups: await people.groupsOf(admin, projectId),
        people: list.slice(0, 100).map((person) => ({
          name: person.name,
          phone: `+${person.phone}`,
          groups: person.tags,
          from: person.sources,
          last_wrote: person.last_wrote_at,
          can_write_now: people.canWriteFreely(person),
          ...(person.opted_out_at ? { stopped_news: true } : {}),
        })),
        total: list.length,
      });
    }
    if (action === "group") {
      const group = text(args.group, 40);
      const phones = await phonesOf(args.people);
      if (!group || !phones.length) return failed("Give the group's name and the people (numbers, or names that match one person each; see people).");
      const changed = await people.tagPeople(admin, projectId, phones, group, args.remove === true);
      return done({ changed, group: people.cleanTag(group) }, `${args.remove === true ? "Took" : "Put"} ${changed} ${changed === 1 ? "person" : "people"} ${args.remove === true ? "out of" : "in"} ${people.cleanTag(group)}`);
    }
    if (action === "sends") return done({ recent: await sends.recentSends(admin, projectId) });
    // A preview for the owner: what Tensor reads has no way to start it. The code goes only to the
    // app's Send button (structured), and on WhatsApp the owner's own SEND starts it.
    const preview = (shown: Awaited<ReturnType<typeof sends.prepareSend>>, extra: Record<string, unknown>, line: string): BusinessResult => {
      const { code, ...counts } = shown;
      return {
        text: JSON.stringify({
          preview: counts,
          ...extra,
          next: "Do not say it is sent: you cannot send it. Tell the owner, in your own words, how many it reaches, how many get a message written for them now and how many get WhatsApp's approved template (people who have not written in 24 hours; the first time, WhatsApp may take a while to approve it), and who is left out. In the app they press Send under this; on WhatsApp they reply SEND. Check how it went later with sends.",
        }),
        structured: { action, line, send_code: code, total: counts.total },
      };
    };
    const say = text(args.say, 1000);
    if (action === "message_people") {
      if (!say) return failed("Say what the message is to get across (each person's message is written from it).");
      const everyone = args.everyone === true;
      const group = text(args.group, 40);
      const phones = everyone || group
        ? (await people.listPeople(admin, projectId, { tag: group || undefined, limit: 2000 })).map((person) => person.phone)
        : await phonesOf(args.people);
      if (!phones.length) return failed("Nobody matches: give a group, people, or everyone.");
      return preview(await sends.prepareSend(admin, projectId, { kind: "news", say, phones }), {}, "Prepared a message for your yes");
    }
    // remind_owed: everyone with a balance (or the invoices named), each told their own.
    const dues = await import("@/lib/studio/dues");
    const named = Array.isArray(args.numbers) ? (args.numbers as unknown[]).map((item) => text(item, 64)).filter(Boolean) : [];
    const owed = (await dues.listDues(admin, projectId, { status: "owed" })).filter((due) => due.person_phone && (!named.length || named.includes(due.number)));
    if (!owed.length) return failed(named.length ? "None of those has a balance and a WhatsApp number." : "Nobody with a WhatsApp number owes anything.");
    const facts: Record<string, Record<string, unknown>> = {};
    for (const due of owed) {
      const phone = due.person_phone!;
      await people.notePerson(admin, projectId, { phone, name: due.person_name, source: "invoice" });
      const line = { invoice: due.number, for: due.title, balance: `${due.currency} ${dues.balanceOf(due).toLocaleString("en-NG")}`, ...(due.due_on ? { due_on: due.due_on } : {}), details: await dues.dueLink(due) };
      facts[phone] = { owes: [...(((facts[phone]?.owes as unknown[]) ?? [])), line] };
    }
    return preview(
      await sends.prepareSend(admin, projectId, {
        kind: "owed",
        say: say || "remind them, kindly, of what they still owe (from the facts), and how to pay",
        phones: Object.keys(facts),
        facts,
      }),
      { invoices: owed.length },
      "Prepared reminders for your yes",
    );
  }

  if (action === "products" || action === "set_products" || action === "site_connection") {
    if (!business.agent_id) return failed("The business has nothing set up to sell with yet.");
    const catalog = await import("@/lib/embedded/catalog");
    if (action === "products") {
      const found = await catalog.getCatalog(admin, projectId, business.agent_id);
      return done({ currency: found?.metadata.currency ?? "NGN", products: found?.metadata.products ?? [] });
    }
    if (action === "set_products") {
      const saved = await catalog.saveProducts(admin, projectId, business.agent_id, { products: args.products, ...(args.currency ? { currency: args.currency } : {}) });
      if (!saved.ok) return failed(saved.message);
      return done(
        { currency: saved.catalog.metadata.currency, products: saved.catalog.metadata.products },
        `Saved ${saved.catalog.metadata.products.length} product${saved.catalog.metadata.products.length === 1 ? "" : "s"}`,
      );
    }
    const key = await siteKeyOf(admin, input.taskId);
    if (!key) return failed("The site connection could not be made just now.");
    const { getMainSiteUrl } = await import("@/lib/main-site-url");
    return done({ api: `${new URL(getMainSiteUrl("/")).origin}/api/business/${key}`, how: SITE_GUIDE });
  }

  if (action === "rename") {
    const name = text(args.name, 60);
    if (!name) return failed("Say the name.");
    if (!business.agent_id) return failed("The business has no customer side to name yet.");
    const helper = await import("@/lib/tensor-business-assistant");
    const live = (await helper.assistantStatus(admin, business))?.live ?? false;
    if (live) {
      // Live: what customers are told is written again with the name, and goes live in a minute or two.
      const started = await helper.startReadyAssistant(admin, business, { userId: input.userId, name });
      if (!started.ok) return failed(started.message);
    } else {
      const { error } = await admin.from("agents").update({ name }).eq("id", business.agent_id).eq("project_id", projectId);
      if (error) return failed("The name could not be changed just now.");
    }
    // The bot is the one renamed: in the owner's rail as much as to customers.
    const { botOfProject } = await import("@/lib/tensor-bots");
    const bot = await botOfProject(admin, business.task_id).catch(() => null);
    if (bot && bot.kind === "bot") await admin.from("tensor_bots").update({ name, updated_at: new Date().toISOString() }).eq("id", bot.id);
    return done({ name, customers_see_it: live ? "within a minute or two" : "once I'm answering customers" }, `Customers will know me as ${name}`);
  }

  if (action === "owner_whatsapp" || action === "owner_link" || action === "text_owner" || action === "confirm_owner") {
    const wa = await import("@/lib/tensor-business-whatsapp");
    if (action === "owner_whatsapp") return done(await wa.ownerWhatsappStatus(admin, business, input.userId));
    // No number needed: whichever phone sends the typed message becomes theirs.
    const ownerLink = async (): Promise<BusinessResult> => {
      const tap = await wa.ownerTapLink(admin, business, input.userId);
      if (!tap.ok) return failed(tap.message);
      return done(
        {
          link: tap.url,
          next: `Put this exact link in your reply, written out in full: they see only what you write. Tell them to open it on their own phone, the one they will text you from (not the business's ${tap.number}), and send the message it types in without changing it; that links their phone, and from then on they can text you at ${tap.number}.`,
        },
        "Made a link to connect their WhatsApp",
        { link: tap.url },
      );
    };
    if (action === "owner_link") return ownerLink();
    if (action === "text_owner") {
      // Without their personal number (none given, or the business's own), the link that needs none.
      const phone = text(args.phone, 40);
      const own = (await wa.whatsappStatus(admin, business)).number?.replace(/\D/g, "");
      if (!phone || (own && phone.replace(/\D/g, "").replace(/^0(\d{10})$/, "234$1") === own)) return ownerLink();
      const started = await wa.textOwner(admin, business, { userId: input.userId, phone });
      if (!started.ok) return failed(started.message);
      if (started.sent) {
        return done(
          { code_sent_to: started.to, next: "I texted them a code on WhatsApp from the business's number. Ask them for it, then confirm_owner with it." },
          `Texted a code to ${started.to}`,
        );
      }
      return done(
        {
          link: started.link,
          next: `${started.message} Put this exact link in your reply, written out in full: they see only what you write, not this result. Tell them to open it on the phone with ${started.to}, their own (not the business's). It opens WhatsApp to the business's number with "Link" and a code typed in, and sending that message unchanged links them; a message without the code (a plain "hi") does not. Then they can text you there.`,
        },
        "Made a link to connect their WhatsApp",
        { link: started.link },
      );
    }
    const code = text(args.code, 12);
    if (!code) return failed("Ask them for the code I texted them.");
    const linked = await wa.confirmOwner(admin, business, { userId: input.userId, code });
    if (!linked.ok) return failed(linked.message);
    return done(
      {
        phone: linked.phone,
        next: "Linked. From now on they can text you on WhatsApp at the business's number and you answer there, and what needs them (and their morning brief) comes there too. Tell them so in the first person.",
      },
      `Linked your WhatsApp ${linked.phone}`,
    );
  }

  if (action === "whatsapp" || action === "connect_whatsapp" || action === "confirm_whatsapp") {
    const wa = await import("@/lib/tensor-business-whatsapp");
    if (action === "whatsapp") return done(await wa.whatsappStatus(admin, business));
    if (action === "connect_whatsapp") {
      const phone = text(args.phone, 40);
      if (!phone) return failed("Ask them for the WhatsApp number to use.");
      const step = await wa.connectWhatsapp(admin, business, { userId: input.userId, phone, voice: args.voice === true });
      if (step.step === "failed") return failed(step.message);
      if (step.step === "code") {
        return done(
          {
            code_sent_to: step.phone,
            next: "WhatsApp is texting that number a 6-digit code (or call again with voice true to have it read out). Ask them for it, then confirm_whatsapp with the code. The code lasts 30 minutes.",
          },
          `Asked WhatsApp for a code for ${step.phone}`,
        );
      }
      return done(
        {
          sign_in_link: step.url,
          next: "Put this exact link in your reply, written out in full: they see only what you write. That number is already on the WhatsApp app, so Meta will not text a code. Give them this link: they sign in with Meta and pick the number, and they keep using their WhatsApp Business app on it as before. When they say they are done, call confirm_whatsapp with no code. A number on personal WhatsApp (not the Business app) cannot be connected this way: it has to move to the WhatsApp Business app first, or they use another number.",
        },
        "Made a link to connect the number with Meta",
        { link: step.url },
      );
    }
    const code = text(args.code, 12);
    const finished = await wa.finishWhatsapp(admin, business, { userId: input.userId, ...(code ? { code } : {}) });
    if (!finished.ok) return failed(finished.message);
    // Their first test is also what links their own phone: one tap, nothing to type.
    const tap = await wa.ownerTapLink(admin, business, input.userId).catch(() => null);
    return done(
      {
        ...finished.status,
        ...(tap?.ok ? { tap_to_text_me: tap.url } : {}),
        next: tap?.ok
          ? `Live: customers who text ${finished.status.number ?? "the number"} on WhatsApp are answered by you now. Say so in the first person, and give them the tap_to_text_me link, written out in full in your reply (they see only what you write), as the way to try it: it opens WhatsApp to you with a message ready, and sending it also links their WhatsApp, so they can text you there about the business from then on (you will answer them as their colleague, not as a customer would see it; the chat link shows the customer side). Do not ask for their number or send another code.`
          : `Live: customers who text ${finished.status.number ?? "the number"} on WhatsApp are answered by you now. Say so in the first person.${tap && !tap.ok ? ` Their own WhatsApp cannot be linked through this number (${tap.message}); mention it only if they ask to text you there.` : ""}`,
      },
      `Live on WhatsApp${finished.status.number ? ` at ${finished.status.number}` : ""}`,
      tap?.ok ? { link: tap.url } : undefined,
    );
  }

  if (action === "assistant" || action === "ready_assistant" || action === "teach" || action === "forget") {
    const helper = await import("@/lib/tensor-business-assistant");
    const [before, readying] = await Promise.all([helper.assistantStatus(admin, business), helper.readyState(admin, projectId)]);
    if (action === "assistant") {
      const notes = await helper.customerNotes(admin, projectId);
      const { whatsappStatus } = await import("@/lib/tensor-business-whatsapp");
      return done({
        ...(before ?? { live: false }),
        ...(readying ? { getting_ready: readying } : {}),
        whatsapp: await whatsappStatus(admin, business),
        told_customers: notes.map((note) => note.text),
      });
    }
    if (action === "teach" || action === "forget") {
      const said = text(args.note, 500);
      if (!said) return failed(`Say the note to ${action === "teach" ? "add" : "take off"}.`);
      const changed = await helper.changeCustomerNotes(admin, projectId, action === "teach" ? { add: said } : { forget: said });
      if (!changed.ok) return failed(changed.message);
      // Live already: customers are told from a minute from now (the update runs on its own).
      const updating = before?.live ? await helper.startReadyAssistant(admin, business, { userId: input.userId }) : null;
      return done(
        {
          notes: changed.notes.map((note) => note.text),
          customers_told: before?.live ? (updating?.ok ? "within a minute or two" : "after the update already under way") : "once the assistant is made ready",
        },
        action === "teach" ? "Noted it for customers" : "Took it off what customers are told",
      );
    }
    const started = await helper.startReadyAssistant(admin, business, { userId: input.userId, name: text(args.name, 60) || undefined });
    if (!started.ok) return failed(started.message);
    return done(
      {
        started: true,
        next: "It takes a minute or two (it is tested before it goes live). Wait about a minute (sleep 60 in a shell is fine), then call the assistant action: when it is live it has the chat link. Give it to them in your own words, as your link to chat with you as a customer would. If it failed, say why.",
      },
      "Getting the assistant ready for customers",
    );
  }

  const { businessTimeZone } = await import("@/lib/studio/business-zone");
  const timeZone = await businessTimeZone(admin, projectId);

  if (action === "brief") {
    const { briefFacts, plainBrief } = await import("@/lib/studio/brief");
    const [facts, owed] = await Promise.all([
      briefFacts(admin, projectId, business.name, timeZone),
      import("@/lib/studio/dues").then(({ owedSummary }) => owedSummary(admin, projectId)).catch(() => null),
    ]);
    return done({ yesterday: facts, plain: plainBrief(facts), ...(owed && owed.invoices ? { owed } : {}), time_zone: timeZone });
  }

  if (action === "profile") {
    const [found, briefing] = await Promise.all([getBusinessProfile(admin, projectId), businessBriefing(admin, projectId)]);
    return done({ name: business.name, kind: business.kind, profile: found?.profile ?? null, as_staff_are_told: briefing, time_zone: timeZone });
  }

  if (action === "update_profile") {
    const current: BusinessProfile = (await getBusinessProfile(admin, projectId))?.profile ?? {
      categories: [],
      hours: { mode: "selected", days: [] },
      address: null,
      no_location: false,
      website: null,
      description: null,
    };
    const next = { ...current };
    if (typeof args.description === "string") next.description = args.description;
    if (typeof args.address === "string") {
      next.address = args.address;
      next.no_location = !args.address.trim();
    }
    if (typeof args.website === "string") next.website = args.website;
    if (Array.isArray(args.categories)) next.categories = args.categories as string[];
    const saved = await saveBusinessProfile(admin, projectId, next);
    return saved ? done({ saved: true, profile: saved }, "Updated the business's details") : failed("The profile could not be saved.");
  }

  const [schedule, slots] = await Promise.all([import("@/lib/studio/schedule"), import("@/lib/studio/schedule-slots")]);

  if (action === "update_schedule") {
    const current = (await schedule.getSchedule(admin, projectId))?.settings ?? slots.DEFAULT_SETTINGS;
    const applied = applyScheduleChanges(current, args);
    if (!applied.ok) return failed(applied.error);
    await schedule.saveSchedule(admin, projectId, applied.settings);
    return done({ saved: true, changes: applied.changes }, current.services.length ? "Updated the appointment book" : "Set up the appointment book");
  }

  if (action === "book") {
    const { studioStaff } = await import("@/lib/studio/owner-chat");
    const [employee] = await studioStaff(admin, projectId);
    if (!employee) return failed("The business has no employee yet.");
    const start = slots.parseStart(args.start, timeZone);
    if (!start) return failed("Give the start as YYYY-MM-DDTHH:MM in the business's local time.");
    const name = text(args.name, 100);
    if (!name) return failed("Who is it for?");
    const result = await schedule.bookAppointment(
      { db: admin, projectId, agentId: employee.id, agentName: employee.name, surface: "owner" },
      { service: args.service, start, name, phone: schedule.phoneDigits(args.phone), note: text(args.note, 500) || null },
    );
    if (!result.ok) return failed(result.message);
    return done({ booked: schedule.publicAppointment(result.booking) }, `Booked ${name}, ${slots.describeStart(timeZone, start)}`);
  }

  if (action === "move" || action === "cancel" || action === "done" || action === "no_show") {
    const id = text(args.id, 64);
    const before = (await (await import("@/lib/embedded/bookings")).listBookings(admin, projectId)).find((booking) => booking.id === id);
    if (!before) return failed("No appointment has that id; look with the bookings action.");
    // What the customer is told is Tensor's own words for this customer; without them, nothing is sent.
    const message = text(args.message, 600);
    const tell = args.tell_customer !== false && Boolean(message);
    if (action === "move") {
      const start = slots.parseStart(args.start, timeZone);
      if (!start) return failed("Give the new start as YYYY-MM-DDTHH:MM in the business's local time.");
      const moved = await schedule.moveAppointment(admin, projectId, id, start, { byOwner: true });
      if (!moved.ok) return failed(moved.message);
      const told = tell ? await schedule.messageCustomer(admin, projectId, moved.booking, message) : null;
      return done({ moved: schedule.publicAppointment(moved.booking), customer_told: told ?? (message ? "not asked to" : "no: give message to tell them") }, `Moved ${before.title} to ${slots.describeStart(timeZone, start)}`);
    }
    const change = action === "cancel" ? "cancelled" : action;
    const changed = await schedule.setAppointment(admin, projectId, id, change);
    if (!changed.ok) return failed(changed.message);
    const told = tell && change === "cancelled" ? await schedule.messageCustomer(admin, projectId, changed.booking, message) : null;
    const line = { cancelled: "Cancelled", done: "Marked done", no_show: "Marked a no-show" }[change];
    return done(
      { changed: schedule.publicAppointment(changed.booking), customer_told: told ?? (change === "cancelled" && !message ? "no: give message to tell them" : "not needed") },
      `${line}: ${before.title}`,
    );
  }

  return failed(`There is no business action "${action}". The actions are: ${BUSINESS_ACTIONS.join(", ")}.`);
}

/* ---------------------------------------------------------------------------
   What Tensor is told, and its tools
   --------------------------------------------------------------------------- */

/** In a project that is a business: which, and how to work with it. Empty when it is not one. */
export async function businessInstructions(admin: Admin, taskId: string): Promise<string> {
  const business = await readProjectBusiness(admin, taskId).catch(() => null);
  if (!business) return "";
  const [briefing, agent] = await Promise.all([
    businessBriefing(admin, business.project_id).catch(() => ""),
    business.agent_id ? admin.from("agents").select("name").eq("id", business.agent_id).maybeSingle().then(({ data }) => data) : Promise.resolve(null),
  ]);
  const known = (agent?.name as string | undefined)?.trim();
  const kind = BUSINESS_KINDS.find((item) => item.id === KINDS[business.kind]?.kind)?.noun ?? business.kind;
  return [
    `This project is the business "${business.name}" (${business.kind === "school" ? "a school" : `a ${kind}`}), which Tensor runs for them. For its appointment book, bookings, clients, money, orders and customer chats, use the business tool: never guess them, and never make up a booking, a customer or a figure.`,
    "Change things (book, move, cancel, update the book or the details) when they ask; when you move or cancel someone, tell the customer too (in the message you write for them) unless the owner says not to. Its morning brief can come here every day as a scheduled task.",
    `With its customers you go by ${known && known !== "Assistant" ? known : "Tensor"}; if they want another name, rename.`,
    "Money: customers can pay by transfer straight into the owner's own account (set_bank_account); nobody else holds it. A customer saying they paid, or sending a screenshot or receipt, is a claim, never a payment: you cannot see the account, so a transfer is paid only when the owner tells you it is in their account (then confirm_transfer). When a customer says they paid, ask the owner to check, in your own words; until then their booking or order waits. Never tell a customer their money arrived before the owner confirms it.",
    "When they want a site that sells, takes bookings or sells tickets, build it in this project on the business's own connection (site_connection), so its orders, bookings and payments land in the business, with pictures they sent you (in uploads/whatsapp); publish it when they say. Keep what it sells in products.",
    "Writing to many people at once (news, offers, reminders of what they owe) is always the owner's own decision: you prepare a preview and tell them how many and how; only they send it (Send in the app, or replying SEND on WhatsApp). People who replied STOP never get news.",
    "When they mention money going out (\"bought stock for 40k\", \"paid rent\"), keep it (spent), so the month's picture is true.",
    "What people owe is kept as invoices, and jobs are priced with quotes (owe, quote), whatever the trade: a carpenter's quote and deposit, a school's fees, a bill, credit. Each has a link to its document. When asked who owes what, look (dues); a payment is recorded only on the owner's word.",
    "You also answer its customers, on its chat link and on WhatsApp once connected. Talk about that in the first person, as the colleague who does it, in your own words: never speak of an assistant or an employee as someone else, since it is you.",
    briefing,
  ]
    .filter(Boolean)
    .join("\n");
}

/** How a site Tensor builds for the business works with it (the site_connection action). */
const SITE_GUIDE = [
  "Call these from the site's pages (CORS is open) at the api address; everything is JSON.",
  "GET {api}/info: name, currency, products [{id, name, price, description, options, sold_out}], services [{id, name, minutes, price}]. Show these; never write prices into the site.",
  "GET {api}/slots?service=<id or name>&day=YYYY-MM-DD: free start times that day, as local YYYY-MM-DDTHH:MM.",
  "POST {api}/order {items: [{product_id, quantity, option}], name, phone, email?, delivery?, note?}: returns order, total, status and pay {by: transfer, instructions, reference}. Show the instructions plainly: the account, the amount, and the reference to put in the narration.",
  "POST {api}/book {service, start: YYYY-MM-DDTHH:MM, name, phone, note?}: returns booking, status and, when a deposit holds the slot, deposit {amount, instructions, reference, held_minutes}.",
  "POST {api}/paid {reference}: the buyer's \"I've sent it\" button. It only tells the owner to check; it does not make it paid.",
  "GET {api}/status?order=<id> or ?booking=<id>: whether it is paid. Show \"waiting for the business to confirm\" until it is; check again every 30 seconds or so while they wait, and keep the order or booking id in the page's address so they can come back to it.",
  "Ask for the buyer's name and WhatsApp number. Prices, stock, slots and payment come only from these calls: a site never takes money any other way, and never says paid before status does. Errors come back as {error} with words to show.",
].join("\n");

type McpTool = { name: string; description: string; inputSchema: Record<string, unknown> };

export const BUSINESS_TOOLS: McpTool[] = [
  {
    name: "set_up_business",
    description:
      "Make this project a business Tensor runs: any trade (a salon, clinic, school, shop, restaurant, events company, carpenter, caterer) whose owner wants Tensor to answer its customers, keep its bookings, people, money and quotes, and send a morning brief. When they ask you to set up or run their business (\"set up my business\", a brief that says set_up_business), call it first, before building anything else for it; ask only for what you cannot do without (its name and what it does) with ask_questions. One business per project.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "The business's name." },
        kind: { type: "string", enum: ["salon", "clinic", "school", "shop", "restaurant", "services", "other"] },
        offer: { type: "string", description: "In a sentence, what it sells or does." },
        address: { type: "string", description: "Where it is; leave out when it has no premises." },
        phone: { type: "string", description: "The number customers call." },
        hours_text: { type: "string", description: 'Opening hours as they said them ("Tue-Sun, 9am-7pm").' },
        services: {
          type: "array",
          description: "For a business that books people in: each service with how long it takes and its price.",
          items: {
            type: "object",
            properties: { name: { type: "string" }, minutes: { type: "number" }, price: { type: "number" } },
            required: ["name", "minutes"],
          },
        },
        opening_hours: {
          type: "object",
          description: 'By day name (monday...sunday): {"open":"09:00","close":"18:00"}, or null when closed. Used for booking.',
          additionalProperties: true,
        },
        employee_name: { type: "string", description: "What you are called with its customers, if they named you (\"call yourself Amanda\"); Tensor otherwise." },
      },
      required: ["name", "kind"],
      additionalProperties: false,
    },
  },
  {
    name: "business",
    description: [
      "Read or change the business this project is (after set_up_business). action, with args:",
      "- brief: yesterday's figures and what customers wrote, for a morning brief.",
      "- bookings {when: upcoming|past|all}: appointments and bookings, with ids. schedule: the appointment book (services, hours, free slots).",
      "- money {period: week|month|year}: what it earned and how. orders {status, search}.",
      "- customers, chats, chat {chat_id}: customers and their conversations. client {phone}: a client's card. note_client {phone, note}.",
      "- profile; update_profile {description, address, website}.",
      "- update_schedule {services: [{name, minutes, price}], add_services, remove_services, hours: {monday: {open, close} | null}, chairs, deposit, reminders}.",
      "- book {service, start: YYYY-MM-DDTHH:MM local, name, phone, note}; move {id, start, message}; cancel {id, message}; done / no_show {id}. message: what to tell the customer about it, written by you for them, sent as you on their chat; leave it out to tell them nothing.",
      "- The owner on WhatsApp (after the business's number is connected): owner_link gives a link for them to open on their own phone, for \"give me a link\" or \"can you text me?\" when you do not have their personal number: use it first. text_owner {phone: their own personal number, never the business's} texts them a code from the business's number; confirm_owner {code}. Then they text you there and you answer. owner_whatsapp: whether they are linked. Only a code links them (the link's typed message, or the code said back here): a plain 'hi' from their phone does not, so never tell them it does. A link you made earlier is in that call's result in this chat; paste it again when asked, or make a new one.",
      "- WhatsApp: whatsapp (its number, if connected). connect_whatsapp {phone, voice}: start with the number they give; then confirm_whatsapp {code} with the code Meta sent, or with no code after they signed in with Meta through the link it gave.",
      "- rename {name}: what customers call you (\"call yourself Amanda\").",
      "- Money owed and quotes, for any trade (a carpenter's quote, school fees, a bill, credit): owe {name, phone, for, items: [{name, quantity, unit_price}] or total, due_on, notes} makes an invoice; quote {...} makes a quote. dues {status: owed|quote|paid, person}: what is owed and by whom, with balances and each document's link. accept_quote / decline_quote / cancel_due {number}. record_payment {number, amount, via: cash|transfer|other, note}: ONLY on the owner's word that they received it. ask_payment {number, amount}: ask for all or part (a deposit) by transfer, with a reference that lands on it when the owner confirms.",
      "- People and groups: people {group, search} lists who the business deals with (from WhatsApp, its sites, bookings, invoices), their groups, and whether you can write to them now. group {group, people: [numbers or names], remove}. message_people {say, group | people | everyone: true}: news or an offer to many, each written for them. remind_owed {say, numbers}: a reminder to everyone with a balance (or those invoices), each of their own. Both only prepare a preview: the owner alone sends it (Send in the app, or replying SEND on WhatsApp); you cannot. sends: how recent sends went.",
      "- Money going out: spent {amount, for, category: stock|rent|wages|transport|utilities|data and airtime|equipment|marketing|fees|tax|other, on: YYYY-MM-DD, via: cash|transfer|card|other, note}; expenses {month: YYYY-MM}; remove_expense {id}. month {month}: the month's picture (in, out, what is left, what is still owed), for \"how did we do this month?\" and a month-end report.",
      "- What it sells: products (the list, with ids, prices, options and stock); set_products {products: [{id?, name, price, description, options, stock, available}], currency}: the whole list (read it first, keep ids). Event tickets are products too.",
      "- Sites for the business: site_connection gives the address its sites use to show products and services, take orders and bookings and payment by transfer, and how to build on it. Build any site that sells or books for the business on it, never with payments of its own.",
      "- Money by bank transfer: bank_account; set_bank_account {bank, account_number, account_name} (the owner's own account; customers pay straight into it). transfers {status: awaiting|claimed|paid}. confirm_transfer {reference}: ONLY when the owner tells you the money is in their account, never on a customer's word, a screenshot or a receipt. reject_transfer {reference, message}: the owner checked and it has not arrived; message is what to tell the customer, in your words. message_customer {chat_id, message}: write to a customer's chat yourself.",
      "- Customers are answered by you too, as the business's assistant, through Studio's customer engine. assistant: whether that side is live, its name and its chat link, and what customers are told. ready_assistant {name}: write it from the business and make it live (runs on its own for a minute or two; then assistant gives the link to chat with it as a customer would). teach {note} / forget {note}: what customers should or should no longer be told; updated at once when live.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: BUSINESS_ACTIONS },
        args: { type: "object", description: "The action's arguments, as listed.", additionalProperties: true },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];
