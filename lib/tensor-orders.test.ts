import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { endsOf, foundSpots, moved, newsOf, orderIdIn, placesOrder, changesBasket, readStatus, stateOf } from "./tensor-orders";
import { drawMap, readTile, viewOf } from "./tensor-order-map";

const now = new Date("2026-12-25T18:30:00Z");

describe("an order's state", () => {
  it("is read from the shop's word for it", () => {
    const words: Record<string, string | null> = {
      accepted: "preparing", PREPARING: "preparing", "Order received": "received", awaiting_pickup: "preparing", ready_for_pickup: "preparing",
      rider_arrived_at_vendor: "preparing", picked: "on_way", "Picked up": "on_way", in_transit: "on_way", out_for_delivery: "on_way", "On the way": "on_way", arriving_soon: "on_way",
      arrived: "arrived", ORDER_ARRIVED_AT_CUSTOMER_LOCATION: "arrived", delivered: "delivered", completed: "delivered", cancelled: "cancelled", mystery: null,
    };
    for (const [word, state] of Object.entries(words)) expect([word, stateOf(word)]).toEqual([word, state]);
  });

  it("is never the answer's own success, and comes out of JSON text too", () => {
    expect(readStatus({ status: "success", data: { reference: "CD-1", status: "picked", delivery_pin: "4096" } })).toEqual({ said: "picked", state: "on_way", pin: "4096" });
    expect(readStatus(JSON.stringify({ status: "success", data: { order: { status: "arrived", pin: 1234 } } }))).toEqual({ said: "arrived", state: "arrived", pin: "1234" });
    expect(readStatus({ status: "success" })).toEqual({ said: "", state: null, pin: null });
  });

  it("only moves forwards, tells them once each, and forgets the code when it is over", () => {
    const row = { state: "preparing" as const, pin: null };
    expect(moved(row, { state: "on_way", pin: "4096" }, now)).toEqual({ patch: { failures: 0, pin: "4096", state: "on_way", since: now.toISOString() }, tell: "on_way" });
    expect(moved({ state: "arrived", pin: "4096" }, { state: "on_way", pin: null }, now)).toEqual({ patch: { failures: 0, pin: "4096" }, tell: null });
    expect(moved({ state: "arrived", pin: "4096" }, { state: "arrived", pin: null }, now).tell).toBeNull();
    expect(moved(row, { state: null, pin: null }, now)).toEqual({ patch: { failures: 0, pin: null }, tell: null });
    expect(moved({ state: "arrived", pin: "4096" }, { state: "delivered", pin: "4096" }, now)).toEqual({ patch: { failures: 0, pin: null, state: "delivered", since: now.toISOString(), ended_at: now.toISOString() }, tell: null });
    expect(moved(row, { state: "cancelled", pin: null }, now).tell).toBe("cancelled");
  });

  it("says the code only when the rider is there", () => {
    const order = { app: "Chowdeck", place: "Mama Ronke’s", pin: "4096" };
    expect(newsOf("arrived", order)).toContain("4096");
    expect(newsOf("on_way", order)).not.toContain("4096");
  });

  it("knows the action that places one, and finds its id", () => {
    expect(["create_cart", "update_cart_item", "get_cart", "clear_cart", "prepare_checkout"].filter((action) => changesBasket("chowdeck", action, action.startsWith("get") ? "GET" : "POST"))).toEqual(["create_cart", "update_cart_item"]);
    expect([placesOrder("chowdeck", "confirm_checkout"), placesOrder("chowdeck", "prepare_checkout"), placesOrder("gmail", "confirm_checkout")]).toEqual([true, false, false]);
    expect(orderIdIn({ status: "success", data: { order_id: 8812 } })).toBe("8812");
    expect(orderIdIn({ data: { order: { id: "ord_1" } } })).toBe("ord_1");
    expect(orderIdIn({ data: { checkout_id: "co_1" } })).toBeNull();
    expect(orderIdIn({ status: "success", data: { id: 991, reference: "CD-1", status: "pending" } })).toBe("991");
    expect(orderIdIn({ status: "success", data: { id: "x", wallet: { id: "w1" } } })).toBeNull();
  });
});

describe("an order's map", () => {
  const vendors = { data: [{ id: 7, name: "Mama Ronke's Kitchen", location: { latitude: 6.5095, longitude: 3.3711 } }, { id: 8, name: "Buka Express", lat: "6.52", lng: "3.38" }] };
  const addresses = { data: [{ id: "a1", pretty_name: "Home, Yaba", latitude: 6.4969, longitude: 3.3841 }, { id: "a2", pretty_name: "Office", latitude: 6.43, longitude: 3.42 }] };

  it("is between the shop by its name and the address the order is for", () => {
    const spots = [...foundSpots("search_restaurants", vendors), ...foundSpots("get_saved_addresses", addresses)];
    expect(endsOf(spots, "Mama Ronke’s", "a1")).toEqual({ from: { lat: 6.5095, lng: 3.3711 }, to: { lat: 6.4969, lng: 3.3841 } });
    // Two addresses and no knowing which: that end is left off, never guessed.
    expect(endsOf(spots, "Another place", null)).toEqual({ from: null, to: null });
    expect(endsOf(foundSpots("resolve_address", { latitude: 6.4969, longitude: 3.3841 }), null, null).to).toEqual({ lat: 6.4969, lng: 3.3841 });
  });

  it("keeps both ends in sight, and draws the streets it is given", () => {
    const from = { lat: 6.5095, lng: 3.3711 };
    const to = { lat: 6.4969, lng: 3.3841 };
    const view = viewOf([from, to]);
    const tile = { x: Math.floor((view.left / view.scale) * 2 ** view.tileZoom), y: Math.floor((view.top / view.scale) * 2 ** view.tileZoom) };
    const map = drawMap([{ ...tile, layers: new Map([["transportation", [{ kind: 2, tags: { class: "primary" }, lines: [[[0, 0], [1, 1]]] }]]]) }], view, from, to);
    for (const end of [map.from!, map.to!]) {
      expect(end[0]).toBeGreaterThan(40);
      expect(end[0]).toBeLessThan(303);
      expect(end[1]).toBeGreaterThan(30);
      expect(end[1]).toBeLessThan(156);
    }
    expect(map.streets).toHaveLength(1);
    expect(map.streets[0]!.d).toMatch(/^M-?[\d.]+ -?[\d.]+L/);
  });

  it("reads a tile's lines and what they are", () => {
    // One layer "transportation", a line (0,0) to (4096,0), class "minor".
    const field = (number: number, body: number[]) => [number * 8 + 2, body.length, ...body];
    const ascii = (value: string) => [...value].map((letter) => letter.charCodeAt(0));
    const feature = [...field(2, [0, 0]), 24, 2, ...field(4, [9, 0, 0, 10, 128, 64, 0])];
    const layer = [...field(1, ascii("transportation")), ...field(2, feature), ...field(3, ascii("class")), ...field(4, field(1, ascii("minor"))), 40, 128, 32];
    const shapes = readTile(new Uint8Array(field(3, layer)), new Set(["transportation"])).get("transportation");
    expect(shapes).toEqual([{ kind: 2, tags: { class: "minor" }, lines: [[[0, 0], [1, 0]]] }]);
  });
});
