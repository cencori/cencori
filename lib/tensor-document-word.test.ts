import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { keyOf, leavesOf, markdownOf } from "@/lib/tensor-document-leaves";
import { isWord, readWord, WordError, writeWord } from "@/lib/tensor-document-word";
import { wordHtml, wordView } from "@/lib/tensor-document-word-look";

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const run = (text: string, looks = "") => `<w:r>${looks ? `<w:rPr>${looks}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inside: string, settings = "") => `<w:p>${settings ? `<w:pPr>${settings}</w:pPr>` : ""}${inside}</w:p>`;
const style = (id: string) => `<w:pStyle w:val="${id}"/>`;
const item = (text: string, num: number, level = 0) => p(run(text), `<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${num}"/></w:numPr>`);
const cell = (inside: string, settings = "") => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${settings}</w:tcPr>${inside}</w:tc>`;
const picture = '<w:r><w:drawing><a:blip r:embed="rId9"/></w:drawing></w:r>';

const LETTER = [
  p(run("Acme Limited", '<w:color w:val="C00000"/><w:sz w:val="40"/>'), '<w:jc w:val="center"/>'),
  p(""),
  p(run("Agreement"), style("Heading1")),
  p(`${run("Client: ", "<w:b/>")}${run("Mr. Ade", '<w:highlight w:val="yellow"/>')}`),
  p(`${run("The fee is ")}${run("₦500,000", "<w:b/>")}${run(" in all")}<w:r><w:footnoteReference w:id="2"/></w:r>${run(", paid on ")}<w:hyperlink r:id="rId5">${run("our site", '<w:rStyle w:val="Hyperlink"/>')}</w:hyperlink>${run(".")}`),
  p(picture),
  item("Design", 1),
  item("Logo", 1, 1),
  item("Build", 1),
  item("Sign", 2),
  item("Pay", 2),
  `<w:tbl><w:tblPr><w:tblStyle w:val="Fancy"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(p(run("Item", "<w:b/>")))}${cell(p(run("Cost", "<w:b/>")))}</w:tr><w:tr>${cell(p(run("Design")))}${cell(p(run("300", '<w:color w:val="00B050"/>'), '<w:jc w:val="right"/>'))}</w:tr><w:tr>${cell(p(run("Build")))}${cell(p(run("200", '<w:color w:val="00B050"/>'), '<w:jc w:val="right"/>'))}</w:tr></w:tbl>`,
  p(`${run("Old and ")}<w:ins w:id="7" w:author="A">${run("new")}</w:ins><w:del w:id="8" w:author="A"><w:r><w:delText>gone</w:delText></w:r></w:del>${run(" words")}`),
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell(p(run("Over both")), '<w:gridSpan w:val="2"/>')}</w:tr><w:tr>${cell(p(run("Left")))}${cell(p(run("One")) + p(run("Two")))}</w:tr></w:tbl>`,
  p(run("Yours,"), '<w:spacing w:before="400"/>'),
];

async function word(body: string[], more: { numbering?: boolean } = {}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`);
  const isListed = more.numbering !== false;
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>${isListed ? `<Relationship Id="rId2" Type="${REL}/numbering" Target="numbering.xml"/>` : ""}<Relationship Id="rId7" Type="${REL}/header" Target="header1.xml"/><Relationship Id="rId5" Type="${REL}/hyperlink" Target="https://acme.example/pay" TargetMode="External"/></Relationships>`,
  );
  zip.file("word/styles.xml", `<?xml version="1.0"?><w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Garamond"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/></w:style></w:styles>`);
  const lists = (id: number, format: string) => `<w:abstractNum w:abstractNumId="${id}">${[0, 1].map((level) => `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${format}"/></w:lvl>`).join("")}</w:abstractNum>`;
  if (isListed) zip.file("word/numbering.xml", `<?xml version="1.0"?><w:numbering ${NS}>${lists(0, "bullet")}${lists(1, "decimal")}<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>`);
  zip.file("word/header1.xml", `<w:hdr ${NS}>${p(run("Letterhead"))}</w:hdr>`);
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${NS}><w:body>${body.join("")}<w:sectPr><w:headerReference w:type="default" r:id="rId7"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1000" w:right="1200" w:bottom="1000" w:left="1200"/></w:sectPr></w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array" });
}
const xmlOf = async (file: Uint8Array, path = "word/document.xml") => (await JSZip.loadAsync(file)).file(path)!.async("string");
const same = (a: string, b: string) => expect(leavesOf(a).map(keyOf)).toEqual(leavesOf(b).map(keyOf));

