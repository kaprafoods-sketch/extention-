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
import { FIELD_BY_KEY, STUDY_MODES } from "../fields";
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
  /** Address of the page, for the Naukri profile ID. Only set for a naukri.com page. */
  url?: string;
  /** The "View phone number" button is still on the page, so the number has not been revealed. */
  phoneHidden?: boolean;
  /** A linkedin.com/in/… link inside the profile, without query or hash. */
  linkedInUrl?: string;
  /** The date written after a "Last working day" or "LWD" label, as shown ("15 Jan 2027"). */
  lastWorkingDay?: string;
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

  // Text with a space between every text node, so a label and the value beside it
  // ("Last working day" and its date) never run together.
  const textOf = (root: Element) => {
    const parts: string[] = [];
    const walker = doc.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) parts.push(n.nodeValue ?? "");
    return clean(parts.join(" "));
  };

  // "View phone number" is replaced by the number once the recruiter clicks it. That revealed
  // markup has not been seen, so look for a mobile number in the contact block only: the nearest
  // block around the Email icon that also holds the phone buttons. The email is taken out first
  // so digits inside it are never read as a phone.
  let phone = clean(tel?.getAttribute("href")?.replace(/^tel:/i, ""));
  if (!phone && emailIcon) {
    let block: Element | null = emailIcon.parentElement;
    while (block && block !== main && !block.querySelector("button")) block = block.parentElement;
    if (block && block !== main) {
      const text = email ? textOf(block).split(email).join(" ") : textOf(block);
      phone = findIndianMobile(text) ?? "";
    }
  }
  const phoneHidden = !phone && [...main.querySelectorAll("button")].some((b) => /^view phone number$/i.test(clean(b.textContent)));

  const linkedIn = clean(main.querySelector('a[href*="linkedin.com/in/"]')?.getAttribute("href")).replace(/[?#].*$/, "");
  const lastWorkingDay = findLastWorkingDay(textOf(main));
  // A page parsed in the side panel carries the panel's address, so only a naukri.com one counts.
  const url = /^https:\/\/([a-z0-9-]+\.)*naukri\.com\//i.test(doc.URL ?? "") ? doc.URL : "";

  return {
    name: clean(main.querySelector("h1")?.textContent),
    experience: byIcon("Experience"),
    salary: byIcon("Annual salary"),
    location: byIcon("Current location"),
    notice: byIcon("Notice period"),
    email,
    phone,
    rows, keySkills, hiddenKeySkills, education, details,
    ...(url ? { url } : {}),
    ...(phoneHidden ? { phoneHidden } : {}),
    ...(linkedIn ? { linkedInUrl: linkedIn } : {}),
    ...(lastWorkingDay ? { lastWorkingDay } : {}),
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
  // Honorifics are not part of the name: "Dr. Ananya Kulkarni" is Ananya Kulkarni.
  const bare = full.trim().replace(/^(?:mrs|mr|ms|miss|dr)(?:\.\s*|\s+)(?=\S)/i, "");
  const words = bare.split(/\s+/).filter(Boolean).map(cap);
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

const [FULL_TIME, PART_TIME, DISTANCE] = STUDY_MODES;

/**
 * Takes Naukri's study mode off an education line: "MBA,Finance,2021 (Full Time)". Only the
 * modes Naukri offers map; any other bracket, e.g. "(Hons)", stays in the text.
 */
export function splitMode(s: string): { text: string; mode?: (typeof STUDY_MODES)[number] } {
  const m = s.match(/\(\s*(full[\s-]*time|part[\s-]*time|correspondence(?:\s*\/\s*distance(?:\s+learning)?)?|distance(?:\s+learning)?)\s*\)/i);
  if (!m) return { text: s.trim() };
  const word = m[1]!.toLowerCase();
  const mode = word.startsWith("full") ? FULL_TIME : word.startsWith("part") ? PART_TIME : DISTANCE;
  return { text: s.replace(m[0], " ").replace(/\s+/g, " ").replace(/\s+,/g, ",").trim(), mode };
}

/** Naukri adds its own bucket to a typed-in institute: "Example College - Other". */
export function cleanInstitute(s: string): string {
  return s.replace(/\s*-\s*Others?\s*$/i, "").trim();
}

/** The first Indian mobile number in a block of text, as its 10 digits. */
export function findIndianMobile(text: string): string | null {
  const m = text.match(/(?<![\d+])(?:\+?91[\s-]?|0)?([6-9]\d{4})[\s-]?(\d{5})(?!\d)/);
  return m ? m[1]! + m[2]! : null;
}

/** "+91 98123 45678", "09812345678" → "9812345678". Anything else is kept as is for the form's checks. */
function mobileOf(s: string): string {
  const digits = s.replace(/[\s+\-()]/g, "");
  return /^(?:91|0)?[6-9]\d{9}$/.test(digits) ? digits.slice(-10) : s.trim();
}

const LWD_RE = /(?:last working day|\bLWD)\b\s*(?:is|:|-)?\s*(\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9},?\s+(?:'\d{2}|\d{4})|[a-z]{3,9},?\s+(?:'\d{2}|\d{4}))(?!\d)/i;

/** The date written after "Last working day" or "LWD", as shown on the page, or "". */
export function findLastWorkingDay(text: string): string {
  return text.match(LWD_RE)?.[1]?.trim() ?? "";
}

/** "15 Jan 2027", "15th Jan, 2027", "15 Jan '27" → "2027-01-15". A month alone is not a date. */
export function lastWorkingDayIso(s: string): string | null {
  const m = s.trim().match(/^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9}),?\s+('\d{2}|\d{4})$/i);
  if (!m) return null;
  const year = m[3]!.startsWith("'") ? `20${m[3]!.slice(1)}` : m[3]!;
  const iso = resdexDate(`${m[1]} ${m[2]} ${year}`);
  return iso && isRealDate(iso) ? iso : null;
}

const isRealDate = (iso: string) => {
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso;
};

/** Candidate keys only. sid, parentSid, pFlowId and the like belong to the search, not the person. */
const PROFILE_ID_KEYS = ["resId", "resid", "uresid", "uniqId", "profileId"] as const;

/** The Naukri profile ID in a Resdex page address, why it cannot be used, or null when there is none. */
export function profileIdFromUrl(url: string): { id: string } | { reason: string } | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (!/^([a-z0-9-]+\.)*naukri\.com$/i.test(u.hostname)) return null;
  const max = FIELD_BY_KEY.get("naukriProfileId")!.maxLen!;
  for (const key of PROFILE_ID_KEYS) {
    const v = u.searchParams.get(key)?.trim();
    if (!v) continue;
    if (!/^[A-Za-z0-9_.=-]+$/.test(v)) return { reason: "not a plain ID" };
    // Resdex's uresid is longer than the field holds: the first characters are kept, as Uhire shows it.
    return { id: v.slice(0, max) };
  }
  return null;
}

/** Recruiter logins (Uhire, Naukri, Info Edge). Such an address is never the candidate's. */
const OWN_EMAIL = /@(?:[a-z0-9-]+\.)*(?:uhire\.(?:tech|in|com)|naukri\.com|infoedge\.com)$/i;

/**
 * `opts.url` is the page address, used only for the Naukri profile ID (`s.url` is the fallback).
 * `opts.now` decides whether a year of passing is still to come.
 */
export function interpretResdex(s: ResdexSnapshot, opts: { url?: string; now?: Date } = {}): PageReadResult {
  const raw: Record<string, unknown> = {};
  const dropped: Dropped[] = [];
  const notes: string[] = [];
  const now = opts.now ?? new Date();

  const name = splitName(s.name);
  Object.assign(raw, name);
  if (name.firstName && !name.lastName) notes.push("Resdex shows a single name. Last name is required, so confirm it on the call.");

  const email = s.email.trim();
  if (email && OWN_EMAIL.test(email)) {
    dropped.push(dropEntry("email", email, "a Uhire or Naukri address, most likely the recruiter's own login, not the candidate's"));
  } else if (email) raw.email = email;

  if (s.phone) raw.primaryMobile = mobileOf(s.phone);
  else if (s.phoneHidden) notes.push("Phone not revealed yet. Click View phone number on Resdex, then read again.");

  if (s.linkedInUrl) raw.linkedInUrl = s.linkedInUrl.trim().replace(/[?#].*$/, "");

  const pageUrl = opts.url ?? s.url;
  const pid = pageUrl ? profileIdFromUrl(pageUrl) : null;
  if (pid && "id" in pid) raw.naukriProfileId = pid.id;
  else if (pid) dropped.push(dropEntry("naukriProfileId", "ID in the page address", pid.reason));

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
  if (raw.currentCTC !== undefined) notes.push("Current CTC is Naukri's total. Confirm the fixed and variable split.");

  const notice = noticeDays(s.notice);
  if (notice && "days" in notice) raw.noticePeriodDays = notice.days;
  else if (notice && /serving/i.test(s.notice)) {
    // Serving notice is its own yes/no. The days left are not shown, so they stay empty.
    raw.noticePeriodServing = true;
    const lwdText = s.lastWorkingDay || findLastWorkingDay(s.notice);
    const lwd = lwdText ? lastWorkingDayIso(lwdText) : null;
    if (lwd) raw.lastWorkingDay = lwd;
    else {
      if (lwdText) dropped.push(dropEntry("lastWorkingDay", lwdText, "not a full date"));
      notes.push("Serving notice, but no last working day is shown. Ask for it on the call.");
    }
  } else if (notice) dropped.push(dropEntry("noticePeriodDays", s.notice, notice.reason));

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
      notes.push("Resdex shows the last employer as Previous. The candidate may be between jobs, so confirm where they work now.");
    } else if (label === "pref. location" || label === "preferred location") {
      const more = row.text.match(/\s*\+\s*(\d+)\s*more\s*$/i);
      const shown = more ? row.text.slice(0, more.index).trim() : row.text;
      if (shown) raw.preferredLocations = shown;
      if (more) {
        const n = Number(more[1]);
        notes.push(`Resdex folded ${n} preferred location${n === 1 ? "" : "s"} behind "+${n} more". Open them on the page, then read it again.`);
      }
    }
  }

  if (s.keySkills.length) raw.skills = s.keySkills;
  if (s.hiddenKeySkills) notes.push(`Resdex folded ${s.hiddenKeySkills} key skill${s.hiddenKeySkills === 1 ? "" : "s"} behind "+${s.hiddenKeySkills} more". Open them on the page, then read it again.`);

  const used = new Set<string>();
  for (const e of s.education) {
    const title = splitMode(e.title);
    const inst = splitMode(e.institute);
    const mode = title.mode ?? inst.mode;
    const institute = cleanInstitute(inst.text);
    const { degree, specialization, year } = splitEducation(title.text);
    const hit = degreeLevel(degree);
    if (!hit) { dropped.push({ key: "education", label: "Education", value: e.title.slice(0, 80), reason: "degree is not one of the Uhire options" }); continue; }
    if (used.has(hit.level)) { dropped.push({ key: "education", label: "Education", value: e.title.slice(0, 80), reason: `the form holds one ${hit.level.toUpperCase()} degree, the newest one is used` }); continue; }
    used.add(hit.level);
    raw[`${hit.level}Degree`] = hit.option;
    if (specialization) raw[`${hit.level}Specialization`] = specialization;
    if (institute) raw[`${hit.level}Institute`] = institute;
    if (year) raw[`${hit.level}YearOfPassing`] = year;
    if (mode) raw[`${hit.level}Mode`] = mode;
    if (year && Number(year) > now.getFullYear()) {
      notes.push(`The ${hit.level.toUpperCase()} year of passing is ${year}, so the candidate may still be studying.`);
    }
  }

  // Only these two are read from the personal details table. Category, marital status, address
  // and the like are never read.
  const dob = s.details["Date of Birth"];
  if (dob) {
    const iso = resdexDate(dob);
    if (iso) raw.dob = iso; else dropped.push(dropEntry("dob", dob, "not a full date"));
  }
  if (s.details["Gender"]) raw.gender = s.details["Gender"];

  return { raw, dropped, notes };
}
