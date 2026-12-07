/**
 * Reads a Resdex candidate profile from the page's visible text (document.body.innerText).
 *
 * This is the fallback to the structure reader in resdex.ts. Resdex sometimes renders the
 * profile in a layout (or a frame) where <main id="cv-main-content"> is missing, but the words a
 * recruiter sees ("Key skills", "Work experience", "Education") are always there. Ported from the
 * Uhire extension 1.3.3 (parser.js), which works on live pages.
 *
 * Two layers, like resdex.ts:
 *  1. `parseResdexText` copies strings out of the text. It starts at the candidate (never the top
 *     of the page, which holds the logged-in recruiter's own name, email and phone) and stops
 *     where the similar profiles and the CV preview begin.
 *  2. `interpretResdexText` turns them into raw form values with OUR rules, which differ from
 *     1.3.3 on purpose: nothing is guessed, a past employer is not the current company, Resdex's
 *     UG/PG tag is ignored, ₹ 0 is not a salary, and category or marital status are never read.
 */
import { dropEntry, type Dropped } from "../normalize";
import {
  amountLpa, degreeLevel, experienceMonths, noticeDays, resdexDate, splitEducation, splitName, splitSalary,
  type PageReadResult,
} from "./resdex";

// ---- types ---------------------------------------------------------------------------------

export interface TextEmployment {
  designation: string;
  company: string;
  from: string | null;
  to: string | null;
  isCurrent: boolean;
  length: string | null;
  description: string;
}

export interface TextEducation {
  /** Resdex's own tag (UG, PG, Doctorate…). Kept for reference only: it marks MBA as UG. */
  level: string;
  degree: string;
  specialization: string;
  year: string;
  institute: string;
  mode: string | null;
  raw: string;
}

export interface TextComment {
  text: string;
  by: string | null;
  when: string;
}

export interface TextProfile {
  url: string;
  naukriProfileId: string | null;
  name: string | null;
  experience: string | null;          // "4y 6m"
  salary: string | null;              // "₹ 3 Lacs (expects: ₹ 6 Lacs)"
  currentLocation: string | null;
  currentDesignation: string | null;
  currentCompany: string | null;
  /** Resdex shows the employer under "Previous": the candidate has left it. */
  employerIsPrevious: boolean;
  /** Employer line that could not be split into designation and company. */
  employerRaw: string | null;
  currentSince: string | null;
  leftOn: string | null;
  noticePeriod: string | null;
  servingNotice: boolean;
  lastWorkingDay: string | null;      // as shown, e.g. "15 Jan, 2027"
  highestQualification: string | null;
  preferredLocations: string[];
  preferredLocationsHidden: number;
  email: string | null;
  /** A Uhire / Naukri address was on the page and ignored (the recruiter's own login). */
  ownEmailIgnored: boolean;
  phone: string | null;               // last 10 digits, only once revealed
  phoneHidden: boolean;
  linkedInUrl: string | null;
  profileSummary: string | null;
  keySkills: string[];
  keySkillsHidden: number;
  mayAlsoKnow: string[];
  workSummary: string | null;
  industry: string | null;
  department: string | null;
  role: string | null;
  employment: TextEmployment[];
  education: TextEducation[];
  certifications: { name: string; issuer: string | null }[];
  languages: { language: string; proficiency?: string; abilities?: string[] }[];
  /** Only these two are copied. Category, marital status, address and hometown are not. */
  personal: { dob: string | null; gender: string | null };
  naukriComments: TextComment[];
  naukriCommentsHidden: number;
  cvLastUpdated: string | null;
  cvText: string | null;
  cvFromFrame: boolean;
  cvPreviewMissing: boolean;
  cvPhone: string | null;
  cvEmail: string | null;
  warnings: string[];
}

// ---- helpers ---------------------------------------------------------------------------------

const clean = (s: string | null | undefined) => (s ?? "").replace(/ /g, " ").replace(/[ \t]+/g, " ").trim();
const toLines = (text: string) => text.split(/\r?\n/).map(clean).filter((l) => l && l !== "?");
const eq = (a: string | undefined, b: string) => (a ?? "").toLowerCase() === b.toLowerCase();