describe("a document started from their Word file", () => {
  it("reads its headings, lists, tables, links and pictures as Markdown", async () => {
    const { body, isKept, look } = await readWord(await word(LETTER));
    expect(isKept).toBe(true);
    expect(body).toBe(
      [
        "Acme Limited",
        "# Agreement",
        "**Client:** Mr. Ade",
        "The fee is **₦500,000** in all, paid on [our site](https://acme.example/pay).",
        "![Picture](word:1)",
        "- Design\n  - Logo\n- Build",
        "1. Sign\n2. Pay",
        "| Item | Cost |\n| - | - |\n| Design | 300 |\n| Build | 200 |",
        "Old and new words",
        "| Over both | |\n| - | - |\n| Left | One<br>Two |",
        "Yours,",
      ].join("\n\n"),
    );
    expect(look).toMatchObject({ font: "Garamond", headings: { h1: { bold: true, size: 16 } }, page: { left: 60, top: 50 }, size: 12 });
  });

  it("is the very same file when nothing changed", async () => {
    const file = await word(LETTER);
    expect((await writeWord(file, (await readWord(file)).body)).equals(Buffer.from(file))).toBe(true);
  });

  it("writes only what changed, in the looks of the words it stands in for", async () => {
    const file = await word(LETTER);
    const { body } = await readWord(file);
    const next = body.replace("Mr. Ade", "Ms. Bisi").replace("₦500,000", "₦650,000").replace("| 300 |", "| 450 |");
    const out = await writeWord(file, next);
    const xml = await xmlOf(out);
    expect(xml).toMatch(/<w:highlight w:val="yellow"\/><\/w:rPr><w:t xml:space="preserve">Ms/);
    expect(xml).toMatch(/<w:b\/><\/w:rPr><w:t xml:space="preserve">₦650,000/);
    expect(xml).toMatch(/<w:color w:val="00B050"\/><\/w:rPr><w:t xml:space="preserve">450/);
    // What does not show is still there, and so is everything not touched.
    expect(xml).toContain('<w:footnoteReference w:id="2"/>');
    for (const n of [0, 2, 5, 6, 7, 8, 9, 10, 12, 13, 14]) expect(xml).toContain(LETTER[n]);
    expect(await xmlOf(out, "word/header1.xml")).toContain("Letterhead");
    expect((await readWord(out)).body).toBe(next);
  });

  it("adds, moves and takes away paragraphs, items, rows and columns", async () => {
    const file = await word(LETTER);
    const { body } = await readWord(file);
    const changes: ((was: string) => string)[] = [
      (was) => was.replace("- Build", "- Build\n- Launch"),
      (was) => was.replace("2. Pay", "2. Pay\n3. Start"),
      (was) => was.replace("| Build | 200 |", "| Build | 200 |\n| Care | 50 |"),
      (was) => was.replace("| Design | 300 |\n", ""),
      (was) => was.replace("| Item | Cost |\n| - | - |\n| Design | 300 |\n| Build | 200 |", "| Item | When | Cost |\n| - | - | - |\n| Design | May | 300 |\n| Build | June | 200 |"),
      (was) => was.replace("Yours,", "## Next steps\n\n1. Call\n2. Meet\n\nYours,"),
      (was) => `${was.replace("Acme Limited\n\n", "")}\n\nAcme Limited`,
      (was) => was.replace("in all", "**in *all***").replace("our site", "the site"),
      (was) => was.replace("One<br>Two", "One<br>Two<br>Three"),
      (was) => was.replace("![Picture](word:1)\n\n", ""),
      (was) => was.replace("new words", "new words, with [more](https://more.example/a?b=1&c=2)"),
      () => "Only this",
      () => "| New | Table |\n| - | - |\n| a | b |\n\n| Another | One |\n| - | - |\n| c | d |",
    ];
    for (const change of changes) {
      const next = change(body);
      expect(next).not.toBe(body);
      same((await readWord(await writeWord(file, next))).body, next);
    }
    const xml = await xmlOf(await writeWord(file, changes[4]!(body)));
    expect(xml).toContain('<w:tblStyle w:val="Fancy"/>');
    expect(xml.match(/<w:color w:val="00B050"\/>/g)!.length).toBeGreaterThanOrEqual(2);
  });

  it("sets in a quote and draws a line, in a file with no style for them", async () => {
    const file = await word([p(run("Hello"))]);
    const xml = await xmlOf(await writeWord(file, "Hello\n\n> As agreed\n\n---"));
    expect(xml).toMatch(/<w:ind w:left="567"\/><\/w:pPr>.*As agreed/);
    expect(xml).toContain("<w:pBdr>");
  });

  it("starts a new numbered list from 1, in a file with no lists at all too", async () => {
    const file = await word([p(run("Hello"))], { numbering: false });
    const next = "Hello\n\n1. One\n2. Two\n\nThen\n\n1. Again\n\n- Dot";
    const out = await writeWord(file, next);
    expect((await readWord(out)).body).toBe(next);
    expect(await xmlOf(out, "[Content_Types].xml")).toContain("/word/numbering.xml");
  });

  it("keeps through hundreds of random edits what the page says", async () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48271) % 2147483647) % most;
    const file = await word(LETTER);
    const { body } = await readWord(file);
    for (let n = 0; n < 250; n += 1) {
      let parts = body.split("\n\n");
      for (let k = 0; k <= random(4); k += 1) {
        const at = random(parts.length);
        const other = random(parts.length);
        const kind = random(6);
        if (kind === 0) parts = parts.filter((_, one) => one !== at);
        else if (kind === 1) parts = [...parts.slice(0, at), ["Fresh words here", "## A heading", "- One\n- Two\n  - Three", "1. First\n2. Second", "**Bold** and *slanted* and ~~struck~~"][random(5)]!, ...parts.slice(at)];
        else if (kind === 2) [parts[at], parts[other]] = [parts[other]!, parts[at]!];
        else if (kind === 3) parts[at] = parts[at]!.replace(/[A-Za-z]{3,}/, "Changed");
        else if (kind === 4 && /^[A-Z][^|]*$/.test(parts[at]!)) parts[at] = `${parts[at]} **more**\nand a line`;
        else if (/^\|/.test(parts[at]!)) parts[at] = `${parts[at]}\n| x${n} | y |`;
        if (!parts.length) parts = ["Left"];
      }
      const next = markdownOf(leavesOf(parts.join("\n\n")));
      const back = (await readWord(await writeWord(file, next))).body;
      expect(leavesOf(back).map(keyOf), `edit ${n}:\n${next}`).toEqual(leavesOf(next).map(keyOf));
    }
  }, 60_000);

  it("says so when a file cannot be opened", async () => {
    await expect(readWord(new TextEncoder().encode("not a file"))).rejects.toThrow(WordError);
    const zip = new JSZip();
    zip.file("a.txt", "hello");
    await expect(readWord(await zip.generateAsync({ type: "uint8array" }))).rejects.toThrow(WordError);
    expect(isWord("Letter.DOCX", "")).toBe(true);
    expect(isWord("Letter.pdf", "application/pdf")).toBe(false);
  });

  it("takes changes back when a paragraph has blank lines in it", async () => {
    const file = await word([p(`${run("Ada")}<w:r><w:br/><w:br/><w:t>Lagos</w:t></w:r>`), p(run("Dear Ada"))]);
    const { body, isKept } = await readWord(file);
    expect(isKept).toBe(true);
    const next = body.replace("Dear Ada", "Dear Obi");
    expect((await readWord(await writeWord(file, next))).body).toBe(next);
  });
});

