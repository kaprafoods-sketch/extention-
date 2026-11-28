/**
 * Turns the AI's reading of a CV (API 4 `data.parsed`) into values the capture form accepts.
 * The parser returns free text; the capture API rejects anything outside its lists. So every
 * value is checked here, and anything that would be rejected is dropped and reported rather
 * than guessed.
 */
import { FIELDS, RESUME_TEXT_MAX, type FieldDef, type FormValue, type FormValues } from "./fields";
import { checkField } from "./validate";
import { findEmail, splitList } from "./util";

export type ParsedCv = Record<string, unknown>;

export interface Dropped {
  key: string;
  label: string;
  value: string;
  reason: string;
}

export interface NormalizedCv {
  values: FormValues;         // only keys that survived
  dropped: Dropped[];
  emailSuggestion: string | null;
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Common spellings that mean exactly one option. Anything not listed here is not guessed. */
const ALIASES: Record<string, Record<string, string>> = {
  ugDegree: {
    btech: "B.Tech / B.E.", be: "B.Tech / B.E.", bacheloroftechnology: "B.Tech / B.E.",
    bachelorofengineering: "B.Tech / B.E.", bachelorofscience: "B.Sc", bachelorofcommerce: "B.Com",
    bachelorofarts: "BA", bachelorofbusinessadministration: "BBA", bachelorofcomputerapplications: "BCA",
    bachelorofpharmacy: "B.Pharm", bachelorofdesign: "B.Des", bachelorofarchitecture: "B.Arch",
  },
  pgDegree: {
    mtech: "M.Tech / M.E.", me: "M.Tech / M.E.", masteroftechnology: "M.Tech / M.E.",
    masterofengineering: "M.Tech / M.E.", mba: "MBA / PGDM", pgdm: "MBA / PGDM",
    masterofbusinessadministration: "MBA / PGDM", masterofscience: "M.Sc", masterofcommerce: "M.Com",
    masterofarts: "MA", masterofcomputerapplications: "MCA", doctorate: "PhD", doctorofphilosophy: "PhD",
    pgdiploma: "PG Diploma / PGP", pgp: "PG Diploma / PGP", postgraduatediploma: "PG Diploma / PGP",
  },
  certifications: {
    cma: "ICWA (CMA)", icwa: "ICWA (CMA)", icwai: "ICWA (CMA)", charteredaccountant: "CA",
    charteredfinancialanalyst: "CFA", financialriskmanager: "FRM", companysecretary: "CS",
    actuarial: "Actuarial (IAI/SOA)", iai: "Actuarial (IAI/SOA)", soa: "Actuarial (IAI/SOA)",
  },
};

function matchOption(def: FieldDef, raw: string): string | null {
  const key = squash(raw);
  if (!key) return null;
  return def.options!.find((o) => squash(o) === key) ?? ALIASES[def.key]?.[key] ?? null;
}

/** Where a form field comes from when the parser uses a different key or unit. */
const SOURCES: Record<string, (p: ParsedCv) => unknown> = {
  totalExperienceMonths: (p) => yearsToMonths(p.totalExperienceYears),
  relevantExperienceMonths: (p) => yearsToMonths(p.relevantExperienceYears),
};

function yearsToMonths(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.round(v * 12) : null;
}

const isBlank = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
const show = (v: unknown) => (Array.isArray(v) ? v.join(", ") : String(v)).slice(0, 80);

export function normalizeParsedCv(parsed: ParsedCv, now: Date = new Date()): NormalizedCv {
  const values: FormValues = {};
  const dropped: Dropped[] = [];
  const drop = (def: FieldDef, value: unknown, reason: string) =>
    dropped.push({ key: def.key, label: def.label, value: show(value), reason });

  for (const def of FIELDS) {
    const raw = SOURCES[def.key] ? SOURCES[def.key]!(parsed) : parsed[def.key];
    if (isBlank(raw)) continue;

    let candidate: FormValue;
    switch (def.kind) {
      case "select": {
        const text = typeof raw === "boolean" ? (raw ? "Yes" : "No") : String(raw);
        const hit = matchOption(def, text);
        if (!hit) { drop(def, raw, "not one of the Uhire options"); continue; }
        candidate = hit;
        break;
      }
      case "multi": {
        const items = splitList(Array.isArray(raw) ? raw.map(String) : String(raw));
        const hits = new Set<string>();
        const misses: string[] = [];
        for (const i of items) {
          const hit = matchOption(def, i);
          if (hit) hits.add(hit); else misses.push(i);
        }
        if (misses.length) drop(def, misses, "not one of the Uhire options");
        if (hits.size === 0) continue;
        candidate = [...hits];
        break;
      }
      case "tags": {
        let items = splitList(Array.isArray(raw) ? raw.map(String) : String(raw));
        const fits = (i: string) => (!def.maxLen || i.length <= def.maxLen) && (!def.minLen || i.length >= def.minLen);
        const misfit = items.filter((i) => !fits(i));
        if (misfit.length) drop(def, misfit, "wrong length for one item");
        items = items.filter(fits);
        if (def.maxItems && items.length > def.maxItems) items = items.slice(0, def.maxItems);
        if (items.length === 0) continue;
        candidate = items;
        break;
      }
      case "bool":
        if (typeof raw !== "boolean") { drop(def, raw, "not a yes/no value"); continue; }
        candidate = String(raw);
        break;
      case "text":
      case "textarea": {
        const s = String(raw).trim();
        candidate = def.maxLen && def.key !== "panNumber" ? s.slice(0, def.maxLen) : s;
        break;
      }
      default:
        candidate = String(raw).trim();
    }

    const res = checkField(def, candidate, now);
    if (res.error) { drop(def, raw, res.error.toLowerCase()); continue; }
    // Keep the checked form (e.g. the canonical LinkedIn link) where it is a plain string.
    values[def.key] = typeof res.value === "string" ? res.value : candidate;
  }

  // Cross-field rule the API enforces: relevant experience cannot exceed total.
  const total = Number(values.totalExperienceMonths ?? NaN);
  const relevant = Number(values.relevantExperienceMonths ?? NaN);
  if (Number.isFinite(relevant) && Number.isFinite(total) && relevant > total) {
    const def = FIELDS.find((f) => f.key === "relevantExperienceMonths")!;
    drop(def, `${relevant} months`, "more than total experience");
    delete values.relevantExperienceMonths;
  }

  const resumeText = typeof parsed.resumeText === "string" ? parsed.resumeText.trim() : "";
  if (resumeText) values.resumeText = resumeText.slice(0, RESUME_TEXT_MAX);

  return { values, dropped, emailSuggestion: resumeText ? findEmail(resumeText) : null };
}

/** Fills only the fields the recruiter has left empty. Returns the keys it filled. */
export function mergeIntoEmpty(current: FormValues, incoming: FormValues): string[] {
  const filled: string[] = [];
  for (const [key, value] of Object.entries(incoming)) {
    const cur = current[key];
    const empty = cur === undefined || cur === "" || (Array.isArray(cur) && cur.length === 0);
    if (!empty) continue;
    current[key] = value;
    filled.push(key);
  }
  return filled;
}
