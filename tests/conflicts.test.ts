import { describe, expect, it } from "vitest";
import { emptyValues, type FormValues } from "../src/shared/fields";
import { applyCvPrimary, findConflicts, resolveConflict, restoreReplaced, sameValue, type Conflict } from "../src/shared/conflicts";
import { mergeIntoEmpty } from "../src/shared/normalize";
import type { FieldSource } from "../src/shared/storage";

const form = (v: FormValues): FormValues => ({ ...emptyValues(), ...v });

describe("findConflicts: filling", () => {
  it("fills exactly the empty fields, like mergeIntoEmpty", () => {
    const current = form({ firstName: "Asha", skills: [] });
    const incoming: FormValues = { firstName: "Asha", lastName: "Testwala", skills: ["SQL", "Excel"], currentLocation: "Pune" };
    const { fill, conflicts } = findConflicts(current, incoming, { firstName: "page" });
    expect(fill).toEqual({ lastName: "Testwala", skills: ["SQL", "Excel"], currentLocation: "Pune" });
    expect(conflicts).toEqual([]);

    const merged = { ...current };
    const filled = mergeIntoEmpty(merged, incoming);
    expect(Object.keys(fill).sort()).toEqual(filled.sort());
  });

  it("does not change its inputs", () => {
    const current = form({ firstName: "Asha" });
    const before = JSON.stringify(current);
    const sources: Record<string, FieldSource> = { firstName: "page" };
    findConflicts(current, { firstName: "Usha", lastName: "Fake" }, sources);
    expect(JSON.stringify(current)).toBe(before);
    expect(sources).toEqual({ firstName: "page" });
  });

  it("ignores empty incoming values", () => {
    const { fill, conflicts } = findConflicts(form({ firstName: "Asha" }), { firstName: "", skills: [], lastName: "" }, {});
    expect(fill).toEqual({});
    expect(conflicts).toEqual([]);
  });

  it("fills resumeText when empty but never challenges it", () => {
    expect(findConflicts(form({}), { resumeText: "fake cv text" }, {}).fill).toEqual({ resumeText: "fake cv text" });
    const r = findConflicts(form({ resumeText: "old text" }), { resumeText: "new text" }, { resumeText: "cv" });
    expect(r.fill).toEqual({});
    expect(r.conflicts).toEqual([]);
  });

  it("never fills or challenges email", () => {
    const empty = findConflicts(form({}), { email: "fake.person@example.org" }, {});
    expect(empty.fill).toEqual({});
    const filled = findConflicts(form({ email: "a@example.org" }), { email: "b@example.org" }, { email: "page" });
    expect(filled.conflicts).toEqual([]);
  });
});