describe("how their Word file looks", () => {
  it("gives the web page its colours, places, merged cells and header", async () => {
    const file = await word(LETTER);
    const { body } = await readWord(file);
    const { parts, strips } = await wordView(file, body, (name) => name);
    expect(JSON.stringify(parts[0])).toContain("text-align:center");
    expect(JSON.stringify(parts[0])).toContain("#c00000");
    const merged = parts.flatMap((one) => one.cells?.flat() ?? []).filter((one) => one.wide || one.isUnder);
    expect(merged.map((one) => one.wide ?? 0)).toEqual([2, 0]);
    expect(strips.header?.html).toContain("Letterhead");
  });

  it("still fits once the words were changed", async () => {
    const file = await word(LETTER);
    const { body } = await readWord(file);
    const { parts } = await wordView(file, body.replace("Acme Limited", "Acme Limited\n\nOne more line"), (name) => name);
    expect(JSON.stringify(parts[0])).toContain("#c00000");
    expect(parts).toHaveLength((await wordView(file, body, (name) => name)).parts.length + 1);
  });

  it("prints notes by their order, with their words after the text", async () => {
    const zip = await JSZip.loadAsync(await word([p(`${run("The fee")}<w:r><w:footnoteReference w:id="7"/></w:r>`)]));
    const path = "word/_rels/document.xml.rels";
    zip.file(path, (await zip.file(path)!.async("string")).replace("</Relationships>", `<Relationship Id="rId50" Type="${REL}/footnotes" Target="footnotes.xml"/></Relationships>`));
    zip.file("word/footnotes.xml", `<w:footnotes ${NS}><w:footnote w:id="7">${p(`<w:r><w:footnoteRef/></w:r>${run(" Without tax")}`)}</w:footnote></w:footnotes>`);
    const file = await zip.generateAsync({ type: "uint8array" });
    const { html } = await wordHtml(file, (await readWord(file)).body);
    expect(html).toMatch(/The fee.*<sup>1<\/sup>.*<sup>1<\/sup>.*Without tax/);
  });

  it("stands a paragraph's own first line over its list's hanging one", async () => {
    const file = await word([p(run("Tick"), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:ind w:left="0" w:firstLine="360"/>')]);
    const { html } = await wordHtml(file, (await readWord(file)).body);
    expect(html).toContain("text-indent:18pt");
  });
});
