/** The capture screen: CV attach, the form, duplicate check and saving. */
import { api, type CaptureBody } from "../shared/api";
import { BODY_MAX_BYTES, EMAIL_CHECK_DEBOUNCE_MS, PORTAL_BASE } from "../shared/config";
import { fieldsForMessage, mapErrorList } from "../shared/errors";
import { PLATFORMS, emptyValues, labelOf, type FormValues, type Platform } from "../shared/fields";
import { mergeIntoEmpty, normalizeParsedCv, type Dropped, type ParsedCv } from "../shared/normalize";
import { readPdf, type PdfFile } from "../shared/pdf";
import { detectPlatform, shortUrl, urlKey } from "../shared/platform";
import { deleteDraft, getDraft, saveDraft, type FieldSource } from "../shared/storage";
import { formatBytes, isValidEmail } from "../shared/util";
import { validateForm, type FieldErrors } from "../shared/validate";
import { clear, fill, h } from "./dom";
import { FormView } from "./form";

const PLATFORM_LABEL: Record<Platform, string> = {
  naukri: "Naukri", "naukri-public": "Naukri (public profile)", resdex: "Resdex",
  linkedin: "LinkedIn", github: "GitHub", other: "Other",
};

type Exists = { path?: string } | null;

export class CaptureView {
  private profileUrl = "";
  private tabUrl = "";
  private platform: Platform = "other";
  private sources: Record<string, FieldSource> = {};
  private pdf: PdfFile | null = null;
  private parsed: ParsedCv | null = null;
  private exists: Exists = null;
  private busy = false;
  private draftTimer = 0;
  private emailTimer = 0;
  private emailCheck: AbortController | null = null;
  private disposed = false;

  private form = new FormView((key) => this.onFieldInput(key));
  private platformSelect = h("select", { class: "platform", "aria-label": "Source", onchange: () => this.onPlatformChange() },
    ...PLATFORMS.map((p) => h("option", { value: p }, PLATFORM_LABEL[p])));
  private pageLabel = h("span", { class: "page-url" });
  private movedBar = h("div", { class: "notice warn", hidden: true });
  private cvBox = h("div", { class: "cv" });
  private cvNotes = h("div", { class: "cv-notes" });
  private topError = h("div", { class: "notice bad", role: "alert", hidden: true });
  private saveBtn = h("button", { type: "button", class: "btn primary", onclick: () => void this.save() }, "Save to Uhire");
  private footNote = h("div", { class: "foot-note" });
  private body = h("div", { class: "capture" });
  private fileInput = h("input", { type: "file", accept: "application/pdf,.pdf", hidden: true, onchange: () => {
    const f = this.fileInput.files?.[0];
    this.fileInput.value = "";
    if (f) void this.attach(f);
  } });

  private tabListeners: (() => void)[] = [];

  constructor(private root: HTMLElement, private token: string, private onUnpaired: (message: string) => void) {}

