/**
 * Pages the panel can read. Each origin is an optional host permission in the manifest
 * (vite.config.ts reads this list), asked for the first time the recruiter clicks Read this page.
 * No import.meta here: the Vite config imports this file.
 *
 * Resdex lives on resdex.naukri.com, on other naukri.com hosts under a resdex or recruiter path,
 * and on resdex.com.
 */
export const READABLE_ORIGINS = ["https://*.naukri.com/*", "https://*.resdex.com/*"] as const;

const within = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

/** The permission pattern that covers this URL, or null if the panel cannot read it. */
export function readableOrigin(url: string): string | null {
  let u: URL;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase();
  if (within(host, "resdex.com")) return READABLE_ORIGINS[1];
  if (within(host, "naukri.com") && (host.startsWith("resdex.") || /resdex|recruit/i.test(u.pathname))) return READABLE_ORIGINS[0];
  return null;
}
