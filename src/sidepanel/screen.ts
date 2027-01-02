/**
 * Quick screen on the capture screen: the button, its states, and the result card. It runs only
 * when the recruiter clicks it, needs a job role and an attached CV, only reads the form (the
 * recruiter's own "Add to remarks" click is the one exception) and never blocks Save.
 *
 * A result belongs to one page and one role. It is kept in that page's draft under the role's id,
 * shown only while both still match, and a response that arrives after either changed is dropped.
 */
import { afterCvSend, api, sendCv } from "../shared/api";
import { FIELD_BY_KEY, SCREEN_SCORE_MAX, type FormValues } from "../shared/fields";
import type { PdfFile } from "../shared/pdf";
import { endpointMissing } from "../shared/roles";
import {
  addToRemarks, buildScreenBody, earlierLabel, parseVerdict, readStored, remarksLine, scoreLabel, screenBlocker, screenInputs, type CallQuestion, type StoredVerdict,
} from "../shared/screening";
import { clear, fill, h } from "./dom";
import type { RoleBar } from "./roles";

/** What the capture form gives screening to work with. */
export interface ScreenHost {
  token: string;
  onUnpaired: (message: string) => void;
  /** The draft key of the page the form is for ("" on the Saved screen). */
  pageKey(): string;
  values(): FormValues;
  pdf(): PdfFile | null;
  /** The attached CV is still being read into the form. */
  readingCv(): boolean;
  /** The profile in team reports, once the recruiter has agreed to them. */
  profileKey(): string | undefined;
  /** Writes remarks the way typing does (marked typed, draft saved). */
  setRemarks(text: string): void;
  /** The verdicts changed: keep them in the draft. */
  saveDraft(): void;
}

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string; retry: boolean; roleId: string | null }
  | { kind: "wait"; message: string; until: number; roleId: string | null };

const FIXED_LINE = "Guidance only. It never rejects anyone and never blocks Save.";
const BASIS = "AI score of the CV against the job title, description, must-have skills and locations. Green signals are not scored.";

export class ScreenView {
  readonly el = h("section", { class: "screen", "aria-label": "Quick screen", hidden: true });
  /** This page's verdicts, by role id. Saved with the page's draft. */
  verdicts: Record<string, StoredVerdict> = {};
  private state: State = { kind: "idle" };
  private request: { ctrl: AbortController; key: string; roleId: string } | null = null;
  private tick = 0;
  private remarksMsg: { text: string; bad?: boolean } | null = null;
  private questionsOpen = false;
  private offRoles: (() => void) | null = null;
  private lastRoleId: string | null = null;

  constructor(private host: ScreenHost, private roles: RoleBar | null) {
    this.lastRoleId = roles?.chosen?.id ?? null;
    this.offRoles = roles?.subscribe(() => this.onRoleChange()) ?? null;
  }

  dispose(): void {
    this.request?.ctrl.abort();
    this.request = null;
    clearInterval(this.tick);
    this.offRoles?.();
  }

  /** The form now belongs to another page: its own verdicts, nothing in flight from the last one. */
  pageChanged(verdicts: Record<string, StoredVerdict> | undefined): void {
    this.cancel();
    this.verdicts = readStored(verdicts);
    this.state = { kind: "idle" };
    this.remarksMsg = null;
    this.render();
  }

  private onRoleChange(): void {
    const id = this.roles?.chosen?.id ?? null;
    if (id !== this.lastRoleId) {
      this.lastRoleId = id;
      // The verdict on screen and anything in flight were for the other role.
      this.cancel();
      if ((this.state.kind === "error" || this.state.kind === "wait") && this.state.roleId !== id) this.state = { kind: "idle" };
      if (this.state.kind === "loading") this.state = { kind: "idle" };
      this.remarksMsg = null;
    }
    this.render();
  }

  private cancel(): void {
    this.request?.ctrl.abort();
    this.request = null;
    clearInterval(this.tick);
  }

  /** The verdict for this page and the chosen role, if there is one. */
  private current(): StoredVerdict | null {
    const id = this.roles?.chosen?.id;
    return id ? this.verdicts[id] ?? null : null;
  }

  // ---- screening --------------------------------------------------------------------------