/** Where the main profile ends and other things (CV preview, similar profiles, footer) begin. */
const END_MARKERS = [
  "Show your company name, logo and date",
  "Mask personal information",
  "AI matched",
  "similar profiles",
  "Recruiters also viewed",
  "View all similar profiles",
  "Recruiter Helpline",
];
/** Live Resdex glues the CV preview's first line to this label. */
const CV_LABEL_RE = /^Show your company name, logo and date\b/i;
const MONTH_DATE = "(?:[A-Z][a-z]{2} '\\d{2}|\\d{4}-\\d{2}-\\d{2})";
const DURATION_RE = new RegExp(`^(${MONTH_DATE})\\s+(?:till|to)\\s+(date|${MONTH_DATE})(?:\\s*\\(\\s*([^)]+?)\\s*\\))?`, "i");
const isDurationLine = (l: string | undefined) => new RegExp(`^${MONTH_DATE}\\s+(?:till|to)\\s+`, "i").test(l ?? "");
const EXP_RE = /^\d+\s*y(\s*\d+\s*m)?$/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Indian mobile, with or without +91. */
const PHONE_RE = /(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}\b/;
/** Our own and Naukri's domains are never a candidate's email. */
export const OWN_EMAIL = /@(uhire\.(tech|in|com)|naukri\.com|infoedge\.com)$/i;
/** Lines that are never a candidate name (buttons, menu items, section labels). */
const NOT_A_NAME = /^(save|print|download cv|view phone number|candidate profile|key skills|work experience|education|add comments|share|email|call|back|profile|resdex|home|search|logout|help)$/i;
const SCHOOL_LEVELS = /^(12th|10th|XII|X|Class XII|Class X)$/i;
const EDU_LEVELS = /^(UG|PG|Doctorate|Ph\.?D|Diploma|12th|10th|XII|X|Class XII|Class X|Post Graduation|Graduation)$/i;

function findIdx(lines: string[], label: string, from = 0, to = lines.length): number {
  for (let i = from; i < to; i++) if (eq(lines[i], label)) return i;
  return -1;
}

function findFirst(lines: string[], labels: string[], from = 0, to = lines.length): number {
  let best = -1;
  for (const l of labels) {
    const i = findIdx(lines, l, from, to);
    if (i !== -1 && (best === -1 || i < best)) best = i;
  }
  return best;
}

function between(lines: string[], startLabel: string, endLabels: string[], from = 0): string[] {
  const s = findIdx(lines, startLabel, from);
  if (s === -1) return [];
  let e = findFirst(lines, endLabels, s + 1);
  if (e === -1) e = lines.length;
  return lines.slice(s + 1, e);
}

function after(lines: string[], label: string): string | null {
  const i = findIdx(lines, label);
  return i !== -1 && i + 1 < lines.length ? lines[i + 1]! : null;
}

/** Handles both "label,label,value,value" and "label,value,label,value" layouts. */
function labeledBlock(lines: string[], knownLabels: string[]): Record<string, string> {
  const isLabel = (l: string) => knownLabels.some((k) => eq(k, l));
  const out: Record<string, string> = {};
  let i = 0;
  while (i < lines.length) {
    if (!isLabel(lines[i]!)) { i++; continue; }
    const labels: string[] = [];
    while (i < lines.length && isLabel(lines[i]!)) labels.push(lines[i++]!);
    const values = lines.slice(i, i + labels.length);
    labels.forEach((lab, k) => { const v = values[k]; if (v !== undefined && !isLabel(v)) out[lab] = v; });
    i += values.length;
  }
  return out;
}

/** Some layouts print a label and its value on one line ("Pref. location Noida"). */
function splitGlued(lines: string[]): string[] {
  const out: string[] = [];
  for (const l of lines) {
    const label = l.match(/^(Pref\. locations?|Preferred locations?|Highest degree)\s+(.+)$/i);
    const job = l.match(/^(Current|Previous)\s+(.+\s+at\s+.+)$/);
    const m = label ?? job;
    if (m) out.push(m[1]!, m[2]!); else out.push(l);
  }
  return out;
}

/** LinkedIn profile link, with or without "https://www.". Returned as a full https URL. */
export function findLinkedIn(text: string): string | null {
  const m = text.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|pub)\/[^\s,)|<>"']+/i);
  if (!m) return null;
  const path = m[0].replace(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com/i, "").replace(/[.;:]+$/, "").split(/[?#]/)[0];
  return `https://www.linkedin.com${path}`;
}

/** The candidate's id from the profile URL. Candidate keys only: sid and flow ids belong to the search. */
export function extractProfileId(url: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    for (const k of ["resId", "resid", "uresid", "uniqId", "profileId"]) {
      const v = u.searchParams.get(k);
      if (v && /^[A-Za-z0-9_-]{8,}$/.test(v)) return v.slice(0, 60);
    }
    if ([...u.searchParams.keys()].some((k) => /sid|flow/i.test(k))) return null;
    return u.pathname.split("/").filter(Boolean).reverse().find((s) => /^[A-Za-z0-9_-]{12,}$/.test(s)) ?? null;
  } catch {
    return null;
  }
}

