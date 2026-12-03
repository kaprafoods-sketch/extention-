/**
 * Fetches the CV a candidate attached on Resdex, using the recruiter's own signed-in session.
 *
 * Every request here runs on the recruiter's paid Resdex login, so a call makes AT MOST ONE
 * network request: one URL is chosen from the page, fetched once, and checked. If it is not a
 * usable PDF the recruiter is told; nothing else is tried. (The old 1.3.3 extension tried up to 8
 * URLs, including ones guessed from performance entries. A burst like that is what anti-abuse
 * systems flag, so it is not done here.)
 */
import { PDF_MAX_BYTES, PDF_MIN_BYTES } from "./config";
import { formatBytes } from "./util";

export interface AttachedCv { base64: string; filename: string; bytes: number; url: string }
export type CvFetchError = "no-cv-link" | "fetch-failed" | "not-pdf" | "too-large" | "too-small";
export type CvFetchResult = AttachedCv | { error: CvFetchError };

/** Arguments for `findAttachedCv`, in order, for `chrome.scripting.executeScript({ args })`. */
export const CV_FETCH_ARGS: [maxBytes: number, minBytes: number] = [PDF_MAX_BYTES, PDF_MIN_BYTES];

/** Places on the page a CV URL can come from, in page order within each list. */
export interface CvUrlCandidates {
  /** href of each a[href] that holds a leaf element reading exactly "Download CV". */
  downloadLinks: readonly string[];
  /** src of iframe#cv-iframe, Resdex's CV viewer. */
  cvFrame: string | null;
  /** embed[src] / object[data], with their type attribute ("" when absent). */
  viewers: readonly { url: string; type: string }[];
  /** href of each a[href] inside main#cv-main-content. */
  mainLinks: readonly string[];
}

/**
 * Picks the one URL to fetch, or null. Order of preference:
 *  1. Naukri's own "Download CV" link
 *  2. the CV viewer frame (iframe#cv-iframe), then an embed/object showing a PDF
 *  3. a link ending in .pdf inside the profile (main#cv-main-content)
 * Only http(s) and blob: URLs count, so a `javascript:` "link" is skipped.
 *
 * `findAttachedCv` repeats this logic inside itself (see the note there). Keep the two the same.
 */