  async screen(): Promise<void> {
    const role = this.roles?.chosen;
    const key = this.host.pageKey();
    if (!role || !key || this.state.kind === "loading") return;
    const values = this.host.values();
    const pdf = this.host.pdf();
    if (!pdf || screenBlocker({ roleChosen: true, hasPdf: true, readingCv: this.host.readingCv() })) return this.render();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.state = { kind: "error", message: "You are offline. Quick screen needs a connection.", retry: true, roleId: role.id };
      return this.render();
    }
    const inputs = screenInputs(pdf);
    this.cancel();
    const req = (this.request = { ctrl: new AbortController(), key, roleId: role.id });
    this.state = { kind: "loading" };
    this.remarksMsg = null;
    this.render();

    const cv = await sendCv(this.host.token, pdf);
    if (this.request !== req || req.ctrl.signal.aborted) return;
    const body = buildScreenBody({ jobRoleId: role.id, values, cv, filename: pdf.name, profileKey: this.host.profileKey() });
    const res = await api.screen(this.host.token, body, req.ctrl.signal);
    afterCvSend(pdf, res);
    // Only the latest request counts, and only while its page and role are still the ones shown.
    if (this.request !== req || req.ctrl.signal.aborted) return;
    this.request = null;
    if (this.host.pageKey() !== req.key || this.roles?.chosen?.id !== req.roleId) { this.state = { kind: "idle" }; return this.render(); }

