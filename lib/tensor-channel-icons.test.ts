import { describe, expect, it } from "vitest";
import { CHANNEL_ICONS, pictureIcon } from "@/lib/tensor-channel-icons";

describe("channel icons", () => {
  it("takes one of the set, with or without the variation selector", () => {
    for (const icon of CHANNEL_ICONS) expect(pictureIcon(icon)).toBe(icon);
    expect(pictureIcon("\u2708")).toBe("✈️");
    expect(pictureIcon(" ⚽ ")).toBe("⚽️");
  });

  it("is null for anything there is no picture of", () => {
    for (const not of ["🧪", "", "chat", null, undefined, 7]) expect(pictureIcon(not)).toBeNull();
  });
});
