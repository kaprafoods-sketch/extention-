import { describe, expect, it } from "vitest";
import { SCREEN_TEXT_MAX } from "../src/shared/fields";
import { normalizeValues } from "../src/shared/normalize";
import type { FrameCapture } from "../src/shared/pageread/frames";
import { profileTextOf, readProfileFrames } from "../src/shared/pageread/index";
import { interpretResdex, type ResdexSnapshot } from "../src/shared/pageread/resdex";
import { candidateText } from "../src/shared/pageread/text";
import { NOW } from "./fixtures";

// Made up candidate in the live text layout: the recruiter's own header first, similar profiles last.
const PAGE = `Uhire Recruiter
recruiter.one@uhire.tech
91 9000000001
kabir mehta
Save
5y 2m
₹ 12 Lacs (expects: ₹ 16 Lacs)
Bengaluru
Current
Risk Analyst
at
Northwind Analytics
since Mar '22
1 Month
View phone number
kabir.m@example.com
Key skills
SQL
Python
SAS
Work experience
Risk Analyst
Northwind Analytics
Mar '22 till date (2y 9m)
Education
MBA, Finance, 2019
Example School of Business
Download CV
Add comments
Recruiters also viewed
other person
other.person@example.com`;

const CV = `KABIR MEHTA\nkabir.cv@example.org | 98111 22333\n${"Retail credit scorecards and portfolio monitoring. ".repeat(10)}`;
const STRUCTURED_HTML = '<html><body><main id="cv-main-content"><h1>kabir mehta</h1></main></body></html>';
const frame = (frameId: number, text: string, html = "<html><body></body></html>"): FrameCapture =>
  ({ frameId, url: "https://resdex.naukri.com/v3/preview?uresid=Kabir0001", html, text });

describe("candidate text kept for screening", () => {
  it("is the candidate's block only: no recruiter header, no other candidates", () => {
    const t = candidateText(PAGE);
    expect(t.startsWith("kabir mehta")).toBe(true);
    expect(t).toContain("Risk Analyst");
    expect(t).toContain("Example School of Business");
    expect(t).not.toMatch(/recruiter\.one@uhire\.tech|Uhire Recruiter|9000000001/);
    expect(t).not.toMatch(/other\.person|Recruiters also viewed/);
  });

  it("is empty when it cannot tell where the candidate starts", () => {
    expect(candidateText("Uhire Recruiter\nrecruiter.one@uhire.tech\nKey skills\nSQL")).toBe("");
  });

  it("comes back from a page read, with the attached CV text after it", () => {
    const r = readProfileFrames([frame(0, PAGE), frame(4, CV)], NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.profileText).toMatch(/^kabir mehta/);
    expect(r.profileText).toContain("Attached CV:\nKABIR MEHTA");
    expect(r.profileText).not.toContain("recruiter.one@uhire.tech");
    expect(r.diagnostics.some((d) => /^candidate text kept for screening: \d+ characters$/.test(d))).toBe(true);
  });

  it("inside the profile container, keeps the container's text even without a clear start", () => {
    const t = profileTextOf(frame(0, "Key skills\nSQL\nPython", STRUCTURED_HTML), null);
    expect(t).toBe("Key skills\nSQL\nPython");
    // Outside the container the same text is not trusted.
    expect(profileTextOf(frame(0, "Key skills\nSQL\nPython"), null)).toBe("");
  });

  it(`is capped at ${SCREEN_TEXT_MAX} characters`, () => {
    const t = profileTextOf(frame(0, PAGE), "x".repeat(SCREEN_TEXT_MAX * 2));
    expect(t.length).toBe(SCREEN_TEXT_MAX);
  });
});

describe("structure reader edge cases", () => {
  const base: ResdexSnapshot = {
    name: "kabir mehta", experience: "", salary: "", location: "", notice: "", email: "kabir.m@example.com", phone: "",
    rows: [], keySkills: [], hiddenKeySkills: 0, education: [], details: {},
  };
  const read = (s: ResdexSnapshot) => {
    const r = interpretResdex(s, { now: NOW });
    return normalizeValues(r.raw, NOW);
  };

  it("reads a profile with missing sections without guessing the rest", () => {
    const { values, dropped } = read(base);
    expect(values).toMatchObject({ firstName: "Kabir", lastName: "Mehta", email: "kabir.m@example.com" });
    for (const k of ["currentCompany", "currentDesignation", "skills", "ugDegree", "pgDegree", "totalExperienceMonths", "noticePeriodDays"])
      expect(values).not.toHaveProperty(k);
    expect(dropped).toEqual([]);
  });

  it("never reads PAN or category, even when the page shows them", () => {
    const { values } = read({ ...base, details: { PAN: "ABCDE1234F", "PAN Number": "ABCDE1234F", Category: "General", Gender: "Male" } });
    expect(values).not.toHaveProperty("panNumber");
    expect(JSON.stringify(values)).not.toMatch(/ABCDE1234F|General/);
    expect(values.gender).toBe("Male");
  });

  it("strips tracking from a LinkedIn link", () => {
    const { values } = read({ ...base, linkedInUrl: "https://www.linkedin.com/in/kabir-mehta-example?utm_source=share&trk=public_profile#top" });
    expect(values.linkedInUrl).toBe("https://www.linkedin.com/in/kabir-mehta-example");
  });
});
