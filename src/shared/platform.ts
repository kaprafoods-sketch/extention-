import type { Platform } from "./fields";

/**
 * First path segments on github.com that are GitHub's own pages, not a user. Ported from
 * extension 1.3.3, plus a few more GitHub pages that look like a single segment.
 */
const GITHUB_RESERVED = new Set([
  "orgs", "settings", "notifications", "explore", "marketplace", "pulls",
  "issues", "search", "new", "about", "features", "topics", "trending",
  "sponsors", "login", "join", "dashboard",
  // added after 1.3.3
  "logout", "signup", "codespaces", "copilot", "collections", "events", "stars", "watching",
  "organizations", "users", "account", "apps", "enterprise", "pricing", "team", "contact",
  "security", "site", "readme", "customer-stories", "home",
]);

/** GitHub logins: letters, digits and single inner hyphens, at most 39 characters. */
const GITHUB_LOGIN = /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i;

/** Best guess at the source from the tab URL. The recruiter can change it in the panel. */
export function detectPlatform(url: string | undefined): Platform {
  let u: URL;
  try { u = new URL(url ?? ""); } catch { return "other"; }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  const is = (d: string) => host === d || host.endsWith(`.${d}`);
  if (is("resdex.com")) return "resdex";
  if (is("naukri.com")) {
    // Resdex (the recruiter product) also lives under naukri.com, so host and path decide.
    if (host.startsWith("resdex.") || path.includes("resdex") || path.includes("recruit")) return "resdex";
    if (path.includes("/mnjuser") || path.includes("/profile")) return "naukri-public";
    return "naukri";
  }
  if (is("linkedin.com")) return "linkedin";
  if (host === "github.com" || host === "www.github.com") {
    // Only a user's own page (github.com/<login>) is a profile. Repos, tabs and GitHub's own
    // pages are not.
    const parts = u.pathname.split("/").filter(Boolean);
    const login = parts[0] ?? "";
    return parts.length === 1 && GITHUB_LOGIN.test(login) && !GITHUB_RESERVED.has(login.toLowerCase()) ? "github" : "other";
  }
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