    if (!res.ok) {
      if (res.unpaired) return this.host.onUnpaired(res.message);
      if (endpointMissing(res)) {
        this.state = { kind: "error", message: "Quick screen is not available on Uhire yet.", retry: false, roleId: req.roleId };
        return this.render();
      }
      if (res.status === 404) {
        this.state = { kind: "error", message: "That role is no longer open to you. Pick another role.", retry: false, roleId: null };
        this.roles?.roleGone(req.roleId);
        return this.render();
      }
      if (res.status === 429) {
        const wait = res.retryAfter ?? 60;
        this.state = { kind: "wait", message: res.message, until: Date.now() + wait * 1000, roleId: req.roleId };
        this.startCountdown();
        return this.render();
      }
      this.state = { kind: "error", message: res.message, retry: true, roleId: req.roleId };
      return this.render();
    }
    const verdict = parseVerdict(res.data);
    if (!verdict) {
      this.state = { kind: "error", message: "Uhire sent a result the panel cannot read. Try again.", retry: true, roleId: req.roleId };
      return this.render();
    }
    this.verdicts[req.roleId] = { verdict, role: { ...role }, inputs };
    this.state = { kind: "idle" };
    this.host.saveDraft();
    this.render();
  }

  private startCountdown(): void {
    clearInterval(this.tick);
    this.tick = window.setInterval(() => {
      if (this.state.kind !== "wait") return clearInterval(this.tick);
      if (Date.now() >= this.state.until) {
        clearInterval(this.tick);
        this.state = { kind: "idle" };
      }
      this.render();
    }, 1000);
  }

  private addToRemarks(s: StoredVerdict): void {
    const max = FIELD_BY_KEY.get("remarks")?.maxLen ?? 2000;
    const res = addToRemarks(String(this.host.values().remarks ?? ""), remarksLine(s.role, s.verdict), max);
    if ("refused" in res) this.remarksMsg = { text: res.refused, bad: true };
    else {
      this.host.setRemarks(res.remarks);
      this.remarksMsg = { text: "Added to Remarks." };
    }
    this.render();
  }

  // ---- layout -----------------------------------------------------------------------------

  /** Redraws from the current form, page and role. The form calls this when anything changes. */
  render(): void {
    const roles = this.roles;
    this.el.hidden = !roles || roles.support !== "yes" || !this.host.pageKey();
    if (this.el.hidden) return clear(this.el);
    const role = roles!.chosen;
    const pdf = this.host.pdf();
    const blocker = screenBlocker({ roleChosen: !!role, hasPdf: !!pdf, readingCv: this.host.readingCv() });
    const stored = this.current();
    const changed = !!stored && !!pdf && stored.inputs !== screenInputs(pdf);
    const st = this.state;

    const head = h("div", { class: "screen-head" }, h("h2", {}, "Quick screen"),
      role ? h("span", { class: "muted" }, role.jobCode || role.title) : null);
    const parts: (HTMLElement | null)[] = [head];

    if (st.kind === "loading") {
      parts.push(h("div", { class: "screen-loading", role: "status", "aria-live": "polite" },
        h("div", { class: "skel w60" }), h("div", { class: "skel w90" }), h("div", { class: "skel w75" }),
        h("span", { class: "muted" }, "Screening the CV…")));
    } else if (stored) {
      parts.push(this.card(stored, changed, blocker));
    }

    if (st.kind === "error") {
      parts.push(h("div", { class: "notice bad", role: "alert" }, st.message, " ",
        st.retry && !blocker ? h("button", { type: "button", class: "btn link", onclick: () => void this.screen() }, "Try again") : null));
    } else if (st.kind === "wait") {
      const left = Math.max(0, Math.ceil((st.until - Date.now()) / 1000));
      parts.push(h("div", { class: "notice warn", role: "status" }, st.message, " ",
        h("span", { class: "countdown" }, `Try again in ${formatWait(left)}`)));
    }

    if (st.kind !== "loading" && !stored) {
      const waiting = st.kind === "wait";
      parts.push(h("button", { type: "button", class: "btn secondary small screen-btn", disabled: !!blocker || waiting, onclick: () => void this.screen() }, "Quick screen"));
      if (blocker) parts.push(h("div", { class: "screen-hint muted" }, blocker, " ",
        role ? null : h("button", { type: "button", class: "btn link", onclick: () => roles!.openPicker() }, "Choose role")));
    }
    fill(this.el, ...parts);
  }

  private card(s: StoredVerdict, changed: boolean, blocker: string | null): HTMLElement {
    const v = s.verdict;
    const msg = this.remarksMsg;
    const waiting = this.state.kind === "wait";
    return h("div", { class: "verdict" },
      h("div", { class: "verdict-top" },
        h("span", { class: "score-num" }, `${v.matchScore} / ${SCREEN_SCORE_MAX}`),
        h("strong", { class: "score-label" }, scoreLabel(v.matchScore))),
      h("div", { class: "score", role: "img", "aria-label": `Match ${v.matchScore} out of ${SCREEN_SCORE_MAX}` },
        h("span", { class: "score-bar" }, h("span", { class: "score-fill", style: `width:${v.matchScore}%` }))),
      v.screenedEarlier !== undefined ? h("div", { class: "muted earlier" }, earlierLabel(v.screenedEarlier)) : null,
      list(null, v.summary),
      list("Strengths", v.strengths),
      list("Gaps", v.gaps),
      this.questions(v.questions),
      h("div", { class: "muted basis" }, BASIS),
      h("div", { class: "fixed-line" }, FIXED_LINE),
      h("div", { class: "verdict-actions" },
        h("button", { type: "button", class: "btn secondary small add-verdict", onclick: () => this.addToRemarks(s) }, "Add to remarks"),
        changed ? h("button", { type: "button", class: "btn secondary small screen-again", disabled: !!blocker || waiting, onclick: () => void this.screen() }, "Screen again") : null),
      changed ? h("div", { class: "muted" }, blocker ?? "The CV changed since this result.") : null,
      msg ? h("div", { class: msg.bad ? "error" : "ok", role: "status" }, msg.text) : null);
  }

  /** Questions for the screening call, each with what a good answer sounds like. */
  private questions(items: CallQuestion[]): HTMLElement | null {
    if (!items.length) return null;
    const box = h("details", { class: "call-qs", open: this.questionsOpen, ontoggle: () => { this.questionsOpen = box.open; } },
      h("summary", {}, `Call questions (${items.length})`),
      h("ol", {}, ...items.map((q) => h("li", {}, q.question, q.idealAnswer ? h("div", { class: "muted" }, q.idealAnswer) : null))));
    return box;
  }
}

function list(title: string | null, items: string[]): HTMLElement | null {
  if (!items.length) return null;
  return h("div", { class: "v-list" }, title ? h("div", { class: "v-title" }, title) : null,
    h("ul", {}, ...items.map((i) => h("li", {}, i))));
}

function formatWait(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
