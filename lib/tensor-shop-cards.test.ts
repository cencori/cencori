import { describe, expect, it } from "vitest";
import { basketCard, basketIn, readApproval, readBasket, readPicks, readShopCards, ShopEvidence, shopCardNote, wantsCheckout, withPhotos } from "./tensor-shop-cards";

function shop(...answers: unknown[]): ShopEvidence {
  const evidence = new ShopEvidence();
  for (const answer of answers) evidence.add(answer);
  return evidence;
}

describe("cards from a shop", () => {
  it("are only for apps that say they draw them", () => {
    expect(readShopCards(undefined)).toEqual([]);
    expect(readShopCards(["show_basket", "anything"])).toEqual(["show_basket"]);
  });

  it("shows what the shop gave, and leaves off a photo or id it did not", () => {
    const evidence = shop({ items: [{ id: "dish_1", name: "Jollof", price: 4500, photo: "https://cdn.shop.com/a.jpg?w=1&h=2" }] });
    const pick = { name: " Jollof  and beef ", place: "Mama Ronke’s", price: 4500, image: "https://cdn.shop.com/a.jpg?w=1&h=2", id: "dish_1" };
    expect(readPicks({ picks: [pick] }, evidence)).toEqual({ currency: "NGN", picks: [{ ...pick, name: "Jollof and beef" }] });
    expect(readPicks({ picks: [{ ...pick, image: "https://elsewhere.com/b.jpg", id: "dish_9" }] }, evidence)).toEqual({
      currency: "NGN",
      picks: [{ name: "Jollof and beef", place: "Mama Ronke’s", price: 4500 }],
    });
  });

  it("reads prices in kobo, with commas, and inside an answer's text", () => {
    for (const answer of [{ amount: 450000 }, "Jollof is ₦4,500", { text: JSON.stringify({ price: "4500.00" }) }]) {
      expect(readPicks({ picks: [{ name: "Jollof", price: 4500 }] }, shop(answer))).not.toHaveProperty("error");
    }
  });

  it("refuses a price the shop never gave", () => {
    expect(readPicks({ picks: [{ name: "Jollof", price: 4400 }] }, shop({ price: 4500 }))).toHaveProperty("error");
    expect(readPicks({ picks: [{ name: "Jollof", price: 4500 }] }, shop())).toHaveProperty("error");
    expect(readBasket({ place: "Buka", items: [{ name: "Jollof", quantity: 1, price: 4400 }] }, shop({ price: 4500 }))).toHaveProperty("error");
  });

  it("takes one price the shop left out, when the whole comes to what the shop said", () => {
    const items = [{ name: "Refuel Max", quantity: 1, price: 3900 }, { name: "Take-away pack", quantity: 1, price: 400 }];
    expect(readBasket({ place: "Buka", items }, shop({ price: 390000, subtotal: 430000 }))).toMatchObject({ total: 4300 });
    expect(readBasket({ place: "Buka", items }, shop({ price: 390000 }))).toHaveProperty("error");
    expect(readBasket({ place: "Buka", items }, shop({ subtotal: 430000 }))).toHaveProperty("error");
    expect(shop([3900, 400]).amount(400)).toBe(true);
  });

  it("adds the basket up itself unless the shop said the total", () => {
    const items = [{ name: "Jollof", quantity: 1, price: 4500 }, { name: "Moin moin", quantity: 2, price: 900 }];
    const cart = { lines: [{ price: 4500 }, { total: 1800 }] };
    expect(readBasket({ place: "Buka", items, total: 9999 }, shop(cart))).toMatchObject({ total: 6300 });
    expect(readBasket({ place: "Buka", items, total: 6500 }, shop(cart, { subtotal: 6500 }))).toMatchObject({ total: 6500 });
  });

  it("asks for a yes only to the quote that is waiting for it", () => {
    const evidence = shop({ data: { checkout_id: "co_1", expires_at: "2026-12-25T18:05:00Z", quote: { amounts: { items: 630000, delivery: 120000, payable: 750000 } } } }, { data: { checkout_id: "co_2", quote: { payable: 990000 } } }, { wallet: { balance: 1824000 }, cards: [{ label: "Visa •••• 4821" }] });
    const now = Date.parse("2026-12-25T18:01:00Z");
    const asked = { app: "Chowdeck", place: "Mama Ronke’s", total: 7500, lines: [{ label: "Food", amount: 6300 }, { label: "Delivery", amount: 1200 }], to: "Home, Yaba", ways: [{ label: "Wallet", detail: "₦18,240", chosen: true }, { label: "Card", detail: "ends 4821" }, { label: "Card", detail: "ends 9999" }], expires_at: "2026-12-25T18:05:00Z" };
    expect(readApproval(asked, evidence, evidence.about("co_1"), now)).toEqual({
      app: "Chowdeck", place: "Mama Ronke’s", currency: "NGN", total: 7500, lines: asked.lines, to: "Home, Yaba", expiresAt: "2026-12-25T18:05:00.000Z",
      ways: [{ label: "Wallet", detail: "₦18,240", chosen: true }, { label: "Card", detail: "ends 4821", chosen: false }, { label: "Card", chosen: false }],
    });
    // Nothing waiting, another checkout's price, a price of its own, or a quote that ran out.
    expect(readApproval(asked, evidence, null, now)).toHaveProperty("error");
    expect(readApproval(asked, evidence, evidence.about("co_2"), now)).toHaveProperty("error");
    expect(readApproval(asked, evidence, evidence.about("co_9"), now)).toHaveProperty("error");
    expect(readApproval({ ...asked, total: 7000 }, evidence, evidence.about("co_1"), now)).toHaveProperty("error");
    expect(readApproval(asked, evidence, evidence.about("co_1"), now + 10 * 60_000)).toHaveProperty("error");
  });

  it("gives the basket the photos its choices had, or the menu's", () => {
    const basket = { currency: "NGN", place: "Chicken Republic - Idi iroko", items: [{ name: "Refuel Max Combo", quantity: 1, price: 3900, id: "9" }, { name: "Moin moin", quantity: 1, price: 900 }, { name: "Pack", quantity: 1, price: 400 }], total: 5200 };
    const picks = JSON.stringify({ currency: "NGN", picks: [{ name: "Refuel Max", place: "Elsewhere", id: "9", image: "https://c.com/a.jpg" }, { name: "Moin Moin", place: "Chicken Republic", image: "https://c.com/b.jpg" }, { name: "Pack", place: "Buka", image: "https://c.com/other.jpg" }] });
    expect(withPhotos(basket, ["not json", picks], shop()).items.map((item) => item.image)).toEqual(["https://c.com/a.jpg", "https://c.com/b.jpg", undefined]);
    const menu = { data: [{ id: 9, name: "Refuel Max Combo", images: [{ url: "https://c.com/m.jpg" }] }, { id: 3, name: "Moin moin", image_url: "https://c.com/n.jpg" }] };
    expect(withPhotos(basket, [], shop(menu)).items.map((item) => item.image)).toEqual(["https://c.com/m.jpg", "https://c.com/n.jpg", undefined]);
  });

  it("makes the basket card from the shop's own basket, without the model", () => {
    const cart = (total: number, items: object[]) => ({ status: "success", data: { id: 1, vendor_id: 77, currency: "NGN", total_price: total, cart_items: items } });
    const combo = { item_id: 9, name: "Refuel Max Combo", quantity: 1, price_per_quantity: 390000, discount_price: null };
    const pack = { item_id: 4, name: "Take-away pack", quantity: 1, price_per_quantity: 40000, discount_price: 0 };
    const picks = JSON.stringify({ currency: "NGN", picks: [{ name: "Refuel Max Combo", place: "Chicken Republic - Idi iroko", note: "Jollof, coleslaw", id: "9", image: "https://c.com/a.jpg" }] });
    const make = (data: unknown, shown = [picks], evidence = shop()) => basketCard(basketIn(data)!, { app: "Chowdeck", minor: true, shown, evidence });
    const card = { currency: "NGN", place: "Chicken Republic - Idi iroko", total: 4300, items: [{ name: "Refuel Max Combo", quantity: 1, price: 3900, note: "Jollof, coleslaw", id: "9", image: "https://c.com/a.jpg" }, { name: "Take-away pack", quantity: 1, price: 400, id: "4" }] };
    expect(make(cart(430000, [combo, pack]))).toEqual(card);
    // As JSON text, and with nothing shown before: the shop's name from its menu, else the app's.
    expect(make(JSON.stringify(cart(430000, [combo, pack])))).toEqual(card);
    expect(make(cart(40000, [pack]), [], shop({ vendor: { id: 77, name: "Buka" } }))?.place).toBe("Buka");
    expect(make(cart(40000, [pack]), [])?.place).toBe("Chowdeck");
    // More than one, and each way a discount may be meant.
    expect(make(cart(780000, [{ ...combo, quantity: 2 }]))?.items[0]).toMatchObject({ quantity: 2, price: 3900 });
    expect(make(cart(300000, [{ ...combo, discount_price: 300000 }]))?.items[0].price).toBe(3000);
    expect(make(cart(300000, [{ ...combo, discount_price: 90000 }]))?.items[0].price).toBe(3000);
    // Just begun, the shop gives no total (Chowdeck, 2026-12-27): it is what the lines come to.
    const begun = { status: "success", data: { id: 5, vendor_id: 77, cart_items: [{ item_id: 9, type: "menu", name: "Refuel Max Combo", quantity: 2, price_per_quantity: 390000 }], bag_information: null } };
    expect(make(begun)).toMatchObject({ total: 7800, items: [{ quantity: 2, price: 3900, image: "https://c.com/a.jpg" }] });
    expect(make(cart(0, [combo]))?.total).toBe(3900);
    // A side that costs more: the shop's total stands, and so does its price for the dish.
    expect(make(cart(450000, [combo]))).toMatchObject({ total: 4500, items: [{ price: 3900 }] });
    // A line without its price has the one it was chosen at; with none anywhere there is no card.
    expect(make({ data: { vendor_id: 77, cart_items: [{ item_id: 9, name: "Refuel Max Combo", quantity: 1 }] } }, [JSON.stringify({ currency: "NGN", picks: [{ name: "Refuel Max Combo", id: "9", price: 3900 }] })])?.total).toBe(3900);
    expect(make({ data: { vendor_id: 77, cart_items: [{ item_id: 3, name: "Mystery", quantity: 1 }] } })).toBeNull();
    // An empty basket, and no basket at all.
    expect(make(cart(0, []))).toBeNull();
    expect(basketIn({ data: [{ id: 1, items: [] }] })).toBeNull();
  });

  it("does not put the basket in the way of checking out", () => {
    for (const text of ["Check out.", "Make it 2 Jollof, then check out.", "Check out my basket at Buka: 1 Jollof.", "order it"]) expect(wantsCheckout(text)).toBe(true);
    for (const text of ["This one: Refuel Max Combo, from Chicken Republic - Idi iroko.", "I can’t see the basket.", "add a coke"]) expect(wantsCheckout(text)).toBe(false);
    // Before any basket was seen, that is choosing.
    expect(wantsCheckout("I'll order this one", false)).toBe(false);
    expect(wantsCheckout("check out", false)).toBe(true);
  });

  it("reads amounts and lists however the model wrote them", () => {
    const cart = shop({ id: 77, items: [{ name: "Jollof", unit_price: 390000 }], subtotal: 780000 });
    expect(readBasket({ place: "Buka", items: JSON.stringify([{ name: "Jollof", quantity: "2", price: "₦3,900.00", id: 77 }]), total: "7,800" }, cart)).toEqual({
      currency: "NGN", place: "Buka", items: [{ name: "Jollof", quantity: 2, price: 3900, id: "77" }], total: 7800,
    });
  });

  it("shows the choices without a price the shop left out", () => {
    const picks = [{ name: "Jollof", price: 4500 }, { name: "Asun", price: 1 }];
    expect(readPicks({ picks }, shop({ price: 4500 }))).toEqual({ currency: "NGN", picks: [{ name: "Jollof", price: 4500 }, { name: "Asun" }] });
  });

  it("always adds up to what they pay, and never counts down to a time it is not sure of", () => {
    const quote = shop({ checkout_id: 5, expires_at: "2026-12-25 18:05:00", amounts: { items: 430000, delivery: 150000, total: 626500 } });
    const asked = { app: "Chowdeck", place: "Buka", total: "6,265", expires_at: "2026-12-25 18:05:00", lines: [{ label: "Food", amount: 4300 }, { label: "Delivery", amount: 1500 }, { label: "Service", amount: 460 }] };
    const now = Date.parse("2026-12-25T18:01:00Z");
    expect(readApproval(asked, quote, quote.about("5"), now)).toEqual({
      app: "Chowdeck", place: "Buka", currency: "NGN", total: 6265, ways: [], lines: [{ label: "Food", amount: 4300 }, { label: "Delivery", amount: 1500 }, { label: "Other fees", amount: 465 }],
    });
    expect(readApproval({ ...asked, lines: [{ label: "Food", amount: 4300 }, { label: "Subtotal", amount: 4300 }] }, quote, quote.about("5"), now)).toMatchObject({ total: 6265, lines: [] });
  });

  it("tells the next turn what was shown, in order", () => {
    const raw = JSON.stringify({ currency: "NGN", picks: [{ name: "Jollof", place: "Buka", price: 4500, id: "a1" }, { name: "Fried rice" }] });
    expect(shopCardNote("show_picks", raw)).toContain("1. Jollof, Buka, NGN 4500 (id a1); 2. Fried rice");
    expect(shopCardNote("show_basket", "not json")).toContain("basket");
  });
});
