/**
 * Cross-checks on a filled form that a recruiter should see before saving. Pure; nothing is changed,
 * each check returns a note or null.
 */
import type { FormValues } from "./fields";

/** "1y 7m", "6m", "3y". */
export function formatMonths(m: number): string {
  const y = Math.floor(m / 12);
  const r = Math.round(m % 12);
  return [y ? `${y}y` : "", r || !y ? `${r}m` : ""].filter(Boolean).join(" ");
}

const num = (v: unknown): number | null => {
  const s = String(v ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
};

/** The CV reader and the job site give total experience far apart (6 months or more). */
export function experienceMismatchNote(pageMonths: unknown, cvMonths: unknown): string | null {
  const p = num(pageMonths);
  const c = num(cvMonths);
  if (p === null || c === null || Math.abs(p - c) < 6) return null;
  return `Total experience: the page says ${formatMonths(p)}, the CV reader estimated ${formatMonths(c)}. `
    + "The page value was kept. Check relevant experience too, it came from the CV.";
}

/**
 * Years between the latest degree and now that the stated experience does not cover. Two years or
 * more is worth asking about on the screening call. Not a judgement: study, a break or freelance
 * work are all possible.
 */
export function careerGapNote(values: FormValues, now: Date = new Date()): string | null {
  const total = num(values.totalExperienceMonths);
  const years = [num(values.ugYearOfPassing), num(values.pgYearOfPassing)].filter((y): y is number => y !== null);
  if (total === null || !years.length) return null;
  const grad = Math.max(...years);
  const since = (now.getFullYear() - grad) * 12 + now.getMonth() - 5; // degrees usually finish mid-year
  const gap = since - total;
  if (gap < 24) return null;
  return `Graduated in ${grad} but shows ${formatMonths(total)} of experience: about ${formatMonths(gap)} not accounted for. `
    + "Ask about it on the screening call.";
}
