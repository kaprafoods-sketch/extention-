/**
 * Screening a candidate against a job role (API v2: POST /ext/screen). Pure logic: the panel
 * builds the request here and reads the verdict here, so both are tested without a browser.
 *
 * Personal details never go to screening: `profile` holds only SCREEN_PROFILE_KEYS, and the page
 * text has the candidate's name, email, phone numbers, date of birth, gender and PAN blanked out.
 * An attached PDF goes as it is (it cannot be redacted reliably in the browser).
 */
import {
  FIELD_BY_KEY, SCREEN_FILENAME_MAX, SCREEN_PROFILE_KEYS, SCREEN_PROFILE_URL_MAX, SCREEN_SCORE_MAX, SCREEN_TEXT_MAX,
  SCREEN_TIERS, type FormValues, type Platform, type ScreenTier,
} from "./fields";
import { checkField, computedCtc, isVisible, type Captured } from "./validate";

export interface ScreenBody {
  jobRoleId: string;
  platform: Platform;
  profileUrl: string;
  profile: Captured;
  resumeText?: string;
  resumePdfBase64?: string;
  resumeFilename?: string;
}

export interface Verdict {
  screeningId: string;
  jobRoleId: string;
  tier: ScreenTier;
  matchScore: number;
  summary: string[];
  strengths: string[];
  gaps: string[];
  mustHaveMissing: string[];
  benchmarkUsed: boolean;
  benchmarkCount: number;
  screenedAt: string;
}

/** A verdict as the draft keeps it: for one page (the draft) and one role (its key in the map). */
export interface StoredVerdict {
  verdict: Verdict;
  role: { id: string; title: string; jobCode: string };
  /** What was screened, to tell when the form or CV has changed since ("Screen again"). */
  inputs: string;
}

// ---- the request ----------------------------------------------------------------------------

/**
 * `profile`: the whitelisted fields that pass the same per field check as a save, typed the way
 * the capture API takes them. A field that would fail the check is left out, never guessed. When
 * fixed pay is filled, current CTC is what the API would store (fixed plus variable).
 */
