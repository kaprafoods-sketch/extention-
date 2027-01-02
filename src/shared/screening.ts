/**
 * Quick screen: the attached CV against a job role (POST /ext/screen). The server runs the same AI
 * screening the portal runs on an application, and keeps the result for that CV file and role. Pure logic: the panel builds the
 * request here and reads the result here, so both are tested without a browser.
 *
 * `profile` holds only SCREEN_PROFILE_KEYS: of the personal details, first name and gender. The CV
 * itself goes as it is, like in the portal.
 */
import {
  FIELD_BY_KEY, SCORE_BANDS, SCREEN_FILENAME_MAX, SCREEN_PROFILE_KEYS, SCREEN_SCORE_MAX, type FormValues,
} from "./fields";
import type { CvRef } from "./api";
import { checkField, computedCtc, isVisible, type Captured } from "./validate";

export type ScreenBody = CvRef & { profileKey?: string; jobRoleId: string; profile: Captured; resumeFilename: string };

export interface CallQuestion { question: string; idealAnswer: string }

export interface Verdict {
  matchScore: number;
  summary: string[];
  strengths: string[];
  gaps: string[];
  questions: CallQuestion[];
  /** The server already had this result (same CV file and role): when it was made. */
  screenedEarlier?: string;
}

/** A result as the draft keeps it: for one page (the draft) and one role (its key in the map). */
export interface StoredVerdict {
  verdict: Verdict;
  role: { id: string; title: string; jobCode: string };
  /** Which CV was screened, to tell when another one is attached ("Screen again"). */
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
 * Blanks the candidate's personal details out of text going to Copilot: their name (each part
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

/** What Quick screen still needs, as a short hint, or null when it can run. */
export function screenBlocker(opts: { roleChosen: boolean; hasPdf: boolean; readingCv: boolean }): string | null {
  if (!opts.roleChosen) return "Choose a job role first.";
  if (!opts.hasPdf) return "Attach the CV to use Quick screen.";
  if (opts.readingCv) return "Reading the CV first…";
  return null;
}

/** The request body. `cv` comes from sendCv: the id of the upload, or the file itself. */
export function buildScreenBody(opts: { jobRoleId: string; values: FormValues; cv: CvRef; filename: string; profileKey?: string; now?: Date }): ScreenBody {
  return {
    jobRoleId: opts.jobRoleId,
    profile: screenProfile(opts.values, opts.now),
    ...opts.cv,
    ...(opts.profileKey ? { profileKey: opts.profileKey } : {}),
    resumeFilename: opts.filename.slice(0, SCREEN_FILENAME_MAX),
  };
}

/**
 * A short fingerprint of the CV. Another CV after a result offers "Screen again". Form changes do
 * not: the server returns the saved result for the same CV and role whatever the form says.
 */
export function screenInputs(pdf: { base64: string }): string {
  const s = `${pdf.base64.length}:${pdf.base64.slice(-64)}`;
  // FNV-1a, 32 bit: enough to notice a change, short enough to keep in the draft.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

// ---- the result -----------------------------------------------------------------------------

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const list = (v: unknown) => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** The result from `data`, or null when it has no score. */
export function parseVerdict(data: unknown): Verdict | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const score = Number(o.matchScore);
  if (o.matchScore === null || o.matchScore === "" || typeof o.matchScore === "boolean" || !Number.isFinite(score)) return null;
  const qa = Array.isArray(o.suggestedQA) ? o.suggestedQA : [];
  return {
    matchScore: Math.round(Math.min(SCREEN_SCORE_MAX, Math.max(0, score))),
    summary: list(o.summary),
    strengths: list(o.strengths),
    gaps: list(o.gaps),
    questions: qa.map((q: unknown) => {
      const x = q && typeof q === "object" ? (q as Record<string, unknown>) : {};
      return { question: str(x.question), idealAnswer: str(x.idealAnswer) };
    }).filter((q) => q.question),
    ...(o.reused === true ? { screenedEarlier: str(o.screenedAt) } : {}),
  };
}

/** "Screened earlier, 1 Jan, 5:40 PM", in the recruiter's own time zone. */
export function earlierLabel(iso: string, timeZone?: string): string {
  const at = new Date(iso);
  if (!iso || Number.isNaN(at.getTime())) return "Screened earlier";
  const day = at.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone });
  const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone }).replace(/\s/g, " ");
  return `Screened earlier, ${day}, ${time}`;
}

/** Results kept in a draft, without any an older version of the panel stored in another shape. */
export function readStored(v: Record<string, StoredVerdict> | undefined): Record<string, StoredVerdict> {
  return Object.fromEntries(Object.entries(v ?? {}).filter(([, s]) => Array.isArray(s?.verdict?.questions)));
}

/** "Strong match" for 82. */
export function scoreLabel(score: number): string {
  return SCORE_BANDS.find((b) => score >= b.min)?.label ?? SCORE_BANDS[SCORE_BANDS.length - 1]!.label;
}

/** "Quick screen for PO-7F3K2M: 82/100, Strong match". The job code, or the title when there is none. */
export function remarksLine(role: { title: string; jobCode: string }, v: Verdict): string {
  return `Quick screen for ${role.jobCode || role.title}: ${v.matchScore}/${SCREEN_SCORE_MAX}, ${scoreLabel(v.matchScore)}`;
}

/**
 * Remarks with the result added on a line of its own, or why it was not added. Remarks keep
 * their limit: a line that does not fit is not added, and nothing is cut.
 */
export function addToRemarks(remarks: string, line: string, max: number): { remarks: string } | { refused: string } {
  const cur = remarks.replace(/\s+$/, "");
  if (cur.split("\n").some((l) => l.trim() === line)) return { refused: "This result is already in Remarks." };
  const next = cur ? `${cur}\n${line}` : line;
  if (next.length > max) return { refused: `Remarks are full (${max} characters), so the result was not added.` };
  return { remarks: next };
}
