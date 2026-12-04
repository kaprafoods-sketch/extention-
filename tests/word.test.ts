import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { wordKind, wordToText, wordXmlText } from "../src/shared/word";

const file = (n: string) => new Uint8Array(readFileSync(`tests/fixtures/word/${n}`));

describe("Word CVs", () => {
  it("knows the type by the first bytes", () => {
    expect(wordKind(file("rohan.docx"))).toBe("docx");
    expect(wordKind(file("rohan.doc"))).toBe("doc");
    expect(wordKind(new TextEncoder().encode("%PDF-1.4"))).toBeNull();
  });

  for (const n of ["rohan.docx", "rohan.doc"]) {
    it(`reads the text of ${n}: header, headings, bullets, table, symbols`, async () => {
      const r = await wordToText(file(n));
      if (!("text" in r)) throw new Error(r.error);
      const t = r.text;
      expect(t).toContain("ROHAN MEHTA | rohan.m@example.com | +91 98765 43210");
      expect(t).toContain("Professional Experience");
      expect(t).toContain("Data Analyst, Example Bank (Jan 2023 – present)");
      expect(t).toMatch(/Built the loan default model in Python & SQL/);
      expect(t).toContain("B.Tech, Sample Institute");
      expect(t).toContain("2022");
      expect(t).toContain("SQL, Python, Power BI, Credit Risk — ₹ cost models");
      expect(t.indexOf("ROHAN")).toBeLessThan(t.indexOf("Professional Experience"));
    });
  }

  it("marks list items as bullets in .docx", async () => {
    const r = await wordToText(file("rohan.docx"));
    expect("text" in r && r.text).toContain("• Built the loan default model");
  });

  it("keeps a text box once, not twice", () => {
    const xml = `<w:p><w:r><mc:AlternateContent><mc:Choice><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></mc:Choice><mc:Fallback><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    expect(wordXmlText(xml).match(/Box/g)).toHaveLength(1);
  });

  it("says what to do with a file it cannot read", async () => {
    const r = await wordToText(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]));
    expect("error" in r && r.error).toMatch(/save it as PDF/i);
  });
});
