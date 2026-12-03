import { afterEach, describe, expect, it } from "vitest";
import { dropEntry } from "../src/shared/normalize";
import {
  captureFrame, hasProfileStructure, notAProfileMessage, pickProfileFrame, profileDiagnostics, type FrameCapture,
} from "../src/shared/pageread/frames";
import { finishRead, mergeReads, readProfileFrames } from "../src/shared/pageread/index";
import type { PageReadResult } from "../src/shared/pageread/resdex";
import { NOTE } from "../src/shared/pageread/text";
import { NOW } from "./fixtures";

// Made up candidate, live text layout.
const PROFILE_TEXT = `Uhire Recruiter
recruiter.one@uhire.tech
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
Pref. location
Bengaluru
View phone number
kabir.m@example.com
Profile detail
Risk analyst working on retail credit.
Key skills
SQL
Python
SAS
Work experience
Risk Analyst at Northwind Analytics
Mar '22 till date ( 4y 8m )
Education
MBA,Finance,2021
UG
Example School of Business
Personal details
Date of Birth
2 Feb 1995
Download CV
Add comments
No comments`;

const CV_TEXT = `KABIR MEHTA\nkabir.cv@example.org | 98111 22333\n${"Retail credit scorecards and portfolio monitoring. ".repeat(10)}`;
const SEARCH_LIST = "Key skills\nSQL\nEducation\nB.Tech\nKey skills\nPython\nWork experience";

const frame = (frameId: number, text: string, html = "<html><body></body></html>", url = "https://resdex.naukri.com/v3/preview"): FrameCapture =>
  ({ frameId, url, html, text });
const STRUCTURED_HTML = '<html><body><main id="cv-main-content" class="x"><h1>kabir mehta</h1></main></body></html>';

describe("pickProfileFrame", () => {
  it("prefers the frame with the profile container", () => {
    const frames = [frame(0, PROFILE_TEXT), frame(3, "short", STRUCTURED_HTML)];
    expect(pickProfileFrame(frames)).toMatchObject({ frame: { frameId: 3 }, via: "structure" });
  });

  it("falls back to the frame whose text reads like a profile", () => {
    const frames = [frame(0, SEARCH_LIST), frame(5, PROFILE_TEXT), frame(6, "Key skills")];
    expect(pickProfileFrame(frames)).toMatchObject({ frame: { frameId: 5 }, via: "text" });
  });

  it("breaks ties by the amount of text", () => {
    const frames = [frame(1, PROFILE_TEXT), frame(2, `${PROFILE_TEXT}\nMore profile text`)];
    expect(pickProfileFrame(frames)!.frame.frameId).toBe(2);
    const both = [frame(1, "a", STRUCTURED_HTML), frame(2, "abc", STRUCTURED_HTML)];
    expect(pickProfileFrame(both)!.frame.frameId).toBe(2);
  });

  it("takes CV text from a child frame, never from the top frame", () => {
    expect(pickProfileFrame([frame(0, PROFILE_TEXT), frame(4, CV_TEXT)])!.cvFrameText).toBe(CV_TEXT);
    expect(pickProfileFrame([frame(4, PROFILE_TEXT), frame(0, CV_TEXT)])!.cvFrameText).toBeUndefined();
    expect(pickProfileFrame([frame(0, PROFILE_TEXT), frame(4, "short a@example.com")])!.cvFrameText).toBeUndefined();
  });

  it("returns null when no frame holds a profile", () => {
    expect(pickProfileFrame([frame(0, SEARCH_LIST), frame(1, "")])).toBeNull();
    expect(pickProfileFrame([])).toBeNull();
  });

  it("recognises the container however the id is quoted", () => {
    expect(hasProfileStructure("<main id='cv-main-content'>")).toBe(true);
    expect(hasProfileStructure("<MAIN role=main id=cv-main-content>")).toBe(true);
    expect(hasProfileStructure('<main id="cv-main-content-2">')).toBe(false);
    expect(hasProfileStructure('<div id="cv-main-content">')).toBe(false);
  });
});

