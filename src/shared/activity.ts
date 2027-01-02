/**
 * Team reports: which profiles this recruiter opened, and for which job role. Uhire counts Quick
 * screens and saves from those requests themselves; this adds the two things it cannot see, a
 * profile being opened and the role it was opened for.
 *
 * Nothing is recorded until the recruiter agrees to ACTIVITY_NOTICE. The Chrome Web Store asks for
 * that click, inside the extension, before such data is collected. A profile is named
 * only by `profileKey`, a hash, so no name, email or page address is sent for this.
 */
import { api, type ApiResult } from "./api";
import type { FormValues } from "./fields";
import { endpointMissing } from "./roles";

export const ACTIVITY_NOTICE =
  "For team reports, Uhire records the Naukri and Resdex profiles you open with this panel, Quick screen and save, with the job role and time. Your manager can see these counts. It does not record your other browsing.";

/** Goes with an email check, a Quick screen and a save, so all of them count on one profile. */
export interface ActivityTags { profileKey?: string; jobRoleId?: string }

export interface ProfileView { profileKey: string; jobRoleId: string | null; openedAt: string }

const AGREED_KEY = "activityAgreed";
const QUEUE_KEY = "profileViews";
export const QUEUE_MAX = 500;
/** The most one request carries. */
export const BATCH_MAX = 100;
/** Older views are dropped: the server takes the last three days. */
export const KEEP_MS = 3 * 24 * 60 * 60 * 1000;

export const hasAgreed = async (): Promise<boolean> => (await chrome.storage.local.get(AGREED_KEY))[AGREED_KEY] === true;
export const setAgreed = () => chrome.storage.local.set({ [AGREED_KEY]: true });
/** On unpairing: the next recruiter on this browser is asked again, and never sends this one's views. */
export const clearActivity = () => chrome.storage.local.remove([AGREED_KEY, QUEUE_KEY]);

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

/** A key for a form that no profile page names (a CV dropped in, a LinkedIn page). */
export const newProfileKey = () => hex(crypto.getRandomValues(new Uint8Array(32)));

/**
 * The same profile gets the same key each time it is opened. Made from what Naukri always shows:
 * the page address changes from search to search, and the email is often hidden. Null without a name.
 */
export async function pageProfileKey(v: FormValues): Promise<string | null> {
  const norm = (k: string) => String(v[k] ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const name = [norm("firstName"), norm("lastName")].filter(Boolean).join(" ");
  if (!name) return null;
  const s = ["naukri", name, norm("currentCompany"), norm("currentDesignation"), norm("totalExperienceMonths")].join("|");
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))));
}

const readQueue = async (): Promise<ProfileView[]> => {
  const q = (await chrome.storage.local.get(QUEUE_KEY))[QUEUE_KEY];
  return Array.isArray(q) ? (q as ProfileView[]) : [];
};
const idOf = (v: ProfileView) => `${v.profileKey}|${v.jobRoleId}|${v.openedAt}`;

/**
 * Keeps opened profiles in storage until Uhire has them, so a lost connection or a closed panel
 * loses nothing. It never shows an error and never holds up the capture.
 */
export class ActivityLog {
  private work: Promise<void> = Promise.resolve();
  /** The server has no endpoint for this yet: views wait, and the next panel start tries again. */
  private missing = false;

  constructor(private token: string, private send: (token: string, views: ProfileView[]) => Promise<ApiResult<unknown>> = api.recordViews) {}

  /** Adds a view (when given) and sends what is waiting. One at a time, so no write is lost. */
  record(view?: ProfileView): Promise<void> {
    this.work = this.work.then(() => this.run(view)).catch(() => {});
    return this.work;
  }

  private async run(view?: ProfileView): Promise<void> {
    const oldest = Date.now() - KEEP_MS;
    const queue = [...(await readQueue()), ...(view ? [view] : [])].filter((v) => Date.parse(v.openedAt) > oldest).slice(-QUEUE_MAX);
    await chrome.storage.local.set({ [QUEUE_KEY]: queue });
    while (!this.missing) {
      const batch = (await readQueue()).slice(0, BATCH_MAX);
      if (!batch.length) return;
      const res = await this.send(this.token, batch);
      if (!res.ok) {
        this.missing = endpointMissing(res);
        // A refused batch would block the rest for good. Anything else is tried again later.
        if (res.status !== 400) return;
      }
      const sent = new Set(batch.map(idOf));
      await chrome.storage.local.set({ [QUEUE_KEY]: (await readQueue()).filter((v) => !sent.has(idOf(v))) });
    }
  }
}
