import { describe, expect, it } from "vitest";
import { interpretGeneric, mailtoAddress, type GenericSnapshot } from "../src/shared/pageread/generic";
import { interpretGithub, type GithubSnapshot } from "../src/shared/pageread/github";
import { normalizeValues } from "../src/shared/normalize";

const NOW = new Date(2026, 11, 3, 12, 0, 0);

const gh = (s: Partial<GithubSnapshot>): GithubSnapshot => ({
  name: "", login: "", company: "", location: "", bio: "", website: "", links: [], email: "", ...s,
});

describe("GitHub profile", () => {
  it("reads the profile card into form values", () => {
    const { raw, dropped, notes } = interpretGithub(gh({
      name: "Ananya Rao Kulkarni", login: "fake-ananya", company: "@fakeco", location: "Pune, India",
      bio: "Data engineer. Likes SQL.", website: "https://fake-ananya.dev",
      links: ["https://www.linkedin.com/in/ananya-fake/", "https://x.com/fake_ananya"],
      email: "Ananya.Fake@Example.com",
    }));
    expect(raw).toEqual({
      firstName: "Ananya", middleName: "Rao", lastName: "Kulkarni",
      currentCompany: "fakeco", currentLocation: "Pune, India",
      email: "ananya.fake@example.com",
      linkedInUrl: "https://www.linkedin.com/in/ananya-fake",
      remarks: "GitHub bio: Data engineer. Likes SQL.\nLinks on GitHub: https://fake-ananya.dev, https://x.com/fake_ananya",
    });
    expect(dropped).toEqual([]);
    expect(notes).toEqual([]);
    // And the values pass the form's own checks.
    const { values, dropped: later } = normalizeValues(raw, NOW);
    expect(later).toEqual([]);
    expect(values.linkedInUrl).toBe("https://www.linkedin.com/in/ananya-fake");
  });

  it("never guesses: no name from the login, nothing that is not shown", () => {
    const { raw, notes } = interpretGithub(gh({ login: "fake-dev" }));
    expect(raw).toEqual({});
    expect(notes[0]).toMatch(/only the login "fake-dev"/);
    expect(interpretGithub(gh({ name: "Fakename" })).raw).toEqual({ firstName: "Fakename" });
    // No skills, no designation, ever.
    const all = interpretGithub(gh({ name: "A B", company: "Fakeco", bio: "Rust, Go, Kubernetes" })).raw;
    expect(all).not.toHaveProperty("skills");
    expect(all).not.toHaveProperty("currentDesignation");
    expect(all.remarks).toBe("GitHub bio: Rust, Go, Kubernetes");
  });

  it("drops a bad email and notes several LinkedIn links", () => {
    const { raw, dropped, notes } = interpretGithub(gh({
      name: "A B", email: "not-an-email",
      website: "https://in.linkedin.com/in/one-fake", links: ["https://www.linkedin.com/in/two-fake"],
    }));
    expect(raw).not.toHaveProperty("email");
    expect(raw).not.toHaveProperty("linkedInUrl");
    expect(dropped).toEqual([{ key: "email", label: "Email", value: "not-an-email", reason: "not a valid email" }]);
    expect(notes[0]).toMatch(/2 LinkedIn profiles/);
    expect(raw).not.toHaveProperty("remarks");
  });

  it("uses a LinkedIn website as the LinkedIn URL, not as a remark", () => {
    const { raw } = interpretGithub(gh({ name: "A B", website: "linkedin.com/in/fake-ab" }));
    expect(raw.linkedInUrl).toBe("https://www.linkedin.com/in/fake-ab");
    expect(raw).not.toHaveProperty("remarks");
  });
});

const page = (s: Partial<GenericSnapshot>): GenericSnapshot => ({ jsonLd: [], linkedInHrefs: [], mailtos: [], ...s });

