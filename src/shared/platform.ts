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

/** Query keys that name the candidate on Naukri and Resdex. Everything else is search session. */
const ID_PARAMS = ["uresid", "resid", "resId", "uniqId", "profileId", "uname"];
const PROFILE_URL_MAX = 500;

/**
 * The profile link to store with the candidate. Resdex links carry the search that found the
 * candidate (search ids, result index), which expires, and can run past the API's 500 characters.
 * This keeps the page path and only the parameters that name the candidate, and never cuts a
 * value in half: if even that is too long, the query is dropped (the Naukri ID is sent in its own
 * field anyway).
 */
export function stableProfileUrl(url: string): string {
  let u: URL;
  try { u = new URL(url); } catch { return url.length <= PROFILE_URL_MAX ? url : ""; }
  u.hash = "";
  const naukri = /(^|\.)(naukri|resdex)\.com$/i.test(u.hostname);
  if (naukri) {
    const keep = new URLSearchParams();
    for (const [k, v] of u.searchParams) if (ID_PARAMS.some((p) => p.toLowerCase() === k.toLowerCase())) keep.append(k, v);
    u.search = keep.toString();
  }
  const full = u.toString();
  if (full.length <= PROFILE_URL_MAX) return full;
  u.search = "";
  const bare = u.toString();
  return bare.length <= PROFILE_URL_MAX ? bare : u.origin + "/";
}
