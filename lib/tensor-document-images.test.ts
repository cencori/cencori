import { writeFileSync } from "node:fs";
import { Document, Packer, Paragraph, TextRun } from "docx";
import JSZip from "jszip";
import sharp from "sharp";
import { beforeAll, describe, expect, it, vi } from "vitest";

const stored = new Map<string, Uint8Array>();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/storage/files", () => ({
  fileUrl: (bucket: string, key: string) => `https://cencori.com/api/files/${bucket}/${key}`,
  getFile: async (bucket: string, key: string) => (stored.has(`${bucket}/${key}`) ? new Response(new Uint8Array(stored.get(`${bucket}/${key}`)!)) : null),
  putFile: async (bucket: string, key: string, bytes: Uint8Array) => (stored.set(`${bucket}/${key}`, bytes), { error: null }),
}));
const { imagesIn, keepImage, readImage, withSentImages } = await import("@/lib/tensor-document-images");
const { readImageName, shownSize } = await import("@/lib/tensor-document-image-names");
const { documentDocx, documentMarkdown, documentPdf } = await import("@/lib/tensor-documents");
const { readWord } = await import("@/lib/tensor-document-word");
const { wordHtml } = await import("@/lib/tensor-document-word-look");
const { folderOf } = await import("@/lib/tensor-seen-pictures");

const [ADA, BEN, CHAT] = ["ada", "ben", "chat1"];
const paint = (width: number, height: number, alpha = 1) => sharp({ create: { background: { alpha, b: 60, g: 90, r: 200 }, channels: 4, height, width } });
let name = "";

