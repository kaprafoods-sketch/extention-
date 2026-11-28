const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(s: string): boolean {
  return s.length <= 254 && EMAIL_RE.test(s);
}

/** Digits of a phone number after removing the separators the API allows (spaces, +, -). */
export function mobileDigits(s: string): string | null {
  const stripped = s.replace(/[\s+\-]/g, "");
  return /^\d{10,15}$/.test(stripped) ? stripped : null;
}

/** Returns the canonical https://www.linkedin.com/in/<slug> form, or null if it is not a profile link. */
export function normalizeLinkedIn(s: string): string | null {
  const m = s.trim().match(/^(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/([^\s/?#]+)/i);
  return m ? `https://www.linkedin.com/in/${m[1]}` : null;
}

/** True for a real calendar date written as YYYY-MM-DD. */
export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function todayIso(now: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/** Splits "a, b; c" into trimmed items, dropping blanks and case-insensitive repeats. */
export function splitList(input: string | readonly string[]): string[] {
  const parts = typeof input === "string" ? input.split(/[,;\n]/) : input;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    const t = String(p).trim().replace(/\s+/g, " ");
    const k = t.toLowerCase();
    if (!t || seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** First email address in a block of text, e.g. a CV. */
export function findEmail(text: string): string | null {
  const m = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  return m && isValidEmail(m[0]) ? m[0].toLowerCase() : null;
}
