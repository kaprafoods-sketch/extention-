/**
 * What to do when a second source (the CV) disagrees with values already in the form.
 *
 * Empty fields are filled, as `mergeIntoEmpty` does. A filled field whose value differs becomes a
 * conflict the recruiter decides on ("keep" or "use the CV"); nothing filled is overwritten here.
 *
 * Never challenged:
 *  - anything the recruiter typed (source "typed"): their word stands;
 *  - email: the CV never fills or challenges it directly, it is only offered as a suggestion
 *    (email is the duplicate check key);
 *  - resumeText: hidden, filled when empty, otherwise left alone.
 *
 * "Differs" is judged after normalising, so formatting alone never raises a conflict:
 *  - text: case-insensitive, whitespace collapsed;
 *  - number / int / duration: compared as numbers, so "12.5" equals "12.50" and "060" equals "60";
 *  - multi / tags: compared as sets, ignoring order, case and repeats;
 *  - tel: digits only, with a leading 91 or 0 dropped from an Indian 10 digit number;
 *  - LinkedIn URL: compared in its canonical form.
 */
import { FIELD_BY_KEY, labelOf, type FieldKind, type FormValue, type FormValues } from "./fields";
import type { FieldSource } from "./storage";
import { normalizeLinkedIn, splitList } from "./util";

export interface Conflict {
  key: string;
  label: string;
  current: FormValue;
  incoming: FormValue;
  /** Where the current value came from; null when the form has no record of it. */
  currentSource: FieldSource | null;
}

/** Keys the CV never fills directly. */
const NEVER_FILLED: ReadonlySet<string> = new Set(["email"]);
/** Keys the CV never challenges. */
const NEVER_CHALLENGED: ReadonlySet<string> = new Set(["email", "resumeText"]);

const isEmpty = (v: FormValue | undefined) => v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

const text = (v: FormValue) => (Array.isArray(v) ? v.join(", ") : v).replace(/\s+/g, " ").trim().toLowerCase();
const list = (v: FormValue) => splitList(v).map((i) => i.toLowerCase());

function phone(v: FormValue): string {
  let d = text(v).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return d;
}

/** True when two values mean the same thing for this field. */
export function sameValue(key: string, a: FormValue, b: FormValue): boolean {
  const kind: FieldKind = FIELD_BY_KEY.get(key)?.kind ?? "text";
  switch (kind) {
    case "multi":
    case "tags": {
      const x = new Set(list(a));
      const y = new Set(list(b));
      return x.size === y.size && [...x].every((i) => y.has(i));
    }
    case "number":
    case "int":
    case "duration": {
      const sa = text(a);
      const sb = text(b);
      const x = sa === "" ? NaN : Number(sa);
      const y = sb === "" ? NaN : Number(sb);
      return Number.isFinite(x) && Number.isFinite(y) ? x === y : sa === sb;
    }
    case "tel":
      return phone(a) === phone(b);
    case "url": {
      const x = normalizeLinkedIn(text(a));
      const y = normalizeLinkedIn(text(b));
      return x && y ? x.toLowerCase() === y.toLowerCase() : text(a).replace(/\/+$/, "") === text(b).replace(/\/+$/, "");
    }
    default:
      return text(a) === text(b);
  }
}

/**
 * Splits what a CV offers into values to fill (empty in the form) and conflicts (filled with
 * something different). Pure: `current` and `sources` are not changed.
 */
export function findConflicts(
  current: FormValues,
  incoming: FormValues,
  sources: Record<string, FieldSource>,
): { fill: FormValues; conflicts: Conflict[] } {
  const fill: FormValues = {};
  const conflicts: Conflict[] = [];
  for (const [key, value] of Object.entries(incoming)) {
    if (isEmpty(value) || NEVER_FILLED.has(key)) continue;
    const cur = current[key];
    if (isEmpty(cur)) { fill[key] = value; continue; }
    if (NEVER_CHALLENGED.has(key) || sources[key] === "typed") continue;
    if (sameValue(key, cur!, value)) continue;
    conflicts.push({ key, label: labelOf(key), current: cur!, incoming: value, currentSource: sources[key] ?? null });
  }
  return { fill, conflicts };
}

/**
 * Applies the recruiter's choice for one conflict. "use" takes the CV value and marks the field as
 * from the CV; "keep" changes nothing. Returns new objects; the inputs are not changed.
 *
 * If the field changed since the conflict was found (the recruiter edited it, or another source
 * filled it), the conflict is stale: nothing is changed and `applied` is false.
 */
export function resolveConflict(
  values: FormValues,
  sources: Record<string, FieldSource>,
  conflict: Conflict,
  choice: "keep" | "use",
): { values: FormValues; sources: Record<string, FieldSource>; applied: boolean } {
  const nextValues = { ...values };
  const nextSources = { ...sources };
  if (choice === "keep") return { values: nextValues, sources: nextSources, applied: true };
  const now = values[conflict.key];
  const stale = isEmpty(now) || !sameValue(conflict.key, now!, conflict.current) || sources[conflict.key] === "typed";
  if (stale) return { values: nextValues, sources: nextSources, applied: false };
  nextValues[conflict.key] = Array.isArray(conflict.incoming) ? [...conflict.incoming] : conflict.incoming;
  nextSources[conflict.key] = "cv";
  return { values: nextValues, sources: nextSources, applied: true };
}