describe("pictures in a document", () => {
  beforeAll(async () => {
    name = await keepImage(ADA, new Uint8Array(await paint(1200, 600).png().toBuffer()));
  });

  it("are kept under their owner, named by their size, and no one else's to read", async () => {
    expect(readImageName(name)).toMatchObject({ height: 600, width: 1200 });
    expect((await readImage(ADA, name))?.type).toBe("image/png");
    expect(await readImage(BEN, name)).toBeNull();
    expect(await readImage(ADA, name.replace("image:", "image:../"))).toBeNull();
    expect((await imagesIn(BEN, `![](${name})`)).size).toBe(0);
  });

  it("are turned upright, made no larger than needed, and lose what the camera said", async () => {
    const photo = await sharp({ create: { background: "#369", channels: 3, height: 1500, width: 3000 } }).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const kept = await keepImage(ADA, new Uint8Array(photo));
    expect(readImageName(kept)).toMatchObject({ height: 2000, width: 1000 });
    expect((await sharp((await readImage(ADA, kept))!.bytes).metadata()).orientation).toBeUndefined();
  });

  it("are refused when they are not pictures", async () => {
    await expect(keepImage(ADA, new TextEncoder().encode("<svg onload=alert(1)>"))).rejects.toThrow("cannot be added");
    await expect(keepImage(ADA, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]))).rejects.toThrow("could not be read");
  });

  it("are drawn no wider than the words, and as wide as was asked", () => {
    expect(shownSize(name, 640)).toEqual({ height: 320, width: 640 });
    expect(shownSize(`${name}-50`, 640)).toEqual({ height: 160, width: 320 });
    expect(shownSize(name.replace("1200x600", "100x50"), 640)).toEqual({ height: 50, width: 100 });
    expect(shownSize(name.replace("1200x600", "1000x4000"), 640)!.height).toBe(860);
    expect(shownSize(name.replace("1200x600", "1000x4000"), 640, 600)!.height).toBe(550);
    expect(shownSize(`${name}-500`, 640)).toBeNull();
  });

  it("sent in the conversation become the document's own, and no other address is fetched", async () => {
    const png = new Uint8Array(await paint(40, 20).png().toBuffer());
    stored.set(`tensor-images/chats/${CHAT}/a.png`, png);
    stored.set(`tensor-images/${folderOf(ADA)}b.png`, png);
    stored.set("tensor-images/chats/other/c.png", png);
    const at = (key: string) => `https://cencori.com/api/files/tensor-images/${key}`;
    const { body, missed } = await withSentImages(ADA, CHAT, `![Logo](${at(`chats/${CHAT}/a.png`)})\n\n![](${at(`${folderOf(ADA)}b.png`)})\n\n![x](${at("chats/other/c.png")}) ![y](${at(`chats/${CHAT}/../other/c.png`)}) ![z](https://evil.test/p.png)`);
    expect(body).toMatch(/^!\[Logo\]\(image:[0-9a-f]{32}-40x20\)\n\n!\[\]\(image:[0-9a-f]{32}-40x20\)\n\n!\[x\]\(https/);
    expect(missed).toBe(3);
    // One that was there before is no news; and text made to be slow to read is not.
    expect((await withSentImages(ADA, CHAT, "![z](https://evil.test/p.png) more", "![z](https://evil.test/p.png)")).missed).toBe(0);
    const began = performance.now();
    await withSentImages(ADA, CHAT, "![".repeat(100_000));
    expect(performance.now() - began).toBeLessThan(2_000);
  });

  it("go into the Word, PDF and Markdown made from it", async () => {
    const body = `# Plan\n\n![The **site** plan](${name}-60)\n\nSome words.\n\n| Logo | Name |\n| --- | --- |\n| ![](${name}) | Arcie |\n\n- one\n\n  ![In a list](${name}-30)\n\n![Elsewhere](https://evil.test/p.png)`;
    const doc = { body, title: "Plan", user_id: ADA };
    const zip = await JSZip.loadAsync(await documentDocx(doc));
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml.match(/<w:drawing>/g)).toHaveLength(3);
    expect(xml).toContain("The site plan");
    expect(xml).toContain("[Elsewhere]");
    const pdf = await documentPdf(doc);
    expect(pdf.toString("latin1").match(/\/Subtype\s*\/Image/g)!.length).toBeGreaterThan(0);
    if (process.env.KEEP_IN) writeFileSync(`${process.env.KEEP_IN}/plain.pdf`, pdf);
    expect(await documentMarkdown(doc)).toContain("](data:image/png;base64,");
  }, 30_000);

  it("go into a Word file of theirs, which is otherwise as it was", async () => {
    const theirs = new Uint8Array(await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph({ children: [new TextRun({ bold: true, color: "C00000", text: "ACME LIMITED" })] }), new Paragraph("The fee is 500 a month."), new Paragraph("Signed.")] }] })));
    stored.set("tensor-files/acme", theirs);
    const { body, look } = await readWord(theirs);
    const next = body.replace("\n\nSigned.", `\n\n![Our stamp](${name}-40)\n\nSigned here ![](${name}-10) by us.`);
    const doc = { body: next, source: { key: "acme", look, name: "Acme.docx" }, title: "Acme", user_id: ADA };
    const made = await documentDocx(doc);
    const zip = await JSZip.loadAsync(made);
    const xml = await zip.file("word/document.xml")!.async("string");
    expect(xml.match(/<w:drawing>/g)).toHaveLength(2);
    expect(xml).toContain('<w:color w:val="C00000"/>');
    expect(xml).toContain("Our stamp");
    const ids = [...xml.matchAll(/r:embed="([^"]+)"/g)].map((one) => one[1]);
    const rels = await zip.file("word/_rels/document.xml.rels")!.async("string");
    for (const id of ids) {
      const target = new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)![1]!;
      expect(zip.file(`word/${target}`)).not.toBeNull();
    }
    expect(await zip.file("[Content_Types].xml")!.async("string")).toMatch(/Extension="png"/i);
    // It opens again as the same words, its pictures now the file's own.
    expect((await readWord(new Uint8Array(made))).body).toMatch(/!\[[^\]]*\]\(word:1\)\nOur stamp|!\[[^\]]*\]\(word:1\)\n\*Our stamp\*/);
    const pdf = await documentPdf(doc);
    if (process.env.KEEP_IN) writeFileSync(`${process.env.KEEP_IN}/word.pdf`, pdf);
    expect(pdf.toString("latin1")).toMatch(/\/Subtype\s*\/Image/);
  }, 30_000);
});

it("a Word file's changed words are whole in its PDF", async () => {
  const theirs = new Uint8Array(await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph("The fee is 500 a month."), new Paragraph("Signed.")] }] })));
  const { body } = await readWord(theirs);
  const words = (await wordHtml(theirs, `${body.replace("500", "650 naira")}\n\nA whole new paragraph.`)).html.replace(/<[^>]+>/g, "");
  expect(words).toContain("The fee is 650 naira a month.");
  expect(words).toContain("A whole new paragraph.");
});
