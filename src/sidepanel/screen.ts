/**
 * Screening on the capture screen: the Screen for this role button, its states, and the verdict
 * card. The capture form hosts it. Screening only reads the form: it never changes a field (the
 * recruiter's own "Add verdict to remarks" click is the one exception) and never blocks Save.
 *
 * A verdict belongs to one page and one role. It is kept in that page's draft under the role's
 * id, shown only while both still match, and a response that arrives after either changed is
 * dropped.
 */
import { api } from "../shared/api";
import { BODY_MAX_BYTES } from "../shared/config";
import { FIELD_BY_KEY, SCREEN_SCORE_MAX, type FormValues, type Platform, type ScreenTier } from "../shared/fields";
import {
  addToRemarks, basisLine, buildScreenBody, parseVerdict, remarksLine, screenBlocker, screenInputs, type StoredVerdict,
} from "../shared/screening";
import { clear, fill, h } from "./dom";
import type { RoleBar } from "./roles";

/** What the capture form gives screening to work with. */
export interface ScreenHost {
  token: string;
  onUnpaired: (message: string) => void;
  /** The draft key of the page the form is for ("" on the Saved screen). */
  pageKey(): string;
  profileUrl(): string;
  platform(): Platform;
  values(): FormValues;
  pageText(): string;
  pdf(): { base64: string; name: string } | null;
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

export const TIER_CLASS: Record<ScreenTier, string> = {
  "MUST INTERVIEW": "tier-1", "STRONG SHORTLIST": "tier-2", "GOOD BACKUP": "tier-3", MAYBE: "tier-4", REJECT: "tier-5",
};
const FIXED_LINE = "A verdict means open and read. It never rejects anyone.";

export class ScreenView {
  readonly el = h("section", { class: "screen", "aria-label": "Screening", hidden: true });
  /** This page's verdicts, by role id. Saved with the page's draft. */
  verdicts: Record<string, StoredVerdict> = {};
  private state: State = { kind: "idle" };
  private request: { ctrl: AbortController; key: string; roleId: string } | null = null;
  private tick = 0;
  private remarksMsg: { text: string; bad?: boolean; screeningId: string } | null = null;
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
    this.verdicts = { ...(verdicts ?? {}) };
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

  /** The verdict on screen for this page and the chosen role, for Copilot's "This profile". */
  shownScreening(): { screeningId: string; label: string } | null {
    if (!this.host.pageKey() || this.state.kind === "loading") return null;
    const s = this.current();
    return s ? { screeningId: s.verdict.screeningId, label: `${s.role.jobCode || s.role.title}: ${s.verdict.tier}` } : null;
  }

  // ---- screening --------------------------------------------------------------------------

  async screen(): Promise<void> {
    const role = this.roles?.chosen;
    const key = this.host.pageKey();
    if (!role || !key || this.state.kind === "loading") return;
    const values = this.host.values();
    const pageText = this.host.pageText();
    const pdf = this.host.pdf();
    if (screenBlocker({ roleChosen: true, values, pageText, hasPdf: !!pdf })) return this.render();
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      this.state = { kind: "error", message: "You are offline. Screening needs a connection.", retry: true, roleId: role.id };
      return this.render();
    }
    const body = buildScreenBody({
      jobRoleId: role.id, platform: this.host.platform(), profileUrl: this.host.profileUrl(), values, pageText, pdf, maxBytes: BODY_MAX_BYTES,
    });
    const inputs = screenInputs(values, pageText, pdf);
    this.cancel();
    const req = (this.request = { ctrl: new AbortController(), key, roleId: role.id });
    this.state = { kind: "loading" };
    this.remarksMsg = null;
    this.render();

    const res = await api.screen(this.host.token, body, req.ctrl.signal);
    // Only the latest request counts, and only while its page and role are still the ones shown.
    if (this.request !== req || req.ctrl.signal.aborted) return;
    this.request = null;
    if (this.host.pageKey() !== req.key || this.roles?.chosen?.id !== req.roleId) { this.state = { kind: "idle" }; return this.render(); }

