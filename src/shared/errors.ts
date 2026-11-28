/** Maps capture API errors (section 5.5) onto form fields. */
import { FIELD_BY_KEY, type FormValues } from "./fields";
import type { FieldErrors } from "./validate";

const filled = (v: FormValues, k: string) => {
  const x = v[k];
  return Array.isArray(x) ? x.length > 0 : !!x && x.trim() !== "";
};

/**
 * A 400 with `data.errors` lists every wrong field as "<field>: <rule>".
 * Items whose field we do not know are returned in `other`.
 */
export function mapErrorList(errors: readonly unknown[]): { fields: FieldErrors; other: string[] } {
  const fields: FieldErrors = {};
  const other: string[] = [];
  for (const item of errors) {
    if (typeof item !== "string") continue;
    const i = item.indexOf(":");
    const key = i > 0 ? item.slice(0, i).trim() : "";
    if (key && FIELD_BY_KEY.has(key)) fields[key] ??= item.slice(i + 1).trim();
    else other.push(item);
  }
  return { fields, other };
}

/**
 * A 400 without `data.errors` carries one message and no field key, so the field is
 * worked out from the wording. If the wording ever changes, the message still shows
 * at the top of the form; only the highlight is lost.
 */
export function fieldsForMessage(message: string, values: FormValues): string[] {
  const m = message.toLowerCase();
  if (m.includes("email")) return ["email"];
  if (m.includes("last name")) return ["lastName"];
  if (m.includes("skills")) return ["skills"];
  if (m.includes("current ctc")) return ["currentCTC"];
  if (m.includes("degree")) return [filled(values, "pgDegree") && !filled(values, "ugDegree") ? "pgDegree" : "ugDegree"];
  if (m.includes("institute")) return [filled(values, "ugDegree") ? "ugInstitute" : "pgInstitute"];
  if (m.includes("year of passing")) {
    const hit = ["ugYearOfPassing", "pgYearOfPassing"].filter((k) => filled(values, k));
    return hit.length ? hit : ["ugYearOfPassing"];
  }
  return [];
}
