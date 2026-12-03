import { describe, expect, it } from "vitest";
import { textToPdf, toBase64, wrapLines } from "../src/shared/textpdf";
import { pdfProblem } from "../src/shared/pdf";

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

const CV = `ANANYA KULKARNI
ananya.k@example.com | +91 98123 45678
Senior Data Analyst, Northwind Analytics (Jul 2022 – present)
• Built the monthly credit portfolio pack (SQL, Python)
Expected CTC: ₹6 LPA`;

describe("textToPdf", () => {
  it("makes a PDF the panel's own checks accept", () => {
    const pdf = textToPdf(CV.repeat(5), "Ananya Kulkarni CV");
    expect(pdfProblem(pdf.length, pdf.slice(0, 5))).toBeNull();
    expect(latin1(pdf).trimEnd().endsWith("%%EOF")).toBe(true);
  });

  it("has a correct cross-reference table, so PDF readers find every object", () => {
    const s = latin1(textToPdf(CV));
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe("xref");
    const entries = s.slice(xref).split("\n").slice(3).filter((l) => / n $/.test(l));
    entries.forEach((e, i) => {
      const off = Number(e.slice(0, 10));
      expect(s.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`);
    });
    // Stream lengths match their content.
    for (const m of s.matchAll(/<< \/Length (\d+) >>\nstream\n/g)) {
      const start = m.index! + m[0].length;
      expect(s.slice(start + Number(m[1]), start + Number(m[1]) + 10)).toBe("\nendstream");
    }
  });

  it("keeps the text, with ₹ and bullets made plain and brackets escaped", () => {
    const s = latin1(textToPdf("Skills (SQL) \\ Python\n" + CV));
    expect(s).toContain("(ANANYA KULKARNI) Tj");
    expect(s).toContain("Expected CTC: Rs.6 LPA");
    expect(s).toContain("(- Built the monthly credit portfolio pack \\(SQL, Python\\)) Tj");
    expect(s).toContain("Skills \\(SQL\\) \\\\ Python");
    expect(s).toContain("Jul 2022 - present");
  });

  it("spreads long text over several pages", () => {
    const s = latin1(textToPdf(Array.from({ length: 200 }, (_, i) => `Line ${i}`).join("\n")));
    expect(/\/Count (\d+)/.exec(s)![1]).toBe("4");
  });

  it("base64 round trips", () => {
    const pdf = textToPdf(CV);
    expect(Uint8Array.from(atob(toBase64(pdf)), (c) => c.charCodeAt(0))).toEqual(pdf);
  });
});

describe("wrapLines", () => {
  it("wraps at spaces, cuts words longer than a line, and collapses blank runs", () => {
    expect(wrapLines("aaa bbb ccc", 7)).toEqual(["aaa bbb", "ccc"]);
    expect(wrapLines("abcdefghij", 4)).toEqual(["abcd", "efgh", "ij"]);
    expect(wrapLines("a\n\n\n\nb")).toEqual(["a", "", "b"]);
  });
});
