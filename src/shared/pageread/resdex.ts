/**
 * Reads a Resdex candidate profile (resdex.naukri.com/v3/preview).
 *
 * Two layers, so the rules can be tested without a browser:
 *  1. `snapshotResdex` walks the page and copies out plain strings. It only looks inside
 *     <main id="cv-main-content">: the rest of the page holds the recruiter's own name, email
 *     and phone (header) and other candidates (similar profiles), which must never be read.
 *     It anchors on things Resdex shows to people (icon titles, section headings, labels) and
 *     not on its generated class names, which change with every Resdex release.
 *  2. `interpretResdex` turns those strings into raw form values. Anything it cannot read
 *     exactly is left out and reported, never guessed. The result then goes through the same
 *     checks as a CV (`normalizeValues`).
 *
 * Built against real Resdex pages saved in Dec 2026 (sanitised copies in tests/fixtures/resdex).
 */
import { FIELD_BY_KEY } from "../fields";
import { dropEntry, matchOption, type Dropped } from "../normalize";

export interface ResdexSnapshot {
  name: string;
  experience: string;          // "4y 6m"
  salary: string;              // "₹ 3 Lacs (expects: ₹ 6 Lacs)"
  location: string;
  notice: string;              // "15 Days or less"
  email: string;
  phone: string;               // only when the page shows a tel: link
  /** Summary rows with a label: "Current", "Previous", "Highest degree", "Pref. location". */
  rows: { label: string; text: string; parts: string[] }[];
  keySkills: string[];
  /** Key skills Resdex has folded behind a "+N more" button. */
  hiddenKeySkills: number;
  education: { title: string; institute: string }[];
  /** Header to value, from the detail tables (Date of Birth, Gender, …). */
  details: Record<string, string>;
}

