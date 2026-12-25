/**
 * Cards for choosing and buying from a connected shop (Chowdeck, and others as they come), in place
 * of a wall of text: Picks (a few things side by side, one to choose), Basket (what is in it, with
 * how many of each), Approve (what they are about to pay, held down to pay it) and the order on its
 * way (lib/tensor-orders.ts). Tensor fills them; the apps draw them (tensorade.app shop-cards.tsx, the
 * phone's shop-cards.tsx). What they do there comes back as their next message.
 *
 * Nothing on a card is made up: a price, a photo or an id is shown only when the shop itself
 * answered with it in this same turn (ShopEvidence).
 *
 * An app says which cards it can draw with its message (`cards`). One that says nothing (an older
 * phone app, WhatsApp) is not given these tools, so Tensor tells them in words.
 */
export const SHOP_CARDS = ["show_picks", "show_basket", "show_approval", "show_order"] as const;
export type ShopCard = (typeof SHOP_CARDS)[number];

export type Pick = { name: string; place?: string; price?: number; image?: string; note?: string; id?: string };
export type PicksCard = { currency: string; picks: Pick[] };
export type BasketItem = { name: string; quantity: number; price: number; note?: string; image?: string; id?: string };
export type BasketCard = { currency: string; place: string; items: BasketItem[]; total: number };

export type ApprovalCard = {
  app: string;
  place: string;
  currency: string;
  total: number;
  lines: Array<{ label: string; amount: number }>;
  to?: string;
  /** How it is paid, and the other ways there are: choosing one asks Tensor for that. */
  ways: Array<{ label: string; detail?: string; chosen: boolean }>;
  /** When the shop's price runs out. */
  expiresAt?: string;
};

const MAX_PICKS = 8;
const MAX_ITEMS = 30;

