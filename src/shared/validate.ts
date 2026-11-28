/**
 * Client side copy of the capture rules (API 5, section 5.2). The server still has the
 * final say; this exists so the recruiter sees every problem before a round trip.
 */
import {
  FIELDS, FIELD_BY_KEY, NO_FORMAL_DEGREE, PG_ROW, RESUME_TEXT_MAX, UG_ROW,
  type FieldDef, type FormValue, type FormValues,
} from "./fields";
import { isIsoDate, isValidEmail, mobileDigits, normalizeLinkedIn, round2, splitList, todayIso } from "./util";

export type Captured = Record<string, string | number | boolean | string[]>;
export type FieldErrors = Record<string, string>;

export interface FieldCheck {
  /** Value to send. Undefined means "leave the field out". */
  value?: string | number | boolean | string[];
  error?: string;
}

const PAN_RE = /^[A-Z]{5}\d{4}[A-Z]$/;

/** Checks one field on its own. Rules that span fields live in validateForm. */
export function checkField(def: FieldDef, raw: FormValue | undefined, now: Date = new Date()): FieldCheck {
  if (def.kind === "multi" || def.kind === "tags") {
    const items = splitList(Array.isArray(raw) ? raw : (raw ?? ""));
    if (items.length === 0) return {};
    if (def.kind === "multi") {
      const bad = items.find((i) => !def.options!.includes(i));
      return bad ? { error: `"${bad}" is not an option` } : { value: items };
    }
    const long = def.maxLen ? items.find((i) => i.length > def.maxLen!) : undefined;
    if (long) return { error: `"${long.slice(0, 20)}…" is over ${def.maxLen} characters` };
    const short = def.minLen ? items.find((i) => i.length < def.minLen!) : undefined;
    if (short) return { error: `"${short}" is too short (min ${def.minLen} characters)` };
    if (def.minItems && items.length < def.minItems) return { error: `Add at least ${def.minItems}` };
    if (def.maxItems && items.length > def.maxItems) return { error: `No more than ${def.maxItems}` };
    return { value: items };
  }

  const s = (Array.isArray(raw) ? raw.join(", ") : (raw ?? "")).trim();
  if (s === "") return {};

  switch (def.kind) {
    case "email":
      return isValidEmail(s) ? { value: s } : { error: "Not a valid email" };
    case "tel":
      if (/[xX*]/.test(s)) return { error: "Masked numbers are not allowed" };
      return mobileDigits(s) ? { value: s } : { error: "Must be 10 to 15 digits" };
    case "url": {
      const url = normalizeLinkedIn(s);
      return url ? { value: url } : { error: "Must be a linkedin.com/in/… profile link" };
    }
    case "date": {
      if (!isIsoDate(s)) return { error: "Not a valid date" };
      if (def.key === "dob" && (s < "1940-01-01" || s > todayIso(now))) return { error: "Must be between 1940 and today" };
      return { value: s };
    }
    case "number":
    case "int":
    case "duration": {
      const n = Number(s);
      if (!Number.isFinite(n)) return { error: "Must be a number" };
      if (def.kind !== "number" && !Number.isInteger(n)) return { error: "Must be a whole number" };
      const [min, max] = yearRange(def, now) ?? [def.min, def.max];
      if ((min !== undefined && n < min) || (max !== undefined && n > max)) {
        return { error: def.kind === "duration" ? "Must be between 0 and 50 years" : `Must be between ${min} and ${max}` };
      }
      return { value: n };
    }
    case "bool":
      return s === "true" || s === "false" ? { value: s === "true" } : { error: "Pick Yes or No" };
    case "select":
      return def.options!.includes(s) ? { value: s } : { error: `"${s}" is not an option` };
    default: {
      const v = def.key === "panNumber" ? s.toUpperCase() : s;
      if (def.key === "panNumber" && !PAN_RE.test(v)) return { error: "Format is ABCDE1234F" };
      if (def.maxLen && v.length > def.maxLen) return { error: `Max ${def.maxLen} characters (now ${v.length})` };
      return { value: v };
    }
  }
}

function yearRange(def: FieldDef, now: Date): [number, number] | null {
  return def.key.endsWith("YearOfPassing") ? [1970, now.getFullYear() + 1] : null;
}

export function isVisible(def: FieldDef, values: FormValues): boolean {
  return !def.showIf || def.showIf(values);
}

/** Total CTC the API will store when fixed pay is given. */
export function computedCtc(values: FormValues): number | null {
  const fixed = Number(String(values.currentCTCFixed ?? "").trim() || NaN);
  if (!Number.isFinite(fixed)) return null;
  const variable = Number(String(values.currentCTCVariable ?? "").trim() || 0);
  return round2(fixed + (Number.isFinite(variable) ? variable : 0));
}

export function validateForm(values: FormValues, now: Date = new Date()): { captured: Captured; errors: FieldErrors } {
  const captured: Captured = {};
  const errors: FieldErrors = {};

  for (const def of FIELDS) {
    if (!isVisible(def, values)) continue;
    const res = checkField(def, values[def.key], now);
    if (res.error) errors[def.key] = res.error;
    else if (res.value !== undefined) captured[def.key] = res.value;
  }

  const has = (k: string) => captured[k] !== undefined;
  const need = (k: string, msg: string) => {
    if (!has(k) && !errors[k]) errors[k] = msg;
  };
  const fail = (k: string, msg: string) => {
    if (!errors[k]) errors[k] = msg;
  };

  need("lastName", "Last name is required");
  need("email", "Email is required");
  need("skills", "At least 2 skills are required");

  if (has("altEmail") && has("email") && String(captured.altEmail).toLowerCase() === String(captured.email).toLowerCase()) {
    fail("altEmail", "Must differ from the main email");
  }
  if (has("altMobile") && has("primaryMobile")
    && mobileDigits(String(captured.altMobile)) === mobileDigits(String(captured.primaryMobile))) {
    fail("altMobile", "Must differ from the main mobile");
  }
  if (has("relevantExperienceMonths") && has("totalExperienceMonths")
    && (captured.relevantExperienceMonths as number) > (captured.totalExperienceMonths as number)) {
    fail("relevantExperienceMonths", "Cannot be more than total experience");
  }

  // Salary: the API works out currentCTC itself when fixed pay is sent.
  if (has("currentCTCFixed")) delete captured.currentCTC;
  else if (!errors.currentCTCFixed) need("currentCTC", "Current CTC is required (or fill fixed)");

  if (captured.noticePeriodServing === true) need("lastWorkingDay", "Required when serving notice");

  // Education: one degree row, with its institute.
  const ug = captured.ugDegree as string | undefined;
  const pg = captured.pgDegree as string | undefined;
  if (!ug && UG_ROW.some(has)) fail("ugDegree", "Pick the UG degree for these details");
  if (!pg && PG_ROW.some(has)) fail("pgDegree", "Pick the PG degree for these details");
  if (!ug && !pg) {
    fail("ugDegree", "A UG or PG degree is required");
  } else if (ug !== NO_FORMAL_DEGREE && !has("ugInstitute") && !has("pgInstitute")) {
    need(ug ? "ugInstitute" : "pgInstitute", "Institute is required");
  }

  const resumeText = String(values.resumeText ?? "").trim();
  if (resumeText) captured.resumeText = resumeText.slice(0, RESUME_TEXT_MAX);

  return { captured, errors };
}

/** Keys the API requires in every capture, for marking labels. */
export function isAlwaysRequired(key: string): boolean {
  return key === "lastName" || key === "email" || key === "skills";
}

export function fieldDef(key: string): FieldDef | undefined {
  return FIELD_BY_KEY.get(key);
}