export interface PageReadResult {
  raw: Record<string, unknown>;
  dropped: Dropped[];
  notes: string[];
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

// ---- layer 1: the page -------------------------------------------------------------------

export function snapshotResdex(doc: Document): ResdexSnapshot | null {
  const main = doc.querySelector("main#cv-main-content");
  if (!main) return null;

  /** The value next to one of Resdex's labelled icons, e.g. <i title="Experience"> 4y 6m. */
  const byIcon = (title: string): string => {
    const icon = main.querySelector(`i[title="${title}"]`);
    if (!icon) return "";
    return clean(icon.nextElementSibling?.textContent ?? icon.parentElement?.textContent);
  };

  const rows = [...main.querySelectorAll("span.lbl")].map((lbl) => {
    const value = lbl.nextElementSibling;
    return {
      label: clean(lbl.textContent),
      text: clean(value?.textContent),
      parts: value ? [...value.children].map((c) => clean(c.textContent)).filter(Boolean) : [],
    };
  });

  const heading = (tag: string, text: string) =>
    [...main.querySelectorAll(tag)].find((el) => clean(el.textContent).toLowerCase() === text.toLowerCase()) ?? null;

  // Key skills: the tags after the "Key skills" heading, stopping at "May also know" (those are
  // Naukri's suggestions, not the candidate's skills).
  const keySkills: string[] = [];
  let hiddenKeySkills = 0;
  const skillsHead = heading("h2", "Key skills");
  for (let el = skillsHead?.nextElementSibling; el; el = el.nextElementSibling) {
    if (/^may also know/i.test(clean(el.textContent)) || el.tagName === "H2") break;
    for (const tag of el.querySelectorAll('[aria-label^="Tag "]')) {
      const t = clean(tag.textContent) || clean(tag.getAttribute("aria-label")).replace(/^Tag /, "");
      if (t) keySkills.push(t);
    }
    for (const b of el.querySelectorAll("button")) {
      const m = clean(b.textContent).match(/^\+(\d+) more$/i);
      if (m) hiddenKeySkills += Number(m[1]);
    }
  }

  const education: ResdexSnapshot["education"] = [];
  const eduHead = heading("h2", "Education");
  for (const label of eduHead?.parentElement?.querySelectorAll(".edu-label") ?? []) {
    const desig = label.querySelector(".desig");
    if (!desig) continue;
    const copy = desig.cloneNode(true) as Element;
    copy.querySelectorAll(".edu-type").forEach((n) => n.remove()); // Resdex's own UG/PG tag is not reliable
    education.push({ title: clean(copy.textContent), institute: clean(label.querySelector(".institue, .institute")?.textContent) });
  }

  const details: Record<string, string> = {};
  for (const table of main.querySelectorAll("table")) {
    const heads = [...table.querySelectorAll("thead th")].map((th) => clean(th.textContent));
    const cells = [...(table.querySelector("tbody tr")?.querySelectorAll("td") ?? [])].map((td) => clean(td.textContent));
    heads.forEach((head, i) => { if (head && cells[i] !== undefined && !(head in details)) details[head] = cells[i]!; });
  }

  const emailIcon = main.querySelector('i[title="Email"]');
  const email = clean(emailIcon?.parentElement?.textContent)
    || clean(main.querySelector('a[href^="mailto:"]')?.getAttribute("href")?.replace(/^mailto:/i, ""));
  const tel = main.querySelector('a[href^="tel:"]');

  return {
    name: clean(main.querySelector("h1")?.textContent),
    experience: byIcon("Experience"),
    salary: byIcon("Annual salary"),
    location: byIcon("Current location"),
    notice: byIcon("Notice period"),
    email,
    phone: clean(tel?.getAttribute("href")?.replace(/^tel:/i, "")),
    rows, keySkills, hiddenKeySkills, education, details,
  };
}

// ---- layer 2: the rules ------------------------------------------------------------------

/** "4y 6m" → 54, "3y" → 36, "Fresher" → 0. */
export function experienceMonths(s: string): number | null {
  const t = s.trim().toLowerCase();
  if (t === "fresher") return 0;
  const m = t.match(/^(?:(\d+)\s*y)?\s*(?:(\d+)\s*m)?$/);
  if (!m || (m[1] === undefined && m[2] === undefined)) return null;
  return Number(m[1] ?? 0) * 12 + Number(m[2] ?? 0);
}

/** Splits "₹ 3 Lacs (expects: ₹ 6 Lacs)" into its two amounts. */
export function splitSalary(s: string): { current: string; expected: string } {
  const m = s.match(/^(.*?)\s*\(\s*expects:\s*(.*?)\s*\)\s*$/i);
  return m ? { current: m[1]!.trim(), expected: m[2]!.trim() } : { current: s.trim(), expected: "" };
}

/** One Resdex amount in lakhs per annum, or why it cannot be read. */
export function amountLpa(s: string): { lpa: number } | { reason: string } | null {
  const t = s.trim();
  if (!t || /^(not (disclosed|mentioned|specified)|n\/?a|-)$/i.test(t)) return null;
  const m = t.match(/^₹?\s*([\d,]+(?:\.\d+)?)\s*(lacs?|lakhs?|l|cr|crores?)?$/i);
  if (!m) return { reason: /^[$€£]/.test(t) ? "not in rupees" : "not a single amount" };
  const n = Number(m[1]!.replace(/,/g, ""));
  if (!Number.isFinite(n)) return { reason: "not a number" };
  const unit = (m[2] ?? "").toLowerCase();
  if (!unit) {
    return { reason: n === 0 ? "Resdex shows ₹ 0, which usually means not disclosed. Ask the candidate" : "no Lacs or Cr, so it could be monthly" };
  }
  return { lpa: Math.round((unit.startsWith("c") ? n * 100 : n) * 100) / 100 };
}

/**
 * Resdex shows notice as a bucket. Each bucket maps to the most days it allows, so the form
 * never shows a shorter notice than the candidate gave. Open ended buckets are not converted.
 */
export function noticeDays(s: string): { days: number } | { reason: string } | null {
  const t = s.trim().toLowerCase().replace(/^available to join\s*(in\s*)?/, "").trim();
  if (!t) return null;
  if (/^(immediately|immediate( joiner)?)$/.test(t)) return { days: 0 };
  if (/^15 days or less$/.test(t)) return { days: 15 };
  const m = t.match(/^(\d) months?$/);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 3) return { days: Number(m[1]) * 30 };
  if (/serving/.test(t)) return { reason: "serving notice, but the page does not give the last working day" };
  return { reason: "not a fixed number of days" };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "27 Oct 1998" → "1998-10-27". */
export function resdexDate(s: string): string | null {
  const m = s.trim().match(/^(\d{1,2})\s+([a-z]{3})[a-z]*\s+(\d{4})$/i);
  const month = m ? MONTHS.indexOf(m[2]!.toLowerCase()) : -1;
  if (!m || month < 0) return null;
  return `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

/** Resdex shows names as typed by the candidate, often all lower case; it capitalises them on screen. */
export function splitName(full: string): { firstName?: string; middleName?: string; lastName?: string } {
  const cap = (w: string) => (w === w.toLowerCase() || w === w.toUpperCase() ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : w);
  const words = full.trim().split(/\s+/).filter(Boolean).map(cap);
  if (words.length === 0) return {};
  // A single name goes to first name only: the recruiter decides what the last name is.
  if (words.length === 1) return { firstName: words[0] };
  return {
    firstName: words[0],
    ...(words.length > 2 ? { middleName: words.slice(1, -1).join(" ") } : {}),
    lastName: words.at(-1),
  };
}

/** "MBA,Finance,2021" → degree, specialisation, year. */
export function splitEducation(title: string): { degree: string; specialization: string; year: string } {
  const parts = title.split(",").map((p) => p.trim()).filter(Boolean);
  const year = parts.length > 1 && /^\d{4}$/.test(parts.at(-1)!) ? parts.pop()! : "";
  const degree = parts.shift() ?? "";
  return { degree, specialization: parts.join(", "), year };
}

/** Which Uhire degree, if any, a Resdex degree is. Resdex writes "B.A - Bachelor of Arts". */
export function degreeLevel(degree: string): { level: "ug" | "pg"; option: string } | null {
  const tries = [degree, degree.split(/\s+-\s+/)[0] ?? ""].filter(Boolean);
  for (const level of ["pg", "ug"] as const) {
    const def = FIELD_BY_KEY.get(`${level}Degree`)!;
    for (const t of tries) {
      const hit = matchOption(def, t);
      // "Other" is a choice for the recruiter, never a match.
      if (hit && hit !== "Other") return { level, option: hit };
    }
  }
  return null;
}

export function interpretResdex(s: ResdexSnapshot): PageReadResult {
  const raw: Record<string, unknown> = {};
  const dropped: Dropped[] = [];
  const notes: string[] = [];

  Object.assign(raw, splitName(s.name));
  if (s.email) raw.email = s.email;
  if (s.phone) raw.primaryMobile = s.phone;
  if (s.location) raw.currentLocation = s.location;

  if (s.experience) {
    const months = experienceMonths(s.experience);
    if (months === null) dropped.push(dropEntry("totalExperienceMonths", s.experience, "not in years and months"));
    else raw.totalExperienceMonths = months;
  }

  const { current, expected } = splitSalary(s.salary);
  for (const [key, text] of [["currentCTC", current], ["expectedCTC", expected]] as const) {
    const a = amountLpa(text);
    if (!a) continue;
    if ("lpa" in a) raw[key] = a.lpa;
    else dropped.push(dropEntry(key, text, a.reason));
  }

  const notice = noticeDays(s.notice);
  if (notice && "days" in notice) raw.noticePeriodDays = notice.days;
  else if (notice) dropped.push(dropEntry("noticePeriodDays", s.notice, notice.reason));

  for (const row of s.rows) {
    const label = row.label.toLowerCase();
    if (label === "current") {
      // Resdex marks up designation and company as separate pieces around the word "at".
      if (row.parts.length === 2) {
        raw.currentDesignation = row.parts[0];
        raw.currentCompany = row.parts[1];
      } else {
        dropped.push(dropEntry("currentCompany", row.text, "could not tell the company from the designation"));
      }
    } else if (label === "previous") {
      if (row.parts[1]) dropped.push(dropEntry("currentCompany", row.parts[1], "Resdex lists this as a past job, so it is not the current company"));
    } else if (label === "pref. location" || label === "preferred location") {
      raw.preferredLocations = row.text;
    }
  }

  if (s.keySkills.length) raw.skills = s.keySkills;
  if (s.hiddenKeySkills) notes.push(`Resdex folded ${s.hiddenKeySkills} key skill${s.hiddenKeySkills === 1 ? "" : "s"} behind "+${s.hiddenKeySkills} more". Open them on the page, then read it again.`);

  const used = new Set<string>();
  for (const e of s.education) {
    const { degree, specialization, year } = splitEducation(e.title);
    const hit = degreeLevel(degree);
    if (!hit) { dropped.push({ key: "education", label: "Education", value: e.title.slice(0, 80), reason: "degree is not one of the Uhire options" }); continue; }
    if (used.has(hit.level)) { dropped.push({ key: "education", label: "Education", value: e.title.slice(0, 80), reason: `the form holds one ${hit.level.toUpperCase()} degree, the newest one is used` }); continue; }
    used.add(hit.level);
    raw[`${hit.level}Degree`] = hit.option;
    if (specialization) raw[`${hit.level}Specialization`] = specialization;
    if (e.institute) raw[`${hit.level}Institute`] = e.institute;
    if (year) raw[`${hit.level}YearOfPassing`] = year;
  }

  // Only these two are read from the personal details table. Category, marital status and the
  // like are never read.
  const dob = s.details["Date of Birth"];
  if (dob) {
    const iso = resdexDate(dob);
    if (iso) raw.dob = iso; else dropped.push(dropEntry("dob", dob, "not a full date"));
  }
  if (s.details["Gender"]) raw.gender = s.details["Gender"];

  return { raw, dropped, notes };
}
