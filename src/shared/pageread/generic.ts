/**
 * Reads any other page, conservatively. Only three things are trusted:
 *  - schema.org Person data the page publishes for machines (script type="application/ld+json"),
 *  - a LinkedIn profile link (linkedin.com/in/…),
 *  - mailto: links, and only when the page has exactly one distinct address.
 * Headings, labels and free text are never read: on an unknown page there is no telling the
 * candidate's details from the site owner's, the recruiter's or anyone else's.
 *
 * Same two layers as the other readers: `snapshotGeneric` copies strings out of the page,
 * `interpretGeneric` turns them into raw form values for `normalizeValues`.
 */
import { dropEntry, type Dropped } from "../normalize";
import { isValidEmail, normalizeLinkedIn } from "../util";
import { splitName, type PageReadResult } from "./resdex";

export interface GenericSnapshot {
  /** Text of every script[type="application/ld+json"], unparsed. */
  jsonLd: string[];
  /** href of every link that points at linkedin.com/in/. */
  linkedInHrefs: string[];
  /** href of every mailto: link. */
  mailtos: string[];
}

// ---- layer 1: the page -------------------------------------------------------------------

export function snapshotGeneric(doc: Document): GenericSnapshot {
  const hrefs = (sel: string) => [...doc.querySelectorAll(sel)].map((a) => (a.getAttribute("href") ?? "").trim()).filter(Boolean);
  return {
    jsonLd: [...doc.querySelectorAll('script[type="application/ld+json"]')].map((s) => s.textContent ?? "").filter((t) => t.trim()),
    linkedInHrefs: hrefs('a[href*="linkedin.com/in/" i]'),
    mailtos: hrefs('a[href^="mailto:" i]'),
  };
}

// ---- layer 2: the rules ------------------------------------------------------------------

/** "mailto:A.B%40x.com?subject=Hi" → "a.b@x.com", or "" if it holds no single valid address. */
export function mailtoAddress(href: string): string {
  let addr = href.trim().replace(/^mailto:/i, "").split("?")[0] ?? "";
  try { addr = decodeURIComponent(addr); } catch { return ""; }
  addr = addr.trim().toLowerCase();
  return isValidEmail(addr) ? addr : "";
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function isPerson(o: Json): boolean {
  return list(o["@type"]).some((t) => typeof t === "string" && /^(?:https?:\/\/schema\.org\/)?Person$/i.test(t));
}

/** Person objects at the top level, in arrays, in @graph, or as a page's mainEntity. */
function findPersons(node: unknown, out: Json[], depth = 0): void {
  if (depth > 4) return;
  if (Array.isArray(node)) { for (const n of node) findPersons(n, out, depth + 1); return; }
  if (!isObj(node)) return;
  if (isPerson(node)) { out.push(node); return; }
  findPersons(node["@graph"], out, depth + 1);
  findPersons(node.mainEntity, out, depth + 1);
}

/** The single name of something that is a string or an object with a name. */
function nameOf(v: unknown): string {
  const items = list(v).map((i) => (isObj(i) ? str(i.name) : str(i))).filter(Boolean);
  return items.length === 1 ? items[0]! : "";
}

export function interpretGeneric(s: GenericSnapshot): PageReadResult {
  const raw: Record<string, unknown> = {};
  const dropped: Dropped[] = [];
  const notes: string[] = [];

  const persons: Json[] = [];
  for (const text of s.jsonLd) {
    try { findPersons(JSON.parse(text), persons); } catch { /* broken page data is ignored */ }
  }

  if (persons.length > 1) {
    notes.push(`The page describes ${persons.length} people in its data, so none of them was used.`);
  } else if (persons.length === 1) {
    const p = persons[0]!;
    const name = str(p.name);
    if (name) Object.assign(raw, splitName(name));
    const email = str(p.email);
    if (email) {
      const addr = mailtoAddress(email);
      if (addr) raw.email = addr; else dropped.push(dropEntry("email", email, "not a valid email"));
    }
    const tel = str(p.telephone);
    if (tel) raw.primaryMobile = tel;
    const title = str(p.jobTitle);
    if (title) raw.currentDesignation = title;
    const company = nameOf(p.worksFor);
    if (company) raw.currentCompany = company;
    const addresses = list(p.address).filter(isObj).map((a) => str(a.addressLocality)).filter(Boolean);
    if (addresses.length === 1) raw.currentLocation = addresses[0];
    const sameAs = [...new Set(list(p.sameAs).map((u) => normalizeLinkedIn(str(u))).filter((u): u is string => !!u))];
    if (sameAs.length === 1) raw.linkedInUrl = sameAs[0];
  }

  if (!raw.linkedInUrl) {
    const links = [...new Set(s.linkedInHrefs.map((h) => normalizeLinkedIn(h)).filter((u): u is string => !!u))];
    if (links.length === 1) raw.linkedInUrl = links[0];
    else if (links.length > 1) notes.push(`${links.length} LinkedIn profiles are linked on the page, pick by hand.`);
  }

  if (!raw.email) {
    const emails = [...new Set(s.mailtos.map(mailtoAddress).filter(Boolean))];
    if (emails.length === 1) raw.email = emails[0];
    else if (emails.length > 1) notes.push(`Several emails on the page (${emails.length}), pick by hand.`);
  }

  return { raw, dropped, notes };
}