    if (!res.ok) {
      if (res.unpaired) return this.host.onUnpaired(res.message);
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
      this.state = { kind: "error", message: "Uhire sent a verdict the panel cannot read. Try again.", retry: true, roleId: req.roleId };
      return this.render();
    }
    this.verdicts[req.roleId] = { verdict: { ...verdict, jobRoleId: verdict.jobRoleId || req.roleId }, role: { ...role }, inputs };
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
    if ("refused" in res) this.remarksMsg = { text: res.refused, bad: true, screeningId: s.verdict.screeningId };
    else {
      this.host.setRemarks(res.remarks);
      this.remarksMsg = { text: "Added to Remarks.", screeningId: s.verdict.screeningId };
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
    const values = this.host.values();
    const pageText = this.host.pageText();
    const pdf = this.host.pdf();
    const blocker = screenBlocker({ roleChosen: !!role, values, pageText, hasPdf: !!pdf });
    const stored = this.current();
    const changed = !!stored && stored.inputs !== screenInputs(values, pageText, pdf);
    const st = this.state;

    const head = h("div", { class: "screen-head" }, h("h2", {}, "Screening"),
      role ? h("span", { class: "muted" }, role.jobCode || role.title) : null);
    const parts: (HTMLElement | null)[] = [head];

    if (st.kind === "loading") {
      parts.push(h("div", { class: "screen-loading", role: "status", "aria-live": "polite" },
        h("div", { class: "skel w60" }), h("div", { class: "skel w90" }), h("div", { class: "skel w75" }),
        h("span", { class: "muted" }, "Screening…")));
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
      if (!role) {
        parts.push(h("div", { class: "screen-hint" }, "Pick a role to screen this profile against. ",
          h("button", { type: "button", class: "btn link", onclick: () => roles!.openPicker() }, "Choose role")));
      } else {
        const waiting = st.kind === "wait";
        parts.push(h("button", { type: "button", class: "btn secondary small screen-btn", disabled: !!blocker || waiting, onclick: () => void this.screen() }, "Screen for this role"));
        if (blocker) parts.push(h("div", { class: "screen-hint muted" }, blocker));
      }
    }
    fill(this.el, ...parts);
  }

  private card(s: StoredVerdict, changed: boolean, blocker: string | null): HTMLElement {
    const v = s.verdict;
    const msg = this.remarksMsg?.screeningId === v.screeningId ? this.remarksMsg : null;
    const waiting = this.state.kind === "wait";
    return h("div", { class: "verdict" },
      h("div", { class: "verdict-top" },
        h("span", { class: `tier ${TIER_CLASS[v.tier]}` }, v.tier),
        h("span", { class: "muted" }, `for ${s.role.jobCode || s.role.title}`)),
      h("div", { class: "score", role: "img", "aria-label": `JD match ${v.matchScore} out of ${SCREEN_SCORE_MAX}` },
        h("span", { class: "score-label" }, `JD match ${v.matchScore} / ${SCREEN_SCORE_MAX}`),
        h("span", { class: "score-bar" }, h("span", { class: "score-fill", style: `width:${v.matchScore}%` }))),
      list(null, v.summary),
      list("Strengths", v.strengths),
      list("Gaps", v.gaps),
      list("Missing must-haves", v.mustHaveMissing),
      h("div", { class: "muted basis" }, basisLine(v)),
      h("div", { class: "fixed-line" }, FIXED_LINE),
      h("div", { class: "verdict-actions" },
        h("button", { type: "button", class: "btn secondary small add-verdict", onclick: () => this.addToRemarks(s) }, "Add verdict to remarks"),
        changed ? h("button", { type: "button", class: "btn secondary small screen-again", disabled: !!blocker || waiting, onclick: () => void this.screen() }, "Screen again") : null,
        h("button", { type: "button", class: "btn link", onclick: () => this.roles?.openPicker() }, "Screen for another role")),
      changed ? h("div", { class: "muted" }, "The form or CV changed since this verdict.") : null,
      msg ? h("div", { class: msg.bad ? "error" : "ok", role: "status" }, msg.text) : null);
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
