import { describe, expect, it } from "vitest";
import { addressedClassic } from "@/lib/tensor-shared-whatsapp";

const projects = [
  { id: "salon", name: "Lekki Salon" },
  { id: "shop", name: "Shop" },
  { id: "shopfront", name: "Shopfront" },
];

describe("addressedClassic", () => {
  it("leaves a message with no @ alone", () => {
    expect(addressedClassic("what came in today?", projects)).toEqual({ to: null, rest: "what came in today?" });
  });

  it("finds a project by its name, spaces and case included", () => {
    expect(addressedClassic("@lekki salon, any bookings?", projects)).toEqual({ to: projects[0], rest: "any bookings?" });
  });

  it("takes the longest name that fits, and only whole names", () => {
    expect(addressedClassic("@Shopfront hi", projects)).toEqual({ to: projects[2], rest: "hi" });
    expect(addressedClassic("@Shop hi", projects)).toEqual({ to: projects[1], rest: "hi" });
    expect(addressedClassic("@Shopping list", projects)).toEqual({ to: null, rest: "@Shopping list" });
  });

  it("goes back to their chat on @Tensor", () => {
    expect(addressedClassic("@Tensor: back to you", projects)).toEqual({ to: "tensor", rest: "back to you" });
  });

  it("switches with nothing else said", () => {
    expect(addressedClassic("@Shop", projects)).toEqual({ to: projects[1], rest: "" });
  });
});
