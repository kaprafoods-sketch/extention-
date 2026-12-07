/**
 * Job roles (API v2: GET /ext/job-roles and /ext/job-roles/:id). The server's answers are read
 * defensively: anything that is not the agreed shape is left out, never guessed into place.
 */

/** A row in the role picker. */
export interface JobRoleSummary {
  id: string;
  jobCode: string;
  title: string;
  clientName: string;
  bandLevel: string;
  locations: string[];
  today: boolean;
}

/** One role in full, for the role card and screening. */
export interface JobRole extends Omit<JobRoleSummary, "today"> {
  mustHaveSkills: string[];
  greenSignals: string[];
  /** null when the role has no Naukri search string yet. */
  naukriSearchString: string | null;
  description: string;
  benchmark: { available: boolean; count: number };
}

/** What the panel keeps in chrome.storage.local about the chosen role. */
export interface ChosenRole { id: string; title: string; jobCode: string }

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

function summary(v: unknown): JobRoleSummary | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const id = str(o.id);
  const title = str(o.title);
  if (!id || !title) return null;
  return {
    id, title, jobCode: str(o.jobCode), clientName: str(o.clientName), bandLevel: str(o.bandLevel),
    locations: strList(o.locations), today: o.today === true,
  };
}

/** The picker's rows from `data.jobRoles`: today's roles first, otherwise in the server's order. */
export function parseRoleList(data: unknown): JobRoleSummary[] {
  const list = data && typeof data === "object" ? (data as Record<string, unknown>).jobRoles : null;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const rows: JobRoleSummary[] = [];
  for (const item of list) {
    const r = summary(item);
    if (!r || seen.has(r.id)) continue;
    seen.add(r.id);
    rows.push(r);
  }
  // Array.prototype.sort is stable, so the server's order holds within each group.
  return rows.sort((a, b) => Number(b.today) - Number(a.today));
}

/** One role from `data`, or null when it lacks an id or a title. */
export function parseRole(data: unknown): JobRole | null {
  const base = summary(data);
  if (!base) return null;
  const o = data as Record<string, unknown>;
  const search = str(o.naukriSearchString);
  const b = o.benchmark && typeof o.benchmark === "object" ? (o.benchmark as Record<string, unknown>) : {};
  const count = Number(b.count);
  const { today: _today, ...rest } = base;
  return {
    ...rest,
    mustHaveSkills: strList(o.mustHaveSkills),
    greenSignals: strList(o.greenSignals),
    naukriSearchString: search || null,
    description: str(o.description),
    benchmark: { available: b.available === true, count: Number.isInteger(count) && count > 0 ? count : 0 },
  };
}

export const chosenOf = (r: { id: string; title: string; jobCode: string }): ChosenRole => ({ id: r.id, title: r.title, jobCode: r.jobCode });

/** A stored role, or null when what is stored is not one. */
export function parseChosen(v: unknown): ChosenRole | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const id = str(o.id);
  const title = str(o.title);
  return id && title ? { id, title, jobCode: str(o.jobCode) } : null;
}

/**
 * True when the server does not have the v2 endpoints yet: a 404 with no JSON envelope. A 404
 * inside the envelope is the v2 server answering ("Job role not found").
 */
export function isOlderBackend(res: { ok: boolean; status: number; noEnvelope?: boolean }): boolean {
  return !res.ok && res.status === 404 && res.noEnvelope === true;
}

/** "Credit Risk Analyst · EXL · PO-7F3K2M" without empty parts. */
export function roleLine(r: { title: string; clientName?: string; jobCode?: string }): string {
  return [r.title, r.clientName, r.jobCode].filter(Boolean).join(" · ");
}