/**
 * A date as Resdex prints it ("15 Jan 2027", "15 Jan, 2027", "15 Jan '27") as YYYY-MM-DD.
 * Two digit years are read as 20YY, so only use this for dates near today (last working day).
 * A month without a day is not a date.
 */
export function textDate(s: string): string | null {
  const m = clean(s).replace(/,/g, " ").replace(/\s+/g, " ").match(/^(\d{1,2}) ([A-Za-z]{3,9}) '?(\d{2}|\d{4})$/);
  if (!m) return null;
  const year = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  return resdexDate(`${m[1]} ${m[2]} ${year}`);
}

const digits10 = (s: string) => s.replace(/\D/g, "").slice(-10);

function parseEmployment(lines: string[]): TextEmployment[] {
  // Two layouts: "Designation" / "at" / "Company" / "<duration>", or "Designation at Company" / "<duration>".
  const starts: { i: number; designation: string; company: string; durIdx: number }[] = [];
  lines.forEach((l, i) => {
    if (eq(l, "at") && i > 0 && i + 2 < lines.length && isDurationLine(lines[i + 2])) {
      starts.push({ i: i - 1, designation: lines[i - 1]!, company: lines[i + 1]!, durIdx: i + 2 });
      return;
    }
    const m = l.match(/^(.+?)\s+at\s+(.+)$/);
    if (m && isDurationLine(lines[i + 1])) starts.push({ i, designation: m[1]!, company: m[2]!, durIdx: i + 1 });
  });
  return starts.map((s, k) => {
    const end = k + 1 < starts.length ? starts[k + 1]!.i : lines.length;
    const dur = lines[s.durIdx]!.match(DURATION_RE);
    const to = dur?.[2] ?? null;
    return {
      designation: s.designation,
      company: s.company,
      from: dur?.[1] ?? null,
      to: to && to.toLowerCase() !== "date" ? to : null,
      isCurrent: !!to && to.toLowerCase() === "date",
      length: dur?.[3] ?? null,
      description: lines.slice(s.durIdx + 1, end).filter((l) => !/ logo$/i.test(l) && !/^\.{3}\s*Read More$/i.test(l)).join("\n"),
    };
  });
}

function parseEducation(lines: string[]): TextEducation[] {
  const out: TextEducation[] = [];
  lines.forEach((l, i) => {
    if (!EDU_LEVELS.test(l) || i === 0) return;
    const prev = lines[i - 1]!;
    const modeM = prev.match(/\(?\s*(Full\s*Time|Part\s*Time|Correspondence(?:\s*\/\s*Distance(?:\s*learning)?)?|Distance(?:\s*learning)?)\s*\)?/i);
    const title = clean(modeM ? prev.replace(modeM[0], "") : prev);
    const { degree, specialization, year } = splitEducation(title);
    const next = lines[i + 1];
    out.push({
      level: l, degree, specialization, year,
      institute: next && !EDU_LEVELS.test(next) ? next : "",
      mode: modeM ? modeM[1]! : null,
      raw: prev,
    });
  });
  return out;
}

function parseLanguages(lines: string[]): TextProfile["languages"] {
  return lines.map((l) => {
    const m = l.match(/^(.+?)\s*-\s*(\w+)\s*(?:\(\s*(.+?)\s*\))?$/);
    return m ? { language: m[1]!, proficiency: m[2]!, abilities: m[3] ? m[3].split(/,\s*/) : [] } : { language: l };
  });
}

/** Counts "+N more" (alone, or glued to the last item) and strips it. */
function takeHidden(lines: string[]): { items: string[]; hidden: number } {
  let hidden = 0;
  const items: string[] = [];
  for (const l of lines) {
    const m = l.match(/^(.*?)\s*\+\s*(\d+)\s*more$/i);
    if (m) { hidden += Number(m[2]); if (m[1]) items.push(m[1]); } else items.push(l);
  }
  return { items, hidden };
}

// ---- profile detection ------------------------------------------------------------------------

export interface ProfileMarkers {
  candidateProfile: boolean;
  keySkills: boolean;
  workExperience: boolean;
  education: boolean;
  itSkills: boolean;
  downloadCv: boolean;
  viewPhone: boolean;
  addComments: boolean;
  personalDetails: boolean;
  experienceLine: boolean;
}

/** Which profile markers the text holds. */
export function profileMarkers(text: string): ProfileMarkers {
  const t = text || "";
  return {
    candidateProfile: /\bcandidate profile\b/i.test(t),
    keySkills: /\bKey skills\b/i.test(t),
    workExperience: /\bWork experience\b/i.test(t),
    education: /\bEducation\b/i.test(t),
    itSkills: /\bIT skills\b/i.test(t),
    downloadCv: /\bDownload CV\b/i.test(t),
    viewPhone: /\bView phone number\b/i.test(t),
    addComments: /\bAdd comments\b/i.test(t),
    personalDetails: /\bPersonal details\b/i.test(t),
    experienceLine: /^\s*\d+\s*y(\s*\d+\s*m)?\s*$/im.test(t),
  };
}

/**
 * Is this text a single candidate profile? A search results list has "Key skills" too, so a
 * profile-only signal is also needed: "candidate profile", or two of the weaker ones.
 */
export function looksLikeProfile(text: string): boolean {
  const m = profileMarkers(text);
  if (!m.keySkills) return false;
  if (!(m.workExperience || m.education)) return false;
  const profileOnly = [m.candidateProfile, m.downloadCv, m.viewPhone, m.addComments, m.personalDetails, m.itSkills].filter(Boolean).length;
  return m.candidateProfile || profileOnly >= 2;
}

// ---- layer 1: the text ---------------------------------------------------------------------

/**
 * Where the candidate's block starts and ends in the page's lines. `anchored` is false when the
 * start could not be found: then the lines may begin with the recruiter's own header.
 */
function candidateRange(all: string[]): { start: number; end: number; anchored: boolean } {
  let start = findIdx(all, "candidate profile");
  let anchored = start !== -1;
  if (start === -1) {
    start = 0;
    for (let i = 0; i < all.length; i++) {
      if (!EXP_RE.test(all[i]!)) continue;
      // A real profile header has the CTC (₹) or the employer within the next 3 lines.
      if (!all.slice(i + 1, i + 4).some((l) => /^₹|^Current\b|^Previous\b/i.test(l))) continue;
      for (let j = i - 1; j >= 0 && j >= i - 4; j--) {
        const l = all[j]!;
        if (!NOT_A_NAME.test(l) && !/[@₹]|^\d|^\+/.test(l) && l.length <= 60) { start = j; anchored = true; break; }
      }
      break;
    }
  }
  // A marker may start a longer line ("AI matched profiles", or the CV label glued to the CV's
  // first line), so this matches on the start of the line.
  const markers = END_MARKERS.map((m) => m.toLowerCase());
  let end = all.findIndex((l, i) => i > start && markers.some((m) => l.toLowerCase().startsWith(m)));
  if (end === -1) end = all.length;
  return { start, end, anchored };
}

/**
 * The candidate's own block of the page text, one line per line, for screening. Empty when the
 * start of the candidate cannot be found, so the recruiter's header is never passed on.
 */
export function candidateText(text: string): string {
  const all = toLines(text);
  const { start, end, anchored } = candidateRange(all);
  return anchored ? all.slice(start, end).join("\n") : "";
}

export function parseResdexText(text: string, url: string, opts: { cvText?: string } = {}): TextProfile {
  const all = toLines(text);
  const warnings: string[] = [];

  // Isolate the main profile. Start at the candidate, never the top of the page.
  const { start, end, anchored } = candidateRange(all);
  const L = all.slice(start, end);

  // ---- name ----
  let name: string | null = eq(L[0], "candidate profile") ? L[1] ?? null : (L[0] && start > 0 ? L[0] : null);
  if (!name || NOT_A_NAME.test(name)) {
    const expI = L.findIndex((l) => EXP_RE.test(l));
    name = null;
    for (let i = expI - 1; i >= 0 && i >= expI - 4; i--) {
      const l = L[i]!;
      if (!NOT_A_NAME.test(l) && !/[@₹]|^\d/.test(l) && l.length <= 60) { name = l; break; }
    }
  }
  if (name && NOT_A_NAME.test(name)) name = null;

  // ---- header ----
  let hdrEnd = findFirst(L, ["Profile detail", "Key skills", "Work summary"]);
  if (hdrEnd === -1) hdrEnd = Math.min(L.length, 40);
  const H = splitGlued(L.slice(0, hdrEnd));

  const experience = H.find((l) => EXP_RE.test(l)) ?? (H.find((l) => /^fresher$/i.test(l)) ?? null);

  const ctcIdx = H.findIndex((l) => /^₹/.test(l));
  let salary: string | null = null;
  let currentLocation: string | null = null;
  if (ctcIdx !== -1) {
    salary = H[ctcIdx]!;
    let next = ctcIdx + 1;
    if (/^\(\s*expects?/i.test(H[next] ?? "")) { salary = `${salary} ${H[next]}`; next++; }
    const loc = H[next];
    if (loc && !/^(Current|Previous)$/i.test(loc) && !EXP_RE.test(loc)) currentLocation = loc;
  }

  // Employer: "Current" / "X at Y since Z", or "Current" / "X" / "at" / "Y" / "since Z".
  let curIdx = findIdx(H, "Current");
  let employerIsPrevious = false;
  if (curIdx === -1) { curIdx = findIdx(H, "Previous"); if (curIdx !== -1) employerIsPrevious = true; }
  let currentDesignation: string | null = null;
  let currentCompany: string | null = null;
  let employerRaw: string | null = null;
  let currentSince: string | null = null;
  let leftOn: string | null = null;
  if (curIdx !== -1) {
    const c = H[curIdx + 1] ?? "";
    const m = c.match(/^(.*?)\s+at\s+(.*?)(?:\s+(since|till)\s+(.*))?$/i);
    const when = (word: string | undefined, rest: string | undefined) => {
      if (!word) return;
      if (/till/i.test(word)) leftOn = rest ?? null; else currentSince = rest ?? null;
    };
    if (m) {
      currentDesignation = m[1]!; currentCompany = m[2]!; when(m[3], m[4]);
    } else if (eq(H[curIdx + 2], "at") && H[curIdx + 3]) {
      currentDesignation = c; currentCompany = H[curIdx + 3]!;
      const w = (H[curIdx + 4] ?? "").match(/^(since|till)\s+(.+)$/i);
      if (w) when(w[1], w[2]);
    } else if (c) {
      employerRaw = c;
    }
  }

  const noticePeriod = H.find((l) => /(days? or less|immediate|serving notice|^\d+\s*months?$|more than \d+ months?|available to join)/i.test(l)) ?? null;

  const highestQualification = after(H, "Highest degree");

  // Preferred locations: "A, B, C" on one line, or one per line ("A," "B," "C"), maybe "+2 more".
  const preferredLocations: string[] = [];
  let preferredLocationsHidden = 0;
  const pIdx = findFirst(H, ["Pref. location", "Pref. locations", "Preferred location", "Preferred locations"]);
  if (pIdx !== -1) {
    for (let i = pIdx + 1; i < H.length; i++) {
      const raw = H[i]!;
      const glued = raw.match(/^(.*?)\s*\+\s*(\d+)\s*more$/i);
      const l = glued ? glued[1]! : raw;
      if (glued) preferredLocationsHidden = Number(glued[2]);
      const parts = l.split(",").map(clean).filter(Boolean);
      if (glued && !parts.length) break;
      if (!parts.length || parts.some((p) => p.length > 40 || /@|\d{4}|view phone|call|whatsapp/i.test(p))) break;
      preferredLocations.push(...parts);
      if (glued) break;
      const nx = (H[i + 1] ?? "").match(/^\+\s*(\d+)\s*more$/i);
      if (nx) { preferredLocationsHidden = Number(nx[1]); break; }
      if (!/,\s*$/.test(l)) break;
    }
  }

  // ---- contact ----
  const mainText = L.join("\n");
  const emails = (mainText.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase());
  // Without a clear start the text may begin with the recruiter's own header: no contact is read.
  if (!anchored) warnings.push("Could not find where the candidate starts, so no email or phone was read.");
  const email = anchored ? emails.find((e) => !OWN_EMAIL.test(e)) ?? null : null;
  const ownEmailIgnored = emails.some((e) => OWN_EMAIL.test(e));
  if (ownEmailIgnored) warnings.push("A Uhire or Naukri email was on the page and was ignored (recruiter login).");
  // The phone only shows in the header once the recruiter clicks View phone number.
  const phoneM = anchored ? H.join("\n").match(PHONE_RE) : null;
  const phone = phoneM ? digits10(phoneM[0]) : null;
  const phoneHidden = !phone && H.some((l) => eq(l, "View phone number"));
  if (!email) warnings.push("Email not found on the page");

  let linkedInUrl = findLinkedIn(mainText);
  const lwd = mainText.match(/(?:Last working day|LWD)\s*:?\s*\n?\s*([0-9]{1,2}\s+[A-Za-z]{3,9},?\s*'?\d{2,4}|[A-Za-z]{3} '\d{2})/i);
  const lastWorkingDay = lwd ? lwd[1]! : null;
  const servingNotice = /serving notice/i.test(noticePeriod ?? "") || /serving notice/i.test(H.join(" "));

  // ---- summary & skills ----
  const profileSummary = between(L, "Profile detail", ["Key skills", "Work summary"]).filter((l) => !eq(l, "Attached CV")).join("\n") || null;
  const ks = takeHidden(between(L, "Key skills", ["View IT skills", "May also know", "Work summary", "Industry", "Work experience"]));
  const may = takeHidden(between(L, "May also know", ["Work summary", "Industry", "Work experience"]));
  const workSummary = between(L, "Work summary", ["Industry", "Department", "Role", "Work experience"]).join("\n") || null;

  // ---- employment / education ----
  const workLines = between(L, "Work experience", ["Education", "Certification", "Certifications", "IT skills", "Other details"]);
  const opIdx = findIdx(workLines, "Other projects");
  const employment = parseEmployment(opIdx === -1 ? workLines : workLines.slice(0, opIdx));
  const education = parseEducation(between(L, "Education", ["Certification", "Certifications", "IT skills", "Other details", "Languages known", "Personal details"]));

  const certStops = ["IT skills", "Other details", "Languages known", "Personal details"];
  let certLines = between(L, "Certification", certStops);
  if (!certLines.length) certLines = between(L, "Certifications", certStops);
  const certifications: TextProfile["certifications"] = [];
  if (certLines.some((l) => / logo$/i.test(l))) {
    certLines.forEach((l, i) => {
      const nx = certLines[i + 1];
      if (/ logo$/i.test(l) && nx) {
        const issuer = certLines[i + 2];
        certifications.push({ name: nx, issuer: issuer && !/ logo$/i.test(issuer) ? issuer : l.replace(/ logo$/i, "") });
      }
    });
  } else {
    // Live layout: logos render as nothing, leaving "name" / "issuer" pairs.
    for (let i = 0; i + 1 < certLines.length; i += 2) certifications.push({ name: certLines[i]!, issuer: certLines[i + 1]! });
    if (certLines.length % 2) certifications.push({ name: certLines.at(-1)!, issuer: null });
  }

  const languages = parseLanguages(between(L, "Languages known", ["Personal details", "Desired job detail", "Work authorization", "Attached CV"]));

  // All the labels are listed so the values line up, but only DOB and gender are kept.
  const personalBlock = labeledBlock(
    between(L, "Personal details", ["Desired job detail", "Work authorization", "Attached CV"]),
    ["Date of Birth", "Gender", "Marital status", "Category", "Differently abled", "Career break", "Address", "Hometown", "Pin code"],
  );
  const personal = { dob: personalBlock["Date of Birth"] ?? null, gender: personalBlock["Gender"] ?? null };

  const upd = L.map((l) => l.match(/^Last updated on (.+)$/i)).find(Boolean);
  const cvLastUpdated = upd ? upd[1]! : null;

  // ---- earlier Naukri comments (recruiter intel such as "not looking for a change") ----
  const naukriComments: TextComment[] = [];
  let naukriCommentsHidden = 0;
  let ac = findFirst(all, ["Add comments", "No comments"]);
  const nc = all.findIndex((l) => /^\d+\s+comments?$/i.test(l));
  if (nc !== -1 && (ac === -1 || nc < ac)) ac = nc;
  if (ac !== -1) {
    const stop = findFirst(all, ["AI matched", "similar profiles", "Recruiters also viewed"], ac);
    const seg = all.slice(ac + 1, stop === -1 ? all.length : stop);
    seg.forEach((l, i) => {
      const m = l.match(/^by\s*(.*?)\s*·\s*(.+ ago)$/i);
      if (m && i > 0) naukriComments.push({ text: seg[i - 1]!, by: m[1] && m[1] !== "undefined" ? m[1] : null, when: m[2]! });
    });
    const more = seg.map((l) => l.match(/^\+\s*(\d+)\s+more comments?$/i)).find(Boolean);
    naukriCommentsHidden = more ? Number(more[1]) : 0;
  }

  // ---- attached CV preview ----
  // Live: "Attached CV" / "Last updated on …" / "Show your company name, logo and date <first CV
  // line>" / …CV… / "Mask personal information" / "Download CV". Older: CV after "Mask personal information".
  const UI_JUNK = /^(download cv|view cv|print|share|save|\d+\/\d+|zoom.*|\+\s*\d+\s+more comments?)$/i;
  const CV_STOP = ["AI matched", "similar profiles", "Recruiters also viewed", "View all similar profiles", "Recruiter Helpline", "No comments", "Add comments"];
  const commentsLine = (from: number) => all.findIndex((l, i) => i > from && /^\d+\s+comments?$/i.test(l));
  const cvSlice = (from: number, extraStops: string[] = []) => {
    let e = findFirst(all, CV_STOP.concat(extraStops), from + 1);
    const cm = commentsLine(from);
    if (cm !== -1 && (e === -1 || cm < e)) e = cm;
    return all.slice(from + 1, e === -1 ? all.length : e);
  };
  const cleanCv = (lines: string[]) => lines
    .filter((l) => !/^[●•▪◦]$/.test(l))
    .filter((l) => !UI_JUNK.test(l) && !/^by\s*\S*\s*·\s*.+ ago$/i.test(l));
  let cvLines: string[] = [];
  const cvLabel = all.findIndex((l) => CV_LABEL_RE.test(l));
  if (cvLabel !== -1) {
    const firstLine = clean(all[cvLabel]!.replace(CV_LABEL_RE, ""));
    cvLines = (firstLine ? [firstLine] : []).concat(cvSlice(cvLabel, ["Mask personal information", "Download CV"]));
  }
  if (cleanCv(cvLines).length < 2) {
    const mask = findIdx(all, "Mask personal information");
    if (mask !== -1) cvLines = cvSlice(mask);
  }
  let cvText: string | null = null;
  let cvFromFrame = false;
  const realCv = cleanCv(cvLines);
  if (realCv.length >= 2) cvText = realCv.join("\n");
  if (!cvText && opts.cvText) {
    const ext = cleanCv(toLines(opts.cvText));
    if (ext.length >= 2) { cvText = ext.join("\n"); cvFromFrame = true; }
  }
  const cvPreviewMissing = !cvText && (Boolean(cvLastUpdated) || cvLabel !== -1);
  let cvPhone: string | null = null;
  let cvEmail: string | null = null;
  if (cvText) {
    const p = cvText.match(PHONE_RE);
    cvPhone = p ? digits10(p[0]) : null;
    cvEmail = (cvText.match(EMAIL_RE) ?? []).map((e) => e.toLowerCase()).find((e) => !OWN_EMAIL.test(e)) ?? null;
    if (!linkedInUrl) linkedInUrl = findLinkedIn(cvText);
  }

  if (!name) warnings.push("Could not read candidate name");
  if (!employment.length) warnings.push("No work experience parsed");

  return {
    url, naukriProfileId: extractProfileId(url),
    name, experience, salary, currentLocation, currentDesignation, currentCompany, employerIsPrevious, employerRaw,
    currentSince, leftOn, noticePeriod, servingNotice, lastWorkingDay, highestQualification,
    preferredLocations, preferredLocationsHidden, email, ownEmailIgnored, phone, phoneHidden, linkedInUrl,
    profileSummary, keySkills: ks.items, keySkillsHidden: ks.hidden, mayAlsoKnow: may.items, workSummary,
    industry: after(L, "Industry"), department: after(L, "Department"), role: after(L, "Role"),
    employment, education, certifications, languages, personal,
    naukriComments, naukriCommentsHidden, cvLastUpdated, cvText, cvFromFrame, cvPreviewMissing, cvPhone, cvEmail,
    warnings,
  };
}

// ---- layer 2: the rules -------------------------------------------------------------------

/** Notes shown to the recruiter. Shared wording with resdex.ts where both readers say the same thing. */
export const NOTE = {
  // Same wording as the structure reader (resdex.ts), so a note both readers give shows once.
  phoneHidden: "Phone not revealed yet. Click View phone number on Resdex, then read again.",
  phoneMissing: "No phone number on the page. Get it on the call.",
  ctcTotal: "Current CTC is Naukri's total. Confirm the fixed and variable split.",
  servingNoLwd: "Serving notice, but no last working day is shown. Ask for it on the call.",
  hiddenLocations: (n: number) => `Resdex folded ${n} preferred location${n === 1 ? "" : "s"} behind "+${n} more". Open them on the page, then read it again.`,
  hiddenSkills: (n: number) => `Resdex folded ${n} key skill${n === 1 ? "" : "s"} behind "+${n} more". Open them on the page, then read it again.`,
  singleName: "Resdex shows a single name. Last name is required, so confirm it on the call.",
  cvMissing: "The attached CV preview did not load. Scroll to Attached CV until it shows, then read the page again.",
} as const;

const STUDY_MODE: [RegExp, string][] = [[/^full\s*time$/i, "Full-time"], [/^part\s*time$/i, "Part-time"], [/^(correspondence|distance)/i, "Distance"]];

export function interpretResdexText(p: TextProfile): PageReadResult {
  const raw: Record<string, unknown> = {};
  const dropped: Dropped[] = [];
  const notes: string[] = [];

  if (p.name) {
    const parts = splitName(p.name);
    Object.assign(raw, parts);
    if (parts.firstName && !parts.lastName) notes.push(NOTE.singleName);
  }

  if (p.email) raw.email = p.email;
  if (p.phone) raw.primaryMobile = p.phone;
  else notes.push(p.phoneHidden ? NOTE.phoneHidden : NOTE.phoneMissing);
  // The CV never fills email or the main mobile. Only a second, different one is offered.
  if (p.phone && p.cvPhone && p.cvPhone !== p.phone) raw.altMobile = p.cvPhone;

  if (p.currentLocation) raw.currentLocation = p.currentLocation;

  if (p.experience) {
    const months = experienceMonths(p.experience);
    if (months === null) dropped.push(dropEntry("totalExperienceMonths", p.experience, "not in years and months"));
    else raw.totalExperienceMonths = months;
  }

  if (p.salary) {
    const { current, expected } = splitSalary(p.salary);
    for (const [key, text] of [["currentCTC", current], ["expectedCTC", expected]] as const) {
      const a = amountLpa(text);
      if (!a) continue;
      if ("lpa" in a) raw[key] = a.lpa;
      else dropped.push(dropEntry(key, text, a.reason));
    }
    if (raw.currentCTC !== undefined) notes.push(NOTE.ctcTotal);
  }

  if (p.servingNotice) {
    raw.noticePeriodServing = true;
    const iso = p.lastWorkingDay ? textDate(p.lastWorkingDay) : null;
    if (iso) raw.lastWorkingDay = iso;
    else {
      if (p.lastWorkingDay) dropped.push(dropEntry("lastWorkingDay", p.lastWorkingDay, "not a full date"));
      notes.push(NOTE.servingNoLwd);
    }
  } else if (p.noticePeriod) {
    const notice = noticeDays(p.noticePeriod);
    if (notice && "days" in notice) raw.noticePeriodDays = notice.days;
    else if (notice) dropped.push(dropEntry("noticePeriodDays", p.noticePeriod, notice.reason));
  }

  if (p.employerIsPrevious) {
    const shown = p.currentCompany ?? p.employerRaw;
    if (shown) dropped.push(dropEntry("currentCompany", shown, "Resdex lists this as a past job, so it is not the current company"));
  } else if (p.currentCompany && p.currentDesignation) {
    raw.currentDesignation = p.currentDesignation;
    raw.currentCompany = p.currentCompany;
  } else if (p.employerRaw) {
    dropped.push(dropEntry("currentCompany", p.employerRaw, "could not tell the company from the designation"));
  }

  if (p.preferredLocations.length) raw.preferredLocations = p.preferredLocations;
  if (p.preferredLocationsHidden) notes.push(NOTE.hiddenLocations(p.preferredLocationsHidden));

  if (p.keySkills.length) raw.skills = p.keySkills;
  if (p.keySkillsHidden) notes.push(NOTE.hiddenSkills(p.keySkillsHidden));

  // UG or PG comes from the degree itself, never from Resdex's tag (it marks MBA as UG).
  const used = new Set<string>();
  for (const e of p.education) {
    if (SCHOOL_LEVELS.test(e.level)) continue; // class 10 / 12 rows have no place in the form
    const title = e.raw.slice(0, 80);
    const hit = degreeLevel(e.degree);
    if (!hit) { dropped.push({ key: "education", label: "Education", value: title, reason: "degree is not one of the Uhire options" }); continue; }
    if (used.has(hit.level)) { dropped.push({ key: "education", label: "Education", value: title, reason: `the form holds one ${hit.level.toUpperCase()} degree, the newest one is used` }); continue; }
    used.add(hit.level);
    raw[`${hit.level}Degree`] = hit.option;
    if (e.specialization) raw[`${hit.level}Specialization`] = e.specialization;
    const institute = e.institute.replace(/\s*-\s*Others?$/i, "").trim(); // Naukri appends its dropdown bucket
    if (institute) raw[`${hit.level}Institute`] = institute;
    if (e.year) raw[`${hit.level}YearOfPassing`] = e.year;
    const mode = e.mode ? STUDY_MODE.find(([re]) => re.test(e.mode!))?.[1] : undefined;
    if (mode) raw[`${hit.level}Mode`] = mode;
  }

  if (p.certifications.length) raw.certifications = p.certifications.map((c) => c.name);

  if (p.personal.dob) {
    const iso = resdexDate(p.personal.dob);
    if (iso) raw.dob = iso; else dropped.push(dropEntry("dob", p.personal.dob, "not a full date"));
  }
  if (p.personal.gender) raw.gender = p.personal.gender;

  if (p.linkedInUrl) raw.linkedInUrl = p.linkedInUrl;
  if (p.naukriProfileId) raw.naukriProfileId = p.naukriProfileId;

  const comments = p.naukriComments.map((c) => `- ${c.text} (${c.when}${c.by ? `, ${c.by}` : ""})`);
  if (p.naukriCommentsHidden) comments.push(`- +${p.naukriCommentsHidden} more on Naukri`);
  if (comments.length) raw.remarks = `Naukri recruiter notes:\n${comments.join("\n")}`;

  const resumeText = p.cvText ?? [p.profileSummary, p.workSummary].filter(Boolean).join("\n\n");
  if (resumeText) raw.resumeText = resumeText;
  if (p.cvPreviewMissing) notes.push(NOTE.cvMissing);

  return { raw, dropped, notes };
}
