/** Turns the HTML of the page in the recruiter's tab into form values. Runs in the side panel. */
import type { FormValues } from "../fields";
import { normalizeValues, type Dropped } from "../normalize";
import { interpretResdex, snapshotResdex } from "./resdex";

export { readableOrigin, READABLE_ORIGINS } from "./hosts";

export type PageRead =
  | { ok: true; values: FormValues; dropped: Dropped[]; notes: string[] }
  | { ok: false; message: string };

/** `doc` is parsed with DOMParser, so the page's scripts never run in the panel. */
export function readProfileDocument(doc: Document, now: Date = new Date()): PageRead {
  const snap = snapshotResdex(doc);
  if (!snap) return { ok: false, message: "This is not a Resdex candidate profile. Open a profile and try again." };
  const { raw, dropped: early, notes } = interpretResdex(snap);
  const { values, dropped } = normalizeValues(raw, now);
  return { ok: true, values, dropped: [...early, ...dropped], notes };
}

export function readProfileHtml(html: string, now: Date = new Date()): PageRead {
  return readProfileDocument(new DOMParser().parseFromString(html, "text/html"), now);
}
