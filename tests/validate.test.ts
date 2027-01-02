import { describe, expect, it } from "vitest";
import { validateForm } from "../src/shared/validate";
import { emptyValues } from "../src/shared/fields";
import { minimalForm, NOW } from "./fixtures";

const run = (extra = {}) => validateForm(minimalForm(extra), NOW);

describe("required fields (5.3)", () => {
  it("accepts the minimal form and sends only what was filled", () => {
    const { captured, errors } = run();
    expect(errors).toEqual({});
    expect(captured).toEqual({
      lastName: "Sharma", email: "rahul.sharma@gmail.com", skills: ["SQL", "Python"], currentCTC: 12.5,
      ugDegree: "B.Tech / B.E.", ugInstitute: "RV College of Engineering",
    });
  });

  it("flags every required field on an empty form", () => {
    const { errors } = validateForm(emptyValues(), NOW);
    expect(Object.keys(errors).sort()).toEqual(["currentCTC", "email", "lastName", "skills", "ugDegree"]);
  });

  it("needs two skills", () => {
    expect(run({ skills: ["SQL"] }).errors.skills).toBeTruthy();
    expect(run({ skills: ["SQL", "sql"] }).errors.skills).toBeTruthy(); // same skill twice
  });
});

describe("salary", () => {
  it("lets fixed pay stand in for currentCTC and leaves the total to the API", () => {
    const { captured, errors } = run({ currentCTC: "", currentCTCFixed: "11", currentCTCVariable: "1.5" });
    expect(errors).toEqual({});
    expect(captured.currentCTCFixed).toBe(11);
    expect(captured.currentCTCVariable).toBe(1.5);
    expect("currentCTC" in captured).toBe(false);
  });
  it("rejects out of range and non numeric money", () => {
    expect(run({ expectedCTC: "1001" }).errors.expectedCTC).toBeTruthy();
    expect(run({ expectedCTC: "-1" }).errors.expectedCTC).toBeTruthy();
    expect(run({ currentCTC: "12.5 LPA" }).errors.currentCTC).toBeTruthy();
  });
});

describe("notice and offer", () => {
  it("requires last working day only when serving notice", () => {
    expect(run({ noticePeriodServing: "false" }).errors).toEqual({});
    expect(run({ noticePeriodServing: "true" }).errors.lastWorkingDay).toBeTruthy();
    const ok = run({ noticePeriodServing: "true", lastWorkingDay: "2026-12-31" });
    expect(ok.errors).toEqual({});
    expect(ok.captured).toMatchObject({ noticePeriodServing: true, lastWorkingDay: "2026-12-31" });
  });
  it("does not send hidden conditional fields", () => {
    const { captured } = run({ offerInHand: "false", offerCTC: "20", offerCompany: "TCS", lastWorkingDay: "2026-12-31" });
    expect(captured.offerInHand).toBe(false);
    expect(captured).not.toHaveProperty("offerCTC");
    expect(captured).not.toHaveProperty("offerCompany");
    expect(captured).not.toHaveProperty("lastWorkingDay");
  });
  it("sends offer fields with offerInHand true", () => {
    const { captured, errors } = run({ offerInHand: "true", offerCTC: "20", offerCompany: "TCS", offerJoiningDate: "2027-01-15" });
    expect(errors).toEqual({});
    expect(captured).toMatchObject({ offerInHand: true, offerCTC: 20, offerCompany: "TCS", offerJoiningDate: "2027-01-15" });
  });
  it("keeps notice days whole and in range", () => {
    expect(run({ noticePeriodDays: "0" }).captured.noticePeriodDays).toBe(0);
    expect(run({ noticePeriodDays: "366" }).errors.noticePeriodDays).toBeTruthy();
    expect(run({ noticePeriodDays: "30.5" }).errors.noticePeriodDays).toBeTruthy();
  });
});

