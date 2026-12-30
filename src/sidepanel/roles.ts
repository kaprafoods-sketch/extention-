/**
 * The role bar under the header: a dropdown of the job roles assigned to the recruiter, and a card
 * with the chosen role's must-haves, green signals, Naukri search string and job description.
 * Quick screen reads the chosen role from here.
 *
 * Nothing here runs on Naukri. The search string is only copied for the recruiter to paste.
 */
import { api } from "../shared/api";
import { COPIED_MS } from "../shared/config";
import { ROLE_LIST_LIMIT } from "../shared/fields";
import { chosenOf, endpointMissing, parseRole, parseRoleList, roleLine, type ChosenRole, type JobRole, type JobRoleSummary } from "../shared/roles";
import { clearChosenRole, getChosenRole, setChosenRole } from "../shared/storage";
import { clear, fill, h } from "./dom";

/** Whether this server has the job role endpoints. `unknown` until it has answered once. */
export type RoleSupport = "unknown" | "yes" | "no";

type Listener = () => void;

export class RoleBar {
  readonly el = h("section", { class: "rolebar", "aria-label": "Job role", hidden: true });
  /** The role chosen, as stored. */
  chosen: ChosenRole | null = null;
  /** The chosen role in full, once loaded. */
  role: JobRole | null = null;
  support: RoleSupport = "unknown";

  private listeners = new Set<Listener>();
  private disposed = false;
  private rows: JobRoleSummary[] | null = null;
  private listMsg: { text: string; bad?: boolean } | null = null;
  private listCtrl: AbortController | null = null;
  private detailCtrl: AbortController | null = null;
  private detailMsg: { text: string; retry?: boolean } | null = null;
  private cardOpen = false;
  private jdOpen = false;
  private copyLabel = "Copy";
  private copyTimer = 0;

  private select = h("select", { class: "role-select", id: "role-select", onchange: () => void this.choose(this.select.value) });
  private msgBox = h("div", { class: "role-msg", role: "status", hidden: true });
  private cardBox = h("div", { class: "role-card-box" });

  constructor(private token: string, private onUnpaired: (message: string) => void) {
    // Built once: a redraw never replaces the dropdown itself, so it keeps its focus.
    const label = h("label", { class: "role-label muted" }, "Job role");
    label.htmlFor = this.select.id;
    this.el.append(
      h("div", { class: "role-head" }, label, this.select,
        h("button", { type: "button", class: "btn link role-refresh", title: "Load your assigned roles again", onclick: () => void this.refresh() }, "Refresh")),
      this.msgBox, this.cardBox);
  }

  /** Called when the chosen role, its details or the server's support change. Returns an unsubscribe. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  async start(): Promise<void> {
    this.chosen = await getChosenRole();
    if (this.disposed) return;
    await this.refresh();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.copyTimer);
    this.listCtrl?.abort();
    this.detailCtrl?.abort();
    this.listeners.clear();
    this.el.remove();
  }

  /** "Choose role" elsewhere in the panel brings the recruiter to the dropdown. */
  openPicker(): void {
    if (this.support === "no") return;
    this.select.focus();
    // Needs a recent click, which there is; where Chrome refuses, the focus is enough.
    try { this.select.showPicker(); } catch { /* focus only */ }
  }

  // ---- the server -------------------------------------------------------------------------

  /** A server without job roles: the role bar and Quick screen go, capture works on its own. */
  private unsupported(): void {
    this.support = "no";
    this.detailCtrl?.abort();
    this.render();
    this.emit();
  }

  private supported(): void {
    if (this.support === "yes") return;
    this.support = "yes";
    this.emit();
  }

  private async refresh(): Promise<void> {
    await Promise.all([this.loadList(), this.chosen ? this.loadDetail(this.chosen.id) : null]);
  }

