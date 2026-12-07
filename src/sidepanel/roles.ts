/**
 * The role bar under the header: which job role the recruiter is working on, a picker to change
 * it, and a card with the role's must-haves and its Naukri search string. Screening and Copilot
 * read the chosen role from here.
 *
 * Nothing here runs on Naukri. The search string is only copied for the recruiter to paste.
 */
import { api } from "../shared/api";
import { COPIED_MS, ROLE_SEARCH_DEBOUNCE_MS } from "../shared/config";
import { chosenOf, isOlderBackend, parseRole, parseRoleList, roleLine, type ChosenRole, type JobRole, type JobRoleSummary } from "../shared/roles";
import { clearChosenRole, getChosenRole, setChosenRole } from "../shared/storage";
import { clear, fill, h } from "./dom";

/** Whether this server has the v2 endpoints. `unknown` until it has answered once. */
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
  private pickerOpen = false;
  private rows: JobRoleSummary[] | null = null;
  private listMsg: { text: string; bad?: boolean; retry?: boolean } | null = null;
  private query = "";
  private searchTimer = 0;
  private searchCtrl: AbortController | null = null;
  private detailCtrl: AbortController | null = null;
  private detailMsg: { text: string; retry?: boolean } | null = null;
  private cardOpen = false;
  private copyLabel = "Copy";
  private copyTimer = 0;
  private search = h("input", {
    type: "search", class: "role-search", placeholder: "Search title, job code or client",
    "aria-label": "Search roles", oninput: () => this.onSearchInput(),
    onkeydown: (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); this.closePicker(); } },
  });

  private headBox = h("div", { class: "role-head" });
  private listBox = h("div", { class: "role-results" });
  private pickerBox = h("div", { class: "role-picker", hidden: true },
    h("div", { class: "role-search-row" }, this.search,
      h("button", { type: "button", class: "btn link", onclick: () => this.closePicker() }, "Cancel")),
    this.listBox);
  private cardBox = h("div", { class: "role-card-box" });

  constructor(private token: string, private onUnpaired: (message: string) => void) {
    // Built once: re-rendering never moves the search box, so typing keeps its focus.
    this.el.append(this.headBox, this.pickerBox, this.cardBox);
  }

  /** Called when the chosen role, its details or the server's v2 support change. Returns an unsubscribe. */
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
    this.render();
    if (this.chosen) await this.loadDetail(this.chosen.id);
    else await this.fetchList("", true);
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.searchTimer);
    clearTimeout(this.copyTimer);
    this.searchCtrl?.abort();
    this.detailCtrl?.abort();
    this.listeners.clear();
    this.el.remove();
  }

  /** "Screen for another role" and Copilot's "Pick a role" open the picker. */
  openPicker(): void {
    if (this.support === "no") return;
    this.pickerOpen = true;
    this.query = "";
    this.search.value = "";
    this.render();
    this.search.focus();
    void this.fetchList("", false);
  }

  private closePicker(): void {
    this.pickerOpen = false;
    clearTimeout(this.searchTimer);
    this.searchCtrl?.abort();
    this.render();
  }

  // ---- the server -------------------------------------------------------------------------

  /** A server without v2: every v2 control goes, capture works as in v1. */
  private olderBackend(): void {
    this.support = "no";
    this.pickerOpen = false;
    this.render();
    this.emit();
  }

  private supported(): void {
    if (this.support === "yes") return;
    this.support = "yes";
    this.emit();
  }

  /** `probe`: the first call of the panel, to learn whether the server has v2. */
  private async fetchList(q: string, probe: boolean): Promise<void> {
    this.searchCtrl?.abort();
    const ctrl = (this.searchCtrl = new AbortController());
    if (!probe) { this.listMsg = { text: "Loading roles…" }; this.render(); }
    const res = await api.listJobRoles(this.token, q, ctrl.signal);
    if (this.disposed || ctrl.signal.aborted) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      if (isOlderBackend(res)) return this.olderBackend();
      // Unreachable on the first call: the bar still shows, so the recruiter can try again.
      this.listMsg = { text: res.message, bad: true, retry: true };
      return this.render();
    }
    this.supported();
    this.rows = parseRoleList(res.data);
    this.listMsg = this.rows.length ? null
      : { text: q.trim() ? `No roles match "${q.trim()}".` : "No roles assigned to you yet." };
    this.render();
  }

  private onSearchInput(): void {
    this.query = this.search.value;
    clearTimeout(this.searchTimer);
    // A newer search makes the older one useless: it is cancelled now, not when the timer fires.
    this.searchCtrl?.abort();
    this.searchTimer = window.setTimeout(() => void this.fetchList(this.query, false), ROLE_SEARCH_DEBOUNCE_MS);
  }

  private async choose(row: JobRoleSummary): Promise<void> {
    this.chosen = chosenOf(row);
    this.role = null;
    this.pickerOpen = false;
    this.cardOpen = true;
    await setChosenRole(this.chosen);
    this.render();
    this.emit();
    await this.loadDetail(row.id);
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
      if (isOlderBackend(res)) return this.olderBackend();
      if (res.status === 404) return this.forget();
      this.supported();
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

  /** The role is gone or no longer assigned: cleared without fuss, the bar asks for a role. */
  private async forget(): Promise<void> {
    this.chosen = null;
    this.role = null;
    this.detailMsg = null;
    await clearChosenRole();
    this.supported();
    this.render();
    this.emit();
  }

  /** Called by screening and Copilot when the server answers 404 for the chosen role. */
  roleGone(id: string): void {
    if (this.chosen?.id === id) void this.forget();
  }

  // ---- layout -----------------------------------------------------------------------------

  private render(): void {
    if (this.disposed) return;
    // Hidden until the server has shown it has roles, so an older server never flashes the bar.
    // If the server cannot be reached, the bar shows with the error and Try again.
    const failed = !!this.listMsg?.bad || !!this.detailMsg?.retry;
    this.el.hidden = this.support === "no" || (this.support === "unknown" && !failed);
    if (this.el.hidden) return;
    this.renderHead();
    this.pickerBox.hidden = !this.pickerOpen;
    if (this.pickerOpen) this.renderList();
    if (!this.pickerOpen && this.chosen) fill(this.cardBox, this.card());
    else clear(this.cardBox);
  }

  private renderHead(): void {
    const c = this.chosen;
    if (!c) {
      return fill(this.headBox,
        h("span", { class: "role-none" }, "Pick a role"),
        this.pickerOpen ? null : h("button", { type: "button", class: "btn secondary small", onclick: () => this.openPicker() }, "Choose role"));
    }
    fill(this.headBox,
      h("span", { class: "role-label muted" }, "Role"),
      h("span", { class: "role-title", title: roleLine(this.role ?? c) },
        c.title, c.jobCode ? h("span", { class: "role-code" }, c.jobCode) : null),
      this.pickerOpen ? null : h("button", { type: "button", class: "btn link", onclick: () => this.openPicker() }, "Change"));
  }

  private renderList(): void {
    const list = this.rows && this.rows.length && !this.listMsg
      ? h("ul", { class: "role-list" }, ...this.rows.map((r) => h("li", {},
        h("button", { type: "button", class: `role-row${this.chosen?.id === r.id ? " current" : ""}`, onclick: () => void this.choose(r) },
          h("span", { class: "rr-title" }, r.title, r.today ? h("span", { class: "tag-today" }, "Today") : null),
          h("span", { class: "rr-meta muted" }, [r.clientName, r.jobCode].filter(Boolean).join(" · "))))))
      : null;
    const msg = this.listMsg ? h("div", { class: this.listMsg.bad ? "error" : "muted", role: "status" }, this.listMsg.text, " ",
      this.listMsg.retry ? h("button", { type: "button", class: "btn link", onclick: () => void this.fetchList(this.query, false) }, "Try again") : null) : null;
    fill(this.listBox, msg, list);
  }

  private card(): HTMLElement {
    const r = this.role;
    const details = h("details", { class: "role-card", open: this.cardOpen, ontoggle: () => { this.cardOpen = details.open; } });
    details.append(h("summary", {}, r ? "Role details and search string" : "Role details"));
    if (!r) {
      if (this.detailMsg) details.append(h("div", { class: this.detailMsg.retry ? "error" : "muted", role: "status" }, this.detailMsg.text, " ",
        this.detailMsg.retry && this.chosen ? h("button", { type: "button", class: "btn link", onclick: () => void this.loadDetail(this.chosen!.id) }, "Try again") : null));
      return details;
    }
    const facts = [r.clientName, r.bandLevel, r.locations.join(", ")].filter(Boolean).join(" · ");
    if (facts) details.append(h("div", { class: "role-facts muted" }, facts));
    for (const c of [chips("Must-have skills", r.mustHaveSkills, "chip must"), chips("Green signals", r.greenSignals, "chip green")]) if (c) details.append(c);
    details.append(h("div", { class: "role-search-string" },
      h("div", { class: "rs-head" }, h("strong", {}, "Naukri search string"),
        r.naukriSearchString ? this.copyButton(r.naukriSearchString) : null),
      r.naukriSearchString
        ? h("pre", { class: "rs-box", tabindex: "0" }, r.naukriSearchString)
        : h("div", { class: "muted" }, "No search string on this role yet.")));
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

function chips(title: string, items: string[], cls: string): HTMLElement | null {
  if (!items.length) return null;
  return h("div", { class: "role-chips" }, h("div", { class: "rc-title" }, title),
    h("div", { class: "chips" }, ...items.map((i) => h("span", { class: cls }, i))));
}
