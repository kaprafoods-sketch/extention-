/** Turns the page in the recruiter's tab into form values. Runs in the side panel. */
import { RESUME_TEXT_MAX, SCREEN_TEXT_MAX, type FormValues } from "../fields";
import { normalizeValues, type Dropped } from "../normalize";
import { hasProfileStructure, notAProfileMessage, pickProfileFrame, profileDiagnostics, type FrameCapture } from "./frames";
import { interpretResdex, snapshotResdex, type PageReadResult } from "./resdex";
import { candidateText, interpretResdexText, looksLikeProfile, parseResdexText } from "./text";

export { readableOrigin, READABLE_ORIGINS } from "./hosts";
export { captureFrame, pickProfileFrame, profileDiagnostics, type FrameCapture } from "./frames";

export type PageRead =
  | { ok: true; values: FormValues; dropped: Dropped[]; notes: string[] }
  | { ok: false; message: string };

/** The result of reading every frame of a tab: also says which frame and reader were used. */
export type FramesRead =
  | {
      ok: true; values: FormValues; dropped: Dropped[]; notes: string[]; frameId: number; reader: "structure" | "text"; diagnostics: string[];
      /** The attached CV's text, when it has loaded. The panel turns it into a PDF and reads it as the CV. */
      cvText: string | null;
      /**
       * The candidate's own text on the page (their block, then the attached CV text), capped at
       * SCREEN_TEXT_MAX. Kept in the panel's memory for screening, never stored.
       */
      profileText: string;
    }
  | { ok: false; message: string; diagnostics: string[] };

/** `doc` is parsed with DOMParser, so the page's scripts never run in the panel. */
export function readProfileDocument(doc: Document, now: Date = new Date(), url?: string): PageRead {
  const snap = snapshotResdex(doc);
  if (!snap) return { ok: false, message: "This is not a Resdex candidate profile. Open a profile and try again." };
  const { raw, dropped: early, notes } = interpretResdex(snap, { url, now });
  const { values, dropped } = normalizeValues(raw, now);
  return { ok: true, values, dropped: [...early, ...dropped], notes };
}

export function readProfileHtml(html: string, now: Date = new Date(), url?: string): PageRead {
  return readProfileDocument(new DOMParser().parseFromString(html, "text/html"), now, url);
}

const isBlank = (v: unknown) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const dropKey = (d: Dropped) => `${d.key}\u0000${d.value.replace(/\s+/g, " ").trim().toLowerCase()}`;

/**
 * Joins the two readers' results. The structure reader wins on every key it gives; the text
 * reader only fills keys the structure reader left out. Dropped values are joined without
 * repeats (same field and value), notes too.
 */
export function mergeReads(structure: PageReadResult | null, text: PageReadResult | null): PageReadResult {
  const raw: Record<string, unknown> = { ...(structure?.raw ?? {}) };
  for (const [k, v] of Object.entries(text?.raw ?? {})) if (isBlank(raw[k]) && !isBlank(v)) raw[k] = v;

  const seen = new Set<string>();
  const dropped: Dropped[] = [];
  for (const d of [...(structure?.dropped ?? []), ...(text?.dropped ?? [])]) {
    const k = dropKey(d);
    if (seen.has(k)) continue;
    seen.add(k);
    dropped.push(d);
  }
  const notes = [...new Set([...(structure?.notes ?? []), ...(text?.notes ?? [])])];
  return { raw, dropped, notes };
}

/** The structure reader on one frame's HTML, or null where there is no DOMParser (tests in node). */
function readStructure(html: string, url: string, now: Date): PageReadResult | null {
  if (typeof DOMParser === "undefined") return null;
  const snap = snapshotResdex(new DOMParser().parseFromString(html, "text/html"));
  return snap ? interpretResdex(snap, { url, now }) : null;
}

/** Form values from a merged read: the same checks as a CV, plus the hidden CV text. */
export function finishRead(merged: PageReadResult, now: Date = new Date()): { values: FormValues; dropped: Dropped[]; notes: string[] } {
  const { values, dropped } = normalizeValues(merged.raw, now);
  const resume = typeof merged.raw.resumeText === "string" ? merged.raw.resumeText.trim() : "";
  if (resume) values.resumeText = resume.slice(0, RESUME_TEXT_MAX);
  return { values, dropped: [...merged.dropped, ...dropped], notes: merged.notes };
}

/**
 * The candidate's text for screening. Inside the profile container (`main#cv-main-content`) the
 * frame text is the candidate's already; elsewhere only the block from the candidate's name to
 * the end markers is kept, and nothing when that start cannot be found (the text may then open
 * with the recruiter's own header).
 */
export function profileTextOf(frame: FrameCapture, cvText: string | null): string {
  const lines = (t: string) => t.split(/\r?\n/).map((l) => l.replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").trim()).filter(Boolean).join("\n");
  const block = candidateText(frame.text) || (hasProfileStructure(frame.html) ? lines(frame.text) : "");
  const cv = cvText ? lines(cvText) : "";
  const joined = [block, cv ? `Attached CV:\n${cv}` : ""].filter(Boolean).join("\n\n");
  return joined.slice(0, SCREEN_TEXT_MAX);
}

/**
 * Reads the candidate from every frame of the tab (captured with `captureFrame`). Picks the
 * frame holding the profile, runs the structure reader on its HTML and the text reader on its
 * visible text, and merges them with the structure reader winning.
 */
export function readProfileFrames(frames: readonly FrameCapture[], now: Date = new Date()): FramesRead {
  const picked = pickProfileFrame(frames);
  if (!picked) return { ok: false, ...notAProfileMessage(frames) };
  const { frame, cvFrameText } = picked;

  const structure = readStructure(frame.html, frame.url, now);
  const text = looksLikeProfile(frame.text)
    ? interpretResdexText(parseResdexText(frame.text, frame.url, cvFrameText ? { cvText: cvFrameText } : {}))
    : null;
  const profileText = profileTextOf(frame, cvFrameText ?? null);
  const diagnostics = [
    `frame ${frame.frameId} of ${frames.length}`,
    `structure reader: ${structure ? "read the profile" : "no profile container"}`,
    `text reader: ${text ? "read the profile" : "text does not look like a profile"}`,
    cvFrameText ? `attached CV text read (${cvFrameText.length} characters)` : "attached CV text not loaded yet",
    `candidate text kept for screening: ${profileText.length} characters`,
    ...profileDiagnostics(frame.text),
  ];
  if (!structure && !text) {
    const fail = notAProfileMessage([frame]);
    return { ok: false, message: fail.message, diagnostics: [...diagnostics, ...fail.diagnostics.slice(1)] };
  }

  const { values, dropped, notes } = finishRead(mergeReads(structure, text), now);
  return { ok: true, values, dropped, notes, frameId: frame.frameId, reader: structure ? "structure" : "text", diagnostics, cvText: cvFrameText ?? null, profileText };
}