describe("diagnostics", () => {
  it("lists what was found and what was missing", () => {
    expect(profileDiagnostics(SEARCH_LIST)).toEqual([
      "found: Key skills, Work experience, Education",
      expect.stringMatching(/^missing: Candidate profile, IT skills, Download CV/),
    ]);
  });

  it("names what the page lacked", () => {
    const r = notAProfileMessage([frame(0, "Inbox\nJobs"), frame(1, "")]);
    expect(r.message).toMatch(/no "Key skills", no "Work experience" or "Education"/);
    expect(r.diagnostics[0]).toBe("checked 2 frames");
    expect(notAProfileMessage([frame(0, "")]).message).toMatch(/Could not read any text/);
  });
});

describe("readProfileFrames", () => {
  it("reads with the text reader when there is no DOMParser (node) and adds CV text from a child frame", () => {
    const r = readProfileFrames([frame(0, SEARCH_LIST), frame(7, PROFILE_TEXT, "<html></html>", "https://resdex.naukri.com/v3/preview?resId=Kabir0001"), frame(8, CV_TEXT)], NOW);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.frameId).toBe(7);
    expect(r.reader).toBe("text");
    expect(r.values).toMatchObject({
      firstName: "Kabir", lastName: "Mehta", email: "kabir.m@example.com",
      currentCompany: "Northwind Analytics", currentDesignation: "Risk Analyst", noticePeriodDays: "30",
      pgDegree: "MBA / PGDM", dob: "1995-02-02", naukriProfileId: "Kabir0001", skills: ["SQL", "Python", "SAS"],
    });
    expect(r.values.resumeText).toMatch(/^KABIR MEHTA/);
    expect(r.values).not.toHaveProperty("primaryMobile");
    expect(r.notes).toContain(NOTE.phoneHidden);
    expect(r.diagnostics.some((d) => d.startsWith("attached CV text read"))).toBe(true);
    expect(r.cvText).toMatch(/^KABIR MEHTA/);
  });

  it("fails with a message that says what was missing", () => {
    const r = readProfileFrames([frame(0, SEARCH_LIST)], NOW);
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Download CV/) });
    expect(readProfileFrames([], NOW).ok).toBe(false);
  });
});

describe("mergeReads", () => {
  const structure: PageReadResult = {
    raw: { firstName: "Kabir", currentCompany: "Northwind Analytics", skills: ["SQL"], email: "" },
    dropped: [dropEntry("currentCTC", "₹ 0", "not disclosed"), { key: "education", label: "Education", value: "B.B.A. / B.M.S.,Management,2019", reason: "x" }],
    notes: [NOTE.hiddenSkills(2)],
  };
  const text: PageReadResult = {
    raw: { firstName: "Kabeer", currentCompany: "Other Co", email: "kabir.m@example.com", remarks: "Naukri recruiter notes:\n- hi", skills: [] },
    dropped: [dropEntry("currentCTC", "₹  0", "a different wording"), dropEntry("dob", "Feb 1995", "not a full date")],
    notes: [NOTE.hiddenSkills(2), NOTE.ctcTotal],
  };

  it("the structure reader wins; the text reader fills only what it left out", () => {
    const m = mergeReads(structure, text);
    expect(m.raw).toEqual({
      firstName: "Kabir", currentCompany: "Northwind Analytics", skills: ["SQL"],
      email: "kabir.m@example.com", remarks: "Naukri recruiter notes:\n- hi",
    });
  });

  it("joins dropped values and notes without repeats", () => {
    const m = mergeReads(structure, text);
    expect(m.dropped.map((d) => d.key)).toEqual(["currentCTC", "education", "dob"]);
    expect(m.notes).toEqual([NOTE.hiddenSkills(2), NOTE.ctcTotal]);
  });

  it("works with one reader missing", () => {
    expect(mergeReads(null, text).raw.firstName).toBe("Kabeer");
    expect(mergeReads(structure, null).raw.firstName).toBe("Kabir");
    expect(mergeReads(null, null)).toEqual({ raw: {}, dropped: [], notes: [] });
  });

  it("finishRead checks values like a CV and keeps the resume text", () => {
    const done = finishRead({ raw: { lastName: "Mehta", primaryMobile: "98XXXXXX10", resumeText: "x".repeat(6000) }, dropped: [], notes: [] }, NOW);
    expect(done.values.lastName).toBe("Mehta");
    expect(done.values.resumeText).toHaveLength(5000);
    expect(done.dropped.map((d) => d.key)).toEqual(["primaryMobile"]);
  });
});

