import { inflateRawSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { reportDocx, reportHtml } from "@/lib/tensor-research-export";

const LINES = "**Prepared for:** Mantrac\n**Prepared by:** Arcie\n**Date:** 31 December\n\nNext.";

/** One file out of a zip, by its name. */
function unzip(zip: Buffer, name: string): string {
  for (let at = zip.indexOf("PK\x01\x02", 0, "latin1"); at >= 0; at = zip.indexOf("PK\x01\x02", at + 4, "latin1")) {
    const length = zip.readUInt16LE(at + 28);
    if (zip.toString("utf8", at + 46, at + 46 + length) !== name) continue;
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + zip.readUInt32LE(at + 20));
    return (zip.readUInt16LE(at + 10) ? inflateRawSync(data) : data).toString("utf8");
  }
  throw new Error(`${name} is not in the file`);
}

describe("a document to download", () => {
  it("keeps each line of a paragraph on its own line in the PDF's page", async () => {
    const html = await reportHtml(LINES, "Quote");
    expect(html).toMatch(/Mantrac<br>\s*<strong>Prepared by:<\/strong> Arcie<br>\s*<strong>Date:/);
    expect(html.match(/<br>/g)).toHaveLength(2);
  });

  it("does the same in Word", async () => {
    const xml = unzip(await reportDocx(LINES, "Quote"), "word/document.xml");
    expect(xml.match(/<w:br\/>/g)).toHaveLength(2);
    expect(xml.indexOf("Mantrac")).toBeLessThan(xml.indexOf("<w:br/>"));
  });
});