describe("any other page", () => {
  it("reads one schema.org Person", () => {
    const person = {
      "@context": "https://schema.org", "@type": "Person",
      name: "Rahul Fake Sharma", email: "mailto:rahul.fake@example.com", telephone: "+91 98765 43210",
      jobTitle: "Data Analyst", worksFor: { "@type": "Organization", name: "Fakeco" },
      address: { "@type": "PostalAddress", addressLocality: "Bengaluru", addressCountry: "IN" },
      sameAs: ["https://twitter.com/fake", "https://www.linkedin.com/in/rahul-fake"],
      knowsAbout: ["SQL", "Python"],
    };
    const { raw, notes } = interpretGeneric(page({ jsonLd: [JSON.stringify(person)] }));
    expect(raw).toEqual({
      firstName: "Rahul", middleName: "Fake", lastName: "Sharma",
      email: "rahul.fake@example.com", primaryMobile: "+91 98765 43210",
      currentDesignation: "Data Analyst", currentCompany: "Fakeco", currentLocation: "Bengaluru",
      linkedInUrl: "https://www.linkedin.com/in/rahul-fake",
    });
    expect(notes).toEqual([]);
    expect(normalizeValues(raw, NOW).dropped).toEqual([]);
  });

  it("finds the Person in @graph, arrays and a ProfilePage's mainEntity", () => {
    const graph = { "@context": "https://schema.org", "@graph": [{ "@type": "WebSite", name: "Fake blog" }, { "@type": ["Person"], name: "Neha Fake" }] };
    expect(interpretGeneric(page({ jsonLd: [JSON.stringify(graph)] })).raw).toEqual({ firstName: "Neha", lastName: "Fake" });
    const profile = [{ "@type": "ProfilePage", mainEntity: { "@type": "Person", name: "Arjun Fake", worksFor: "Fakeco Ltd" } }];
    expect(interpretGeneric(page({ jsonLd: [JSON.stringify(profile)] })).raw).toEqual({ firstName: "Arjun", lastName: "Fake", currentCompany: "Fakeco Ltd" });
  });

  it("uses nothing when several people are described, and ignores broken data", () => {
    const two = [{ "@type": "Person", name: "A Fake" }, { "@type": "Person", name: "B Fake" }];
    const r = interpretGeneric(page({ jsonLd: ["{not json", JSON.stringify(two)] }));
    expect(r.raw).toEqual({});
    expect(r.notes[0]).toMatch(/2 people/);
    expect(interpretGeneric(page({ jsonLd: ["{not json"] }))).toEqual({ raw: {}, dropped: [], notes: [] });
    // Not a Person: an organisation's details are not a candidate's.
    expect(interpretGeneric(page({ jsonLd: [JSON.stringify({ "@type": "Organization", name: "Fakeco", email: "hr@fakeco.example" })] })).raw).toEqual({});
  });

  it("ignores ambiguous Person details instead of picking one", () => {
    const p = { "@type": "Person", name: "C Fake", worksFor: [{ name: "One" }, { name: "Two" }], address: "Pune", email: "bad" };
    const { raw, dropped } = interpretGeneric(page({ jsonLd: [JSON.stringify(p)] }));
    expect(raw).toEqual({ firstName: "C", lastName: "Fake" });
    expect(dropped).toEqual([{ key: "email", label: "Email", value: "bad", reason: "not a valid email" }]);
  });

  it("takes a mailto email only when the page has exactly one", () => {
    expect(interpretGeneric(page({ mailtos: ["mailto:Fake.One@Example.com?subject=Hi", "MAILTO:fake.one@example.com"] })).raw)
      .toEqual({ email: "fake.one@example.com" });
    const two = interpretGeneric(page({ mailtos: ["mailto:a@example.com", "mailto:b@example.com"] }));
    expect(two.raw).toEqual({});
    expect(two.notes).toEqual(["Several emails on the page (2), pick by hand."]);
    // A Person's own email wins over mailto links.
    const both = interpretGeneric(page({ jsonLd: [JSON.stringify({ "@type": "Person", email: "p@example.com" })], mailtos: ["mailto:a@example.com", "mailto:b@example.com"] }));
    expect(both.raw).toEqual({ email: "p@example.com" });
    expect(both.notes).toEqual([]);
  });

  it("takes one LinkedIn profile link, notes several", () => {
    expect(interpretGeneric(page({ linkedInHrefs: ["https://in.linkedin.com/in/fake-x?trk=1", "https://www.linkedin.com/in/fake-x/"] })).raw)
      .toEqual({ linkedInUrl: "https://www.linkedin.com/in/fake-x" });
    const two = interpretGeneric(page({ linkedInHrefs: ["https://www.linkedin.com/in/fake-x", "https://www.linkedin.com/in/fake-y"] }));
    expect(two.raw).toEqual({});
    expect(two.notes[0]).toMatch(/2 LinkedIn profiles/);
  });

  it("decodes mailto links", () => {
    expect(mailtoAddress("mailto:a%40example.com")).toBe("a@example.com");
    expect(mailtoAddress("mailto:%E0%A4%A")).toBe("");
    expect(mailtoAddress("mailto:a@example.com,b@example.com")).toBe("");
    expect(mailtoAddress("mailto:")).toBe("");
  });
});
