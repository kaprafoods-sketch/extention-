import { describe, expect, it } from "vitest";
import { emptyValues } from "../src/shared/fields";
import { mergeIntoEmpty, normalizeParsedCv } from "../src/shared/normalize";
import { validateForm } from "../src/shared/validate";
import { NOW, PARSED_EXAMPLE } from "./fixtures";

describe("normalizeParsedCv", () => {
  it("converts the document's example without dropping anything", () => {
    const { values, dropped, emailSuggestion } = normalizeParsedCv(PARSED_EXAMPLE, NOW);
    expect(dropped).toEqual([]);
    expect(values.totalExperienceMonths).toBe("62");      // 5.2 years
    expect(values.relevantExperienceMonths).toBe("48");
    expect(values.industryExperience).toEqual(["BFSI", "IT Services"]);
    expect(values.offerInHand).toBe("false");
    expect(values).not.toHaveProperty("seniorityLevel");
    expect(values).not.toHaveProperty("middleName");       // nulls are left out
    expect(emailSuggestion).toBe("rahul.sharma@gmail.com");
  });

  it("produces a capture the validator accepts once an email is added", () => {
    const form = emptyValues();
    mergeIntoEmpty(form, normalizeParsedCv(PARSED_EXAMPLE, NOW).values);
    form.email = "rahul.sharma@gmail.com";
    const { captured, errors } = validateForm(form, NOW);
    expect(errors).toEqual({});
    expect(captured).toMatchObject({
      totalExperienceMonths: 62, relevantExperienceMonths: 48, currentCTCFixed: 11, currentCTCVariable: 1.5,
      noticePeriodDays: 60, ugYearOfPassing: 2018, certifications: ["CFA"], offerInHand: false,
    });
    expect(captured).not.toHaveProperty("currentCTC");
  });

  it("drops values the capture API would reject and says why", () => {
    const { values, dropped } = normalizeParsedCv({
      gender: "M", employmentType: "Full time", ugDegree: "B.Tech (Hons) in CSE",
      industryExperience: "BFSI, Banking, it services", certifications: ["CFA", "PMP"],
      primaryMobile: "98XXXXXX10", dob: "12/04/1996", noticePeriodDays: 400, currentCTC: "12.5 LPA",
      linkedInUrl: "linkedin.com/company/acme", ugYearOfPassing: 1950,
    }, NOW);
    expect(values).toEqual({ industryExperience: ["BFSI", "IT Services"], certifications: ["CFA"] });
    expect(dropped.map((d) => d.key).sort()).toEqual([
      "certifications", "currentCTC", "dob", "employmentType", "gender", "industryExperience", "linkedInUrl",
      "noticePeriodDays", "primaryMobile", "ugDegree", "ugYearOfPassing",
    ]);
  });

  it("maps unambiguous spellings onto the lists", () => {
    const { values, dropped } = normalizeParsedCv({
      ugDegree: "b.tech", pgDegree: "MBA", certifications: ["cma", "Chartered Accountant"],
      openToRelocate: true, gender: "female", shiftPreference: "us night",
    }, NOW);
    expect(dropped).toEqual([]);
    expect(values).toEqual({
      ugDegree: "B.Tech / B.E.", pgDegree: "MBA / PGDM", certifications: ["ICWA (CMA)", "CA"],
      openToRelocate: "Yes", gender: "Female", shiftPreference: "US night",
    });
  });

  it("trims long text, filters skills and caps lists", () => {
    const skills = [...Array.from({ length: 35 }, (_, i) => `Skill ${i}`), "x".repeat(41), "Skill 1"];
    const { values, dropped } = normalizeParsedCv({ currentCompany: "A".repeat(200), skills }, NOW);
    expect(String(values.currentCompany)).toHaveLength(150);
    expect(values.skills).toHaveLength(30);
    expect(dropped.map((d) => d.key)).toEqual(["skills"]);
  });

  it("drops relevant experience that exceeds total", () => {
    const { values, dropped } = normalizeParsedCv({ totalExperienceYears: 3, relevantExperienceYears: 5 }, NOW);
    expect(values).toEqual({ totalExperienceMonths: "36" });
    expect(dropped[0]?.key).toBe("relevantExperienceMonths");
  });

  it("canonicalises LinkedIn links and truncates resumeText", () => {
    const { values } = normalizeParsedCv({ linkedInUrl: "http://linkedin.com/in/rahul/", resumeText: "y".repeat(9000) }, NOW);
    expect(values.linkedInUrl).toBe("https://www.linkedin.com/in/rahul");
    expect(String(values.resumeText)).toHaveLength(5000);
  });
});

describe("mergeIntoEmpty", () => {
  it("never overwrites what the recruiter typed", () => {
    const form = { ...emptyValues(), lastName: "Typed", skills: ["Tableau", "R"] };
    const filled = mergeIntoEmpty(form, { lastName: "Sharma", firstName: "Rahul", skills: ["SQL", "Python"] });
    expect(filled).toEqual(["firstName"]);
    expect(form.lastName).toBe("Typed");
    expect(form.skills).toEqual(["Tableau", "R"]);
  });
});