export const SHOP_CARD_TOOLS = [
  {
    type: "function",
    function: {
      name: "show_picks",
      description:
        "Show things from a connected shop (dishes, restaurants, products) as cards with photos, side by side, for them to choose one. Use it instead of listing choices in words whenever you found things to choose from with use_app. Pick the few that fit them best (three is usually right), best first. Write one short line before calling it, never the names or prices, since the cards show them; then stop. They tap one or say which, and that comes as their next message. Prices, photos and ids exactly as the shop gave them in this answer: look them up with use_app first, leave out what it did not give.",
      parameters: {
        type: "object",
        properties: {
          currency: { type: "string", description: "The prices' currency code. NGN when left out." },
          picks: {
            type: "array",
            minItems: 1,
            maxItems: MAX_PICKS,
            items: {
              type: "object",
              properties: {
                name: { type: "string", description: "What it is, short." },
                place: { type: "string", description: "The restaurant or shop it is from." },
                price: { type: "number", description: "The price as a person reads it (4500 for ₦4,500, never in kobo or cents)." },
                image: { type: "string", description: "Its photo's https address, from the shop's answer." },
                note: { type: "string", description: "A few words that help them choose, only from what the shop said." },
                id: { type: "string", description: "The shop's id for it, for adding it to the basket after." },
              },
              required: ["name"],
            },
          },
        },
        required: ["picks"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "show_basket",
      description:
        "Show their basket at a connected shop as a card: what is in it, how many of each, and what it comes to. Use it instead of listing the basket in words, each time you changed the basket or they ask what is in it. Read it from the shop with use_app first (its cart as it is now) and show all of it. Write one short line before calling it, never the items or prices; then stop. They change how many or check out on the card, or say so, and that comes as their next message: change the shop's cart to match before anything else.",
      parameters: {
        type: "object",
        properties: {
          currency: { type: "string", description: "The prices' currency code. NGN when left out." },
          place: { type: "string", description: "The restaurant or shop the basket is at." },
          items: {
            type: "array",
            minItems: 1,
            maxItems: MAX_ITEMS,
            items: {
              type: "object",
              properties: {
                name: { type: "string" },
                quantity: { type: "integer", minimum: 1 },
                price: { type: "number", description: "For one, with its extras, as a person reads it (4500 for ₦4,500, never in kobo or cents)." },
                note: { type: "string", description: "Its extras or choices, short (Extra pepper)." },
                image: { type: "string", description: "Its photo's https address, from the shop's answer." },
                id: { type: "string", description: "The shop's id for it in the basket." },
              },
              required: ["name", "quantity", "price"],
            },
          },
          total: { type: "number", description: "What the items come to, before delivery and fees, when the shop said it." },
        },
        required: ["place", "items"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "show_approval",
      description:
        "Ask for their yes to paying for an order, as a card: the total, what makes it up, where it goes and how it is paid, with a button they hold down to pay. Use it every time an order is ready to be paid for, instead of asking in words. In the same answer, first: get the order ready with use_app (prepare_checkout, after get_payment_options), then call the paying action itself with use_app (confirm_checkout), which pays nothing yet and gives back a confirm. Then write one short line, without the amounts, and call this. Then stop. Holding the button comes as their next message saying yes: then, and only then, call use_app with only that confirm. Amounts as a person reads them, exactly what the shop's quote says.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "The app it is paid through (Chowdeck)." },
          place: { type: "string", description: "The restaurant or shop." },
          currency: { type: "string", description: "The amounts' currency code. NGN when left out." },
          total: { type: "number", description: "Everything they will pay (7500 for ₦7,500, never in kobo or cents)." },
          lines: {
            type: "array",
            maxItems: 6,
            description: "What makes up the total, as the quote has it: the items, delivery, fees, a discount (below zero).",
            items: { type: "object", properties: { label: { type: "string" }, amount: { type: "number" } }, required: ["label", "amount"] },
          },
          to: { type: "string", description: "The address it goes to, short." },
          ways: {
            type: "array",
            maxItems: 4,
            description: "Their ways to pay (get_payment_options), the one this order is made for marked chosen.",
            items: {
              type: "object",
              properties: { label: { type: "string", description: "Wallet, or Card." }, detail: { type: "string", description: "Its balance, or the card's last digits, as the shop gave it." }, chosen: { type: "boolean" } },
              required: ["label"],
            },
          },
          expires_at: { type: "string", description: "The quote's expires_at, as given." },
        },
        required: ["app", "place", "total"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "show_order",
      description:
        "Show an order that has been placed as a card they can watch: where it is, the code for the rider, and a map. Use it right after an order is paid for, and when they ask where their order is, instead of describing it. It keeps itself up to date, and you text them on your own when it sets off and when the rider is there, so never promise a time or tell them to check. Write one short line before calling it; then stop. Only for an order the app itself answered with in this answer.",
      parameters: {
        type: "object",
        properties: {
          app: { type: "string", description: "The app it was ordered through (Chowdeck)." },
          order_id: { type: "string", description: "The app's id for the order." },
          place: { type: "string", description: "The restaurant or shop." },
        },
        required: ["app", "order_id"],
      },
    },
  },
] as const;

/** The cards the app sending this message can draw. */
export function readShopCards(value: unknown): ShopCard[] {
  return Array.isArray(value) ? SHOP_CARDS.filter((card) => value.includes(card)) : [];
}

/** What the person's apps answered with in this turn: what a card may show. */
export class ShopEvidence {
  private texts: string[] = [];
  private numbers = new Set<number>();

  add(data: unknown): void {
    const text = typeof data === "string" ? data : (JSON.stringify(data ?? null) ?? "");
    this.texts.push(text);
    for (const [found] of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) this.numbers.add(Number(found.replace(/,/g, "")));
  }

  /** Said by a shop, whole or in kobo and cents. */
  amount(value: number): boolean {
    return this.numbers.has(value) || this.numbers.has(Math.round(value * 100));
  }

  /** Only the answers that hold this (a quote's id): what may be said about that one thing. */
  about(id: string): ShopEvidence {
    const only = new ShopEvidence();
    if (id) for (const text of this.texts) if (text.includes(id)) only.add(text);
    return only;
  }

  /** An address or an id, as it was given. */
  has(value: string): boolean {
    return this.texts.some((text) => text.includes(value));
  }
}

const words = (value: unknown, max: number): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const currencyOf = (value: unknown): string => (typeof value === "string" && /^[A-Za-z]{3}$/.test(value.trim()) ? value.trim().toUpperCase() : "NGN");
const amountOf = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1e9 ? value : null);
const rows = (value: unknown, max: number): Record<string, unknown>[] =>
  (Array.isArray(value) ? value : []).filter((one): one is Record<string, unknown> => Boolean(one) && typeof one === "object" && !Array.isArray(one)).slice(0, max);

/** A photo or an id is left off when the shop did not give it; a card without one is still true. */
function given(item: Record<string, unknown>, evidence: ShopEvidence): { image?: string; id?: string } {
  const image = typeof item.image === "string" ? item.image.trim() : "";
  const id = words(item.id, 100);
  return {
    ...(/^https:\/\/\S+$/.test(image) && image.length <= 1000 && evidence.has(image) ? { image } : {}),
    ...(id && evidence.has(id) ? { id } : {}),
  };
}

/** A way to pay; its balance or last digits only as the shop gave them. */
function wayOf(item: Record<string, unknown>, evidence: ShopEvidence): { label: string; detail?: string; chosen: boolean } | null {
  const label = words(item.label, 24);
  const said = words(item.detail, 40);
  const detail = [...said.matchAll(/\d[\d,]*(?:\.\d+)?/g)].every(([number]) => evidence.amount(Number(number.replace(/,/g, "")))) ? said : "";
  return label ? { label, ...(detail ? { detail } : {}), chosen: item.chosen === true } : null;
}

/**
 * What they are asked to pay. `quote`: the shop's answers about the very checkout that waits for
 * their yes, or null when nothing does. The amounts come from those alone, so the card can never
 * show one price while another is paid.
 */
export function readApproval(args: Record<string, unknown>, evidence: ShopEvidence, quote: ShopEvidence | null, now = Date.now()): ApprovalCard | { error: string } {
  if (!quote) return { error: "Nothing is waiting for their yes yet. Call the paying action with use_app first (it pays nothing, and gives back a confirm), then show this." };
  const app = words(args.app, 40);
  const place = words(args.place, 60);
  const total = amountOf(args.total);
  if (!app || !place || total === null) return { error: "Say which app and shop it is, and the total." };
  if (!quote.amount(total)) return { error: "That total is not in the quote waiting for their yes. Get the order ready in this answer (prepare_checkout, then the paying action), and use exactly what its quote says they will pay." };
  const lines: ApprovalCard["lines"] = [];
  for (const line of rows(args.lines, 6)) {
    const label = words(line.label, 40);
    const amount = typeof line.amount === "number" && Number.isFinite(line.amount) ? line.amount : null;
    if (!label || amount === null) continue;
    if (!quote.amount(Math.abs(amount))) return { error: `The amount for "${label}" is not in the quote waiting for their yes. Use exactly what the quote says, or leave that line out.` };
    lines.push({ label, amount });
  }
  const to = words(args.to, 80);
  const ways = rows(args.ways, 4).flatMap((way) => wayOf(way, evidence) ?? []);
  const said = words(args.expires_at, 40);
  const expires = said && quote.has(said) ? Date.parse(said) : NaN;
  if (Number.isFinite(expires) && expires <= now) return { error: "That quote has run out already. Get the order ready again with use_app, and show the new one." };
  return { app, place, currency: currencyOf(args.currency), total, lines, ...(to ? { to } : {}), ways, ...(Number.isFinite(expires) ? { expiresAt: new Date(expires).toISOString() } : {}) };
}

const unseen = (name: string) =>
  `The price for "${name}" is not in anything the shop answered in this answer. Look it up with use_app now, then show the card with the price it gives. Never guess one.`;

export function readPicks(args: Record<string, unknown>, evidence: ShopEvidence): PicksCard | { error: string } {
  const picks: Pick[] = [];
  for (const item of rows(args.picks, MAX_PICKS)) {
    const name = words(item.name, 80);
    if (!name) continue;
    const price = amountOf(item.price);
    if (price !== null && !evidence.amount(price)) return { error: unseen(name) };
    const place = words(item.place, 60);
    const note = words(item.note, 80);
    picks.push({ name, ...(place ? { place } : {}), ...(price !== null ? { price } : {}), ...(note ? { note } : {}), ...given(item, evidence) });
  }
  return picks.length ? { currency: currencyOf(args.currency), picks } : { error: "There is nothing to show: give each pick a name." };
}

export function readBasket(args: Record<string, unknown>, evidence: ShopEvidence): BasketCard | { error: string } {
  const items: BasketItem[] = [];
  for (const item of rows(args.items, MAX_ITEMS)) {
    const name = words(item.name, 80);
    const quantity = typeof item.quantity === "number" && Number.isInteger(item.quantity) && item.quantity > 0 && item.quantity <= 999 ? item.quantity : null;
    const price = amountOf(item.price);
    if (!name || quantity === null || price === null) return { error: "Every item needs its name, how many, and the price for one." };
    // A shop may give the price for one, or only what the line comes to.
    if (!evidence.amount(price) && !evidence.amount(price * quantity)) return { error: unseen(name) };
    const note = words(item.note, 80);
    items.push({ name, quantity, price, ...(note ? { note } : {}), ...given(item, evidence) });
  }
  const place = words(args.place, 60);
  if (!items.length || !place) return { error: "Say which shop the basket is at, and what is in it." };
  const said = amountOf(args.total);
  const total = said !== null && evidence.amount(said) ? said : items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  return { currency: currencyOf(args.currency), place, items, total };
}

/** What a card showed, for the model on the next turn: their "the second one" means these, in order. */
export function shopCardNote(name: ShopCard, raw: string | undefined): string {
  try {
    if (name === "show_picks") {
      const card = JSON.parse(raw ?? "") as PicksCard;
      const list = card.picks.map((pick, at) => `${at + 1}. ${pick.name}${pick.place ? `, ${pick.place}` : ""}${pick.price !== undefined ? `, ${card.currency} ${pick.price}` : ""}${pick.id ? ` (id ${pick.id})` : ""}`);
      return `showed them these to choose from, in a card: ${list.join("; ")}`;
    }
    if (name === "show_approval") {
      const card = JSON.parse(raw ?? "") as ApprovalCard;
      return `asked for their yes to paying ${card.currency} ${card.total} to ${card.place} through ${card.app}, in a card with a button they hold to pay. If their message below says yes, use the confirm; if it asks for another way to pay or a new price, get the order ready again and show a new card`;
    }
    if (name === "show_order") {
      const card = JSON.parse(raw ?? "") as { app: string; place?: string; orderId: string };
      return `showed them their ${card.app} order${card.place ? ` from ${card.place}` : ""} (order_id ${card.orderId}) in a card that keeps itself up to date`;
    }
    const card = JSON.parse(raw ?? "") as BasketCard;
    const list = card.items.map((item) => `${item.quantity} ${item.name}${item.id ? ` (id ${item.id})` : ""}`);
    return `showed them their basket at ${card.place} in a card: ${list.join("; ")}; ${card.currency} ${card.total} before delivery`;
  } catch {
    return { show_picks: "showed them things to choose from, in a card", show_basket: "showed them their basket, in a card", show_approval: "asked for their yes to paying, in a card", show_order: "showed them their order, in a card" }[name];
  }
}
