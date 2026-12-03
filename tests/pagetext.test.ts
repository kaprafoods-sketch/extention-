import { describe, expect, it } from "vitest";
import { normalizeValues } from "../src/shared/normalize";
import {
  NOTE, extractProfileId, findLinkedIn, interpretResdexText, looksLikeProfile, parseResdexText, profileMarkers, textDate,
} from "../src/shared/pageread/text";
import { NOW } from "./fixtures";

/*
 * document.body.innerText of Resdex profiles, in the live layout 1.3.3 was built against: labels on
 * their own lines, the recruiter's own header at the top, similar profiles at the bottom.
 * Every person, company, email and number here is made up.
 */
const EMPLOYED = `Resdex
Search
Uhire Recruiter
recruiter.one@uhire.tech
91 9000000001
Email support
ananya kulkarni
Save
4y 6m
₹ 3 Lacs (expects: ₹ 6 Lacs)
Noida
Current
Senior Data Analyst
at
Northwind Analytics
since Jul '22
15 Days or less
Highest degree
MBA Example Institute of Management, 2021
Pref. location
Noida,
Pune,
Gurugram
+2 more
View phone number
Call candidate
WhatsApp
ananya.k@example.com
Verified phone & email
CV Modified in last 7 days
Profile detail
Attached CV
Data Analyst. I build credit risk dashboards and portfolio reports for lending teams.
Key skills
sql
python
power bi
tableau +3 more
May also know
Statistics
SAS +4 more
Work summary
Four years in analytics for banks and NBFCs.
Industry
Banking
Department
Data Science & Analytics
Role
Data Analyst
Work experience
Senior Data Analyst
at
Northwind Analytics
Jul '22 till date ( 4y 5m )
Owns the monthly credit portfolio pack.
Data Analyst at Contoso Insights
Dec '21 till Jul '22 ( 7m )
Built Excel and SQL reports.
Education
MBA,Finance,2021 (Full Time)
UG
Example Institute of Management
B.B.A. / B.M.S.,Management,2019
UG
Sample College of Commerce, Pune
Certification
CFA Level 1
CFA Institute
Other details
Languages known
English - Expert ( Read,Write,Speak )
Personal details
Date of Birth
Gender
Marital status
Category
14 Mar 1997
Female
Single/unmarried
General
Desired job detail
Job Type
Permanent
Attached CV
Last updated on 11 Jun, '26
Show your company name, logo and date ANANYA KULKARNI
Senior Data Analyst | ananya.alt@example.org | +91 98123 45678
linkedin.com/in/ananya-k-example
Mask personal information
Download CV
2 Comments
Spoke on call, not looking for a change till March
by Priya · 3 months ago
Asked to reconnect after appraisal
by · 5 days ago
AI matched profiles
Rahul Fakename
4y 2m
₹ 31 Lacs
Lead Analyst at Globex since 2024-01-01
rahul.fakename@example.org`;

/** Between jobs: the employer is "Previous", ₹ 0, phone already revealed, no gender shown. */
const PREVIOUS = `meera iyer
3y
₹ 0 (expects: ₹ 4.50 Lacs)
Noida
Previous
Business Analyst at Fabrikam Data Labs till Jan '26
Available to join in 15 days or less
Highest degree
B.A - Bachelor of Arts Example College of Arts, 2017
Pref. location Noida
+91 98765 43210
meera.iyer@example.com
Profile detail
Analyst with BFSI reporting work.
Key skills
Credit Risk Analytics
SQL Analytics
Work experience
Business Analyst
at
Fabrikam Data Labs
Mar '23 to Jan '26 ( 2y 10m )
Education
B.A - Bachelor of Arts,Economics,2017
UG
Example College of Arts, Greater Noida - Other
Class XII
Example Senior Secondary School
Personal details
Date of Birth
9 Sep 1999
Marital status
Single/unmarried
Hometown
Example Town
Download CV
Add comments
No comments`;

/** Serving notice with a last working day, single word name, recruiter email inside the header. */
const SERVING = `Candidate profile
Priyanka
6y 1m
₹ 9.5 Lacs
Pune
Current
Lead Analyst at Northwind Analytics since Jan '20
Serving Notice Period
Last working day: 15 Jan, 2027
Shared by recruiter.two@uhire.tech
Key skills
Power BI
SQL
Work experience
Lead Analyst at Northwind Analytics
Jan '20 till date ( 6y 1m )
Education
B.Tech/B.E.,Computers,2019
UG
Example Institute of Technology
Personal details
Download CV`;

