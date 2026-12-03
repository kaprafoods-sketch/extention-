import { describe, expect, it } from "vitest";
import { emptyValues } from "../src/shared/fields";
import { mergeIntoEmpty, normalizeParsedCv, normalizeValues } from "../src/shared/normalize";
import { readableOrigin } from "../src/shared/pageread/hosts";
import {
  amountLpa, degreeLevel, experienceMonths, interpretResdex, noticeDays, resdexDate, splitEducation, splitName,
  splitSalary, type ResdexSnapshot,
} from "../src/shared/pageread/resdex";
import { validateForm } from "../src/shared/validate";
import { NOW } from "./fixtures";

/** What snapshotResdex gives for tests/fixtures/resdex/employed.html (checked in the e2e run). */
const EMPLOYED: ResdexSnapshot = {
  name: "ananya kulkarni", experience: "4y 6m", salary: "₹ 3 Lacs (expects: ₹ 6 Lacs)", location: "Noida",
  notice: "15 Days or less", email: "ananya.k@example.com", phone: "",
  rows: [
    { label: "Current", text: "Senior Data Analyst at Northwind Analytics since Jul '22", parts: ["Senior Data Analyst", "Northwind Analytics"] },
    { label: "Highest degree", text: "MBA Example Institute of Management, 2021", parts: ["MBA Example Institute of Management, 2021"] },
    { label: "Pref. location", text: "Noida", parts: ["Noida"] },
  ],
  keySkills: ["sql", "python", "power bi", "credit risk", "tableau", "advanced excel"], hiddenKeySkills: 0,
  education: [
    { title: "MBA,Finance,2021", institute: "Example Institute of Management" },
    { title: "B.B.A. / B.M.S.,Management,2019", institute: "Sample College of Commerce, Pune" },
  ],
  details: { "Date of Birth": "14 Mar 1997", Gender: "Female", "Marital status": "Single/unmarried", Category: "General", "Job Type": "Permanent", "Employment status": "Full time" },
};

/** tests/fixtures/resdex/previous.html: not working now, ₹ 0 salary, no gender column. */
const PREVIOUS: ResdexSnapshot = {
  name: "meera iyer", experience: "3y", salary: "₹ 0 (expects: ₹ 4.50 Lacs)", location: "Noida",
  notice: "Available to join in 15 days or less", email: "meera.iyer@example.com", phone: "",
  rows: [
    { label: "Previous", text: "Business Analyst and Data Analyst at Fabrikam Data Labs till Jan '26", parts: ["Business Analyst and Data Analyst", "Fabrikam Data Labs"] },
    { label: "Highest degree", text: "B.A - Bachelor of Arts Example College of Arts, Greater Noida, 2017", parts: [] },
    { label: "Pref. location", text: "Noida", parts: ["Noida"] },
  ],
  keySkills: ["Credit Risk Analytics", "Data Modelling", "Python Modelling", "SQL Analytics", "Power BI Modelling", "Power BI Analytics", "Bfsi Analytics", "MS Office", "Excel", "Sales"],
  hiddenKeySkills: 0,
  education: [{ title: "B.A - Bachelor of Arts,Economics,2017", institute: "Example College of Arts, Greater Noida" }],
  details: { "Date of Birth": "9 Sep 1999", "Candidates with career break": "Women returning to work", "Marital status": "Single/unmarried" },
};

const read = (s: ResdexSnapshot) => {
  const r = interpretResdex(s);
  const n = normalizeValues(r.raw, NOW);
  return { values: n.values, dropped: [...r.dropped, ...n.dropped], notes: r.notes };
};

