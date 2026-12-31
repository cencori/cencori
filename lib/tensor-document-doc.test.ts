import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { docxOfDoc, isOldWord } from "@/lib/tensor-document-doc";
import { OLD } from "@/lib/tensor-document-doc.fixture";
import { isWord, readWord, WordError, writeWord } from "@/lib/tensor-document-word";

const old = (change?: (bytes: Buffer) => void) => {
  const bytes = Buffer.from(OLD);
  change?.(bytes);
  return new Uint8Array(bytes);
};
/** Where the document's own stream starts. */
const HEAD = OLD.indexOf(Buffer.from([0xec, 0xa5]));

describe("an old Word file (.doc)", () => {
  it("is told by its first bytes, and taken as a Word file", () => {
    expect(isOldWord(old())).toBe(true);
    expect(isOldWord(new Uint8Array([0x50, 0x4b, 3, 4]))).toBe(false);
    expect(isWord("Lease.DOC", "")).toBe(true);
    expect(isWord("Lease", "application/msword")).toBe(true);
    expect(isWord("Lease.docs", "")).toBe(false);
  });

  it("becomes a .docx with its words, looks and table", async () => {
    const made = new Uint8Array(await docxOfDoc(old()));
    const { body, isKept } = await readWord(made);
    expect(isKept).toBe(true);
    expect(body).toContain("Service agreement");
    expect(body).toContain("The fee is **₦500,000** in *all*, paid monthly.");
    expect(body).toMatch(/\| Month \| Amount \|\n\| -+ \| -+ \|\n\| May \| 200 \|/);
    const xml = await (await JSZip.loadAsync(made)).file("word/document.xml")!.async("string");
    expect(xml).toContain('<w:color w:val="193C66"/>');
    expect(xml).toMatch(/<w:jc w:val="center"\/>.*Signed in Lagos/);
  });

  it("takes changes as any other Word file does", async () => {
    const made = new Uint8Array(await docxOfDoc(old()));
    const { body } = await readWord(made);
    const next = body.replace("paid monthly", "paid on the 1st").replace("| 200 |", "| 350 |");
    expect((await readWord(new Uint8Array(await writeWord(made, next)))).body).toBe(next);
  });

  it("says why when it cannot be opened", async () => {
    await expect(docxOfDoc(old((one) => one.writeUInt16LE(one.readUInt16LE(HEAD + 10) | 0x100, HEAD + 10)))).rejects.toThrow(/password/);
    await expect(docxOfDoc(old((one) => one.writeUInt16LE(0xa5dc, HEAD)))).rejects.toThrow(/before 1997/);
    await expect(docxOfDoc(old().subarray(0, 3000))).rejects.toThrow(WordError);
  });

  it("never hangs or fails in another way on a broken file", async () => {
    let seed = 7;
    const next = (most: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % most;
    for (let n = 0; n < 300; n += 1) {
      const broken = old((one) => {
        for (let k = 0; k < 12; k += 1) one[next(one.length)] = next(256);
      });
      await docxOfDoc(broken).catch((problem: unknown) => expect(problem).toBeInstanceOf(WordError));
    }
  }, 30_000);
});
