/**
 * Review by exception: what the recruiter must act on before capture, what to ask on the call,
 * and how full each form section is. Pure functions, so the rules are tested without a browser.
 */
import { FIELDS, SECTIONS, type FormValues, type SectionId } from "./fields";
import { isVisible } from "./validate";

/**
 * Page notes are of two kinds. Some ask for a click on the page and a fresh read (reveal the
 * phone, open "+N more"): those come before the capture. The rest are questions for the call.
 */
const PAGE_ACTION = /read (it |the page )?again|then read|View phone number/i;

export function splitNotes(notes: readonly string[]): { beforeCapture: string[]; askOnCall: string[] } {
  const beforeCapture: string[] = [];
  const askOnCall: string[] = [];
  for (const n of notes) (PAGE_ACTION.test(n) ? beforeCapture : askOnCall).push(n);
  return { beforeCapture, askOnCall };
}

const has = (v: FormValues, k: string) => {
  const x = v[k];
  return Array.isArray(x) ? x.length > 0 : String(x ?? "").trim() !== "";
};

/**
 * The list of things to confirm with the candidate: the page's call notes, the panel's own checks,
 * and gaps the form still has that only the candidate can fill. Nothing is guessed to close a gap.
 */
export function askOnCallItems(values: FormValues, notes: readonly string[]): string[] {
  const items = [...notes];
  const mentions = (re: RegExp) => items.some((n) => re.test(n));
  if (has(values, "firstName") && !has(values, "lastName") && !mentions(/last name|single name/i)) {
    items.push("Last name: only one name is known. Last name is required to save.");
  }
  if (values.noticePeriodServing === "true" && !has(values, "lastWorkingDay") && !mentions(/last working day/i)) {
    items.push("Last working day: serving notice, but no date given.");
  }
  if (!has(values, "primaryMobile") && !mentions(/phone/i)) items.push("Phone number: none found yet.");
  return [...new Set(items)];
}

export const CALL_LIST_HEADING = "To confirm on the call:";

/**
 * Remarks with the call list at the end. A list added before is replaced, so saving twice never
 * repeats it. Remarks are capped at `max` characters: the recruiter's own text is never cut.
 */
export function remarksWithCallList(remarks: string, items: readonly string[], max = 2000): string {
  const own = remarks.split(`\n\n${CALL_LIST_HEADING}`)[0]!.replace(new RegExp(`^${CALL_LIST_HEADING}[\\s\\S]*$`), "").trimEnd();
  if (!items.length) return own;
  let block = `${CALL_LIST_HEADING}\n${items.map((i) => `- ${i}`).join("\n")}`;
  const room = max - own.length - (own ? 2 : 0);
  if (room <= CALL_LIST_HEADING.length + 4) return own;
  if (block.length > room) block = `${block.slice(0, room - 1).trimEnd()}…`;
  return own ? `${own}\n\n${block}` : block;
}

/**
 * Remarks as sent on save. The Remarks box holds only what the recruiter typed: text the panel
 * found (Naukri recruiter notes, a GitHub bio) and the call list are added after it here, at save
 * time, and never shown in the box. The recruiter's own text is never cut to fit.
 */
export function remarksOnSave(own: string, found: readonly string[], items: readonly string[], max = 2000): string {
  let out = own.trim();
  for (const f of found.map((x) => x.trim()).filter(Boolean)) {
    const room = max - out.length - (out ? 2 : 0);
    if (room < 20) break;
    const part = f.length > room ? `${f.slice(0, room - 1).trimEnd()}…` : f;
    out = out ? `${out}\n\n${part}` : part;
  }
  return remarksWithCallList(out, items, max);
}

export interface SectionCount { id: SectionId; title: string; filled: number; toCheck: number; empty: number }

/** How many visible fields of each section are filled, and how many are flagged to check. */
export function sectionCounts(values: FormValues, flagged: ReadonlySet<string>): SectionCount[] {
  return SECTIONS.map((s) => {
    const defs = FIELDS.filter((f) => f.section === s.id && isVisible(f, values));
    const filled = defs.filter((f) => has(values, f.key)).length;
    return { id: s.id, title: s.title, filled, toCheck: defs.filter((f) => flagged.has(f.key)).length, empty: defs.length - filled };
  });
}

export function sectionSummary(c: SectionCount): string {
  return [`${c.filled} filled`, c.toCheck ? `${c.toCheck} to check` : ""].filter(Boolean).join(" · ");
}

// ---- today's captures ----------------------------------------------------------------------

export interface TodayEntry { name: string; at: number; seconds: number; cv: boolean }

/** Entries saved on the same local day as `now`, newest first. */
export function todayOnly(entries: readonly TodayEntry[], now: Date): TodayEntry[] {
  const day = now.toDateString();
  return entries.filter((e) => new Date(e.at).toDateString() === day).sort((a, b) => b.at - a.at);
}

/** "2m 05s" style. */
export function formatSeconds(s: number): string {
  const n = Math.max(0, Math.round(s));
  return n < 60 ? `${n}s` : `${Math.floor(n / 60)}m ${String(n % 60).padStart(2, "0")}s`;
}

export function averageSeconds(entries: readonly TodayEntry[]): number | null {
  const timed = entries.filter((e) => e.seconds > 0);
  return timed.length ? timed.reduce((a, e) => a + e.seconds, 0) / timed.length : null;
}