describe("interpretResdex on the real page layouts", () => {
  it("reads a currently employed candidate", () => {
    const { values, dropped } = read(EMPLOYED);
    expect(values).toEqual({
      firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com",
      totalExperienceMonths: "54", currentCTC: "3", expectedCTC: "6", noticePeriodDays: "15",
      currentLocation: "Noida", preferredLocations: ["Noida"],
      currentDesignation: "Senior Data Analyst", currentCompany: "Northwind Analytics",
      skills: ["sql", "python", "power bi", "credit risk", "tableau", "advanced excel"],
      pgDegree: "MBA / PGDM", pgSpecialization: "Finance", pgInstitute: "Example Institute of Management", pgYearOfPassing: "2021",
      dob: "1997-03-14", gender: "Female",
    });
    // B.B.A. / B.M.S. is two degrees in one Naukri option: not guessed as BBA.
    expect(dropped).toEqual([expect.objectContaining({ label: "Education", value: "B.B.A. / B.M.S.,Management,2019" })]);
  });

  it("never reads category, marital status or desired job type", () => {
    const { values } = read(EMPLOYED);
    expect(JSON.stringify(values)).not.toMatch(/General|Single|Permanent|Full time/);
  });

  it("reads a candidate who is between jobs", () => {
    const { values, dropped } = read(PREVIOUS);
    expect(values).toMatchObject({
      firstName: "Meera", lastName: "Iyer", totalExperienceMonths: "36", expectedCTC: "4.5", noticePeriodDays: "15",
      ugDegree: "BA", ugSpecialization: "Economics", ugInstitute: "Example College of Arts, Greater Noida", ugYearOfPassing: "2017",
      dob: "1999-09-09",
    });
    // A past employer is not the current company, and ₹ 0 is not a salary.
    expect(values).not.toHaveProperty("currentCompany");
    expect(values).not.toHaveProperty("currentDesignation");
    expect(values).not.toHaveProperty("currentCTC");
    expect(values).not.toHaveProperty("gender");
    expect(dropped.map((d) => d.key).sort()).toEqual(["currentCTC", "currentCompany"]);
    expect(dropped.find((d) => d.key === "currentCompany")!.reason).toMatch(/past job/);
  });

  it("fills only what the recruiter left empty, and the result saves once CTC is typed", () => {
    const form = emptyValues();
    form.expectedCTC = "9";
    form.lastName = "Iyer-Rao";
    const filled = mergeIntoEmpty(form, read(PREVIOUS).values);
    expect(form.expectedCTC).toBe("9");
    expect(form.lastName).toBe("Iyer-Rao");
    expect(filled).not.toContain("expectedCTC");
    form.currentCTC = "0";
    expect(validateForm(form, NOW).errors).toEqual({});
  });

  it("reports skills Resdex has folded away", () => {
    expect(read({ ...EMPLOYED, hiddenKeySkills: 3 }).notes[0]).toMatch(/3 key skills behind "\+3 more"/);
  });

  it("does not guess when the current job has no clear company", () => {
    const { values, dropped } = read({ ...EMPLOYED, rows: [{ label: "Current", text: "Freelance analyst", parts: ["Freelance analyst"] }] });
    expect(values).not.toHaveProperty("currentCompany");
    expect(dropped.some((d) => d.key === "currentCompany")).toBe(true);
  });

  it("drops a masked phone number instead of filling it", () => {
    const { values, dropped } = read({ ...EMPLOYED, phone: "98XXXXXX10" });
    expect(values).not.toHaveProperty("primaryMobile");
    expect(dropped.some((d) => d.key === "primaryMobile")).toBe(true);
    expect(read({ ...EMPLOYED, phone: "+91 98123 45678" }).values.primaryMobile).toBe("+91 98123 45678");
  });

  it("keeps one degree per level, the newest", () => {
    const { values, dropped } = read({ ...EMPLOYED, education: [
      { title: "M.Tech,Data Science,2022", institute: "A" }, { title: "MBA/PGDM,Finance,2019", institute: "B" },
    ] });
    expect(values.pgDegree).toBe("M.Tech / M.E.");
    expect(dropped.some((d) => /one PG degree/.test(d.reason))).toBe(true);
  });
});

