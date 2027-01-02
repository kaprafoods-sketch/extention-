import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/shared/api";
import { FIELDS, PERSONAL_KEYS, SCREEN_PROFILE_KEYS, emptyValues, type FormValues } from "../src/shared/fields";
import {
  addToRemarks, buildScreenBody, earlierLabel, parseVerdict, readStored, redactPersonal, remarksLine, scoreLabel, screenBlocker, screenInputs, screenProfile,
} from "../src/shared/screening";
import { NOW } from "./fixtures";

const PDF = { base64: "JVBERi0xLjQK", name: "cv.pdf" };

/** The contract's list of profile keys, written out again on purpose: the constant must match it exactly. */
const CV = { resumePdfBase64: PDF.base64 };

const CONTRACT_PROFILE_KEYS = [
  "firstName", "gender", "reasonForChange",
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

/** First name and gender do go, for the HR comment the portal drafts. Nothing else personal does. */
const NOT_IN_PROFILE = PERSONAL_KEYS.filter((k) => k !== "firstName" && k !== "gender");
const PROFILE_SPOTS = [/kulkarni/i, /\brao\b/i, /@/, /9812345678|98765 43210/, /1997/, /ABCDE1234F/i];

const PERSONAL_SPOTS = [
  /ananya/i, /kulkarni/i, /\brao\b/i, /@/, /9812345678|98123 45678|98765 43210|9876543210/, /1997/, /\bfemale\b/i, /ABCDE1234F/i,
];

describe("profile whitelist", () => {
  it("matches the contract exactly", () => {
    expect([...SCREEN_PROFILE_KEYS]).toEqual(CONTRACT_PROFILE_KEYS);
    for (const k of SCREEN_PROFILE_KEYS) expect(FIELDS.some((f) => f.key === k)).toBe(true);
    for (const k of NOT_IN_PROFILE) expect(SCREEN_PROFILE_KEYS as readonly string[]).not.toContain(k);
  });

  it("sends whitelisted fields only, typed as the capture API takes them", () => {
    const p = screenProfile(fullForm(), NOW);
    expect(Object.keys(p).every((k) => (SCREEN_PROFILE_KEYS as readonly string[]).includes(k))).toBe(true);
    expect(p).toMatchObject({ totalExperienceMonths: 54, skills: ["SQL", "Python", "SAS"], noticePeriodServing: true, currentCTC: 12.5, ugDegree: "BBA" });
    for (const k of ["linkedInUrl", "remarks", "naukriProfileId", "resumeText", "lastWorkingDay"]) expect(p).not.toHaveProperty(k);
  });

  it("leaves out values that would fail a save, and uses fixed plus variable as current CTC", () => {
    const p = screenProfile({ ...fullForm(), totalExperienceMonths: "abc", ugDegree: "B.Tech (Hons)", currentCTC: "", currentCTCFixed: "10", currentCTCVariable: "2.5" }, NOW);
    expect(p).not.toHaveProperty("totalExperienceMonths");
    expect(p).not.toHaveProperty("ugDegree");
    expect(p.currentCTC).toBe(12.5);
    expect(screenProfile(emptyValues(), NOW)).toEqual({});
  });
});

describe("the request", () => {
  it("is the role, the profile and the CV, with only first name and gender of the personal details", () => {
    const b = buildScreenBody({ jobRoleId: "r1", values: fullForm(), cv: CV, filename: PDF.name, now: NOW });
    expect(Object.keys(b).sort()).toEqual(["jobRoleId", "profile", "resumeFilename", "resumePdfBase64"]);
    expect(b).toMatchObject({ jobRoleId: "r1", resumePdfBase64: PDF.base64, resumeFilename: "cv.pdf" });
    expect(b.profile).toMatchObject({ firstName: "Ananya", gender: "Female", reasonForChange: "Growth" });
    for (const re of PROFILE_SPOTS) expect(JSON.stringify(b.profile)).not.toMatch(re);
    for (const k of NOT_IN_PROFILE) expect(b.profile).not.toHaveProperty(k);
  });

  it("sends the upload's id in place of the file", () => {
    const b = buildScreenBody({ jobRoleId: "r1", values: emptyValues(), cv: { resumeFileId: "f1" }, filename: "cv.pdf" });
    expect(b).toEqual({ jobRoleId: "r1", profile: {}, resumeFileId: "f1", resumeFilename: "cv.pdf" });
  });

  it("caps the file name", () => {
    expect(buildScreenBody({ jobRoleId: "r1", values: emptyValues(), cv: CV, filename: "a".repeat(300) }).resumeFilename).toHaveLength(150);
  });
});

describe("redactPersonal", () => {
  it("blanks every personal detail out of a page's text and keeps the rest", () => {
    const out = redactPersonal(PAGE_TEXT, fullForm());
    for (const re of PERSONAL_SPOTS) expect(out).not.toMatch(re);
    for (const kept of ["Senior Data Analyst at Northwind Analytics", "Pan India", "Built scorecards in SAS 2019 2021"]) expect(out).toContain(kept);
  });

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

describe("what Quick screen needs", () => {
  it("a role, then a CV that has been read", () => {
    expect(screenBlocker({ roleChosen: false, hasPdf: true, readingCv: false })).toMatch(/Choose a job role/);
    expect(screenBlocker({ roleChosen: true, hasPdf: false, readingCv: false })).toMatch(/Attach the CV/);
    expect(screenBlocker({ roleChosen: true, hasPdf: true, readingCv: true })).toMatch(/Reading the CV/);
    expect(screenBlocker({ roleChosen: true, hasPdf: true, readingCv: false })).toBeNull();
  });

  it("tells another CV from the same one, whatever it is called", () => {
    const a = screenInputs(PDF);
    expect(screenInputs({ base64: PDF.base64 })).toBe(a);
    expect(screenInputs({ base64: "JVBERi0xLjcK" })).not.toBe(a);
  });
});

describe("the result", () => {
  const DATA = {
    matchScore: 82, summary: ["Strong SAS"], strengths: ["Scorecards"], gaps: ["No Basel"],
    suggestedQA: [{ question: "Walk me through a scorecard you built.", idealAnswer: "Names the data and the cut-off.", confidence: 0.9 }],
  };
  const READ = {
    matchScore: 82, summary: ["Strong SAS"], strengths: ["Scorecards"], gaps: ["No Basel"],
    questions: [{ question: "Walk me through a scorecard you built.", idealAnswer: "Names the data and the cut-off." }],
  };

  it("reads the agreed shape", () => {
    expect(parseVerdict(DATA)).toEqual(READ);
    expect(parseVerdict({ matchScore: 0 })).toEqual({ matchScore: 0, summary: [], strengths: [], gaps: [], questions: [] });
    expect(parseVerdict({ ...DATA, suggestedQA: [null, "x", { idealAnswer: "no question" }] })!.questions).toEqual([]);
  });

  it("refuses an answer with no score, and keeps the score in 0 to 100", () => {
    for (const bad of [null, undefined, "", "x", true]) expect(parseVerdict({ ...DATA, matchScore: bad })).toBeNull();
    expect(parseVerdict({ ...DATA, matchScore: 140 })!.matchScore).toBe(100);
    expect(parseVerdict({ ...DATA, matchScore: 81.6 })!.matchScore).toBe(82);
    expect(parseVerdict(null)).toBeNull();
  });

  it("says when the server already had the result", () => {
    expect(parseVerdict({ ...DATA, reused: false, screenedAt: "2027-01-01T12:10:00.000Z" })).toEqual(READ);
    expect(parseVerdict({ ...DATA, reused: true, screenedAt: "2027-01-01T12:10:00.000Z" })!.screenedEarlier).toBe("2027-01-01T12:10:00.000Z");
    expect(earlierLabel("2027-01-01T12:10:00.000Z", "Asia/Kolkata")).toBe("Screened earlier, 1 Jan, 5:40 PM");
    expect(earlierLabel("")).toBe("Screened earlier");
    expect(earlierLabel("nope")).toBe("Screened earlier");
  });

  it("names the score by the portal's bands", () => {
    expect([100, 90, 89, 75, 74, 60, 59, 40, 39, 0].map(scoreLabel)).toEqual([
      "Excellent match", "Excellent match", "Strong match", "Strong match", "Average match", "Average match", "Weak match", "Weak match", "Poor match", "Poor match",
    ]);
  });

  it("drops a stored result in the older shape", () => {
    const role = { id: "r1", title: "T", jobCode: "J" };
    const old = { verdict: { tier: "MAYBE", matchScore: 50 }, role, inputs: "a" } as never;
    expect(readStored({ r1: { verdict: READ, role, inputs: "a" }, r2: old })).toEqual({ r1: { verdict: READ, role, inputs: "a" } });
    expect(readStored(undefined)).toEqual({});
  });

  it("adds one line to remarks, only if it fits", () => {
    const line = remarksLine({ title: "Credit Risk Analyst", jobCode: "PO-7F3K2M" }, READ);
    expect(line).toBe("Quick screen for PO-7F3K2M: 82/100, Strong match");
    expect(remarksLine({ title: "Credit Risk Analyst", jobCode: "" }, READ)).toBe("Quick screen for Credit Risk Analyst: 82/100, Strong match");
    expect(addToRemarks("", line, 2000)).toEqual({ remarks: line });
    expect(addToRemarks("Good on SAS\n", line, 2000)).toEqual({ remarks: `Good on SAS\n${line}` });
    expect(addToRemarks(`x\n${line}`, line, 2000)).toMatchObject({ refused: expect.stringMatching(/already/) });
    expect(addToRemarks("x".repeat(1990), line, 2000)).toMatchObject({ refused: expect.stringMatching(/full/) });
  });
});

describe("screen API call", () => {
  const BODY = { jobRoleId: "r", profile: {}, resumePdfBase64: "x", resumeFilename: "cv.pdf" };
  afterEach(() => vi.unstubAllGlobals());

  it("posts the body with the token", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: { matchScore: 82 } }), { status: 200 })));
    const body = buildScreenBody({ jobRoleId: "r1", values: fullForm(), cv: CV, filename: PDF.name, now: NOW });
    await api.screen("tok", body);
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/screen");
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual(body);
  });

  it("a late failure arrives as 200 with success false, after spaces", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`     ${JSON.stringify({ success: false, message: "The AI could not finish. Try again." })}`, { status: 200 })));
    expect(await api.screen("t", BODY)).toMatchObject({ ok: false, message: "The AI could not finish. Try again." });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(`     ${JSON.stringify({ success: true, data: { matchScore: 82 } })}`, { status: 200 })));
    expect(await api.screen("t", BODY)).toMatchObject({ ok: true, data: { matchScore: 82 } });
  });

  it("waits over 180 seconds, and gives up on an answer that starts but never ends", async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal("fetch", vi.fn(async (_u: string, init: RequestInit) => new Response(new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("   "));
          init.signal!.addEventListener("abort", () => c.error(init.signal!.reason));
        },
      }), { status: 200 })));
      let res: unknown = null;
      void api.screen("t", BODY).then((r) => { res = r; });
      await vi.advanceTimersByTimeAsync(185_000);
      expect(res).toBeNull();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(res).toMatchObject({ ok: false, status: 0, message: expect.stringMatching(/too long/) });
    } finally { vi.useRealTimers(); }
  });

  it("shows the server's 409 and 422 messages", async () => {
    for (const status of [409, 422]) {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: `m${status}` }), { status })));
      expect(await api.screen("t", BODY)).toMatchObject({ ok: false, status, message: `m${status}` });
    }
  });

  it("shows the server's 502 and 400 messages, and the 429 wait", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "Screening is busy, try again shortly." }), { status: 502 })));
    expect((await api.screen("t", BODY)).message).toBe("Screening is busy, try again shortly.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "Add more profile details." }), { status: 400 })));
    expect((await api.screen("t", BODY)).message).toBe("Add more profile details.");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, message: "10 screenings an hour.", data: { retryAfter: 45 } }), { status: 429 })));
    expect(await api.screen("t", BODY)).toMatchObject({ status: 429, retryAfter: 45, message: "10 screenings an hour." });
  });
});