  async start(): Promise<void> {
    this.root.replaceChildren(this.body);
    this.renderForm();
    // Typed work is saved on a short delay. Closing or hiding the panel saves it at once.
    const flush = () => { if (!this.disposed && this.profileUrl) this.flushDraft(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    this.tabListeners.push(() => window.removeEventListener("pagehide", flush), () => document.removeEventListener("visibilitychange", flush));
    await this.watchTabs();
    await this.loadPage(this.tabUrl);
  }

  dispose(): void {
    this.disposed = true;
    this.flushDraft();
    this.tabListeners.forEach((off) => off());
    this.emailCheck?.abort();
    clearTimeout(this.emailTimer);
  }

  // ---- layout ---------------------------------------------------------------------------

  private renderForm(): void {
    this.body.replaceChildren(
      h("div", { class: "source-row" }, h("label", { class: "sr" }, "Source"), this.platformSelect, this.pageLabel),
      this.movedBar,
      this.cvBox, this.cvNotes, this.fileInput,
      this.form.el,
      h("div", { class: "footer" }, this.topError, this.saveBtn, this.footNote),
    );
    this.renderCv();
  }

  private renderCv(message?: { text: string; bad?: boolean }, working?: string): void {
    clear(this.cvBox);
    const pick = () => this.fileInput.click();
    if (!this.pdf) {
      const drop = h("button", { type: "button", class: "dropzone", onclick: pick },
        h("strong", {}, "Attach CV (PDF)"), h("span", {}, "Drop it here or click to choose"));
      drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("over"));
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        const f = e.dataTransfer?.files?.[0];
        if (f) void this.attach(f);
      });
      this.cvBox.append(drop);
    } else {
      this.cvBox.append(h("div", { class: "cv-file" },
        h("div", { class: "cv-name" }, h("strong", {}, this.pdf.name), h("span", { class: "muted" }, formatBytes(this.pdf.bytes))),
        h("div", { class: "cv-actions" },
          h("button", { type: "button", class: "btn primary small", disabled: !!working || this.busy, onclick: () => void this.parse() },
            working ?? (this.parsed ? "Read CV again" : "Fill form from CV")),
          h("button", { type: "button", class: "btn link", disabled: !!working || this.busy, onclick: () => this.removePdf() }, "Remove"))));
    }
    if (message) this.cvBox.append(h("div", { class: message.bad ? "error" : "ok", role: "status" }, message.text));
  }

  // ---- which page this form is for ------------------------------------------------------

  private async watchTabs(): Promise<void> {
    const win = await chrome.windows.getCurrent();
    const read = async () => {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (this.disposed) return;
      this.tabUrl = tab?.url ?? "";
      this.onTabChanged();
    };
    const onActivated: Parameters<typeof chrome.tabs.onActivated.addListener>[0] = (info) => { if (info.windowId === win.id) void read(); };
    const onUpdated: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (_id, change, tab) => {
      if (change.url && tab.active && tab.windowId === win.id) void read();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    this.tabListeners.push(() => chrome.tabs.onActivated.removeListener(onActivated), () => chrome.tabs.onUpdated.removeListener(onUpdated));
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    this.tabUrl = tab?.url ?? "";
  }

  private isDirty(): boolean {
    if (this.pdf) return true;
    return Object.values(this.form.getValues()).some((v) => (Array.isArray(v) ? v.length > 0 : v.trim() !== ""));
  }

  /** The recruiter moved to another page. Never throw away typed work without asking. */
  private onTabChanged(): void {
    if (urlKey(this.tabUrl) === urlKey(this.profileUrl)) { this.movedBar.hidden = true; return; }
    if (this.busy) return;
    if (!this.isDirty()) { void this.loadPage(this.tabUrl); return; }
    this.movedBar.replaceChildren(
      h("span", {}, `This form is for ${shortUrl(this.profileUrl)}. You are now on a different page.`),
      h("button", { type: "button", class: "btn link", onclick: () => void this.loadPage(this.tabUrl) }, "Start a capture for this page"));
    this.movedBar.hidden = false;
  }

  /** Points the form at a page: restores its draft if there is one, otherwise starts blank. */
  private async loadPage(url: string): Promise<void> {
    this.flushDraft();
    this.profileUrl = url;
    this.pdf = null;
    this.parsed = null;
    this.exists = null;
    this.movedBar.hidden = true;
    this.topError.hidden = true;
    clear(this.cvNotes);
    clear(this.form.slot("email"));

    const draft = url ? await getDraft(urlKey(url)) : null;
    this.platform = draft?.platform ?? detectPlatform(url);
    this.sources = draft?.sources ?? {};
    this.form.setValues(draft?.values ?? emptyValues());
    this.form.setErrors({});
    this.form.setSources(this.sources);
    this.platformSelect.value = this.platform;
    this.pageLabel.textContent = shortUrl(url);
    this.pageLabel.title = url;
    this.renderCv(draft?.hadCv ? { text: "Draft restored. Attach the CV again, it is not kept in drafts." } : undefined);
    this.refreshSave();
    this.scheduleEmailCheck(0);
  }

  // ---- drafts ---------------------------------------------------------------------------

  private scheduleDraft(): void {
    clearTimeout(this.draftTimer);
    this.draftTimer = window.setTimeout(() => this.flushDraft(), 400);
  }

  private flushDraft(): void {
    clearTimeout(this.draftTimer);
    const key = urlKey(this.profileUrl);
    if (!key) return;
    if (!this.isDirty()) { void deleteDraft(key); return; }
    void saveDraft(key, {
      profileUrl: this.profileUrl, platform: this.platform, values: this.form.getValues(),
      sources: this.sources, hadCv: !!this.pdf, updatedAt: Date.now(),
    });
  }

  // ---- form events ----------------------------------------------------------------------

  private onFieldInput(key: string): void {
    this.sources[key] = "typed";
    this.form.setSources(this.sources);
    this.topError.hidden = true;
    if (key === "email") {
      this.exists = null;
      clear(this.form.slot("email"));
      this.refreshSave();
      this.scheduleEmailCheck(EMAIL_CHECK_DEBOUNCE_MS);
    }
    this.scheduleDraft();
  }

  private onPlatformChange(): void {
    this.platform = this.platformSelect.value as Platform;
    this.scheduleDraft();
  }

  // ---- duplicate check (API 3) ----------------------------------------------------------

  private scheduleEmailCheck(delay: number): void {
    clearTimeout(this.emailTimer);
    this.emailCheck?.abort();
    const email = String(this.form.getValues().email ?? "").trim();
    if (!isValidEmail(email)) return;
    this.emailTimer = window.setTimeout(() => void this.checkEmail(email), delay);
  }

  private async checkEmail(email: string): Promise<void> {
    const ctrl = (this.emailCheck = new AbortController());
    const slot = this.form.slot("email");
    slot.replaceChildren(h("span", { class: "muted" }, "Checking Uhire…"));
    const res = await api.candidateExists(this.token, email, ctrl.signal);
    if (ctrl.signal.aborted || this.disposed) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      // Not fatal: saving still refuses a duplicate with a 409.
      slot.replaceChildren(h("span", { class: "muted" }, "Could not check for duplicates right now."));
      return;
    }
    if (res.data.exists) this.showExists({ path: res.data.path });
    else slot.replaceChildren(h("span", { class: "ok" }, "New to Uhire"));
  }

  private showExists(exists: { path?: string }): void {
    this.exists = exists;
    fill(this.form.slot("email"),
      h("span", { class: "error" }, "Already in Uhire. "),
      exists.path ? this.portalLink(exists.path, "Open in Uhire") : null);
    this.refreshSave();
  }

  private portalLink(path: string, text: string, cls = "btn link"): HTMLElement {
    return h("button", { type: "button", class: cls, onclick: () => openPortal(path) }, text);
  }

  private refreshSave(): void {
    this.saveBtn.disabled = this.busy || !!this.exists;
    this.saveBtn.textContent = this.busy ? "Saving…" : "Save to Uhire";
    fill(this.footNote,
      this.exists && h("span", {}, "This candidate is already in Uhire, so it will not be saved again. "),
      this.exists?.path ? this.portalLink(this.exists.path, "Open in Uhire") : null);
  }

  // ---- CV (API 4) -----------------------------------------------------------------------

  private async attach(file: File): Promise<void> {
    const res = await readPdf(file);
    if ("error" in res) return this.renderCv({ text: res.error, bad: true });
    this.pdf = res.pdf;
    this.parsed = null;
    clear(this.cvNotes);
    this.renderCv();
    this.scheduleDraft();
  }

  private removePdf(): void {
    this.pdf = null;
    this.parsed = null;
    clear(this.cvNotes);
    this.renderCv();
    this.scheduleDraft();
  }

  private async parse(): Promise<void> {
    if (!this.pdf) return;
    this.renderCv(undefined, "Reading CV…");
    const res = await api.parseCv(this.token, this.pdf.base64, this.pdf.name);
    if (this.disposed) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      return this.renderCv({ text: res.message, bad: true });
    }
    this.parsed = res.data.parsed ?? {};
    const { values: incoming, dropped, emailSuggestion } = normalizeParsedCv(this.parsed);
    const values = this.form.getValues();
    const filled = mergeIntoEmpty(values, incoming);
    for (const key of filled) this.sources[key] = "cv";
    this.form.setValues(values);
    this.form.setSources(this.sources);
    this.form.clearErrors(filled);
    this.topError.hidden = true;
    const shown = filled.filter((k) => k !== "resumeText").length;
    this.renderCv({ text: shown
      ? `Filled ${shown} field${shown === 1 ? "" : "s"} from the CV. Check them before saving.`
      : "Nothing new to fill from this CV." });
    this.renderCvNotes(dropped, emailSuggestion);
    this.scheduleDraft();
  }

  private renderCvNotes(dropped: Dropped[], emailSuggestion: string | null): void {
    clear(this.cvNotes);
    if (dropped.length) {
      this.cvNotes.append(h("details", { class: "notice warn" },
        h("summary", {}, `${dropped.length} value${dropped.length === 1 ? "" : "s"} from the CV not used. Fill by hand if needed.`),
        h("ul", {}, ...dropped.map((d) => h("li", {}, h("strong", {}, `${d.label}: `), `"${d.value}" (${d.reason})`)))));
    }
    const current = String(this.form.getValues().email ?? "").trim().toLowerCase();
    if (emailSuggestion && emailSuggestion !== current) {
      const slot = this.form.slot("email");
      const use = () => {
        this.form.setValue("email", emailSuggestion);
        this.onFieldInput("email");
        this.sources.email = "cv";
        this.form.setSources(this.sources);
      };
      slot.replaceChildren(h("span", { class: "muted" }, `Found in CV: ${emailSuggestion} `),
        h("button", { type: "button", class: "btn link", onclick: use }, "Use this"));
    }
  }

  // ---- save (API 5) ---------------------------------------------------------------------

  private showErrors(fields: FieldErrors, summary: string): void {
    this.form.setErrors(fields);
    this.topError.textContent = summary;
    this.topError.hidden = false;
    this.form.focusFirstError();
  }

  private buildBody(captured: CaptureBody["captured"]): CaptureBody | string {
    const fieldSources: Record<string, FieldSource> = {};
    for (const key of Object.keys(captured)) {
      const src = this.sources[key];
      if (src) fieldSources[key] = src;
    }
    const body: CaptureBody = {
      platform: this.platform,
      profileUrl: this.profileUrl.slice(0, 500),
      captured,
      fieldSources,
      ...(this.pdf ? { resumePdfBase64: this.pdf.base64, resumeFilename: this.pdf.name } : {}),
      ...(this.pdf && this.parsed ? { resumeParsedData: this.parsed } : {}),
    };
    // The API caps the request at 10 MB. The parsed copy is optional, so it goes first.
    if (JSON.stringify(body).length > BODY_MAX_BYTES) delete body.resumeParsedData;
    if (JSON.stringify(body).length > BODY_MAX_BYTES) return "This CV is too large to send with the candidate. Use a smaller PDF.";
    return body;
  }

  private async save(): Promise<void> {
    if (this.busy || this.exists) return;
    const values = this.form.getValues();
    const { captured, errors } = validateForm(values);
    const count = Object.keys(errors).length;
    if (count) {
      const names = Object.keys(errors).slice(0, 3).map(labelOf).join(", ");
      return this.showErrors(errors, `Fix ${count} field${count === 1 ? "" : "s"} before saving: ${names}${count > 3 ? "…" : ""}`);
    }
    const body = this.buildBody(captured);
    if (typeof body === "string") return this.showErrors({}, body);

    this.busy = true;
    this.topError.hidden = true;
    this.form.setErrors({});
    this.refreshSave();
    const res = await api.capture(this.token, body);
    this.busy = false;
    if (this.disposed) return;
    this.refreshSave();

    if (res.ok) {
      clearTimeout(this.draftTimer);
      await deleteDraft(urlKey(this.profileUrl));
      return this.renderSaved(values, res.data.path, !!this.pdf && res.data.resumeAttached === false);
    }
    if (res.unpaired) { this.flushDraft(); return this.onUnpaired(res.message); }
    if (res.status === 409) {
      this.showExists({ path: typeof res.data.path === "string" ? res.data.path : undefined });
      return this.showErrors({}, res.message);
    }
    if (res.status === 400 && Array.isArray(res.data.errors)) {
      const { fields, other } = mapErrorList(res.data.errors);
      const n = Object.keys(fields).length;
      return this.showErrors(fields, [n ? `Uhire rejected ${n} field${n === 1 ? "" : "s"}. See the notes below.` : "", ...other].filter(Boolean).join(" "));
    }
    if (res.status === 400) {
      const fields: FieldErrors = {};
      for (const key of fieldsForMessage(res.message, values)) fields[key] = res.message;
      return this.showErrors(fields, res.message);
    }
    this.showErrors({}, res.message);
  }

  private renderSaved(values: FormValues, path: string | undefined, cvFailed: boolean): void {
    const name = [values.firstName, values.lastName].map((s) => String(s ?? "").trim()).filter(Boolean).join(" ");
    this.pdf = null;
    this.parsed = null;
    this.body.replaceChildren(h("div", { class: "saved" },
      h("div", { class: "tick", "aria-hidden": "true" }, "✓"),
      h("h1", {}, "Candidate saved"),
      name ? h("p", {}, name) : null,
      cvFailed ? h("div", { class: "notice warn" }, "The candidate was saved but the CV did not attach. Upload it in the portal.") : null,
      path ? this.portalLink(path, "Open in Uhire", "btn primary") : null,
      h("button", { type: "button", class: "btn secondary", onclick: () => { this.renderForm(); void this.loadPage(this.tabUrl); } }, "Capture another"),
    ));
    this.profileUrl = "";
    this.form.setValues(emptyValues());
  }
}

function openPortal(path: string): void {
  // Only ever open a path on the Uhire portal, whatever the server sends back.
  if (!path.startsWith("/") || path.startsWith("//")) return;
  void chrome.tabs.create({ url: PORTAL_BASE + path });
}