describe("Resdex value rules", () => {
  it("experience", () => {
    expect(experienceMonths("4y 6m")).toBe(54);
    expect(experienceMonths("3y")).toBe(36);
    expect(experienceMonths("0y 8m")).toBe(8);
    expect(experienceMonths("Fresher")).toBe(0);
    expect(experienceMonths("4.5 years")).toBeNull();
    expect(experienceMonths("")).toBeNull();
  });

  it("salary", () => {
    expect(splitSalary("₹ 3 Lacs (expects: ₹ 6 Lacs)")).toEqual({ current: "₹ 3 Lacs", expected: "₹ 6 Lacs" });
    expect(splitSalary("₹ 12.5 Lacs")).toEqual({ current: "₹ 12.5 Lacs", expected: "" });
    expect(amountLpa("₹ 4.50 Lacs")).toEqual({ lpa: 4.5 });
    expect(amountLpa("₹ 1.2 Cr")).toEqual({ lpa: 120 });
    expect(amountLpa("₹ 0")).toEqual({ reason: expect.stringMatching(/not disclosed/) });
    expect(amountLpa("₹ 26,000")).toEqual({ reason: expect.stringMatching(/monthly/) });
    expect(amountLpa("$ 90,000")).toEqual({ reason: "not in rupees" });
    expect(amountLpa("₹ 10 Lacs - 12 Lacs")).toEqual({ reason: "not a single amount" });
    expect(amountLpa("Not disclosed")).toBeNull();
    expect(amountLpa("")).toBeNull();
  });

  it("notice period buckets", () => {
    expect(noticeDays("15 Days or less")).toEqual({ days: 15 });
    expect(noticeDays("Available to join in 15 days or less")).toEqual({ days: 15 });
    expect(noticeDays("Immediately")).toEqual({ days: 0 });
    expect(noticeDays("Available to join immediately")).toEqual({ days: 0 });
    expect(noticeDays("1 Month")).toEqual({ days: 30 });
    expect(noticeDays("3 Months")).toEqual({ days: 90 });
    expect(noticeDays("More than 3 Months")).toEqual({ reason: "not a fixed number of days" });
    expect(noticeDays("Serving Notice Period")).toEqual({ reason: expect.stringMatching(/last working day/) });
    expect(noticeDays("")).toBeNull();
  });

  it("dates, names and education lines", () => {
    expect(resdexDate("27 Oct 1998")).toBe("1998-10-27");
    expect(resdexDate("1 Jul 2000")).toBe("2000-07-01");
    expect(resdexDate("Oct 1998")).toBeNull();
    expect(splitName("ananya kulkarni")).toEqual({ firstName: "Ananya", lastName: "Kulkarni" });
    expect(splitName("Mohammed Abdul RAHMAN")).toEqual({ firstName: "Mohammed", middleName: "Abdul", lastName: "Rahman" });
    expect(splitName("McKenzie de Souza")).toEqual({ firstName: "McKenzie", middleName: "De", lastName: "Souza" });
    expect(splitName("Priyanka")).toEqual({ firstName: "Priyanka" });
    expect(splitEducation("MBA,Human resource,2021")).toEqual({ degree: "MBA", specialization: "Human resource", year: "2021" });
    expect(splitEducation("B.Tech/B.E.,Computers")).toEqual({ degree: "B.Tech/B.E.", specialization: "Computers", year: "" });
  });

  it("degree levels come from the degree, not Resdex's UG/PG tag", () => {
    expect(degreeLevel("MBA")).toEqual({ level: "pg", option: "MBA / PGDM" });
    expect(degreeLevel("MBA/PGDM")).toEqual({ level: "pg", option: "MBA / PGDM" });
    expect(degreeLevel("B.Tech/B.E.")).toEqual({ level: "ug", option: "B.Tech / B.E." });
    expect(degreeLevel("B.A - Bachelor of Arts")).toEqual({ level: "ug", option: "BA" });
    expect(degreeLevel("B.B.A. / B.M.S.")).toBeNull();
    expect(degreeLevel("Other")).toBeNull();
  });
});

describe("readable pages", () => {
  it("only Resdex over https", () => {
    expect(readableOrigin("https://resdex.naukri.com/v3/preview?tabKey=profile")).toBe("https://*.naukri.com/*");
    expect(readableOrigin("http://resdex.naukri.com/v3/preview")).toBeNull();
    expect(readableOrigin("https://www.naukri.com/resdex")).toBe("https://*.naukri.com/*");
    expect(readableOrigin("https://recruit.naukri.com/Recruiter/profile")).toBe("https://*.naukri.com/*");
    expect(readableOrigin("https://www.naukri.com/jobs-in-pune")).toBeNull();
    expect(readableOrigin("https://naukri.com/")).toBeNull();
    expect(readableOrigin("https://www.resdex.com/anything")).toBe("https://*.resdex.com/*");
    expect(readableOrigin("https://resdex.com/")).toBe("https://*.resdex.com/*");
    expect(readableOrigin("https://notnaukri.com/resdex")).toBeNull();
    expect(readableOrigin("https://resdex.naukri.com.evil.example/x")).toBeNull();
    expect(readableOrigin("chrome://extensions")).toBeNull();
    expect(readableOrigin("")).toBeNull();
  });
});

describe("CV email rule", () => {
  it("the CV never fills email, even if the parser sends one", () => {
    const { values } = normalizeParsedCv({ email: "someone@example.com", lastName: "Sharma" }, NOW);
    expect(values).toEqual({ lastName: "Sharma" });
  });
});
