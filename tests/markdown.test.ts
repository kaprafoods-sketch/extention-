import { describe, expect, it } from "vitest";
import { escapeMarkdown, formatDuration, profileToMarkdown } from "../src/shared/export/markdown";
import { emptyValues, type FormValues } from "../src/shared/fields";

// Local noon, so the date is the same in every time zone the tests run in.
const NOW = new Date(2026, 11, 3, 12, 0, 0);

const values = (v: FormValues): FormValues => ({ ...emptyValues(), ...v });

describe("markdown export", () => {
  it("writes a readable profile in form order, skipping empty fields", () => {
    const { filename, markdown } = profileToMarkdown({
      values: values({
        firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com",
        linkedInUrl: "https://www.linkedin.com/in/ananya-k-fake",
        currentCompany: "Fakeco Analytics", totalExperienceMonths: "54", relevantExperienceMonths: "48",
        skills: ["SQL", "Power BI"], currentCTC: "12.5", noticePeriodDays: "30", noticePeriodServing: "false",
        ugDegree: "B.Tech / B.E.", currentLocation: "Pune",
      }),
      platform: "resdex",
      profileUrl: "https://resdex.naukri.com/v3/preview?uniqId=fake_1",
    }, NOW);

    expect(filename).toBe("ananya-kulkarni-2026-12-03.md");
    expect(markdown.startsWith("# Ananya Kulkarni\n\n")).toBe(true);
    expect(markdown).toContain("- **Source:** Resdex\n");
    expect(markdown).toContain("- **Profile:** <https://resdex.naukri.com/v3/preview?uniqId=fake_1>\n");
    expect(markdown).toContain("- **Captured:** 2026-12-03\n");
    expect(markdown).toContain("- **Total experience:** 4 y 6 m\n");
    expect(markdown).toContain("- **Relevant experience:** 4 y\n");
    expect(markdown).toContain("- **Skills:**\n  - SQL\n  - Power BI\n");
    expect(markdown).toContain("- **Serving notice?:** No\n");
    expect(markdown).toContain("- **LinkedIn URL:** <https://www.linkedin.com/in/ananya-k-fake>\n");
    expect(markdown).toContain("- **Email:** ananya.k@example.com\n");

    // Sections in form order, empty ones left out.
    const order = ["## Personal", "## Work & experience", "## Salary, notice & offer", "## Education", "## Location & preferences"]
      .map((h) => markdown.indexOf(h));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markdown).not.toContain("## Other");
    expect(markdown).not.toContain("Middle name");
    expect(markdown).not.toContain("N/A");
    // Fields in form order inside a section.
    expect(markdown.indexOf("First name")).toBeLessThan(markdown.indexOf("Last name"));
    expect(markdown.indexOf("Last name")).toBeLessThan(markdown.indexOf("Email"));
  });

  it("leaves out conditional fields that do not apply", () => {
    const { markdown } = profileToMarkdown({
      values: values({ firstName: "Ravi", offerInHand: "false", offerCompany: "Old Offer Ltd", lastWorkingDay: "2026-12-30" }),
      platform: "other", profileUrl: "",
    }, NOW);
    expect(markdown).toContain("- **Offer in hand?:** No");
    expect(markdown).not.toContain("Old Offer Ltd");
    expect(markdown).not.toContain("Last working day");
    expect(markdown).not.toContain("**Profile:**");
  });

  it("adds notes, dropped values and extra page details", () => {
    const { markdown } = profileToMarkdown({
      values: values({ firstName: "Meera" }),
      platform: "github",
      profileUrl: "https://github.com/fake-meera",
      notes: ["Ask for the current CTC"],
      dropped: [{ label: "Current CTC (LPA)", value: "₹ 0", reason: "Resdex shows ₹ 0" }],
      extra: { "GitHub login": "fake-meera", Links: ["https://fake-meera.dev", " "], Empty: [] },
    }, NOW);
    expect(markdown).toContain("- **Source:** GitHub\n");
    expect(markdown).toContain("## Also on the page\n\n- **GitHub login:** fake-meera\n- **Links:**\n  - https://fake-meera.dev\n");
    expect(markdown).not.toContain("Empty");
    expect(markdown).toContain("## To confirm on the call\n\n- Ask for the current CTC\n");
    expect(markdown).toContain("## Not filled automatically\n\n- **Current CTC (LPA):** ₹ 0 (Resdex shows ₹ 0)\n");
    expect(markdown.indexOf("To confirm on the call")).toBeLessThan(markdown.indexOf("Not filled automatically"));
  });

  it("escapes Markdown in values", () => {
    const { markdown } = profileToMarkdown({
      values: values({
        firstName: "Sam_", lastName: "*Star*",
        currentCompany: "[Click](javascript:alert(1)) <b>Co</b> | R&amp;D",
        remarks: "# not a heading\n- not a list\n1. not numbered\nplain `code`",
      }),
      platform: "other", profileUrl: "javascript:alert(1)",
    }, NOW);
    expect(markdown.startsWith("# Sam\\_ \\*Star\\*\n")).toBe(true);
    expect(markdown).toContain("\\[Click\\](javascript:alert(1)) \\<b\\>Co\\</b\\> \\| R\\&amp;D");
    expect(markdown).toContain("- **Remarks:** \\# not a heading  \n  \\- not a list  \n  1\\. not numbered  \n  plain \\`code\\`\n");
    // Not an http(s) link, so written as text, not as a link.
    expect(markdown).toContain("- **Profile:** javascript:alert(1)\n");
    expect(markdown).not.toMatch(/[^\\]\]\(javascript/);
  });

  it("caps the resume text and keeps it in a fence it cannot close", () => {
    const long = "```\n# heading\n" + "x".repeat(6000);
    const { markdown } = profileToMarkdown({ values: values({ firstName: "Ira", resumeText: long }), platform: "other", profileUrl: "" }, NOW);
    expect(markdown).toContain("## Resume text\n\n````text\n```\n# heading\n");
    expect(markdown).toContain("Cut at 5000 characters of 6014.");
    const body = markdown.slice(markdown.indexOf("````text\n") + 9, markdown.lastIndexOf("\n````"));
    expect(body.length).toBe(5000);
    // Resume text is the last section.
    expect(markdown.indexOf("## Resume text")).toBeGreaterThan(markdown.indexOf("## Personal"));
  });

  it("falls back to candidate-<date>.md and a plain title without a name", () => {
    const { filename, markdown } = profileToMarkdown({ values: values({ email: "x@example.com" }), platform: "naukri-public", profileUrl: "" }, NOW);
    expect(filename).toBe("candidate-2026-12-03.md");
    expect(markdown.startsWith("# Candidate\n")).toBe(true);
    expect(markdown).toContain("- **Source:** Naukri (public profile)\n");
    expect(profileToMarkdown({ values: values({ firstName: "Zoë", middleName: "Ann-Marie", lastName: "D'Souza" }), platform: "other", profileUrl: "" }, NOW).filename)
      .toBe("zoe-ann-marie-d-souza-2026-12-03.md");
    expect(profileToMarkdown({ values: values({ firstName: "आनंद" }), platform: "other", profileUrl: "" }, NOW).filename)
      .toBe("candidate-2026-12-03.md");
  });

  it("formats durations and escapes line starts", () => {
    expect(formatDuration(54)).toBe("4 y 6 m");
    expect(formatDuration(48)).toBe("4 y");
    expect(formatDuration(6)).toBe("6 m");
    expect(formatDuration(0)).toBe("0 m");
    expect(escapeMarkdown("+ plus\n> quote\n2) two")).toBe("\\+ plus\n\\> quote\n2\\) two");
    expect(escapeMarkdown("B.Tech / B.E. - R&D")).toBe("B.Tech / B.E. - R&D");
  });
});
