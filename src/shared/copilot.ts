/**
 * Copilot chat (API v2: POST and DELETE /ext/copilot/chat). Pure logic for the panel's Copilot tab.
 * The conversation lives on the server per role; the panel keeps its copy in memory only.
 */
import { COPILOT_MESSAGE_MAX, type FormValues } from "./fields";
import { redactPersonal } from "./screening";

export interface CopilotUsage { used: number; limit: number; resetsAt: string }
export interface CopilotReply { reply: string; usage: CopilotUsage | null }

export interface CopilotBody { jobRoleId: string; screeningId?: string; message: string }

/** The reply from `data`, or null when there is no reply text. Usage is optional. */
export function parseCopilotReply(data: unknown): CopilotReply | null {
  if (!data || typeof data !== "object") return null;
  const o = data as Record<string, unknown>;
  const reply = typeof o.reply === "string" ? o.reply.replace(/\r\n?/g, "\n").trim() : "";
  if (!reply) return null;
  const u = o.usage && typeof o.usage === "object" ? (o.usage as Record<string, unknown>) : null;
  const used = Number(u?.used);
  const limit = Number(u?.limit);
  const usage = u && Number.isInteger(used) && Number.isInteger(limit) && used >= 0 && limit > 0
    ? { used, limit, resetsAt: typeof u.resetsAt === "string" ? u.resetsAt : "" } : null;
  return { reply, usage };
}

/** "4 of 40 this hour". */
export function usageLine(u: CopilotUsage): string {
  return `${u.used} of ${u.limit} this hour`;
}

/**
 * The message as it is sent: the candidate's personal details blanked out (Copilot never gets
 * them), trimmed, at most COPILOT_MESSAGE_MAX characters. `changed` says whether anything was
 * blanked, so the panel can tell the recruiter.
 */
export function prepareMessage(text: string, values: FormValues): { message: string; changed: boolean } {
  const trimmed = text.trim().slice(0, COPILOT_MESSAGE_MAX);
  const message = redactPersonal(trimmed, values).slice(0, COPILOT_MESSAGE_MAX);
  return { message, changed: message !== trimmed };
}

export function copilotBody(jobRoleId: string, message: string, screeningId: string | null): CopilotBody {
  return { jobRoleId, ...(screeningId ? { screeningId } : {}), message };
}
