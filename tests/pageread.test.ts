import { describe, expect, it } from "vitest";
import { emptyValues } from "../src/shared/fields";
import { mergeIntoEmpty, normalizeParsedCv, normalizeValues } from "../src/shared/normalize";
import { readableOrigin } from "../src/shared/pageread/hosts";
import {
  amountLpa, cleanInstitute, degreeLevel, experienceMonths, findIndianMobile, findLastWorkingDay, interpretResdex,
  lastWorkingDayIso, noticeDays, profileIdFromUrl, resdexDate, splitEducation, splitMode, splitName, splitSalary,
  type ResdexSnapshot,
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

const read = (s: ResdexSnapshot, url?: string) => {
  const r = interpretResdex(s, { url, now: NOW });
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
    expect(read({ ...EMPLOYED, hiddenKeySkills: 3 }).notes).toContainEqual(expect.stringMatching(/3 key skills behind "\+3 more"/));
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
    // An Indian mobile keeps its last 10 digits; anything else goes to the form's checks as shown.
    expect(read({ ...EMPLOYED, phone: "+91 98123 45678" }).values.primaryMobile).toBe("9812345678");
    expect(read({ ...EMPLOYED, phone: "09812345678" }).values.primaryMobile).toBe("9812345678");
    expect(read({ ...EMPLOYED, phone: "+44 20 7946 0958" }).values.primaryMobile).toBe("+44 20 7946 0958");
  });

  it("asks for the phone to be revealed while the button is still there", () => {
    const hidden = read({ ...EMPLOYED, phoneHidden: true });
    expect(hidden.values).not.toHaveProperty("primaryMobile");
    expect(hidden.notes).toContain("Phone not revealed yet. Click View phone number on Resdex, then read again.");
    // Once revealed, the number wins and no note is shown.
    const shown = read({ ...EMPLOYED, phone: "9812345678", phoneHidden: false });
    expect(shown.values.primaryMobile).toBe("9812345678");
    expect(shown.notes.join(" ")).not.toMatch(/View phone number/);
  });

  it("never takes the recruiter's own login as the candidate's email", () => {
    for (const email of ["recruiter@uhire.tech", "someone@uhire.in", "x@UHIRE.COM", "rec@naukri.com", "a.b@mail.infoedge.com"]) {
      const { values, dropped } = read({ ...EMPLOYED, email });
      expect(values).not.toHaveProperty("email");
      expect(dropped).toContainEqual(expect.objectContaining({ key: "email", reason: expect.stringMatching(/recruiter's own login/) }));
    }
    expect(read({ ...EMPLOYED, email: "fake.person@uhire-fans.example" }).values.email).toBe("fake.person@uhire-fans.example");
  });

  it("reads a LinkedIn profile link from the profile", () => {
    expect(read({ ...EMPLOYED, linkedInUrl: "https://in.linkedin.com/in/fake-person-123?trk=resdex#top" }).values.linkedInUrl)
      .toBe("https://www.linkedin.com/in/fake-person-123");
    const bad = read({ ...EMPLOYED, linkedInUrl: "https://www.linkedin.com/company/fake-co" });
    expect(bad.values).not.toHaveProperty("linkedInUrl");
    expect(bad.dropped.some((d) => d.key === "linkedInUrl")).toBe(true);
  });

  it("takes the Naukri profile ID from candidate keys in the address only", () => {
    const base = "https://resdex.naukri.com/v3/preview";
    expect(read(EMPLOYED, `${base}?resId=FAKE12345678&sid=999&pFlowId=abc`).values.naukriProfileId).toBe("FAKE12345678");
    expect(read(EMPLOYED, `${base}?uniqId=fake-uniq-001`).values.naukriProfileId).toBe("fake-uniq-001");
    // The snapshot's own address is used when none is passed.
    expect(read({ ...EMPLOYED, url: `${base}?uresid=FAKE000111` }).values.naukriProfileId).toBe("FAKE000111");
    // Search keys are never a profile ID.
    expect(read(EMPLOYED, `${base}?sid=12345678&parentSid=87654321&pFlowId=x1`).values).not.toHaveProperty("naukriProfileId");
    // Resdex's uresid runs past the 60 characters the field holds: the first 60 are kept.
    const uresid = "357d103e40808a342b8d8f22e8d4bb7c5a540d5542100c150702405f540f554b1a0a1702024258580c554a140f156";
    expect(read(EMPLOYED, `${base}?uresid=${uresid}&uniqId=7418ed0377944e8aa937a8c1c6d16882`).values.naukriProfileId)
      .toBe("357d103e40808a342b8d8f22e8d4bb7c5a540d5542100c150702405f540f");
    // Another site's address is not read.
    expect(read(EMPLOYED, "https://example.com/?resId=FAKE12345678").values).not.toHaveProperty("naukriProfileId");
  });

  it("reads the study mode from the education line, only on an exact meaning", () => {
    const { values } = read({ ...EMPLOYED, education: [
      { title: "MBA,Finance,2021 (Full Time)", institute: "Example Institute of Management - Other" },
      { title: "B.Com,Accounts,2018 (Correspondence/Distance learning)", institute: "Sample Open University - Others" },
    ] });
    expect(values).toMatchObject({
      pgDegree: "MBA / PGDM", pgSpecialization: "Finance", pgYearOfPassing: "2021", pgMode: "Full-time",
      pgInstitute: "Example Institute of Management",
      ugDegree: "B.Com", ugSpecialization: "Accounts", ugYearOfPassing: "2018", ugMode: "Distance",
      ugInstitute: "Sample Open University",
    });
    expect(read({ ...EMPLOYED, education: [{ title: "MBA,Finance,2021", institute: "X" }] }).values).not.toHaveProperty("pgMode");
  });

  it("turns serving notice into the yes/no and the last working day", () => {
    const withLwd = read({ ...EMPLOYED, notice: "Serving Notice Period", lastWorkingDay: "15 Jan 2027" });
    expect(withLwd.values).toMatchObject({ noticePeriodServing: "true", lastWorkingDay: "2027-01-15" });
    expect(withLwd.values).not.toHaveProperty("noticePeriodDays");
    expect(withLwd.dropped.some((d) => d.key === "noticePeriodDays")).toBe(false);
    expect(withLwd.notes.join(" ")).not.toMatch(/last working day/);

    const inNotice = read({ ...EMPLOYED, notice: "Serving notice, LWD 3rd Feb '27" });
    expect(inNotice.values.lastWorkingDay).toBe("2027-02-03");

    const without = read({ ...EMPLOYED, notice: "Serving Notice Period" });
    expect(without.values.noticePeriodServing).toBe("true");
    expect(without.values).not.toHaveProperty("lastWorkingDay");
    expect(without.notes).toContain("Serving notice, but no last working day is shown. Ask for it on the call.");

    const monthOnly = read({ ...EMPLOYED, notice: "Serving Notice Period", lastWorkingDay: "Jan 2027" });
    expect(monthOnly.values).not.toHaveProperty("lastWorkingDay");
    expect(monthOnly.dropped).toContainEqual(expect.objectContaining({ key: "lastWorkingDay", reason: "not a full date" }));
  });

  it("gives the recruiter notes to confirm on the call", () => {
    const employed = read(EMPLOYED).notes;
    expect(employed).toEqual(["Current CTC is Naukri's total. Confirm the fixed and variable split."]);

    const previous = read(PREVIOUS).notes;
    expect(previous).toContainEqual(expect.stringMatching(/Previous.*between jobs/));
    expect(previous.join(" ")).not.toMatch(/Current CTC/); // ₹ 0 is not read, so there is nothing to split

    expect(read({ ...EMPLOYED, name: "Priyanka" }).notes).toContainEqual(expect.stringMatching(/single name.*Last name is required/));

    const studying = read({ ...EMPLOYED, education: [{ title: "MBA,Finance,2027", institute: "X" }] });
    expect(studying.values.pgYearOfPassing).toBe("2027");
    expect(studying.notes).toContainEqual(expect.stringMatching(/PG year of passing is 2027, .*still be studying/));

    const folded = read({ ...EMPLOYED, rows: [{ label: "Pref. location", text: "Noida, Pune +2 more", parts: [] }] });
    expect(folded.values.preferredLocations).toEqual(["Noida", "Pune"]);
    expect(folded.notes).toContainEqual(expect.stringMatching(/2 preferred locations behind "\+2 more"/));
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
    expect(splitName("Dr. ananya kulkarni")).toEqual({ firstName: "Ananya", lastName: "Kulkarni" });
    expect(splitName("MRS Meera Iyer")).toEqual({ firstName: "Meera", lastName: "Iyer" });
    expect(splitName("Ms.Priya Nair")).toEqual({ firstName: "Priya", lastName: "Nair" });
    expect(splitName("Miss Kavya")).toEqual({ firstName: "Kavya" });
    expect(splitName("Mridul Sen")).toEqual({ firstName: "Mridul", lastName: "Sen" }); // "Mr" inside a name stays
    expect(splitName("Dr")).toEqual({ firstName: "Dr" });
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

  it("revealed mobile numbers in the contact block", () => {
    expect(findIndianMobile("Call WhatsApp 98123 45678 fake@example.com Verified phone & email")).toBe("9812345678");
    expect(findIndianMobile("+91-9812345678")).toBe("9812345678");
    expect(findIndianMobile("+91 98123 45678")).toBe("9812345678");
    expect(findIndianMobile("09812345678")).toBe("9812345678");
    expect(findIndianMobile("View phone number Call WhatsApp")).toBeNull();
    expect(findIndianMobile("98XXXXXX10")).toBeNull();
    expect(findIndianMobile("5812345678")).toBeNull();     // not a mobile series
    expect(findIndianMobile("1234598123456789")).toBeNull(); // part of a longer number
  });

  it("last working day", () => {
    expect(findLastWorkingDay("Notice Serving notice Last working day 15 Jan 2027 Key skills")).toBe("15 Jan 2027");
    expect(findLastWorkingDay("LWD: 3rd Feb, 2027")).toBe("3rd Feb, 2027");
    expect(findLastWorkingDay("Serving notice")).toBe("");
    expect(lastWorkingDayIso("15 Jan 2027")).toBe("2027-01-15");
    expect(lastWorkingDayIso("3rd Feb, 2027")).toBe("2027-02-03");
    expect(lastWorkingDayIso("3 Feb '27")).toBe("2027-02-03");
    expect(lastWorkingDayIso("31 Feb 2027")).toBeNull();
    expect(lastWorkingDayIso("Feb 2027")).toBeNull();
  });

  it("study mode and institute bucket", () => {
    expect(splitMode("MBA,Finance,2021 (Full Time)")).toEqual({ text: "MBA,Finance,2021", mode: "Full-time" });
    expect(splitMode("B.Com,Accounts,2018(Part Time)")).toEqual({ text: "B.Com,Accounts,2018", mode: "Part-time" });
    expect(splitMode("BA,History,2015 (Correspondence/Distance learning)").mode).toBe("Distance");
    expect(splitMode("BA,History,2015 (Distance)").mode).toBe("Distance");
    expect(splitMode("B.Tech (Hons),CS,2015")).toEqual({ text: "B.Tech (Hons),CS,2015" });
    expect(splitMode("MBA,Finance,2021 (Full Time Executive)")).toEqual({ text: "MBA,Finance,2021 (Full Time Executive)" });
    expect(cleanInstitute("Example University - Other")).toBe("Example University");
    expect(cleanInstitute("Example University - Others")).toBe("Example University");
    expect(cleanInstitute("Other Example College")).toBe("Other Example College");
  });

  it("profile ID from the page address", () => {
    expect(profileIdFromUrl("https://resdex.naukri.com/v3/preview?resid=FAKE1&sid=2")).toEqual({ id: "FAKE1" });
    expect(profileIdFromUrl("https://resdex.naukri.com/v3/preview?profileId=fake%20id")).toEqual({ reason: "not a plain ID" });
    expect(profileIdFromUrl("https://resdex.naukri.com/v3/preview?sid=2&hiringForFlowId=3")).toBeNull();
    expect(profileIdFromUrl("https://resdex.naukri.com.evil.example/?resId=FAKE1")).toBeNull();
    expect(profileIdFromUrl("not a url")).toBeNull();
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
