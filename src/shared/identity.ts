/**
 * Which candidate a page read is about. Resdex is a single page app: moving to the next candidate
 * swaps the content, sometimes after the address has already changed. These checks stop one
 * candidate's details from landing in another candidate's form.
 */
import type { FormValues } from "./fields";

export interface Identity { email: string; name: string; dob: string }

const norm = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim().toLowerCase();

/** Null when the read has neither an email nor a name to tell the candidate by. */
export function candidateIdentity(v: FormValues): Identity | null {
  const email = norm(v.email);
  const name = [v.firstName, v.lastName].map(norm).filter(Boolean).join(" ");
  if (!email && !name) return null;
  return { email, name, dob: norm(v.dob) };
}

/**
 * True when two reads are about the same person. Email decides when both have one; otherwise the
 * name, and the date of birth when both have it. Unknown (null) is never "different".
 */
export function sameCandidate(a: Identity | null, b: Identity | null): boolean {
  if (!a || !b) return true;
  if (a.email && b.email) return a.email === b.email;
  if (a.name && b.name && a.name !== b.name) return false;
  if (a.dob && b.dob && a.dob !== b.dob) return false;
  return true;
}