const read = (text: string, url = "https://resdex.naukri.com/v3/preview") => {
  const r = interpretResdexText(parseResdexText(text, url));
  const n = normalizeValues(r.raw, NOW);
  return { raw: r.raw, values: n.values, dropped: [...r.dropped, ...n.dropped], notes: r.notes };
};

describe("parseResdexText on live layouts", () => {
  it("reads only the candidate, not the recruiter header or similar profiles", () => {
    const p = parseResdexText(EMPLOYED, "https://resdex.naukri.com/v3/preview");
    expect(p.name).toBe("ananya kulkarni");
    expect(p.email).toBe("ananya.k@example.com");
    expect(p.phone).toBeNull();
    expect(p.phoneHidden).toBe(true);
    expect(p.currentDesignation).toBe("Senior Data Analyst");
    expect(p.currentCompany).toBe("Northwind Analytics");
    expect(p.currentSince).toBe("Jul '22");
    expect(p.employerIsPrevious).toBe(false);
    expect(p.preferredLocations).toEqual(["Noida", "Pune", "Gurugram"]);
    expect(p.preferredLocationsHidden).toBe(2);
    expect(p.keySkills).toEqual(["sql", "python", "power bi", "tableau"]);
    expect(p.keySkillsHidden).toBe(3);
    expect(p.mayAlsoKnow).toEqual(["Statistics", "SAS"]);
    expect(p.employment.map((e) => [e.designation, e.company, e.isCurrent])).toEqual([
      ["Senior Data Analyst", "Northwind Analytics", true], ["Data Analyst", "Contoso Insights", false],
    ]);
    expect(p.education[0]).toMatchObject({ level: "UG", degree: "MBA", specialization: "Finance", year: "2021", mode: "Full Time" });
    expect(p.certifications).toEqual([{ name: "CFA Level 1", issuer: "CFA Institute" }]);
    expect(p.languages[0]).toMatchObject({ language: "English", proficiency: "Expert" });
    expect(p.personal).toEqual({ dob: "14 Mar 1997", gender: "Female" });
    expect(JSON.stringify(p)).not.toMatch(/Single\/unmarried|"General"|rahul|Globex/i);
  });

  it("takes the CV preview, including its first line glued to the label", () => {
    const p = parseResdexText(EMPLOYED, "");
    expect(p.cvText?.split("\n")[0]).toBe("ANANYA KULKARNI");
    expect(p.cvText).not.toMatch(/Download CV|Mask personal/);
    expect(p.cvPhone).toBe("9812345678");
    expect(p.cvEmail).toBe("ananya.alt@example.org");
    expect(p.linkedInUrl).toBe("https://www.linkedin.com/in/ananya-k-example");
    expect(p.cvPreviewMissing).toBe(false);
  });

  it("reads earlier Naukri comments", () => {
    expect(parseResdexText(EMPLOYED, "").naukriComments).toEqual([
      { text: "Spoke on call, not looking for a change till March", by: "Priya", when: "3 months ago" },
      { text: "Asked to reconnect after appraisal", by: null, when: "5 days ago" },
    ]);
  });

  it("ignores a recruiter's own email in the header", () => {
    const p = parseResdexText(SERVING, "");
    expect(p.email).toBeNull();
    expect(p.ownEmailIgnored).toBe(true);
    expect(p.warnings.join(" ")).toMatch(/recruiter login/);
  });

  it("reads no contact when it cannot tell where the candidate starts", () => {
    const text = "Uhire Recruiter\nrecruiter@uhire.example\n9000000001\nKey skills\nSQL\nEducation\nDownload CV\nAdd comments";
    const p = parseResdexText(text, "");
    expect(p.email).toBeNull();
    expect(p.phone).toBeNull();
  });

  it("notes when the CV preview has not loaded, and uses CV text from another frame", () => {
    const noCv = PREVIOUS.replace("Download CV", "Attached CV\nLast updated on 2 Feb, '26\nDownload CV");
    expect(parseResdexText(noCv, "").cvPreviewMissing).toBe(true);
    const p = parseResdexText(noCv, "", { cvText: "MEERA IYER\nmeera.cv@example.com\nAnalyst" });
    expect(p.cvFromFrame).toBe(true);
    expect(p.cvEmail).toBe("meera.cv@example.com");
  });
});

