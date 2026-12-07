/** Client for the Uhire Capture API. Every response shares one envelope; `success` is read first. */
import { API_BASE } from "./config";
import { ROLE_LIST_LIMIT, ROLE_LIST_LIMIT_MAX, type Platform } from "./fields";
import type { ParsedCv } from "./normalize";
import type { ScreenBody } from "./screening";
import type { CopilotBody } from "./copilot";
import type { Captured } from "./validate";

export interface PairedUser { fullName: string; email: string }

export type ApiResult<T> =
  | { ok: true; status: number; message: string; data: T }
  | {
      ok: false;
      status: number;          // 0 = never reached the server
      message: string;
      data: Record<string, unknown>;
      unpaired: boolean;       // token is dead: clear it and show pairing
      /** The response had no JSON envelope (a gateway page, or a server without the endpoint). */
      noEnvelope: boolean;
      /** 429: seconds until the recruiter can try again, from `data.retryAfter`. */
      retryAfter?: number;
    };

export interface CaptureBody {
  platform: Platform;
  profileUrl: string;
  captured: Captured;
  fieldSources?: Record<string, "page" | "cv" | "typed">;
  resumePdfBase64?: string;
  resumeFilename?: string;
  resumeParsedData?: ParsedCv;
}

export interface CaptureSaved { userId: string; path: string; resumeAttached: boolean }
export interface ExistsResult { exists: boolean; path?: string }
export interface ParseResult { parsedTextChars?: number; parsed: ParsedCv }

const GENERIC = "Something went wrong, try again";
const SHORT_TIMEOUT = 30_000;
const LONG_TIMEOUT = 150_000;   // AI parsing and PDF uploads
const SCREEN_TIMEOUT = 150_000;
const COPILOT_TIMEOUT = 90_000;

interface CallOpts { method?: "GET" | "POST" | "DELETE"; token?: string | null; body?: unknown; timeoutMs?: number; signal?: AbortSignal }

async function call<T>(path: string, opts: CallOpts = {}): Promise<ApiResult<T>> {
  const fail = (status: number, message: string, data: Record<string, unknown> = {}, noEnvelope = false): ApiResult<T> => {
    const wait = status === 429 ? Number(data.retryAfter) : NaN;
    return { ok: false, status, message, data, unpaired: status === 401, noEnvelope,
      ...(Number.isFinite(wait) && wait >= 0 ? { retryAfter: Math.ceil(wait) } : {}) };
  };

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new DOMException("timeout", "TimeoutError")), opts.timeoutMs ?? SHORT_TIMEOUT);
  opts.signal?.addEventListener("abort", () => ctrl.abort(opts.signal!.reason), { once: true });

  let res: Response;
  try {
    res = await fetch(API_BASE + path, {
      method: opts.method ?? "GET",
      headers: {
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: ctrl.signal,
    });
  } catch (e) {
    if (opts.signal?.aborted) return fail(0, "Cancelled");
    const timedOut = e instanceof DOMException && e.name === "TimeoutError";
    return fail(0, timedOut ? "Uhire took too long to respond. Try again." : "Could not reach Uhire. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }

  let env: Record<string, unknown> | null = null;
  try {
    const json: unknown = await res.json();
    if (json && typeof json === "object") env = json as Record<string, unknown>;
  } catch { /* not JSON, e.g. a gateway error page */ }

  const data = env && typeof env.data === "object" && env.data !== null ? (env.data as Record<string, unknown>) : {};
  const message = env && typeof env.message === "string" ? env.message : "";

  if (env?.success === true && res.ok) return { ok: true, status: res.status, message, data: data as T };
  if (res.status === 413) return fail(413, "This is too large to send. Try a smaller CV file.", {}, !env);
  // 5xx text is for engineers, except the 502 from CV parsing, screening and Copilot, which is
  // written for the recruiter. A 429 message is shown as it is.
  const text = res.status >= 500 && res.status !== 502 ? GENERIC : message || GENERIC;
  return fail(res.status, text, data, !env);
}

export const api = {
  pair: (code: string, deviceInfo: string) =>
    call<{ token: string; user: PairedUser }>("/api/v1/ext/pair", {
      method: "POST",
      body: { code: code.replace(/\s+/g, "").toUpperCase(), deviceInfo: deviceInfo.slice(0, 300) },
    }),

  me: (token: string) => call<PairedUser>("/api/v1/ext/me", { token }),

  candidateExists: (token: string, email: string, signal?: AbortSignal) =>
    call<ExistsResult>(`/api/v1/ext/candidate-exists?email=${encodeURIComponent(email)}`, { token, signal }),

  parseCv: (token: string, resumePdfBase64: string, resumeFilename?: string) =>
    call<ParseResult>("/api/v1/ext/parse-cv", {
      method: "POST", token, timeoutMs: LONG_TIMEOUT,
      body: { resumePdfBase64, ...(resumeFilename ? { resumeFilename: resumeFilename.slice(0, 150) } : {}) },
    }),

  capture: (token: string, body: CaptureBody) =>
    call<CaptureSaved>("/api/v1/ext/capture", { method: "POST", token, timeoutMs: LONG_TIMEOUT, body }),

  // ---- v2 -------------------------------------------------------------------------------

  /** Roles assigned to the recruiter. `q` matches title, job code and client name. Read with parseRoleList. */
  listJobRoles: (token: string, q: string, signal?: AbortSignal, limit = ROLE_LIST_LIMIT) =>
    call<unknown>(`/api/v1/ext/job-roles?q=${encodeURIComponent(q.trim())}&limit=${Math.min(Math.max(1, Math.floor(limit)), ROLE_LIST_LIMIT_MAX)}`, { token, signal }),

  /** One role in full. 404 "Job role not found" when it is gone or no longer assigned. Read with parseRole. */
  getJobRole: (token: string, id: string, signal?: AbortSignal) =>
    call<unknown>(`/api/v1/ext/job-roles/${encodeURIComponent(id)}`, { token, signal }),

  /**
   * Screens the profile against a role. The body comes from buildScreenBody, which keeps personal
   * details out. Read the answer with parseVerdict. 400 and 502 messages are for the recruiter.
   */
  screen: (token: string, body: ScreenBody, signal?: AbortSignal) =>
    call<unknown>("/api/v1/ext/screen", { method: "POST", token, timeoutMs: SCREEN_TIMEOUT, body, signal }),

  /** One Copilot message about a role (and a screening, when attached). Read with parseCopilotReply. */
  copilotChat: (token: string, body: CopilotBody, signal?: AbortSignal) =>
    call<unknown>("/api/v1/ext/copilot/chat", { method: "POST", token, timeoutMs: COPILOT_TIMEOUT, body, signal }),

  /** Clears the Copilot conversation for a role on the server. */
  copilotClear: (token: string, jobRoleId: string) =>
    call<unknown>(`/api/v1/ext/copilot/chat?jobRoleId=${encodeURIComponent(jobRoleId)}`, { method: "DELETE", token }),
};