export function screenProfile(values: FormValues, now: Date = new Date()): Captured {
  const out: Captured = {};
  for (const key of SCREEN_PROFILE_KEYS) {
    const def = FIELD_BY_KEY.get(key);
    if (!def || !isVisible(def, values)) continue;
    const res = checkField(def, values[key], now);
    if (!res.error && res.value !== undefined) out[key] = res.value;
  }
  const total = computedCtc(values);
  if (total !== null && total <= (FIELD_BY_KEY.get("currentCTC")?.max ?? Infinity)) out.currentCTC = total;
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** Labels of a personal detail. Such a line is blanked, and the next one when the value sits under it. */
const LABELS = "date of birth|d\\.?o\\.?b\\.?|birth ?date|born on|gender|sex|pan|pan (?:no\\.?|number|card)|marital status|mobile(?: no\\.?| number)?|phone(?: no\\.?| number)?|contact (?:no\\.?|number)|e-?mail(?: id)?";
/** The label alone on its line ("Gender"): its value is the next line. */
const LABEL_ALONE = new RegExp(`^(?:${LABELS})\\s*:?$`, "i");
/** Label, separator, value ("PAN: ABCDE1234F"). "Pan India" has no separator, so it stays. */
const LABEL_VALUE = new RegExp(`^(?:${LABELS})\\s*[:\\-–]\\s*\\S`, "i");
/** Gender written straight after its label, as Resdex can print it. */
const GENDER_GLUED = /^(?:gender|sex)\s+(?:male|female|transgender|other|prefer not to say)\b/i;

/** Ways a date of birth (YYYY-MM-DD) is written on Naukri and in CVs. */
function dobPatterns(iso: string): RegExp[] {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return [];
  const [, y, mo, d] = m as unknown as [string, string, string, string];
  const di = String(Number(d));
  const mi = Number(mo) - 1;
  const mon = `(?:${MONTHS[mi]}|${MONTHS_LONG[mi]})\\.?`;
  const day = `0?${di}(?:st|nd|rd|th)?`;
  const sep = "[\\s,/.'-]*";
  return [
    new RegExp(`\\b${day}${sep}${mon}${sep}${y}\\b`, "gi"),
    new RegExp(`\\b${mon}${sep}${day}${sep}${y}\\b`, "gi"),
    new RegExp(`\\b0?${di}[/.-]0?${Number(mo)}[/.-]${y}\\b`, "g"),
    new RegExp(`\\b${y}[/.-]0?${Number(mo)}[/.-]0?${di}\\b`, "g"),
  ];
}

/**
 * Blanks the candidate's personal details out of text going to screening: their name (each part
 * of two letters or more, as a whole word), every email address, every phone-like number, their
 * date of birth however it is written, any PAN, and lines labelled with a personal detail
 * (Date of Birth, Gender, PAN, Marital status, Mobile, Email), with the value under the label.
 */
export function redactPersonal(text: string, values: FormValues): string {
  const lines = text.split(/\r?\n/);
  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (LABEL_ALONE.test(line)) { i++; continue; }
    if (LABEL_VALUE.test(line) || GENDER_GLUED.test(line)) continue;
    kept.push(lines[i]!);
  }
  let out = kept.join("\n");

  out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]");
  out = out.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/gi, (s) => (/^[A-Za-z]{5}\d{4}[A-Za-z]$/.test(s) ? "[PAN]" : s));
  const dob = String(values.dob ?? "").trim();
  for (const re of dobPatterns(dob)) out = out.replace(re, "[date of birth]");
  // Phone numbers: +91 / 0 prefixes, spaces and dashes inside (never across lines); 10 to 13
  // digits in all. Dates and years are shorter, so they stay.
  out = out.replace(/(?:\+\d{1,3}[ -]?)?\(?\d[\d -]{8,}\d/g, (s) => {
    const digits = s.replace(/\D/g, "");
    return digits.length >= 10 && digits.length <= 13 ? "[phone]" : s;
  });

  const names = ["firstName", "middleName", "lastName"]
    .flatMap((k) => String(values[k] ?? "").split(/\s+/))
    .map((p) => p.replace(/[^\p{L}'-]/gu, ""))
    .filter((p) => p.length >= 2);
  for (const n of [...new Set(names)].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\p{L}])${escape(n)}(?![\\p{L}])`, "giu"), "[name]");
  }
  return out;
}

/** True when a form value is filled. */
const filled = (v: unknown) => (Array.isArray(v) ? v.length > 0 : String(v ?? "").trim() !== "");

/** What screening still needs, as a short hint, or null when it can run. */
export function screenBlocker(opts: { roleChosen: boolean; values: FormValues; pageText: string; hasPdf: boolean }): string | null {
  if (!opts.roleChosen) return "Pick a role to screen this profile against.";
  if (filled(opts.values.skills) || opts.pageText.trim() || opts.hasPdf) return null;
  return "Nothing to screen yet: read the page, attach the CV or add skills.";
}

/**
 * The request body. The PDF goes when one is attached and the body stays under `maxBytes`;
 * otherwise the page text, with personal details blanked out.
 */
export function buildScreenBody(opts: {
  jobRoleId: string; platform: Platform; profileUrl: string; values: FormValues; pageText: string;
  pdf: { base64: string; name: string } | null; maxBytes: number; now?: Date;
}): ScreenBody {
  const body: ScreenBody = {
    jobRoleId: opts.jobRoleId,
    platform: opts.platform,
    profileUrl: opts.profileUrl.length <= SCREEN_PROFILE_URL_MAX ? opts.profileUrl : "",
    profile: screenProfile(opts.values, opts.now),
  };
  if (opts.pdf) {
    const withPdf: ScreenBody = { ...body, resumePdfBase64: opts.pdf.base64, resumeFilename: opts.pdf.name.slice(0, SCREEN_FILENAME_MAX) };
    if (JSON.stringify(withPdf).length <= opts.maxBytes) return withPdf;
  }
  const text = redactPersonal(opts.pageText, opts.values).trim().slice(0, SCREEN_TEXT_MAX);
  return text ? { ...body, resumeText: text } : body;
}

/**
 * A short fingerprint of what a screening looked at: the profile, the page text and the PDF. When
 * it changes after a verdict, "Screen again" is offered.
 */
export function screenInputs(values: FormValues, pageText: string, pdf: { base64: string; name: string } | null): string {
  const s = JSON.stringify([screenProfile(values), pageText, pdf ? [pdf.name, pdf.base64.length, pdf.base64.slice(-64)] : null]);
  // FNV-1a, 32 bit: enough to notice a change, short enough to keep in the draft.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

// ---- the verdict ----------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The verdict from `data`, or null when it is not the agreed shape (no id, unknown tier, no score). */
export function parseVerdict(data: unknown): Verdict | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const tier = str(o.tier).toUpperCase();
  const score = Number(o.matchScore);
  if (!str(o.screeningId) || !(SCREEN_TIERS as readonly string[]).includes(tier)) return null;
  if (o.matchScore === null || o.matchScore === "" || !Number.isFinite(score)) return null;
  const count = Number(o.benchmarkCount);
  return {
    screeningId: str(o.screeningId),
    jobRoleId: str(o.jobRoleId),
    tier: tier as ScreenTier,
    matchScore: Math.round(Math.min(SCREEN_SCORE_MAX, Math.max(0, score))),
    summary: list(o.summary),
    strengths: list(o.strengths),
    gaps: list(o.gaps),
    mustHaveMissing: list(o.mustHaveMissing),
    benchmarkUsed: o.benchmarkUsed === true,
    benchmarkCount: Number.isInteger(count) && count > 0 ? count : 0,
    screenedAt: str(o.screenedAt),
  };
}

/** "Based on 5 interviewed profiles" or "Based on the job description only". */
export function basisLine(v: Verdict): string {
  if (v.benchmarkUsed && v.benchmarkCount > 0) return `Based on ${v.benchmarkCount} interviewed profile${v.benchmarkCount === 1 ? "" : "s"}`;
  return "Based on the job description only";
}

/** "Screened for PO-7F3K2M: STRONG SHORTLIST, 82". The job code, or the title when there is none. */
export function remarksLine(role: { title: string; jobCode: string }, v: Verdict): string {
  return `Screened for ${role.jobCode || role.title}: ${v.tier}, ${v.matchScore}`;
}

/**
 * Remarks with the verdict line added on a line of its own, or why it was not added. Remarks
 * keep their limit: a line that does not fit is not added, and nothing is cut.
 */
export function addToRemarks(remarks: string, line: string, max: number): { remarks: string } | { refused: string } {
  const cur = remarks.replace(/\s+$/, "");
  if (cur.split("\n").some((l) => l.trim() === line)) return { refused: "This verdict is already in Remarks." };
  const next = cur ? `${cur}\n${line}` : line;
  if (next.length > max) return { refused: `Remarks are full (${max} characters), so the verdict was not added.` };
  return { remarks: next };
}