  private async loadList(): Promise<void> {
    this.listCtrl?.abort();
    const ctrl = (this.listCtrl = new AbortController());
    this.listMsg = { text: "Loading roles…" };
    this.render();
    const res = await api.listJobRoles(this.token, ctrl.signal);
    if (this.disposed || ctrl.signal.aborted) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      if (endpointMissing(res)) return this.unsupported();
      // Unreachable on the first call: the bar still shows, so the recruiter can refresh.
      this.listMsg = { text: res.message, bad: true };
      return this.render();
    }
    this.supported();
    this.rows = parseRoleList(res.data);
    this.listMsg = !this.rows.length ? { text: "No roles assigned to you yet." }
      : this.rows.length >= ROLE_LIST_LIMIT ? { text: `Showing your first ${ROLE_LIST_LIMIT} roles.` } : null;
    this.render();
  }

  private async choose(id: string): Promise<void> {
    if (id === (this.chosen?.id ?? "")) return;
    const row = this.rows?.find((r) => r.id === id);
    this.detailCtrl?.abort();
    this.role = null;
    this.detailMsg = null;
    this.chosen = row ? chosenOf(row) : null;
    this.cardOpen = !!row;
    this.jdOpen = false;
    this.render();
    this.emit();
    if (!row) return clearChosenRole();
    await setChosenRole(chosenOf(row));
    if (!this.disposed && this.chosen?.id === id) await this.loadDetail(id);
  }

  private async loadDetail(id: string): Promise<void> {
    this.detailCtrl?.abort();
    const ctrl = (this.detailCtrl = new AbortController());
    this.detailMsg = { text: "Loading role…" };
    this.render();
    const res = await api.getJobRole(this.token, id, ctrl.signal);
    // A role picked since then wins: this answer is for an older one.
    if (this.disposed || ctrl.signal.aborted || this.chosen?.id !== id) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      if (endpointMissing(res)) return this.unsupported();
      if (res.status === 404) return this.forget();
      this.detailMsg = { text: res.message, retry: true };
      return this.render();
    }
    const role = parseRole(res.data);
    if (!role) { this.detailMsg = { text: "Uhire sent this role in a form the panel cannot read.", retry: true }; return this.render(); }
    this.supported();
    this.role = role;
    this.detailMsg = null;
    // Keep the stored title and code in step with the server.
    const fresh = chosenOf(role);
    if (fresh.title !== this.chosen.title || fresh.jobCode !== this.chosen.jobCode) { this.chosen = fresh; await setChosenRole(fresh); }
    this.render();
    this.emit();
  }

  /** The role is closed or no longer assigned: cleared, and gone from the dropdown. */
  private async forget(): Promise<void> {
    const gone = this.chosen;
    this.chosen = null;
    this.role = null;
    this.detailMsg = null;
    this.rows = this.rows?.filter((r) => r.id !== gone?.id) ?? null;
    this.listMsg = { text: `${gone?.title ?? "That role"} is closed or no longer assigned to you.` };
    this.supported();
    this.render();
    this.emit();
    await clearChosenRole();
  }

  /** Called by Quick screen and Copilot when the server answers 404 for the chosen role. */
  roleGone(id: string): void {
    if (this.chosen?.id === id) void this.forget();
  }

  // ---- layout -----------------------------------------------------------------------------

  private render(): void {
    if (this.disposed) return;
    // Hidden until the server has shown it has roles, so an older server never flashes the bar.
    // If the server cannot be reached, the bar shows with the error and Refresh.
    const failed = !!this.listMsg?.bad || !!this.detailMsg?.retry;
    this.el.hidden = this.support === "no" || (this.support === "unknown" && !failed);
    if (this.el.hidden) return;
    this.renderSelect();
    this.msgBox.hidden = !this.listMsg;
    this.msgBox.className = `role-msg ${this.listMsg?.bad ? "error" : "muted"}`;
    this.msgBox.textContent = this.listMsg?.text ?? "";
    if (this.chosen) fill(this.cardBox, this.card());
    else clear(this.cardBox);
  }

  private renderSelect(): void {
    const option = (r: { id: string; title: string; clientName?: string; jobCode: string }) => h("option", { value: r.id }, roleLine(r));
    const group = (label: string, rows: JobRoleSummary[]) => (rows.length ? h("optgroup", { label }, ...rows.map(option)) : null);
    const rows = this.rows ?? [];
    const today = rows.filter((r) => r.today);
    const other = rows.filter((r) => !r.today);
    fill(this.select,
      h("option", { value: "" }, "Choose a role"),
      // The stored role shows while the list loads, or when the list does not reach it.
      this.chosen && !rows.some((r) => r.id === this.chosen!.id) ? option(this.chosen) : null,
      ...(today.length ? [group("Today", today), group("Other assigned roles", other)] : other.map(option)));
    this.select.value = this.chosen?.id ?? "";
    this.select.title = this.chosen ? roleLine(this.role ?? this.chosen) : "";
  }

  private card(): HTMLElement {
    const r = this.role;
    const details = h("details", { class: "role-card", open: this.cardOpen, ontoggle: () => { this.cardOpen = details.open; } });
    details.append(h("summary", {}, "Skills, search string and job description"));
    if (!r) {
      if (this.detailMsg) details.append(h("div", { class: this.detailMsg.retry ? "error" : "muted", role: "status" }, this.detailMsg.text, " ",
        this.detailMsg.retry && this.chosen ? h("button", { type: "button", class: "btn link", onclick: () => void this.loadDetail(this.chosen!.id) }, "Try again") : null));
      return details;
    }
    const facts = [r.clientName, r.bandLevel, r.locations.join(", ")].filter(Boolean).join(" · ");
    if (facts) details.append(h("div", { class: "role-facts muted" }, facts));
    details.append(
      chips("Must-have skills", r.mustHaveSkills, "chip must", "No must-have skills on this role yet."),
      chips("Green signals (right fit)", r.greenSignals, "chip green", "No green signals on this role yet."),
      h("div", { class: "role-search-string" },
        h("div", { class: "rs-head" }, h("strong", {}, "Naukri search string"),
          r.naukriSearchString ? this.copyButton(r.naukriSearchString) : null),
        r.naukriSearchString
          ? h("pre", { class: "rs-box", tabindex: "0" }, r.naukriSearchString)
          : h("div", { class: "muted" }, "No search string on this role yet.")));
    if (r.description) {
      const jd = h("details", { class: "role-desc", open: this.jdOpen, ontoggle: () => { this.jdOpen = jd.open; } },
        h("summary", {}, "Job description"), h("div", { class: "jd-box", tabindex: "0" }, r.description));
      details.append(jd);
    }
    return details;
  }

  private copyButton(text: string): HTMLElement {
    const btn = h("button", { type: "button", class: "btn secondary small copy-search", onclick: () => {
      navigator.clipboard.writeText(text).then(() => {
        this.copyLabel = "Copied";
        btn.textContent = "Copied";
        clearTimeout(this.copyTimer);
        this.copyTimer = window.setTimeout(() => { this.copyLabel = "Copy"; if (btn.isConnected) btn.textContent = "Copy"; }, COPIED_MS);
      }, () => { btn.textContent = "Select and copy"; });
    } }, this.copyLabel);
    return btn;
  }
}

function chips(title: string, items: string[], cls: string, none: string): HTMLElement {
  return h("div", { class: "role-chips" }, h("div", { class: "rc-title" }, title),
    items.length ? h("div", { class: "chips" }, ...items.map((i) => h("span", { class: cls }, i))) : h("div", { class: "muted" }, none));
}