describe("interpretResdexText applies Uhire's rules", () => {
  it("reads a currently employed candidate", () => {
    const { values, dropped, notes } = read(EMPLOYED);
    expect(values).toMatchObject({
      firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com",
      totalExperienceMonths: "54", currentCTC: "3", expectedCTC: "6", noticePeriodDays: "15", currentLocation: "Noida",
      currentDesignation: "Senior Data Analyst", currentCompany: "Northwind Analytics",
      preferredLocations: ["Noida", "Pune", "Gurugram"], skills: ["sql", "python", "power bi", "tableau"],
      dob: "1997-03-14", gender: "Female", linkedInUrl: "https://www.linkedin.com/in/ananya-k-example",
    });
    // The phone is not revealed on the page; the CV's number never becomes the main mobile.
    expect(values).not.toHaveProperty("primaryMobile");
    expect(values).not.toHaveProperty("altMobile");
    // Alt email is no longer a form field: the CV's other address is never kept.
    expect(values).not.toHaveProperty("altEmail");
    expect(notes).toEqual(expect.arrayContaining([NOTE.phoneHidden, NOTE.ctcTotal, NOTE.hiddenLocations(2), NOTE.hiddenSkills(3)]));
    expect(dropped.map((d) => d.key).sort()).toEqual(["certifications", "education"]);
  });

  it("puts an MBA Resdex tags as UG into PG, and never guesses a combined degree", () => {
    const { values, dropped } = read(EMPLOYED);
    expect(values).toMatchObject({
      pgDegree: "MBA / PGDM", pgSpecialization: "Finance", pgInstitute: "Example Institute of Management",
      pgYearOfPassing: "2021", pgMode: "Full-time",
    });
    expect(values).not.toHaveProperty("ugDegree");
    expect(dropped).toContainEqual(expect.objectContaining({ key: "education", value: "B.B.A. / B.M.S.,Management,2019" }));
  });

  it("never reads category, marital status, hometown or the desired job type", () => {
    for (const t of [EMPLOYED, PREVIOUS]) {
      expect(JSON.stringify(read(t).raw)).not.toMatch(/General|Single|Permanent|Example Town/);
    }
  });

  it("keeps earlier recruiter comments in remarks and the CV text for the resume", () => {
    const { values } = read(EMPLOYED);
    expect(values.remarks).toBe(
      "Naukri recruiter notes:\n- Spoke on call, not looking for a change till March (3 months ago, Priya)\n- Asked to reconnect after appraisal (5 days ago)",
    );
    expect(read(EMPLOYED).raw.resumeText).toMatch(/^ANANYA KULKARNI\nSenior Data Analyst/);
    // No CV on the page: the profile and work summaries stand in.
    expect(read(PREVIOUS).raw.resumeText).toBe("Analyst with BFSI reporting work.");
  });

  it("reads a candidate between jobs without filling the past employer or ₹ 0", () => {
    const { values, dropped, notes } = read(PREVIOUS);
    expect(values).toMatchObject({
      firstName: "Meera", lastName: "Iyer", totalExperienceMonths: "36", expectedCTC: "4.5", noticePeriodDays: "15",
      primaryMobile: "9876543210", email: "meera.iyer@example.com", preferredLocations: ["Noida"],
      ugDegree: "BA", ugSpecialization: "Economics", ugInstitute: "Example College of Arts, Greater Noida", ugYearOfPassing: "2017",
      dob: "1999-09-09",
    });
    for (const k of ["currentCompany", "currentDesignation", "currentCTC", "gender", "noticePeriodServing"]) expect(values).not.toHaveProperty(k);
    expect(dropped.map((d) => d.key).sort()).toEqual(["currentCTC", "currentCompany"]);
    expect(dropped.find((d) => d.key === "currentCompany")).toMatchObject({ value: "Fabrikam Data Labs", reason: expect.stringMatching(/past job/) });
    expect(dropped.find((d) => d.key === "currentCTC")!.reason).toMatch(/not disclosed/);
    expect(notes).not.toContain(NOTE.phoneHidden);
    expect(notes).not.toContain(NOTE.ctcTotal);
  });

  it("serving notice with a last working day", () => {
    const { values, notes } = read(SERVING);
    expect(values).toMatchObject({ noticePeriodServing: "true", lastWorkingDay: "2027-01-15", firstName: "Priyanka", ugDegree: "B.Tech / B.E." });
    expect(values).not.toHaveProperty("noticePeriodDays");
    expect(values).not.toHaveProperty("email");
    expect(notes).toEqual(expect.arrayContaining([NOTE.singleName, NOTE.phoneMissing, NOTE.ctcTotal]));
    expect(notes).not.toContain(NOTE.servingNoLwd);
  });

  it("serving notice without a last working day is a note, not a guess", () => {
    const { values, notes } = read(SERVING.replace("Last working day: 15 Jan, 2027\n", ""));
    expect(values.noticePeriodServing).toBe("true");
    expect(values).not.toHaveProperty("lastWorkingDay");
    expect(notes).toContain(NOTE.servingNoLwd);
  });

  it("reads the one line employer layout, and drops a line without a company", () => {
    const oneLine = EMPLOYED.replace("Current\nSenior Data Analyst\nat\nNorthwind Analytics\nsince Jul '22", "Current Senior Data Analyst at Northwind Analytics since Jul '22");
    expect(read(oneLine).values).toMatchObject({ currentDesignation: "Senior Data Analyst", currentCompany: "Northwind Analytics", noticePeriodDays: "15" });
    const vague = EMPLOYED.replace("Current\nSenior Data Analyst\nat\nNorthwind Analytics\nsince Jul '22", "Current\nFreelance analyst");
    const r = read(vague);
    expect(r.values).not.toHaveProperty("currentCompany");
    expect(r.dropped).toContainEqual(expect.objectContaining({ key: "currentCompany", reason: expect.stringMatching(/designation/) }));
  });

  it("phone revealed in the header, and a different CV number goes to alt mobile", () => {
    const revealed = EMPLOYED.replace("View phone number\n", "+91 99887 76655\n");
    const { values, notes } = read(revealed);
    expect(values.primaryMobile).toBe("9988776655");
    expect(values.altMobile).toBe("9812345678");
    expect(notes).not.toContain(NOTE.phoneHidden);
  });

  it("takes the profile id from candidate keys only", () => {
    expect(read(EMPLOYED, "https://resdex.naukri.com/v3/preview?resId=AbC123xyz789").values.naukriProfileId).toBe("AbC123xyz789");
    expect(read(EMPLOYED, "https://resdex.naukri.com/v3/preview?sid=12345678901234&pFlowId=abc").values).not.toHaveProperty("naukriProfileId");
  });
});

