/**
 * A readable Markdown copy of the candidate as the form holds them, for the recruiter to keep
 * or share. Pure: no DOM, no chrome APIs. The panel decides how to download it.
 *
 * Sections follow the form (fields.ts order and labels). Empty fields are left out, never
 * written as "N/A". Every value is escaped so a name or remark cannot turn into Markdown.
 */
import { FIELDS, RESUME_TEXT_MAX, SECTIONS, type FormValue, type FormValues, type Platform } from "../fields";
import { todayIso } from "../util";

export interface MarkdownInput {
  values: FormValues;
  platform: Platform;
  profileUrl: string;
  /** Things to confirm with the candidate on the call. */
  notes?: string[];
  /** Values that were read but not put in the form, and why. */
  dropped?: { label: string; value: string; reason: string }[];
  /** Anything else worth keeping that has no form field (label to value). */
  extra?: Record<string, string | string[]>;
}

const PLATFORM_LABEL: Record<Platform, string> = {
  naukri: "Naukri",
  "naukri-public": "Naukri (public profile)",
  resdex: "Resdex",
  linkedin: "LinkedIn",
  github: "GitHub",
  other: "Web page",
};

/** Escapes characters that Markdown would act on, inline and at the start of a line. */
export function escapeMarkdown(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[\\`*_[\]<>|~]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/^(\s*)([#+=-])/gm, "$1\\$2")
    .replace(/^(\s*\d+)([.)])/gm, "$1\\$2");
}

/** A URL as an autolink, or escaped text if it is not a plain http(s) URL. */
function link(s: string): string {
  try {
    const u = new URL(s.trim());
    if (u.protocol === "http:" || u.protocol === "https:") return `<${u.href}>`;
  } catch { /* not a URL */ }
  return escapeMarkdown(s);
}

/** 54 → "4 y 6 m", 48 → "4 y", 6 → "6 m", 0 → "0 m". */
export function formatDuration(months: number): string {
  const y = Math.floor(months / 12);
  const m = months % 12;
  if (y && m) return `${y} y ${m} m`;
  return y ? `${y} y` : `${m} m`;
}

const isEmpty = (v: FormValue | undefined) => v === undefined || (Array.isArray(v) ? v.length === 0 : v.trim() === "");

/** "- **Label:** value", with lists as nested bullets and multi-line text kept together. */
function entry(label: string, value: string | string[], render: (s: string) => string = escapeMarkdown): string {
  const head = `- **${escapeMarkdown(label)}:**`;
  if (Array.isArray(value)) return `${head}\n${value.map((i) => `  - ${render(i)}`).join("\n")}\n`;
  const lines = render(value.trim()).split("\n").map((l) => l.trimEnd());
  // Two trailing spaces make a line break; the indent keeps the lines inside the bullet.
  return `${head} ${lines.join("  \n  ")}\n`;
}

function fieldValue(kind: string, v: FormValue): { text: string | string[]; render?: (s: string) => string } | null {
  if (Array.isArray(v)) {
    const items = v.map((i) => i.trim()).filter(Boolean);
    return items.length ? { text: items } : null;
  }
  switch (kind) {
    case "duration": {
      const n = Number(v);
      return { text: Number.isInteger(n) && n >= 0 ? formatDuration(n) : v };
    }
    case "bool":
      return { text: v === "true" ? "Yes" : v === "false" ? "No" : v };
    case "url":
      return { text: v, render: link };
    default:
      return { text: v };
  }
}

/** "Ananya Kulkarni" → "ananya-kulkarni". Accents are dropped, anything else becomes a hyphen. */
function slug(s: string): string {
  return s.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");
}

/** A fence longer than any run of backticks in the text, so the text cannot close it. */
function fence(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  return "`".repeat(Math.max(3, longest + 1));
}

export function profileToMarkdown(input: MarkdownInput, now: Date = new Date()): { filename: string; markdown: string } {
  const { values, platform, profileUrl } = input;
  const date = todayIso(now);
  const str = (k: string) => {
    const v = values[k];
    return typeof v === "string" ? v.trim() : "";
  };
  const name = [str("firstName"), str("middleName"), str("lastName")].filter(Boolean).join(" ");
  const fileSlug = slug(name);

  let md = `# ${name ? escapeMarkdown(name) : "Candidate"}\n\n`;
  md += entry("Source", PLATFORM_LABEL[platform] ?? platform);
  if (profileUrl.trim()) md += entry("Profile", profileUrl, link);
  md += entry("Captured", date);

  for (const section of SECTIONS) {
    let body = "";
    for (const def of FIELDS) {
      if (def.section !== section.id) continue;
      const v = values[def.key];
      if (isEmpty(v)) continue;
      // Conditional fields that do not apply are not sent, so they are not written either.
      if (def.showIf && !def.showIf(values)) continue;
      const shown = fieldValue(def.kind, v!);
      if (shown) body += entry(def.label, shown.text, shown.render);
    }
    if (body) md += `\n## ${section.title}\n\n${body}`;
  }

  const extra = Object.entries(input.extra ?? {}).filter(([, v]) => !isEmpty(v));
  if (extra.length) {
    md += `\n## Also on the page\n\n`;
    for (const [label, v] of extra) md += entry(label, Array.isArray(v) ? v.map((i) => i.trim()).filter(Boolean) : v);
  }

  const notes = (input.notes ?? []).map((n) => n.trim()).filter(Boolean);
  if (notes.length) md += `\n## To confirm on the call\n\n${notes.map((n) => `- ${escapeMarkdown(n)}`).join("\n")}\n`;

  const dropped = input.dropped ?? [];
  if (dropped.length) {
    md += `\n## Not filled automatically\n\n`;
    md += dropped.map((d) => {
      const value = d.value.trim() ? ` ${escapeMarkdown(d.value.trim())}` : "";
      return `- **${escapeMarkdown(d.label)}:**${value} (${escapeMarkdown(d.reason)})`;
    }).join("\n") + "\n";
  }

  const resume = str("resumeText");
  if (resume) {
    const cut = resume.length > RESUME_TEXT_MAX;
    const text = cut ? resume.slice(0, RESUME_TEXT_MAX) : resume;
    const f = fence(text);
    md += `\n## Resume text\n\n${f}text\n${text.replace(/\r\n?/g, "\n")}\n${f}\n`;
    if (cut) md += `\nCut at ${RESUME_TEXT_MAX} characters of ${resume.length}.\n`;
  }

  return { filename: `${fileSlug || "candidate"}-${date}.md`, markdown: md };
}
