/** Everything the extension keeps in chrome.storage.local. */
import type { PairedUser } from "./api";
import type { FormValues, Platform } from "./fields";
import { parseChosen, type ChosenRole } from "./roles";
import type { StoredVerdict } from "./screening";

export interface Auth { token: string; user: PairedUser }
export type FieldSource = "page" | "cv" | "typed";

export interface Draft {
  profileUrl: string;
  platform: Platform;
  values: FormValues;
  sources: Record<string, FieldSource>;
  /** The PDF itself is not stored; this tells the recruiter to attach it again. */
  hadCv: boolean;
  updatedAt: number;
  /** Screening verdicts for this page, by job role id. A verdict is never shown on another page or role. */
  verdicts?: Record<string, StoredVerdict>;
  /** The profile in team reports (activity.ts). Kept so a reopened draft counts as the same one. */
  profileKey?: string;
}

const AUTH_KEY = "auth";
const DRAFTS_KEY = "drafts";
const MAX_DRAFTS = 20;

export async function getAuth(): Promise<Auth | null> {
  const r = await chrome.storage.local.get(AUTH_KEY);
  const a = r[AUTH_KEY] as Auth | undefined;
  return a?.token ? a : null;
}
export const setAuth = (auth: Auth) => chrome.storage.local.set({ [AUTH_KEY]: auth });
export const clearAuth = () => chrome.storage.local.remove(AUTH_KEY);

/**
 * Drafts are read once and then kept in memory, so a save is a single write that is sent
 * straight away. That matters when the panel is closing: there is no time for a read first.
 */
let cache: Promise<Record<string, Draft>> | null = null;
let loaded: Record<string, Draft> | null = null;

function allDrafts(): Promise<Record<string, Draft>> {
  cache ??= chrome.storage.local.get(DRAFTS_KEY).then((r) => {
    loaded = (r[DRAFTS_KEY] as Record<string, Draft> | undefined) ?? {};
    return loaded;
  });
  return cache;
}

function write(drafts: Record<string, Draft>): Promise<void> {
  const keep = Object.entries(drafts).sort((a, b) => b[1].updatedAt - a[1].updatedAt).slice(0, MAX_DRAFTS);
  for (const k of Object.keys(drafts)) delete drafts[k];
  Object.assign(drafts, Object.fromEntries(keep));
  return chrome.storage.local.set({ [DRAFTS_KEY]: drafts });
}

export async function getDraft(key: string): Promise<Draft | null> {
  return (await allDrafts())[key] ?? null;
}

export function saveDraft(key: string, draft: Draft): Promise<void> {
  if (loaded) { loaded[key] = draft; return write(loaded); }
  return allDrafts().then((d) => { d[key] = draft; return write(d); });
}

export function deleteDraft(key: string): Promise<void> {
  const remove = (d: Record<string, Draft>) => {
    if (!(key in d)) return Promise.resolve();
    delete d[key];
    return write(d);
  };
  return loaded ? remove(loaded) : allDrafts().then(remove);
}

// ---- today's captures (shown on the Saved screen and in the header) ------------------------

const TODAY_KEY = "savedToday";

export async function getTodayLog(): Promise<import("./review").TodayEntry[]> {
  const r = await chrome.storage.local.get(TODAY_KEY);
  return (r[TODAY_KEY] as import("./review").TodayEntry[] | undefined) ?? [];
}

/** Adds one saved candidate. Only the last 200 are kept; the screen shows today's. */
export async function addTodayEntry(e: import("./review").TodayEntry): Promise<void> {
  const all = [e, ...(await getTodayLog())].slice(0, 200);
  await chrome.storage.local.set({ [TODAY_KEY]: all });
}

// ---- the job role the recruiter is working on (v2) ---------------------------------------

const ROLE_KEY = "jobRole";

/** The chosen role: id, title and job code only. It survives page changes and restarts. */
export async function getChosenRole(): Promise<ChosenRole | null> {
  const r = await chrome.storage.local.get(ROLE_KEY);
  return parseChosen(r[ROLE_KEY]);
}
export const setChosenRole = (role: ChosenRole) => chrome.storage.local.set({ [ROLE_KEY]: role });
export const clearChosenRole = () => chrome.storage.local.remove(ROLE_KEY);