describe("findConflicts: conflicts", () => {
  it("raises a labelled conflict for a page value the CV disagrees with", () => {
    const { fill, conflicts } = findConflicts(form({ currentCompany: "Globex" }), { currentCompany: "Initech" }, { currentCompany: "page" });
    expect(fill).toEqual({});
    expect(conflicts).toEqual<Conflict[]>([
      { key: "currentCompany", label: "Current company", current: "Globex", incoming: "Initech", currentSource: "page" },
    ]);
  });

  it("challenges a value that came from an earlier CV", () => {
    const { conflicts } = findConflicts(form({ currentDesignation: "Analyst" }), { currentDesignation: "Lead Analyst" }, { currentDesignation: "cv" });
    expect(conflicts.map((c) => c.currentSource)).toEqual(["cv"]);
  });

  it("challenges a value with no recorded source, reporting the source as null", () => {
    const { conflicts } = findConflicts(form({ currentLocation: "Mumbai" }), { currentLocation: "Pune" }, {});
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]!.currentSource).toBeNull();
  });

  it("never challenges a typed value", () => {
    const current = form({ currentCompany: "Globex", expectedCTC: "20", skills: ["Java"] });
    const sources: Record<string, FieldSource> = { currentCompany: "typed", expectedCTC: "typed", skills: "typed" };
    const { fill, conflicts } = findConflicts(current, { currentCompany: "Initech", expectedCTC: "16", skills: ["SQL", "Excel"] }, sources);
    expect(conflicts).toEqual([]);
    expect(fill).toEqual({});
  });

  it("ignores case and whitespace in text", () => {
    const { conflicts } = findConflicts(
      form({ currentDesignation: "Senior  Data Analyst ", ugInstitute: "fake institute of tech" }),
      { currentDesignation: "senior data analyst", ugInstitute: "Fake Institute Of Tech" },
      { currentDesignation: "page", ugInstitute: "page" },
    );
    expect(conflicts).toEqual([]);
  });

  it("compares lists as sets", () => {
    const sources: Record<string, FieldSource> = { skills: "page", industryExperience: "page", preferredLocations: "page" };
    const same = findConflicts(
      form({ skills: ["SQL", "Power BI", "Excel"], industryExperience: ["BFSI", "Fintech"], preferredLocations: ["Pune"] }),
      { skills: ["excel", "sql", "power bi", "SQL"], industryExperience: ["Fintech", "BFSI"], preferredLocations: ["pune"] },
      sources,
    );
    expect(same.conflicts).toEqual([]);

    const differ = findConflicts(form({ skills: ["SQL", "Excel"] }), { skills: ["SQL", "Excel", "Python"] }, sources);
    expect(differ.conflicts.map((c) => c.key)).toEqual(["skills"]);
    expect(differ.conflicts[0]!.incoming).toEqual(["SQL", "Excel", "Python"]);
  });

  it("compares number, int and duration fields numerically", () => {
    const sources: Record<string, FieldSource> = { currentCTC: "page", noticePeriodDays: "page", totalExperienceMonths: "page", expectedCTC: "page" };
    const same = findConflicts(
      form({ currentCTC: "12.50", noticePeriodDays: "060", totalExperienceMonths: "62", expectedCTC: "16" }),
      { currentCTC: "12.5", noticePeriodDays: "60", totalExperienceMonths: "62.0", expectedCTC: "16.00" },
      sources,
    );
    expect(same.conflicts).toEqual([]);

    const differ = findConflicts(form({ currentCTC: "12.5", noticePeriodDays: "30" }), { currentCTC: "12.6", noticePeriodDays: "60" }, sources);
    expect(differ.conflicts.map((c) => c.key)).toEqual(["currentCTC", "noticePeriodDays"]);
  });

  it("treats the same phone number written differently as the same", () => {
    const sources: Record<string, FieldSource> = { primaryMobile: "page" };
    for (const written of ["+91 90000 00001", "0 9000000001", "9000000001", "91 9000000001"]) {
      expect(findConflicts(form({ primaryMobile: written }), { primaryMobile: "9000000001" }, sources).conflicts).toEqual([]);
    }
    expect(findConflicts(form({ primaryMobile: "9000000002" }), { primaryMobile: "9000000001" }, sources).conflicts).toHaveLength(1);
  });

  it("compares LinkedIn links in canonical form", () => {
    expect(sameValue("linkedInUrl", "linkedin.com/in/fake-person/", "https://www.linkedin.com/in/fake-person")).toBe(true);
    expect(sameValue("linkedInUrl", "https://in.linkedin.com/in/Fake-Person", "https://www.linkedin.com/in/fake-person")).toBe(true);
    expect(sameValue("linkedInUrl", "https://www.linkedin.com/in/someone-else", "https://www.linkedin.com/in/fake-person")).toBe(false);
  });

  it("compares selects and yes/no fields by value", () => {
    const sources: Record<string, FieldSource> = { openToRelocate: "page", offerInHand: "page" };
    const { conflicts } = findConflicts(form({ openToRelocate: "Yes", offerInHand: "false" }), { openToRelocate: "No", offerInHand: "true" }, sources);
    expect(conflicts.map((c) => c.key)).toEqual(["openToRelocate", "offerInHand"]);
    expect(findConflicts(form({ openToRelocate: "Yes" }), { openToRelocate: "yes" }, sources).conflicts).toEqual([]);
  });

  it("fills and challenges in one pass", () => {
    const { fill, conflicts } = findConflicts(
      form({ firstName: "Asha", currentCompany: "Globex", expectedCTC: "18" }),
      { firstName: "Asha", lastName: "Fakeson", currentCompany: "Initech", expectedCTC: "20", email: "asha@example.org" },
      { firstName: "page", currentCompany: "page", expectedCTC: "typed" },
    );
    expect(fill).toEqual({ lastName: "Fakeson" });
    expect(conflicts.map((c) => c.key)).toEqual(["currentCompany"]);
  });
});

