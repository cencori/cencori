import { describe, expect, it } from "vitest";
import { balanceOf, readItems } from "@/lib/studio/dues";

describe("money owed", () => {
  it("totals items as quantity times price, to the kobo", () => {
    const read = readItems([
      { name: "Wardrobe, 3 doors", quantity: 1, unit_price: 450000 },
      { name: "Handles", quantity: 6, unit_price: 1250.5 },
    ]);
    expect(read).toEqual({
      items: [
        { name: "Wardrobe, 3 doors", quantity: 1, unit_price: 450000 },
        { name: "Handles", quantity: 6, unit_price: 1250.5 },
      ],
      total: 457503,
    });
  });

  it("takes a price under either name, and a missing quantity as one", () => {
    expect(readItems([{ name: "First term fees", price: 180000 }])).toEqual({ items: [{ name: "First term fees", quantity: 1, unit_price: 180000 }], total: 180000 });
  });

  it("refuses items it cannot read rather than guess", () => {
    expect(readItems([{ quantity: 1, unit_price: 5 }])).toHaveProperty("error");
    expect(readItems([{ name: "Tiles", quantity: -2, unit_price: 5 }])).toHaveProperty("error");
    expect(readItems([{ name: "Tiles", quantity: 2, unit_price: "lots" }])).toHaveProperty("error");
    expect(readItems("wardrobe")).toHaveProperty("error");
  });

  it("owes what is left, never less than nothing", () => {
    expect(balanceOf({ total: 180000, paid: 100000 })).toBe(80000);
    expect(balanceOf({ total: 180000, paid: 200000 })).toBe(0);
    expect(balanceOf({ total: 0.3, paid: 0.1 })).toBe(0.2);
  });
});
