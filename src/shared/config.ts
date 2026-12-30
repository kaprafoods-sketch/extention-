/** Build-time config. Override with VITE_API_BASE / VITE_PORTAL_BASE (e.g. for staging). */
export const API_BASE: string = (import.meta.env?.VITE_API_BASE || "https://api.uhire.in").replace(/\/+$/, "");
export const PORTAL_BASE: string = (import.meta.env?.VITE_PORTAL_BASE || "https://portal.uhire.in").replace(/\/+$/, "");

/**
 * The API accepts PDFs up to 7 MB but caps the JSON body at 10 MB. Base64 adds a third,
 * and capture also carries the form and the parsed CV, so we stop a little short of 7 MB.
 */
export const PDF_MIN_BYTES = 500;
export const PDF_MAX_BYTES = Math.floor(6.5 * 1024 * 1024);
export const BODY_MAX_BYTES = Math.floor(9.8 * 1024 * 1024);

export const EMAIL_CHECK_DEBOUNCE_MS = 400;
/** The Copilot tab. Off: the Uhire backend has no Copilot endpoints. Build with VITE_COPILOT=on to show it. */
export const COPILOT_ENABLED: boolean = import.meta.env?.VITE_COPILOT === "on";
/** How long a Copy button says "Copied". */
export const COPIED_MS = 2000;
