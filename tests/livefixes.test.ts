import { describe, expect, it } from "vitest";
import { applyCvPrimary, useCvValue } from "../src/shared/conflicts";
import { careerGapNote, experienceMismatchNote, formatMonths } from "../src/shared/checks";
import { stableProfileUrl, detectPlatform } from "../src/shared/platform";
import { isHeading, layoutCv, textToPdf, textWidth } from "../src/shared/textpdf";
import { normalizeParsedCv } from "../src/shared/normalize";

const latin1 = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");

describe("page facts win over the CV reader's estimate", () => {
  it("keeps Naukri's total experience and offers the CV's", () => {
    const res = applyCvPrimary(
      { totalExperienceMonths: "19", currentDesignation: "Analyst" },
      { totalExperienceMonths: "6", currentDesignation: "Senior Analyst", relevantExperienceMonths: "6" },
      { totalExperienceMonths: "page", currentDesignation: "page" },
    );
    expect(res.values.totalExperienceMonths).toBe("19");
    expect(res.kept.map((c) => c.key)).toEqual(["totalExperienceMonths"]);
    expect(res.values.currentDesignation).toBe("Senior Analyst");
    expect(res.replaced.map((c) => c.key)).toEqual(["currentDesignation"]);
    const used = useCvValue(res.values, res.sources, res.kept[0]!);
    expect(used.applied).toBe(true);
    expect(used.values.totalExperienceMonths).toBe("6");
    expect(used.sources.totalExperienceMonths).toBe("cv");
  });

  it("still fills a page fact the page did not give", () => {
    const res = applyCvPrimary({}, { totalExperienceMonths: "6" }, {});
    expect(res.values.totalExperienceMonths).toBe("6");
    expect(res.kept).toEqual([]);
  });
});

describe("checks", () => {
  it("formats months", () => {
    expect(formatMonths(19)).toBe("1y 7m");
    expect(formatMonths(6)).toBe("6m");
    expect(formatMonths(24)).toBe("2y");
  });
  it("flags a big gap between the page and CV totals only", () => {
    expect(experienceMismatchNote("19", "6")).toContain("the page says 1y 7m, the CV reader estimated 6m");
    expect(experienceMismatchNote("19", "16")).toBeNull();
    expect(experienceMismatchNote(null, "6")).toBeNull();
  });
  it("flags years after graduation not covered by experience", () => {
    const now = new Date(2026, 11, 4);
    expect(careerGapNote({ ugYearOfPassing: "2019", totalExperienceMonths: "19" }, now)).toMatch(/^Graduated in 2019 but shows 1y 7m.*about 5y 11m/);
    expect(careerGapNote({ ugYearOfPassing: "2019", totalExperienceMonths: "80" }, now)).toBeNull();
    expect(careerGapNote({ ugYearOfPassing: "2019", pgYearOfPassing: "2024", totalExperienceMonths: "19" }, now)).toBeNull();
    expect(careerGapNote({ totalExperienceMonths: "19" }, now)).toBeNull();
  });
});

describe("CV reader remarks", () => {
  it("are offered, never filled", () => {
    const r = normalizeParsedCv({ firstName: "Ananya", remarks: "Strong profile with CFA and FRM." });
    expect(r.values.remarks).toBeUndefined();
    expect(r.remarksSuggestion).toBe("Strong profile with CFA and FRM.");
    expect(normalizeParsedCv({ firstName: "A" }).remarksSuggestion).toBeNull();
  });
});

describe("stableProfileUrl", () => {
  const long = "x".repeat(300);
  it("keeps only the candidate's id on Resdex, never the search session", () => {
    const url = `https://resdex.naukri.com/v2/preview/preview?uresid=ABC123&sid=${long}&resultIndex=4&paramString=${long}#top`;
    expect(stableProfileUrl(url)).toBe("https://resdex.naukri.com/v2/preview/preview?uresid=ABC123");
  });
  it("never cuts a value in half: drops the query when even the id is too long", () => {
    const url = `https://resdex.naukri.com/v2/preview/preview?uresid=${"y".repeat(600)}`;
    expect(stableProfileUrl(url)).toBe("https://resdex.naukri.com/v2/preview/preview");
  });
  it("leaves other sites' links alone when they fit", () => {
    expect(stableProfileUrl("https://www.linkedin.com/in/someone/?trk=x")).toBe("https://www.linkedin.com/in/someone/?trk=x");
  });
  it("detects Resdex addresses", () => {
    expect(detectPlatform("https://resdex.naukri.com/v2/preview/preview?uresid=1")).toBe("resdex");
  });
});

const CV = `Bengaluru
Karnataka, India
ANANYA KULKARNI
ananya.k@example.com | +91 98123 45678
PROFESSIONAL EXPERIENCE
Senior Analyst, Northwind (Sep 2025 – present)
•
Built the monthly credit portfolio pack using SQL and Python for the
risk team and the board
Education:
B.Com, 2019 - 2022`;

describe("generated CV layout", () => {
  const lines = layoutCv(CV, "Ananya Kulkarni");
  it("puts the name first, large and bold, with contact lines under it", () => {
    expect(lines[0]).toMatchObject({ text: "ANANYA KULKARNI", bold: true });
    expect(lines[1]!.text).toBe("ananya.k@example.com | +91 98123 45678");
    expect(lines[2]!.text).toBe("Bengaluru");
  });
  it("keeps bullets with their text and joins a sentence carried on to the next line", () => {
    expect(lines.map((l) => l.text)).toContain("- Built the monthly credit portfolio pack using SQL and Python for the risk team and the board");
  });
  it("bolds headings but not a date line", () => {
    expect(lines.find((l) => l.text === "PROFESSIONAL EXPERIENCE")?.bold).toBe(true);
    expect(lines.find((l) => l.text === "Education:")?.bold).toBe(true);
    expect(isHeading("B.Com, 2019 - 2022")).toBe(false);
    expect(lines.find((l) => l.text.startsWith("B.Com"))?.bold).toBe(false);
  });
  it("never adds a name the text does not have", () => {
    expect(layoutCv("Some CV text", "Ananya Kulkarni").map((l) => l.text)).toEqual(["Some CV text"]);
  });
  it("labels every page as generated and wraps by printed width", () => {
    const s = latin1(textToPdf(`${CV}\n${"word ".repeat(400)}`, "Generated from Resdex profile - Ananya", "Ananya Kulkarni"));
    expect(s).toContain("/BaseFont /Helvetica-Bold");
    expect(s).toContain("Generated from Resdex profile by Uhire Capture. Not the candidate's original file.");
    for (const m of s.matchAll(/\/F[12] (\d+) Tf [\d.]+ [\d.]+ Td \((.*)\) Tj/g)) {
      expect(textWidth(m[2]!.replace(/\\(.)/g, "$1"), Number(m[1]))).toBeLessThanOrEqual(495 * 1.1);
    }
  });
});
