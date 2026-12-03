/**
 * Pages the panel can read. Each origin is an optional host permission in the manifest
 * (vite.config.ts reads this list), asked for the first time the recruiter clicks Read this page.
 * No import.meta here: the Vite config imports this file.
 */
export const READABLE_ORIGINS = ["https://resdex.naukri.com/*"] as const;

/** The permission pattern that covers this URL, or null if the panel cannot read it. */
export function readableOrigin(url: string): string | null {
  let host: string;
  try { const u = new URL(url); if (u.protocol !== "https:") return null; host = u.hostname.toLowerCase(); } catch { return null; }
  return READABLE_ORIGINS.find((o) => new URL(o.replace("/*", "/")).hostname === host) ?? null;
}