export function pickCvUrl(c: CvUrlCandidates): string | null {
  const usable = (u: string | null | undefined): u is string => !!u && /^(https?:|blob:)/i.test(u.trim());
  const looksPdf = (u: string) => /\.pdf(?:[?#]|$)/i.test(u);
  const pick =
    c.downloadLinks.find(usable) ??
    (usable(c.cvFrame) ? c.cvFrame : undefined) ??
    c.viewers.find((v) => usable(v.url) && (/pdf/i.test(v.type) || looksPdf(v.url)))?.url ??
    c.mainLinks.find((u) => usable(u) && looksPdf(u));
  return pick ? pick.trim() : null;
}

/**
 * Runs IN THE RESDEX PAGE via `chrome.scripting.executeScript({ func: findAttachedCv, args: CV_FETCH_ARGS })`.
 *
 * Chrome serialises only this function's source, so it must be fully self-contained: no imports,
 * no references to anything outside it, and no helpers defined elsewhere. That is why the URL
 * choice is written out again below instead of calling `pickCvUrl`; the tests run both against
 * the same pages to keep them in step.
 */
export async function findAttachedCv(maxBytes: number, minBytes: number = 500): Promise<CvFetchResult> {
  // ---- collect candidates (same shape as CvUrlCandidates) ----
  const downloadLinks: string[] = [];
  document.querySelectorAll("a[href]").forEach((a) => {
    const nodes = [a, ...Array.from(a.querySelectorAll("*"))];
    const hit = nodes.some((n) => n.childElementCount === 0 && (n.textContent || "").replace(/\s+/g, " ").trim().toLowerCase() === "download cv");
    if (hit) downloadLinks.push((a as HTMLAnchorElement).href || "");
  });
  const frame = document.querySelector("iframe#cv-iframe") as HTMLIFrameElement | null;
  const cvFrame = frame ? frame.src || "" : null;
  const viewers: { url: string; type: string }[] = [];
  document.querySelectorAll("embed[src], object[data]").forEach((el) => {
    const url = el.tagName.toLowerCase() === "object" ? (el as HTMLObjectElement).data : (el as HTMLEmbedElement).src;
    viewers.push({ url: url || "", type: el.getAttribute("type") || "" });
  });
  const mainLinks: string[] = [];
  document.querySelectorAll("main#cv-main-content a[href]").forEach((a) => mainLinks.push((a as HTMLAnchorElement).href || ""));

  // ---- pick one: the same rules as the exported URL picker, copied (see the note above) ----
  const usable = (u: string | null | undefined): u is string => !!u && /^(https?:|blob:)/i.test(u.trim());
  const looksPdf = (u: string) => /\.pdf(?:[?#]|$)/i.test(u);
  const picked =
    downloadLinks.find(usable) ??
    (usable(cvFrame) ? cvFrame : undefined) ??
    viewers.find((v) => usable(v.url) && (/pdf/i.test(v.type) || looksPdf(v.url)))?.url ??
    mainLinks.find((u) => usable(u) && looksPdf(u));
  if (!picked) return { error: "no-cv-link" };
  const url = picked.trim();

  // ---- the one request ----
  let res: Response;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30000);
  try {
    res = await fetch(url, { credentials: "include", signal: abort.signal });
    if (!res.ok) return { error: "fetch-failed" };
    const declared = Number(res.headers.get("content-length") || "");
    if (Number.isFinite(declared) && declared > maxBytes) return { error: "too-large" };
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) return { error: "too-large" };
    if (buf.byteLength < minBytes) return { error: "too-small" };
    if (String.fromCharCode(...buf.subarray(0, 5)) !== "%PDF-") return { error: "not-pdf" };

    let filename = "attached-cv.pdf";
    const cd = res.headers.get("content-disposition") || "";
    const m = cd.match(/filename\*\s*=\s*(?:UTF-8'[^']*')?([^;]+)/i) || cd.match(/filename\s*=\s*"?([^";]+)"?/i);
    if (m && m[1]) {
      let name = m[1].trim().replace(/^"|"$/g, "");
      try { name = decodeURIComponent(name); } catch { /* keep as sent */ }
      name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").trim().slice(0, 150);
      if (name) filename = name;
    }

    let bin = "";
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { base64: btoa(bin), filename, bytes: buf.byteLength, url };
  } catch {
    return { error: "fetch-failed" };
  } finally {
    clearTimeout(timer);
  }
}

/** A short sentence for the recruiter, for each way fetching the attached CV can fail. */
export function cvErrorMessage(error: CvFetchError): string {
  switch (error) {
    case "no-cv-link":
      return "No attached CV found on this page. Open the Attached CV tab on Resdex, then try again.";
    case "fetch-failed":
      return "Could not download the CV from Resdex. Check you are still signed in, then try again.";
    case "not-pdf":
      return "The attached CV is not a PDF. Download it from Resdex and attach a PDF copy by hand.";
    case "too-large":
      return `The attached CV is larger than ${formatBytes(PDF_MAX_BYTES)}. Download it and attach a smaller copy.`;
    case "too-small":
      return "The attached CV looks empty or broken. Download it from Resdex and check it.";
  }
}

const ERRORS: readonly CvFetchError[] = ["no-cv-link", "fetch-failed", "not-pdf", "too-large", "too-small"];

/**
 * Checks what came back from the page (executeScript hands back `unknown`). Anything malformed
 * counts as a failed fetch.
 */
export function readCvFetchResult(x: unknown): CvFetchResult {
  if (!x || typeof x !== "object") return { error: "fetch-failed" };
  const r = x as Record<string, unknown>;
  if (typeof r.error === "string") return { error: ERRORS.includes(r.error as CvFetchError) ? (r.error as CvFetchError) : "fetch-failed" };
  if (typeof r.base64 === "string" && r.base64 && typeof r.filename === "string" && typeof r.bytes === "number" && typeof r.url === "string") {
    if (r.bytes > PDF_MAX_BYTES) return { error: "too-large" };
    if (r.bytes < PDF_MIN_BYTES) return { error: "too-small" };
    return { base64: r.base64, filename: r.filename.slice(0, 150) || "attached-cv.pdf", bytes: r.bytes, url: r.url };
  }
  return { error: "fetch-failed" };
}
