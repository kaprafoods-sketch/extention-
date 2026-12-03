/**
 * Reads a GitHub user profile (github.com/<login>).
 *
 * Same two layers as the Resdex reader: `snapshotGithub` copies plain strings out of the
 * profile card, `interpretGithub` turns them into raw form values. The result then goes through
 * `normalizeValues` like any other page read.
 *
 * Only the profile card (the h1.vcard-names block and ul.vcard-details) is read: the rest of a
 * profile is repos, READMEs and other people, none of which describe the candidate reliably.
 * Skills are never guessed from repo languages.
 *
 * Markup checked against the live public page github.com/torvalds on 3 Dec 2026 (signed out):
 *   - <h1 class="vcard-names"> holds <span class="p-name vcard-fullname" itemprop="name"> and
 *     <span class="p-nickname vcard-username" itemprop="additionalName"> (the login)
 *   - <ul class="vcard-details"> holds <li itemprop="worksFor" aria-label="Organization: …">
 *     with the text in <span class="p-org">, and <li itemprop="homeLocation"
 *     aria-label="Home location: …"> with the text in <span class="p-label">
 *   - the bio is <div class="p-note user-profile-bio …"> (empty on that profile)
 * Not on that profile, so inferred from GitHub's earlier markup and not verified today:
 *   - website: <li itemprop="url"> with an <a href>
 *   - social links: <li itemprop="social"> with an <a href> each
 *   - email: <li itemprop="email"> with an <a href="mailto:…"> (GitHub shows it signed in only)
 *   - bio text in a data-bio-text attribute or as the div's text
 */
import { dropEntry, type Dropped } from "../normalize";
import { normalizeLinkedIn } from "../util";
import { mailtoAddress } from "./generic";
import { splitName, type PageReadResult } from "./resdex";

export interface GithubSnapshot {
  name: string;
  login: string;
  company: string;
  location: string;
  bio: string;
  website: string;
  /** Social account links in the profile card, as written in the href. */
  links: string[];
  /** Only from a mailto: link in the card's email row. */
  email: string;
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// ---- layer 1: the page -------------------------------------------------------------------

export function snapshotGithub(doc: Document): GithubSnapshot | null {
  const names = doc.querySelector("h1.vcard-names") ?? doc.querySelector(".vcard-names-container");
  const nameEl = names?.querySelector('[itemprop="name"]') ?? doc.querySelector(".vcard-fullname");
  const loginEl = names?.querySelector('[itemprop="additionalName"]') ?? doc.querySelector(".vcard-username");
  if (!nameEl && !loginEl) return null; // not a user profile (an org, a repo, a sign-in page)

  const details = doc.querySelector("ul.vcard-details");
  const row = (prop: string) => details?.querySelector(`li[itemprop="${prop}"]`) ?? null;
  /** Visible text of a row, or the value in its aria-label ("Organization: Acme"). */
  const rowText = (prop: string, inner: string) => {
    const li = row(prop);
    if (!li) return "";
    return clean(li.querySelector(inner)?.textContent) || clean(li.textContent)
      || clean(li.getAttribute("aria-label")?.replace(/^[^:]*:\s*/, ""));
  };
  const href = (el: Element | null | undefined) => clean(el?.getAttribute("href"));

  const bioEl = doc.querySelector(".user-profile-bio");
  const emailHref = href(row("email")?.querySelector('a[href^="mailto:"]'));

  return {
    name: clean(nameEl?.textContent),
    login: clean(loginEl?.textContent),
    company: rowText("worksFor", ".p-org"),
    location: rowText("homeLocation", ".p-label"),
    bio: clean(bioEl?.getAttribute("data-bio-text")) || clean(bioEl?.textContent),
    website: href(row("url")?.querySelector("a[href]")),
    links: [...(details?.querySelectorAll('li[itemprop="social"] a[href]') ?? [])].map(href).filter(Boolean),
    // Kept as written; interpretGithub checks it.
    email: emailHref.replace(/^mailto:/i, ""),
  };
}

// ---- layer 2: the rules ------------------------------------------------------------------

export function interpretGithub(s: GithubSnapshot): PageReadResult {
  const raw: Record<string, unknown> = {};
  const dropped: Dropped[] = [];
  const notes: string[] = [];

  if (s.name) Object.assign(raw, splitName(s.name));
  else if (s.login) notes.push(`GitHub shows only the login "${s.login}", no name. Ask the candidate for their name.`);

  // GitHub lets people write their company as an @org mention; the org handle is what they chose.
  const company = s.company.replace(/^@/, "").trim();
  if (company) raw.currentCompany = company;
  if (s.location) raw.currentLocation = s.location;

  if (s.email) {
    const addr = mailtoAddress(s.email);
    if (addr) raw.email = addr;
    else dropped.push(dropEntry("email", s.email, "not a valid email"));
  }

  // A LinkedIn profile link (in social links or as the website) fills the LinkedIn field.
  const all = [s.website, ...s.links].filter(Boolean);
  const linkedIn = [...new Set(all.map((l) => normalizeLinkedIn(l)).filter((l): l is string => !!l))];
  if (linkedIn.length === 1) raw.linkedInUrl = linkedIn[0];
  else if (linkedIn.length > 1) notes.push(`The GitHub profile links ${linkedIn.length} LinkedIn profiles. Pick the right one by hand.`);

  // The rest has no form field: it goes in remarks, labelled, so nothing is lost or mixed up.
  const remarks: string[] = [];
  if (s.bio) remarks.push(`GitHub bio: ${s.bio}`);
  const others = all.filter((l) => !normalizeLinkedIn(l));
  if (others.length) remarks.push(`Links on GitHub: ${[...new Set(others)].join(", ")}`);
  if (remarks.length) raw.remarks = remarks.join("\n");

  return { raw, dropped, notes };
}
