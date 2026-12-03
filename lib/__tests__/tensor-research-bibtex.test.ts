import { describe, expect, it } from "vitest";
import { bibtexToRis, parseBibtex } from "../tensor-research-bibtex";

const BIB = `@article{carter2016,
  author = {Carter, Ben and Rees, Philippa and Hale, Lauren},
  title = {Association Between Portable Screen-Based Media Device Access or Use and Sleep Outcomes: A Systematic Review and Meta-analysis},
  journal = {JAMA Pediatrics},
  year = {2016},
  volume = {170},
  number = {12},
  pages = {1202--1208},
  doi = {10.1001/jamapediatrics.2016.2341}
}

@inproceedings{x2020, author = "Doe, Jane", title = {A {Nested} Title, With Comma}, booktitle = {Proc. of Things}, year = 2020}
`;

describe("parseBibtex", () => {
  it("reads entries with nested braces, quotes and bare values", () => {
    const [first, second] = parseBibtex(BIB);
    expect(first.type).toBe("article");
    expect(first.fields.author).toBe("Carter, Ben and Rees, Philippa and Hale, Lauren");
    expect(second.fields.title).toBe("A Nested Title, With Comma");
    expect(second.fields.author).toBe("Doe, Jane");
    expect(second.fields.year).toBe("2020");
  });
});

describe("bibtexToRis", () => {
  it("writes each entry as RIS, one author per line, ending each with ER", () => {
    const ris = bibtexToRis(BIB).split("\r\n");
    expect(ris.slice(0, 4)).toEqual(["TY  - JOUR", "AU  - Carter, Ben", "AU  - Rees, Philippa", "AU  - Hale, Lauren"]);
    expect(ris).toContain("JO  - JAMA Pediatrics");
    expect(ris).toContain("SP  - 1202");
    expect(ris).toContain("EP  - 1208");
    expect(ris).toContain("DO  - 10.1001/jamapediatrics.2016.2341");
    expect(ris).toContain("UR  - https://doi.org/10.1001/jamapediatrics.2016.2341");
    expect(ris).toContain("TY  - CPAPER");
    expect(ris).toContain("T2  - Proc. of Things");
    expect(ris.filter((line) => line === "ER  - ")).toHaveLength(2);
  });
});