describe("text helpers", () => {
  it("profile ids", () => {
    expect(extractProfileId("https://resdex.naukri.com/v3/preview?uniqId=abcd1234")).toBe("abcd1234");
    expect(extractProfileId("https://resdex.naukri.com/v3/preview?resId=short")).toBeNull();
    expect(extractProfileId("https://resdex.naukri.com/v3/preview?sid=999&x=1")).toBeNull();
    expect(extractProfileId("https://www.naukri.com/recruit/profile/Zx9_Example-1234")).toBe("Zx9_Example-1234");
    expect(extractProfileId("not a url")).toBeNull();
  });

  it("dates as Resdex prints them", () => {
    expect(textDate("15 Jan, 2027")).toBe("2027-01-15");
    expect(textDate("5 Feb '27")).toBe("2027-02-05");
    expect(textDate("05 March 2027")).toBe("2027-03-05");
    expect(textDate("Jan '27")).toBeNull();
    expect(textDate("")).toBeNull();
  });

  it("LinkedIn links", () => {
    expect(findLinkedIn("see in.linkedin.com/in/someone-example?trk=x.")).toBe("https://www.linkedin.com/in/someone-example");
    expect(findLinkedIn("no link")).toBeNull();
  });

  it("tells a profile from a search list", () => {
    expect(looksLikeProfile(EMPLOYED)).toBe(true);
    expect(looksLikeProfile(SERVING)).toBe(true);
    expect(looksLikeProfile("Key skills\nSQL\nEducation\nB.Tech\nKey skills\nPython\nWork experience")).toBe(false);
    expect(looksLikeProfile("")).toBe(false);
    expect(profileMarkers(EMPLOYED)).toMatchObject({ keySkills: true, viewPhone: true, candidateProfile: false, experienceLine: true });
  });
});