describe("education", () => {
  it("accepts PG alone with its institute", () => {
    const r = run({ ugDegree: "", ugInstitute: "", pgDegree: "MBA / PGDM", pgInstitute: "IIM Indore" });
    expect(r.errors).toEqual({});
  });
  it("asks for the PG institute when PG is the only degree", () => {
    expect(run({ ugDegree: "", ugInstitute: "", pgDegree: "MBA / PGDM" }).errors.pgInstitute).toBeTruthy();
  });
  it("needs no institute for No formal degree", () => {
    expect(run({ ugDegree: "No formal degree", ugInstitute: "" }).errors).toEqual({});
  });
  it("accepts one institute when both degrees are given", () => {
    expect(run({ pgDegree: "MCA", ugInstitute: "", pgInstitute: "NIT Trichy" }).errors).toEqual({});
  });
  it("wants the degree when other fields of its row are filled", () => {
    expect(run({ pgYearOfPassing: "2020" }).errors.pgDegree).toBeTruthy();
  });
  it("limits year of passing to 1970 through next year", () => {
    expect(run({ ugYearOfPassing: "2027" }).errors).toEqual({});
    expect(run({ ugYearOfPassing: "2028" }).errors.ugYearOfPassing).toBeTruthy();
    // A PG still being studied, as in the 1.7.0 build.
    expect(run({ pgDegree: "MBA / PGDM", pgYearOfPassing: "2032" }).errors).not.toHaveProperty("pgYearOfPassing");
    expect(run({ pgDegree: "MBA / PGDM", pgYearOfPassing: "2033" }).errors.pgYearOfPassing).toBeTruthy();
    expect(run({ ugYearOfPassing: "1969" }).errors.ugYearOfPassing).toBeTruthy();
  });
});

describe("personal", () => {
  it("accepts the phone formats in the document and rejects masked numbers", () => {
    expect(run({ primaryMobile: "+91 98765 43210" }).captured.primaryMobile).toBe("+91 98765 43210");
    expect(run({ primaryMobile: "98XXXXXX10" }).errors.primaryMobile).toMatch(/masked/i);
    expect(run({ primaryMobile: "12345" }).errors.primaryMobile).toBeTruthy();
  });
  it("wants alt contact details to differ", () => {
    expect(run({ primaryMobile: "9876543210", altMobile: "98765 43210" }).errors.altMobile).toBeTruthy();
  });
  it("checks dob range, PAN and LinkedIn", () => {
    expect(run({ dob: "1939-12-31" }).errors.dob).toBeTruthy();
    expect(run({ dob: "2026-11-29" }).errors.dob).toBeTruthy();
    expect(run({ dob: "1996-02-30" }).errors.dob).toBeTruthy();
    expect(run({ panNumber: "abcde1234f" }).captured.panNumber).toBe("ABCDE1234F");
    expect(run({ panNumber: "ABCDE12345" }).errors.panNumber).toBeTruthy();
    expect(run({ linkedInUrl: "in.linkedin.com/in/rahul-sharma/?x=1" }).captured.linkedInUrl).toBe("https://www.linkedin.com/in/rahul-sharma");
    expect(run({ linkedInUrl: "https://www.linkedin.com/company/uhire" }).errors.linkedInUrl).toBeTruthy();
  });
});

describe("experience and lists", () => {
  it("keeps relevant experience within total", () => {
    expect(run({ totalExperienceMonths: "62", relevantExperienceMonths: "48" }).errors).toEqual({});
    expect(run({ totalExperienceMonths: "48", relevantExperienceMonths: "62" }).errors.relevantExperienceMonths).toBeTruthy();
    expect(run({ totalExperienceMonths: "601" }).errors.totalExperienceMonths).toBeTruthy();
  });
  it("rejects values outside the lists", () => {
    expect(run({ gender: "M" }).errors.gender).toBeTruthy();
    expect(run({ industryExperience: ["BFSI", "Banking"] }).errors.industryExperience).toBeTruthy();
    expect(run({ domainExperience: ["A"] }).errors.domainExperience).toBeTruthy();
    expect(run({ preferredLocations: Array.from({ length: 11 }, (_, i) => `City ${i}`) }).errors.preferredLocations).toBeTruthy();
  });
  it("cuts resumeText to 5000 characters", () => {
    expect(String(run({ resumeText: "x".repeat(6000) }).captured.resumeText)).toHaveLength(5000);
  });
});
