import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/shared/api";
import { BODY_MAX_BYTES } from "../src/shared/config";
import { FIELDS, PERSONAL_KEYS, SCREEN_PROFILE_KEYS, SCREEN_TEXT_MAX, emptyValues, type FormValues } from "../src/shared/fields";
import {
  addToRemarks, basisLine, buildScreenBody, parseVerdict, redactPersonal, remarksLine, screenBlocker, screenInputs, screenProfile,
} from "../src/shared/screening";
import { NOW } from "./fixtures";

/** The contract's list of profile keys, written out again on purpose: the constant must match it exactly. */
const CONTRACT_PROFILE_KEYS = [
  "currentCompany", "currentDesignation", "employmentType", "totalExperienceMonths", "relevantExperienceMonths",
  "relevantExperience", "industryExperience", "domainExperience", "skills", "clientFacingExposure", "teamHandlingExposure",
  "currentLocation", "preferredLocations", "openToRelocate", "shiftPreference", "workModePreference", "currentCTC",
  "expectedCTC", "noticePeriodDays", "noticePeriodServing", "ugDegree", "ugSpecialization", "ugInstitute", "pgDegree",
  "pgSpecialization", "pgInstitute", "certifications",
];

/** Every field filled with a valid value; personal ones are easy to spot. */
function fullForm(): FormValues {
  return {
    ...emptyValues(),
    firstName: "Ananya", middleName: "Rao", lastName: "Kulkarni", email: "ananya.k@example.com",
    primaryMobile: "9812345678", altMobile: "+91 98765 43210", dob: "1997-03-14", gender: "Female",
    linkedInUrl: "https://www.linkedin.com/in/ananya-k", panNumber: "ABCDE1234F",
    currentCompany: "Northwind Analytics", currentDesignation: "Senior Data Analyst", employmentType: "Permanent",
    totalExperienceMonths: "54", relevantExperienceMonths: "40", skills: ["SQL", "Python", "SAS"],
    industryExperience: ["BFSI"], domainExperience: ["Credit Risk"], relevantExperience: "Scorecards for retail lending",
    clientFacingExposure: "Weekly reviews with the bank", teamHandlingExposure: "Leads 2 analysts", reasonForChange: "Growth",
    currentCTCFixed: "", currentCTCVariable: "", currentCTC: "12.5", expectedCTC: "16", noticePeriodDays: "30",
    noticePeriodServing: "true", lastWorkingDay: "2027-01-15", offerInHand: "false",
    ugDegree: "BBA", ugSpecialization: "Management", ugInstitute: "Sample College", ugYearOfPassing: "2019", ugMode: "Full-time",
    pgDegree: "MBA / PGDM", pgSpecialization: "Finance", pgInstitute: "Example Institute", pgYearOfPassing: "2021", pgMode: "Full-time",
    certifications: ["FRM"], currentLocation: "Noida", preferredLocations: ["Noida", "Pune"], openToRelocate: "Yes",
    shiftPreference: "Day", workModePreference: ["Hybrid"], naukriProfileId: "abc123", remarks: "Good on SAS",
    resumeText: "ANANYA KULKARNI ananya.k@example.com 9812345678",
  };
}

const PAGE_TEXT = `ananya kulkarni
4y 6m
Current
Senior Data Analyst at Northwind Analytics
ananya.k@example.com
+91 98123 45678
Key skills
SQL
Python
Personal details
Date of Birth
14 Mar 1997
Gender
Female
PAN: ABCDE1234F
Pref. location
Pan India
Attached CV:
ANANYA R. KULKARNI | ananya.alt@example.org | 098765 43210 | DOB 14/03/1997
Built scorecards in SAS 2019 2021`;

const PERSONAL_SPOTS = [
  /ananya/i, /kulkarni/i, /\brao\b/i, /@/, /9812345678|98123 45678|98765 43210|9876543210/, /1997/, /\bfemale\b/i, /ABCDE1234F/i,
];