describe("resolveConflict", () => {
  const values = form({ currentCompany: "Globex", skills: ["SQL", "Excel"] });
  const sources: Record<string, FieldSource> = { currentCompany: "page", skills: "page" };
  const company: Conflict = { key: "currentCompany", label: "Current company", current: "Globex", incoming: "Initech", currentSource: "page" };

  it("uses the CV value and marks the source as cv", () => {
    const r = resolveConflict(values, sources, company, "use");
    expect(r.applied).toBe(true);
    expect(r.values.currentCompany).toBe("Initech");
    expect(r.sources.currentCompany).toBe("cv");
    expect(values.currentCompany).toBe("Globex");      // inputs untouched
    expect(sources.currentCompany).toBe("page");
  });

  it("keeps the current value and source", () => {
    const r = resolveConflict(values, sources, company, "keep");
    expect(r.applied).toBe(true);
    expect(r.values).toEqual(values);
    expect(r.sources).toEqual(sources);
    expect(r.values).not.toBe(values);
  });

  it("copies list values instead of sharing them", () => {
    const conflict = findConflicts(values, { skills: ["Python", "R"] }, sources).conflicts[0]!;
    const r = resolveConflict(values, sources, conflict, "use");
    expect(r.values.skills).toEqual(["Python", "R"]);
    expect(r.values.skills).not.toBe(conflict.incoming);
  });

  it("does nothing for a stale conflict: the field was edited or typed since", () => {
    const edited = resolveConflict({ ...values, currentCompany: "Umbrella" }, sources, company, "use");
    expect(edited.applied).toBe(false);
    expect(edited.values.currentCompany).toBe("Umbrella");

    const typed = resolveConflict(values, { ...sources, currentCompany: "typed" }, company, "use");
    expect(typed.applied).toBe(false);
    expect(typed.values.currentCompany).toBe("Globex");
    expect(typed.sources.currentCompany).toBe("typed");

    const cleared = resolveConflict({ ...values, currentCompany: "" }, sources, company, "use");
    expect(cleared.applied).toBe(false);
  });

  it("still applies when the field only changed in formatting", () => {
    const r = resolveConflict({ ...values, currentCompany: "globex " }, sources, company, "use");
    expect(r.applied).toBe(true);
    expect(r.values.currentCompany).toBe("Initech");
  });
});

describe("applyCvPrimary: the CV is the primary source", () => {
  const page = { firstName: "Meera", currentCompany: "Fabrikam", expectedCTC: "9", email: "meera@example.com", skills: ["sql"], resumeText: "page summary" };
  const src: Record<string, FieldSource> = { firstName: "page", currentCompany: "page", expectedCTC: "typed", email: "page", skills: "page", resumeText: "page" };
  const cv = { firstName: "Meera", lastName: "Iyer", currentCompany: "Contoso", expectedCTC: "12", email: "other@example.com", skills: ["SQL"], resumeText: "full cv text" };

  it("fills empty fields, replaces page values that differ, and lists them", () => {
    const r = applyCvPrimary(page, cv, src);
    expect(r.values.lastName).toBe("Iyer");
    expect(r.values.currentCompany).toBe("Contoso");
    expect(r.sources.currentCompany).toBe("cv");
    expect(r.filled).toEqual(["lastName"]);
    expect(r.replaced.map((c) => [c.key, c.current, c.incoming])).toEqual([["currentCompany", "Fabrikam", "Contoso"]]);
  });

  it("never touches typed values or email, and does not list same-meaning values", () => {
    const r = applyCvPrimary(page, cv, src);
    expect(r.values.expectedCTC).toBe("9");
    expect(r.sources.expectedCTC).toBe("typed");
    expect(r.values.email).toBe("meera@example.com");
    expect(r.values.skills).toEqual(["sql"]);
    expect(r.replaced.some((c) => c.key === "skills" || c.key === "firstName")).toBe(false);
  });

  it("takes the CV's resume text over the page's, but not over typed text", () => {
    expect(applyCvPrimary(page, cv, src).values.resumeText).toBe("full cv text");
    expect(applyCvPrimary(page, cv, { ...src, resumeText: "typed" }).values.resumeText).toBe("page summary");
  });

  it("does not list a value an earlier CV read filled", () => {
    const r = applyCvPrimary({ currentCompany: "Old CV Co" }, { currentCompany: "Contoso" }, { currentCompany: "cv" });
    expect(r.values.currentCompany).toBe("Contoso");
    expect(r.replaced).toEqual([]);
  });

  it("does not change its inputs", () => {
    const before = JSON.stringify([page, src]);
    applyCvPrimary(page, cv, src);
    expect(JSON.stringify([page, src])).toBe(before);
  });

  it("restoreReplaced puts the page value back, unless the field changed since", () => {
    const r = applyCvPrimary(page, cv, src);
    const c = r.replaced[0]!;
    const back = restoreReplaced(r.values, r.sources, c);
    expect(back.applied).toBe(true);
    expect(back.values.currentCompany).toBe("Fabrikam");
    expect(back.sources.currentCompany).toBe("page");
    const edited = restoreReplaced({ ...r.values, currentCompany: "Typed Co" }, { ...r.sources, currentCompany: "typed" }, c);
    expect(edited.applied).toBe(false);
    expect(edited.values.currentCompany).toBe("Typed Co");
  });
});
