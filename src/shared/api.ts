/** Client for the Uhire Capture API. Every response shares one envelope; `success` is read first. */
import { API_BASE } from "./config";
import { ROLE_LIST_LIMIT, type Platform } from "./fields";
import type { ActivityTags, ProfileView } from "./activity";
import type { ParsedCv } from "./normalize";
import type { PdfFile } from "./pdf";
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

export interface CaptureBody extends ActivityTags {
  platform: Platform;
  profileUrl: string;
  captured: Captured;
  fieldSources?: Record<string, "page" | "cv" | "typed">;
  /** The CV: the file itself, or the id of a direct upload. */
  resumePdfBase64?: string;
  resumeFileId?: string;
  resumeFilename?: string;
  resumeParsedData?: ParsedCv;
}

export interface CaptureSaved { userId: string; path: string; resumeAttached: boolean }
export interface ExistsResult { exists: boolean; path?: string }
export interface ParseResult { parsedTextChars?: number; parsed: ParsedCv }

const GENERIC = "Something went wrong, try again";
const SHORT_TIMEOUT = 30_000;
/** AI calls and saves. The server asks for at least 180 seconds. */
const LONG_TIMEOUT = 200_000;
const UPLOAD_TIMEOUT = 90_000;
/** An uploaded CV is used again for a day, then uploaded afresh. */
const UPLOAD_REUSE_MS = 24 * 60 * 60 * 1000;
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

  // The timer covers the body too: on a long AI call the server sends the status and then spaces
  // early, and the answer itself only at the end.
  let res: Response;
  let text: string;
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
    text = await res.text();
  } catch (e) {
    if (opts.signal?.aborted) return fail(0, "Cancelled");
    const timedOut = e instanceof DOMException && e.name === "TimeoutError";
    return fail(0, timedOut ? "Uhire took too long to respond. Try again." : "Could not reach Uhire. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }

  let env: Record<string, unknown> | null = null;
  try {
    const json: unknown = JSON.parse(text);
    if (json && typeof json === "object") env = json as Record<string, unknown>;
  } catch { /* not JSON, e.g. a gateway error page */ }

  const data = env && typeof env.data === "object" && env.data !== null ? (env.data as Record<string, unknown>) : {};
  const message = env && typeof env.message === "string" ? env.message : "";

  // A late AI failure is a 200 with success false, so the status alone never means success.
  if (env?.success === true && res.ok) return { ok: true, status: res.status, message, data: data as T };
  if (res.status === 413) return fail(413, "This is too large to send. Try a smaller CV file.", {}, !env);
  // 5xx text is for engineers, except a 502, which older servers use for an AI failure with a
  // message for the recruiter. Any other message is shown as it is.
  const shown = res.status >= 500 && res.status !== 502 ? GENERIC : message || GENERIC;
  return fail(res.status, shown, data, !env);
}

export type CvRef = { resumeFileId: string } | { resumePdfBase64: string };

/**
 * How a CV goes to parse-cv, screen and capture: uploaded once straight to storage, then sent as its id.
 * Any failure on the way falls back to sending the file in the request, so an upload problem never
 * stops a capture.
 */
export async function sendCv(token: string, pdf: PdfFile): Promise<CvRef> {
  const inline = { resumePdfBase64: pdf.base64 };
  if (pdf.noUpload) return inline;
  if (pdf.upload && Date.now() - pdf.upload.at <= UPLOAD_REUSE_MS) return { resumeFileId: pdf.upload.fileId };
  pdf.upload = undefined;
  try {
    const res = await call<{ uploadUrl?: string; fileId?: string }>("/api/v1/ext/cv-upload-url", {
      method: "POST", token, body: { filename: pdf.name, size: pdf.bytes },
    });
    if (!res.ok || !res.data.uploadUrl || !res.data.fileId) return inline;
    const put = await fetch(res.data.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/pdf" },
      body: Uint8Array.from(atob(pdf.base64), (c) => c.charCodeAt(0)),
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT),
    });
    if (!put.ok) return inline;
    pdf.upload = { fileId: res.data.fileId, at: Date.now() };
    return { resumeFileId: res.data.fileId };
  } catch {
    return inline;
  }
}

/** After a 400 to a request that used the upload, the next try sends the file itself. */
export function afterCvSend(pdf: PdfFile, res: ApiResult<unknown>): void {
  if (!res.ok && res.status === 400 && pdf.upload) { pdf.upload = undefined; pdf.noUpload = true; }
}

export const api = {
  pair: (code: string, deviceInfo: string) =>
    call<{ token: string; user: PairedUser }>("/api/v1/ext/pair", {
      method: "POST",
      body: { code: code.replace(/\s+/g, "").toUpperCase(), deviceInfo: deviceInfo.slice(0, 300) },
    }),

  me: (token: string) => call<PairedUser>("/api/v1/ext/me", { token }),

  candidateExists: (token: string, email: string, signal?: AbortSignal, tags: ActivityTags = {}) =>
    call<ExistsResult>(`/api/v1/ext/candidate-exists?${new URLSearchParams({ email, ...tags })}`, { token, signal }),

  /** Profiles opened, for the team reports. Used by ActivityLog only. */
  recordViews: (token: string, views: ProfileView[]) =>
    call<unknown>("/api/v1/ext/profile-views", { method: "POST", token, body: { views } }),

  parseCv: (token: string, cv: CvRef, resumeFilename?: string) =>
    call<ParseResult>("/api/v1/ext/parse-cv", {
      method: "POST", token, timeoutMs: LONG_TIMEOUT,
      body: { ...cv, ...(resumeFilename ? { resumeFilename: resumeFilename.slice(0, 150) } : {}) },
    }),

  capture: (token: string, body: CaptureBody) =>
    call<CaptureSaved>("/api/v1/ext/capture", { method: "POST", token, timeoutMs: LONG_TIMEOUT, body }),

  // ---- v2 -------------------------------------------------------------------------------

  /** Active roles assigned to the recruiter. Read with parseRoleList. */
  listJobRoles: (token: string, signal?: AbortSignal) =>
    call<unknown>(`/api/v1/ext/job-roles?limit=${ROLE_LIST_LIMIT}`, { token, signal }),

  /** One role in full. 404 "Job role not found" when it is gone or no longer assigned. Read with parseRole. */
  getJobRole: (token: string, id: string, signal?: AbortSignal) =>
    call<unknown>(`/api/v1/ext/job-roles/${encodeURIComponent(id)}`, { token, signal }),

  /**
   * Quick screen: the attached CV against a role, scored by the portal's own AI screening. The
   * server keeps the result per CV file and role, and returns it again for free. Read with parseVerdict.
   */
  screen: (token: string, body: ScreenBody, signal?: AbortSignal) =>
    call<unknown>("/api/v1/ext/screen", { method: "POST", token, timeoutMs: LONG_TIMEOUT, body, signal }),

  /** One Copilot message about a role (and a screening, when attached). Read with parseCopilotReply. */
  copilotChat: (token: string, body: CopilotBody, signal?: AbortSignal) =>
    call<unknown>("/api/v1/ext/copilot/chat", { method: "POST", token, timeoutMs: COPILOT_TIMEOUT, body, signal }),

  /** Clears the Copilot conversation for a role on the server. */
  copilotClear: (token: string, jobRoleId: string) =>
    call<unknown>(`/api/v1/ext/copilot/chat?jobRoleId=${encodeURIComponent(jobRoleId)}`, { method: "DELETE", token }),
};