describe("profile whitelist", () => {
  it("matches the contract exactly", () => {
    expect([...SCREEN_PROFILE_KEYS]).toEqual(CONTRACT_PROFILE_KEYS);
    for (const k of SCREEN_PROFILE_KEYS) expect(FIELDS.some((f) => f.key === k)).toBe(true);
    for (const k of PERSONAL_KEYS) expect(SCREEN_PROFILE_KEYS as readonly string[]).not.toContain(k);
  });

  it("sends whitelisted fields only, typed as the capture API takes them", () => {
    const p = screenProfile(fullForm(), NOW);
    expect(Object.keys(p).every((k) => (SCREEN_PROFILE_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(p).toMatchObject({ totalExperienceMonths: 54, skills: ["SQL", "Python", "SAS"], noticePeriodServing: true, currentCTC: 12.5, ugDegree: "BBA" });
    for (const k of ["linkedInUrl", "remarks", "reasonForChange", "naukriProfileId", "resumeText", "lastWorkingDay"]) expect(p).not.toHaveProperty(k);
  });

  it("leaves out values that would fail a save, and uses fixed plus variable as current CTC", () => {
    const p = screenProfile({ ...fullForm(), totalExperienceMonths: "abc", ugDegree: "B.Tech (Hons)", currentCTC: "", currentCTCFixed: "10", currentCTCVariable: "2.5" }, NOW);
    expect(p).not.toHaveProperty("totalExperienceMonths");
    expect(p).not.toHaveProperty("ugDegree");
    expect(p.currentCTC).toBe(12.5);
    expect(screenProfile(emptyValues(), NOW)).toEqual({});
  });
});

describe("personal details never reach the screening request", () => {
  const body = (pdf: { base64: string; name: string } | null = null) => buildScreenBody({
    jobRoleId: "r1", platform: "resdex", profileUrl: "https://resdex.naukri.com/v3/preview", values: fullForm(),
    pageText: PAGE_TEXT, pdf, maxBytes: BODY_MAX_BYTES, now: NOW,
  });

  it("not in the profile and not in the page text", () => {
    const b = body();
    expect(Object.keys(b).sort()).toEqual(["jobRoleId", "platform", "profile", "profileUrl", "resumeText"]);
    const json = JSON.stringify(b);
    for (const re of PERSONAL_SPOTS) expect(json).not.toMatch(re);
    expect(b.resumeText).toContain("Senior Data Analyst at Northwind Analytics");
    expect(b.resumeText).toContain("Pan India");
    expect(b.resumeText).toContain("Built scorecards in SAS 2019 2021");
  });

  it("whatever personal value the recruiter typed, in any field", () => {
    const values = fullForm();
    for (const k of PERSONAL_KEYS) {
      const b = buildScreenBody({ jobRoleId: "r1", platform: "other", profileUrl: "", values, pageText: "", pdf: null, maxBytes: BODY_MAX_BYTES, now: NOW });
      expect(b.profile).not.toHaveProperty(k);
      expect(JSON.stringify(b)).not.toContain(String(values[k]));
    }
  });

  it("sends the PDF instead of the text when it fits, the text when it does not", () => {
    const small = body({ base64: "JVBERi0xLjQK", name: "cv.pdf" });
    expect(small.resumePdfBase64).toBe("JVBERi0xLjQK");
    expect(small.resumeFilename).toBe("cv.pdf");
    expect(small).not.toHaveProperty("resumeText");
    const big = buildScreenBody({ jobRoleId: "r1", platform: "resdex", profileUrl: "", values: fullForm(), pageText: PAGE_TEXT,
      pdf: { base64: "A".repeat(2000), name: "cv.pdf" }, maxBytes: 1500, now: NOW });
    expect(big).not.toHaveProperty("resumePdfBase64");
    expect(big.resumeText).toContain("Northwind");
  });

  it("caps the text and the link", () => {
    const b = buildScreenBody({ jobRoleId: "r1", platform: "other", profileUrl: `https://x.com/${"a".repeat(600)}`, values: emptyValues(),
      pageText: "SQL ".repeat(SCREEN_TEXT_MAX), pdf: null, maxBytes: BODY_MAX_BYTES, now: NOW });
    expect(b.resumeText!.length).toBeLessThanOrEqual(SCREEN_TEXT_MAX);
    expect(b.profileUrl).toBe("");
  });
});

describe("redactPersonal", () => {
  it("keeps a page with nothing personal as it is", () => {
    expect(redactPersonal("Key skills\nSQL\nPan India\n2019 - 2021", emptyValues())).toBe("Key skills\nSQL\nPan India\n2019 - 2021");
  });

  it("blanks a date of birth however it is written", () => {
    const v = { ...emptyValues(), dob: "1997-03-14" };
    for (const d of ["14 Mar 1997", "14th March, 1997", "March 14, 1997", "14/03/1997", "14-3-1997", "1997-03-14"])
      expect(redactPersonal(`born ${d} in Pune`, v)).toBe("born [date of birth] in Pune");
  });

  it("blanks names as whole words only", () => {
    expect(redactPersonal("Rao led the Raoul account", { ...emptyValues(), lastName: "Rao" })).toBe("[name] led the Raoul account");
  });
});

describe("what screening needs", () => {
  it("a role, then skills, page text or a PDF", () => {
    expect(screenBlocker({ roleChosen: false, values: fullForm(), pageText: "x", hasPdf: true })).toMatch(/Pick a role/);
    expect(screenBlocker({ roleChosen: true, values: emptyValues(), pageText: "", hasPdf: false })).toMatch(/read the page, attach the CV or add skills/);
    expect(screenBlocker({ roleChosen: true, values: { ...emptyValues(), skills: ["SQL"] }, pageText: "", hasPdf: false })).toBeNull();
    expect(screenBlocker({ roleChosen: true, values: emptyValues(), pageText: "Key skills", hasPdf: false })).toBeNull();
    expect(screenBlocker({ roleChosen: true, values: emptyValues(), pageText: "", hasPdf: true })).toBeNull();
  });

  it("notices when the form or CV changed since the verdict", () => {
    const a = screenInputs(fullForm(), PAGE_TEXT, null);
    expect(screenInputs(fullForm(), PAGE_TEXT, null)).toBe(a);
    expect(screenInputs({ ...fullForm(), skills: ["SQL", "Python"] }, PAGE_TEXT, null)).not.toBe(a);
    expect(screenInputs(fullForm(), PAGE_TEXT, { base64: "JVBER", name: "cv.pdf" })).not.toBe(a);
    // A personal field is not screened, so changing it does not ask for a new screening.
    expect(screenInputs({ ...fullForm(), email: "other@example.com" }, PAGE_TEXT, null)).toBe(a);
  });
});

describe("the verdict", () => {
  const DATA = {
    screeningId: "s1", jobRoleId: "r1", tier: "STRONG SHORTLIST", matchScore: 82, summary: ["Strong SAS"], strengths: ["Scorecards"],
    gaps: ["No Basel"], mustHaveMissing: [], benchmarkUsed: true, benchmarkCount: 5, screenedAt: "2026-12-08T10:00:00.000Z",
  };

  it("reads the agreed shape", () => {
    expect(parseVerdict(DATA)).toEqual(DATA);
  });

  it("refuses an unknown tier, no id or no score, and keeps the score in 0 to 100", () => {
    expect(parseVerdict({ ...DATA, tier: "HIRE" })).toBeNull();
    expect(parseVerdict({ ...DATA, screeningId: "" })).toBeNull();
    expect(parseVerdict({ ...DATA, matchScore: null })).toBeNull();
    expect(parseVerdict({ ...DATA, matchScore: "x" })).toBeNull();
    expect(parseVerdict({ ...DATA, matchScore: 140 })!.matchScore).toBe(100);
    expect(parseVerdict({ ...DATA, matchScore: 81.6 })!.matchScore).toBe(82);
    expect(parseVerdict(null)).toBeNull();
  });

  it("says what it is based on", () => {
    expect(basisLine(parseVerdict(DATA)!)).toBe("Based on 5 interviewed profiles");
    expect(basisLine(parseVerdict({ ...DATA, benchmarkCount: 1 })!)).toBe("Based on 1 interviewed profile");
    expect(basisLine(parseVerdict({ ...DATA, benchmarkUsed: false })!)).toBe("Based on the job description only");
  });

  it("adds one line to remarks, only if it fits", () => {
    const line = remarksLine({ title: "Credit Risk Analyst", jobCode: "PO-7F3K2M" }, parseVerdict(DATA)!);
    expect(line).toBe("Screened for PO-7F3K2M: STRONG SHORTLIST, 82");
    expect(remarksLine({ title: "Credit Risk Analyst", jobCode: "" }, parseVerdict(DATA)!)).toBe("Screened for Credit Risk Analyst: STRONG SHORTLIST, 82");
    expect(addToRemarks("", line, 2000)).toEqual({ remarks: line });
    expect(addToRemarks("Good on SAS\n", line, 2000)).toEqual({ remarks: `Good on SAS\n${line}` });
    expect(addToRemarks(`x\n${line}`, line, 2000)).toMatchObject({ refused: expect.stringMatching(/already/) });
    expect(addToRemarks("x".repeat(1990), line, 2000)).toMatchObject({ refused: expect.stringMatching(/full/) });
  });
});

describe("screen API call", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("posts the body with the token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: { screeningId: "s1" } }), { status: 200 })));
    const body = buildScreenBody({ jobRoleId: "r1", platform: "resdex", profileUrl: "", values: fullForm(), pageText: "", pdf: null, maxBytes: BODY_MAX_BYTES, now: NOW });
    await api.screen("tok", body);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/screen");
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual(body);
  });

  it("shows the server's 502 and 400 messages, and the 429 wait", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "Screening is busy, try again shortly." }), { status: 502 })));
    expect((await api.screen("t", { jobRoleId: "r", platform: "other", profileUrl: "", profile: {} })).message).toBe("Screening is busy, try again shortly.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "Add more profile details." }), { status: 400 })));
    expect((await api.screen("t", { jobRoleId: "r", platform: "other", profileUrl: "", profile: {} })).message).toBe("Add more profile details.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "10 screenings an hour.", data: { retryAfter: 45 } }), { status: 429 })));
    expect(await api.screen("t", { jobRoleId: "r", platform: "other", profileUrl: "", profile: {} })).toMatchObject({ status: 429, retryAfter: 45, message: "10 screenings an hour." });
  });
});
