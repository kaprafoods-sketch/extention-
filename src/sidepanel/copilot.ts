/**
 * The Copilot tab: a chat about the chosen job role, and about the profile on screen when it has
 * been screened. Replies are shown as plain text with their line breaks; nothing the server sends
 * is ever inserted as HTML. The transcript is kept in memory, per role, for this panel session
 * only: nothing from the chat is written to storage.
 */
import { api } from "../shared/api";
import { COPILOT_MESSAGE_MAX, type FormValues } from "../shared/fields";
import { copilotBody, parseCopilotReply, prepareMessage, usageLine, type CopilotUsage } from "../shared/copilot";
import { clear, fill, h } from "./dom";
import type { RoleBar } from "./roles";

export interface CopilotHost {
  token: string;
  onUnpaired: (message: string) => void;
  /** The screening showing on the capture screen for the chosen role, if any. */
  screening(): { screeningId: string; label: string } | null;
  /** The form's values, so the candidate's personal details can be kept out of a message. */
  values(): FormValues;
}

type Msg = { from: "me" | "copilot" | "error"; text: string; note?: string };

export class CopilotView {
  readonly el = h("section", { class: "copilot", "aria-label": "Copilot" });
  /** Transcripts by role id. Memory only. */
  private transcripts = new Map<string, Msg[]>();
  private usage: CopilotUsage | null = null;
  private waiting: string | null = null;
  private blockedUntil = 0;
  private tick = 0;
  /** The screening the recruiter detached from the chat. */
  private detached: string | null = null;
  private offRoles: () => void;
  private disposed = false;
  private log = h("div", { class: "cp-log", role: "log", "aria-live": "polite" });
  private chipBox = h("div", { class: "cp-chip-box" });
  private status = h("div", { class: "cp-status" });
  private input = h("textarea", {
    class: "cp-input", rows: 3, maxLength: COPILOT_MESSAGE_MAX, placeholder: "Ask about this role or profile. Enter sends, Shift+Enter adds a line.",
    "aria-label": "Message to Copilot",
    onkeydown: (e: KeyboardEvent) => {
      if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing) { e.preventDefault(); void this.send(); }
    },
    oninput: () => this.renderStatus(),
  });
  private sendBtn = h("button", { type: "button", class: "btn primary small cp-send", onclick: () => void this.send() }, "Send");
  private foot = h("div", { class: "cp-foot" }, this.chipBox, this.input, h("div", { class: "cp-actions" }, this.status, this.sendBtn));
  private top = h("div", { class: "cp-top" });

  constructor(private host: CopilotHost, private roles: RoleBar) {
    this.el.append(this.top, this.log, this.foot);
    this.offRoles = roles.subscribe(() => this.render());
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.tick);
    this.offRoles();
  }

  /** The tab was opened: show where things stand now (role, screening). */
  shown(): void {
    this.render();
    if (this.roles.chosen && !this.input.disabled) this.input.focus();
  }

  private roleId(): string | null {
    return this.roles.chosen?.id ?? null;
  }

  private attachedScreening(): { screeningId: string; label: string } | null {
    const s = this.host.screening();
    return s && s.screeningId !== this.detached ? s : null;
  }

  // ---- sending ----------------------------------------------------------------------------

  private async send(): Promise<void> {
    const roleId = this.roleId();
    if (!roleId || this.waiting || Date.now() < this.blockedUntil) return;
    const typed = this.input.value;
    if (!typed.trim()) return;
    const { message, changed } = prepareMessage(typed, this.host.values());
    const screening = this.attachedScreening();
    const list = this.transcript(roleId);
    const mine: Msg = { from: "me", text: message, note: changed ? "Personal details were left out of this message." : undefined };
    list.push(mine);
    this.input.value = "";
    this.waiting = roleId;
    this.render();

    const res = await api.copilotChat(this.host.token, copilotBody(roleId, message, screening?.screeningId ?? null));
    if (this.disposed) return;
    this.waiting = null;
    if (!res.ok) {
      if (res.unpaired) return this.host.onUnpaired(res.message);
      if (res.status === 404) {
        list.push({ from: "error", text: "This role is no longer open to you. Pick another role." });
        this.roles.roleGone(roleId);
      } else {
        if (res.status === 429) this.block(res.retryAfter ?? 60);
        // Nothing was answered: the message leaves the transcript and goes back to the box to try again.
        if (list.at(-1) === mine) list.pop();
        list.push({ from: "error", text: res.message });
        if (!this.input.value && this.roleId() === roleId) this.input.value = typed;
      }
      return this.render();
    }
    const reply = parseCopilotReply(res.data);
    if (!reply) list.push({ from: "error", text: "Copilot sent an answer the panel cannot read. Try again." });
    else {
      list.push({ from: "copilot", text: reply.reply });
      if (reply.usage) this.usage = reply.usage;
    }
    this.render();
    if (this.roleId() === roleId) this.input.focus();
  }

  private block(seconds: number): void {
    this.blockedUntil = Date.now() + seconds * 1000;
    clearInterval(this.tick);
    this.tick = window.setInterval(() => {
      if (Date.now() >= this.blockedUntil) clearInterval(this.tick);
      this.renderStatus();
    }, 1000);
  }

  private async clearChat(): Promise<void> {
    const roleId = this.roleId();
    if (!roleId || this.waiting) return;
    const res = await api.copilotClear(this.host.token, roleId);
    if (this.disposed) return;
    if (!res.ok) {
      if (res.unpaired) return this.host.onUnpaired(res.message);
      if (res.status === 404) { this.roles.roleGone(roleId); return; }
      if (res.status === 429) this.block(res.retryAfter ?? 60);
      this.transcript(roleId).push({ from: "error", text: res.message });
      return this.render();
    }
    this.transcripts.set(roleId, []);
    this.render();
  }

  private transcript(roleId: string): Msg[] {
    let list = this.transcripts.get(roleId);
    if (!list) this.transcripts.set(roleId, (list = []));
    return list;
  }

  // ---- layout -----------------------------------------------------------------------------

  private render(): void {
    if (this.disposed) return;
    const role = this.roles.chosen;
    if (!role) {
      fill(this.top, h("div", { class: "cp-empty" },
        h("p", {}, "Copilot answers questions about a job role. Pick the role first."),
        h("button", { type: "button", class: "btn secondary small", onclick: () => this.roles.openPicker() }, "Choose role")));
      clear(this.log);
      this.foot.hidden = true;
      return;
    }
    this.foot.hidden = false;
    fill(this.top, h("div", { class: "cp-head" },
      h("span", { class: "muted" }, `About ${role.jobCode || role.title}`),
      this.usage ? h("span", { class: "cp-usage", title: "Copilot messages used this hour" }, usageLine(this.usage)) : null,
      h("button", { type: "button", class: "btn link cp-clear", disabled: !!this.waiting, onclick: () => void this.clearChat() }, "Clear chat")));

    const msgs = this.transcripts.get(role.id) ?? [];
    fill(this.log,
      msgs.length ? null : h("p", { class: "muted cp-hint" }, "Ask what to probe on the call, how this profile compares with the must-haves, or how to tune the search string."),
      ...msgs.map((m) => h("div", { class: `cp-msg ${m.from}` },
        // textContent with white-space: pre-wrap keeps line breaks and never reads HTML.
        h("div", { class: "cp-text" }, m.text),
        m.note ? h("div", { class: "muted cp-note" }, m.note) : null)),
      this.waiting === role.id ? h("div", { class: "cp-msg copilot waiting", role: "status" }, "Copilot is thinking…") : null);
    this.log.scrollTop = this.log.scrollHeight;

    const s = this.host.screening();
    const attached = this.attachedScreening();
    fill(this.chipBox,
      attached ? h("span", { class: "cp-chip", title: `Screening ${attached.label} goes with your messages` }, "This profile",
        h("button", { type: "button", class: "cp-chip-x", "aria-label": "Detach this profile", onclick: () => { this.detached = attached.screeningId; this.render(); } }, "×"))
        : s ? h("button", { type: "button", class: "btn link", onclick: () => { this.detached = null; this.render(); } }, "Attach this profile") : null);
    this.renderStatus();
  }

  private renderStatus(): void {
    const left = Math.ceil((this.blockedUntil - Date.now()) / 1000);
    const busy = !!this.waiting;
    this.input.disabled = busy;
    this.sendBtn.disabled = busy || left > 0 || !this.input.value.trim();
    const n = this.input.value.length;
    fill(this.status,
      left > 0 ? h("span", { class: "countdown" }, `Try again in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`)
        : n > COPILOT_MESSAGE_MAX - 200 ? h("span", { class: "muted" }, `${n} / ${COPILOT_MESSAGE_MAX}`) : null);
  }
}
