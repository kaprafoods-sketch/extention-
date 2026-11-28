import type { Platform } from "./fields";

/** Best guess at the source from the tab URL. The recruiter can change it in the panel. */
export function detectPlatform(url: string | undefined): Platform {
  let u: URL;
  try { u = new URL(url ?? ""); } catch { return "other"; }
  const host = u.hostname.toLowerCase();
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (is("naukri.com")) return host.startsWith("resdex.") || u.pathname.toLowerCase().includes("resdex") ? "resdex" : "naukri";
  if (is("linkedin.com")) return "linkedin";
  if (is("github.com")) return "github";
  return "other";
}

/** Identity of a page for drafts: the URL without its #fragment. */
export function urlKey(url: string | undefined): string {
  return (url ?? "").split("#")[0] ?? "";
}

export function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 28 ? `${u.pathname.slice(0, 27)}…` : u.pathname;
    return u.hostname.replace(/^www\./, "") + (path === "/" ? "" : path);
  } catch {
    return url || "this page";
  }
}