describe("captureFrame", () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => { delete g.location; delete g.document; });

  it("is self contained, so it still works once serialised for executeScript", () => {
    g.location = { href: "https://resdex.naukri.com/v3/preview" };
    const doc = (main: unknown, body: unknown) => ({ documentElement: { outerHTML: "<html></html>" }, body, querySelector: () => main });
    g.document = doc(null, { innerText: "Key skills" });
    const revived = new Function(`return (${captureFrame.toString()})`)() as typeof captureFrame;
    expect(revived()).toEqual({ url: "https://resdex.naukri.com/v3/preview", html: "<html></html>", text: "Key skills", cvText: "" });
    g.document = doc(null, null);
    expect(revived().text).toBe("");
  });

  it("reads only the profile container's text when there is one, never the header or other candidates", () => {
    g.location = { href: "https://resdex.naukri.com/v3/preview" };
    g.document = { documentElement: { outerHTML: "<html></html>" }, body: { innerText: "recruiter@uhire.tech\nAnanya\nRahul Fakename" },
      querySelector: (sel: string) => (sel === "main#cv-main-content" ? { innerText: "Ananya" } : null) };
    expect(captureFrame().text).toBe("Ananya");
  });
});

describe("the attached CV inside iframe#cv-iframe (live Resdex)", () => {
  const g = globalThis as Record<string, unknown>;
  afterEach(() => { delete g.location; delete g.document; });

  it("captureFrame reads the srcdoc frame's text from the frame that holds it", () => {
    g.location = { href: "https://resdex.naukri.com/v3/preview" };
    const cvDoc = { body: { innerText: "KABIR MEHTA\nRisk Analyst" } };
    g.document = { documentElement: { outerHTML: "<html></html>" }, body: { innerText: "page" },
      querySelector: (sel: string) => (sel === "iframe#cv-iframe" ? { contentDocument: cvDoc } : null) };
    expect(captureFrame().cvText).toBe("KABIR MEHTA\nRisk Analyst");
  });

  it("captureFrame gives empty CV text when the frame is missing, not loaded, or blocked", () => {
    g.location = { href: "https://resdex.naukri.com/v3/preview" };
    const base = { documentElement: { outerHTML: "<html></html>" }, body: { innerText: "page" } };
    g.document = { ...base, querySelector: () => null };
    expect(captureFrame().cvText).toBe("");
    g.document = { ...base, querySelector: (sel: string) => (sel === "iframe#cv-iframe" ? { contentDocument: { body: null } } : null) };
    expect(captureFrame().cvText).toBe("");
    g.document = { ...base, querySelector: (sel: string) => (sel === "iframe#cv-iframe" ? { get contentDocument() { throw new Error("blocked"); } } : null) };
    expect(captureFrame().cvText).toBe("");
  });

  it("pickProfileFrame prefers the profile frame's own CV text, and ignores a CV that has not loaded", () => {
    const cv = "PRIYA NAIR\npriya.n@example.com\n" + "Built credit risk models in SAS and Python. ".repeat(8);
    const withCv = { ...frame(0, PROFILE_TEXT, STRUCTURED_HTML), cvText: cv };
    expect(pickProfileFrame([withCv])?.cvFrameText).toBe(cv.trim());
    const notLoaded = { ...frame(0, PROFILE_TEXT, STRUCTURED_HTML), cvText: "  " };
    expect(pickProfileFrame([notLoaded])?.cvFrameText).toBeUndefined();
  });
});
