/** The capture screen: page reading, CV attach, the form, duplicate check and saving. */
import { api, type CaptureBody } from "../shared/api";
import { BODY_MAX_BYTES, EMAIL_CHECK_DEBOUNCE_MS, PORTAL_BASE } from "../shared/config";
import { fieldsForMessage, mapErrorList } from "../shared/errors";
import { FIELD_BY_KEY, PLATFORMS, emptyValues, labelOf, type FormValues, type Platform } from "../shared/fields";
import { mergeIntoEmpty, normalizeParsedCv, type Dropped, type ParsedCv } from "../shared/normalize";
import { applyCvPrimary, restoreReplaced, useCvValue, type Conflict } from "../shared/conflicts";
import { careerGapNote, experienceMismatchNote, formatMonths } from "../shared/checks";
import { candidateIdentity, sameCandidate, type Identity } from "../shared/identity";
import { GENERATED_LABEL, textToPdf } from "../shared/textpdf";
import { grabOriginalCv, type GrabResult } from "../shared/pageread/download";

const GENERATED_SUFFIX = "-generated-from-resdex-profile.pdf";
/** How long to wait for Resdex to hand over the file after Download CV is clicked. */
const ORIGINAL_CV_WAIT_MS = 20000;
/** On its own after a page read: shorter, and gives up after a few seconds if the click did nothing. */
const ORIGINAL_CV_AUTO_WAIT_MS = 12000;
const ORIGINAL_CV_QUIET_MS = 2500;
import { profileToMarkdown } from "../shared/export/markdown";
import { captureFrame, readableOrigin, readProfileFrames, type FrameCapture } from "../shared/pageread";
import { readPdf, type PdfFile } from "../shared/pdf";
import { detectPlatform, shortUrl, stableProfileUrl, urlKey } from "../shared/platform";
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
  private tabId: number | undefined;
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
  /** Who this form is about, from its first page read. A read of someone else is never merged in. */
  private formIdentity: Identity | null = null;
  /** The last candidate read on any page, to spot a single page app still showing the previous one. */
  private lastRead: { key: string; who: Identity | null } | null = null;
  /** Bumped on every page change, so a slow retry for an old page stops. */
  private readGen = 0;
  /** Page the panel last read by itself, so it reads each page once without a click. */
  private autoReadKey = "";
  private pageNotesList: string[] = [];
  private pageDropped: Dropped[] = [];

  private form = new FormView((key) => this.onFieldInput(key));
  private platformSelect = h("select", { class: "platform", "aria-label": "Source", onchange: () => this.onPlatformChange() },
    ...PLATFORMS.map((p) => h("option", { value: p }, PLATFORM_LABEL[p])));
  private pageLabel = h("span", { class: "page-url" });
  private movedBar = h("div", { class: "notice warn", hidden: true });
  private pageBox = h("div", { class: "page-read" });
  private pageNotes = h("div", { class: "page-notes" });
  private cvBox = h("div", { class: "cv" });
  private cvNotes = h("div", { class: "cv-notes" });
  private topError = h("div", { class: "notice bad", role: "alert", hidden: true });
  private saveBtn = h("button", { type: "button", class: "btn primary", onclick: () => void this.save() }, "Save to Uhire");
  private footNote = h("div", { class: "foot-note" });
  private mdBtn = h("button", { type: "button", class: "btn link", onclick: () => this.downloadMarkdown() }, "Download as Markdown");
  private body = h("div", { class: "capture" });
  private fileInput = h("input", { type: "file", accept: "application/pdf,.pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document", hidden: true, onchange: () => {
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
      this.pageBox, this.pageNotes,
      this.cvBox, this.cvNotes, this.fileInput,
      this.form.el,
      h("div", { class: "footer" }, this.topError, this.saveBtn, this.footNote, this.mdBtn),
    );
    this.renderCv();
    this.renderPageBox();
  }

  /** "Read this page" for pages the panel knows how to read (Resdex profiles). */
  private pageMsg: { text: string; bad?: boolean; details?: string[] } | undefined;

  private renderPageBox(message?: { text: string; bad?: boolean; details?: string[] }, working?: string): void {
    if (!working) this.pageMsg = message;
    const readable = !!readableOrigin(this.profileUrl);
    this.pageBox.hidden = !readable;
    if (!readable) return clear(this.pageBox);
    fill(this.pageBox,
      h("div", { class: "page-actions" },
        h("button", { type: "button", class: "btn secondary small", disabled: !!working || this.busy, onclick: () => this.readPage() },
          working === "page" ? "Reading page…"
            : urlKey(this.tabUrl) !== urlKey(this.profileUrl) ? "Capture this page"
            : this.autoReadKey === urlKey(this.profileUrl) ? "Read again" : "Read this page"),
        this.pdf ? null : h("button", { type: "button", class: "btn link", disabled: !!working || this.busy, onclick: () => this.getCv() },
          working === "cv" ? "Getting CV…" : "Get attached CV"),
        this.pdf && !this.pdfIsGenerated() ? null : h("button", { type: "button", class: "btn link", disabled: !!working || this.busy, onclick: () => this.getOriginalCv() },
          working === "original" ? "Getting original CV…" : "Get original CV")),
      message ? h("div", { class: message.bad ? "error" : "ok", role: "status" }, message.text) : null,
      message?.details?.length ? h("details", { class: "diag" }, h("summary", {}, "What the panel saw"),
        h("ul", {}, ...message.details.map((d) => h("li", {}, d)))) : null);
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
      this.tabId = tab?.id;
      this.onTabChanged();
    };
    const onActivated: Parameters<typeof chrome.tabs.onActivated.addListener>[0] = (info) => { if (info.windowId === win.id) void read(); };
    const onUpdated: Parameters<typeof chrome.tabs.onUpdated.addListener>[0] = (_id, change, tab) => {
      if (change.url && tab.active && tab.windowId === win.id) void read();
      else if (change.status === "complete" && tab.active && tab.windowId === win.id && urlKey(tab.url) === urlKey(this.profileUrl)) void this.autoRead();
    };
    chrome.tabs.onActivated.addListener(onActivated);
    chrome.tabs.onUpdated.addListener(onUpdated);
    this.tabListeners.push(() => chrome.tabs.onActivated.removeListener(onActivated), () => chrome.tabs.onUpdated.removeListener(onUpdated));
    const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
    this.tabUrl = tab?.url ?? "";
    this.tabId = tab?.id;
  }

  private isDirty(): boolean {
    if (this.pdf) return true;
    return Object.values(this.form.getValues()).some((v) => (Array.isArray(v) ? v.length > 0 : v.trim() !== ""));
  }

  /** The recruiter moved to another page. Never throw away typed work without asking. */
  /** True when the recruiter typed into this form (page and CV values can always be read again). */
  private hasTyped(): boolean {
    return this.isDirty() && Object.values(this.sources).includes("typed");
  }

  /**
   * The recruiter moved to another page. The form moves with them, and the old form stays as a
   * draft for its page. Only when they typed something does the panel ask first.
   */
  private onTabChanged(): void {
    if (urlKey(this.tabUrl) === urlKey(this.profileUrl)) { this.movedBar.hidden = true; this.renderPageBox(this.pageMsg); return; }
    if (this.busy) return;
    if (!this.hasTyped()) { void this.loadPage(this.tabUrl); return; }
    this.renderPageBox(this.pageMsg);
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
    clear(this.pageNotes);
    clear(this.form.slot("email"));

    const draft = url ? await getDraft(urlKey(url)) : null;
    // An old draft may say "other" for a page now recognised (Resdex was once missed).
    const detected = detectPlatform(url);
    this.platform = draft?.platform && draft.platform !== "other" ? draft.platform : detected;
    this.sources = draft?.sources ?? {};
    this.form.setValues(draft?.values ?? emptyValues());
    this.form.setErrors({});
    this.form.setSources(this.sources);
    this.platformSelect.value = this.platform;
    this.pageLabel.textContent = shortUrl(url);
    this.pageLabel.title = url;
    this.renderCv(draft?.hadCv ? { text: "Draft restored. Attach the CV again, it is not kept in drafts." } : undefined);
    this.pageNotesList = [];
    this.pageDropped = [];
    this.formIdentity = null;
    this.readGen++;
    this.renderPageBox();
    this.refreshSave();
    this.scheduleEmailCheck(0);
    void this.autoRead();
  }

  /**
   * Reads a readable page once without a click, but only where the recruiter already allowed
   * reading (Chrome only asks inside a click). Fills empty fields only, like every source.
   */
  private async autoRead(): Promise<void> {
    const origin = readableOrigin(this.profileUrl);
    const key = urlKey(this.profileUrl);
    if (!origin || this.busy || this.autoReadKey === key) return;
    const allowed = await chrome.permissions.contains({ origins: [origin] }).catch(() => false);
    if (!allowed || this.disposed || urlKey(this.profileUrl) !== key) return;
    await this.readPageNow(true);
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

  // ---- reading the page ----------------------------------------------------------------

  /**
   * Starts inside the click on purpose: Chrome only shows its permission prompt during a click.
   * Once allowed, the request resolves straight away without a prompt.
   */
  private readPage(): void {
    // The tab is on another page than this form: capture that page (this form stays as a draft).
    const moved = urlKey(this.tabUrl) !== urlKey(this.profileUrl);
    const origin = readableOrigin(moved ? this.tabUrl : this.profileUrl);
    if (this.busy) return;
    if (!origin) { if (moved) void this.loadPage(this.tabUrl); return; }
    chrome.permissions.request({ origins: [origin] }).then(
      async (granted) => {
        if (!granted) return this.renderPageBox({ text: "Uhire Capture needs your permission to read Naukri pages. Click Read this page again and choose Allow.", bad: true });
        if (moved) { this.autoReadKey = ""; await this.loadPage(this.tabUrl); return; } // loadPage reads it
        await this.readPageNow(false);
      },
      () => this.renderPageBox({ text: "Chrome did not allow reading this page.", bad: true }));
  }

  /** Copies every frame of the tab (Resdex can show the profile inside a frame). */
  private async captureFrames(tabId: number): Promise<FrameCapture[]> {
    const run = async (allFrames: boolean) => {
      const results = await chrome.scripting.executeScript({ target: { tabId, allFrames }, func: captureFrame });
      return results
        .filter((r) => r.result && typeof (r.result as { html?: unknown }).html === "string")
        .map((r) => ({ frameId: r.frameId, ...(r.result as Omit<FrameCapture, "frameId">) }));
    };
    // One frame Chrome will not enter (another site's frame) fails the whole all-frames call.
    try { return await run(true); } catch { return await run(false).catch(() => []); }
  }

  /**
   * Captures until the page stops changing: Resdex swaps candidates without reloading, so a read
   * taken mid-swap could mix two people. Gives up after a few tries and uses the last copy.
   */
  private async captureSettled(tabId: number, gen: number): Promise<FrameCapture[]> {
    const key = (fs: FrameCapture[]) => fs.map((f) => f.text).join("\u0000");
    let frames = await this.captureFrames(tabId);
    for (let i = 0; i < 4 && gen === this.readGen; i++) {
      await sleep(SETTLE_MS);
      const again = await this.captureFrames(tabId);
      const same = key(again) === key(frames);
      frames = again;
      if (same) break;
    }
    return frames;
  }

  /** `auto`: started by the panel itself, so a page that is not a profile stays quiet. */
  private async readPageNow(auto: boolean): Promise<void> {
    const forUrl = this.profileUrl;
    const tabId = this.tabId;
    const gen = this.readGen;
    // Never read one page into a form that belongs to another.
    if (tabId === undefined || urlKey(this.tabUrl) !== urlKey(forUrl)) {
      if (!auto && tabId !== undefined) void this.loadPage(this.tabUrl);
      return;
    }
    this.renderPageBox(undefined, "page");
    // Copies the page as it is on screen. Nothing runs in the page beyond this, and the HTML
    // never leaves the panel: only the checked form values are sent when the recruiter saves.
    let read: ReturnType<typeof readProfileFrames> | null = null;
    for (let attempt = 0; attempt < (auto ? 3 : 1); attempt++) {
      if (attempt) await sleep(STALE_RETRY_MS);
      const frames = await this.captureSettled(tabId, gen);
      if (this.disposed || gen !== this.readGen || urlKey(this.profileUrl) !== urlKey(forUrl)) return;
      const top = frames.find((f) => f.frameId === 0) ?? frames[0];
      if (!top) return this.renderPageBox(auto ? undefined : { text: "Could not read this page. Reload it and try again.", bad: true });
      if (urlKey(top.url) !== urlKey(forUrl)) return this.renderPageBox(auto ? undefined : { text: "The tab moved to another page while reading. Try again.", bad: true });
      read = readProfileFrames(frames, new Date());
      if (!read.ok) break;
      // The address changed but the page may still show the previous candidate: wait for it.
      const who = candidateIdentity(read.values);
      const stale = this.lastRead && this.lastRead.key !== urlKey(forUrl) && who && sameCandidate(who, this.lastRead.who);
      if (!stale) break;
      if (attempt === (auto ? 2 : 0)) {
        return this.renderPageBox({ text: "This page still shows the previous candidate. Click Read again once the new profile has loaded.", bad: true });
      }
    }
    if (!read) return;
    if (!read.ok) return this.renderPageBox(auto ? undefined : { text: read.message, bad: true, details: read.diagnostics });

    const who = candidateIdentity(read.values);
    if (!sameCandidate(this.formIdentity, who)) return this.showOtherCandidate(who);
    this.formIdentity ??= who;
    this.lastRead = { key: urlKey(forUrl), who };
    this.autoReadKey = urlKey(forUrl);

    const values = this.form.getValues();
    const filled = mergeIntoEmpty(values, read.values);
    for (const key of filled) this.sources[key] = "page";
    this.form.setValues(values);
    this.form.setSources(this.sources);
    this.form.clearErrors(filled);
    this.topError.hidden = true;
    const shown = filled.filter((k) => k !== "resumeText").length;
    this.renderPageBox({ text: shown
      ? `Filled ${shown} field${shown === 1 ? "" : "s"} from this page. Check them before saving.`
      : "Nothing new to fill from this page." });
    this.pageNotesList = read.notes;
    this.pageDropped = read.dropped;
    // A Naukri profile was read, so the source is not "other", whatever the address looked like.
    if (this.platform === "other") {
      this.platform = "resdex";
      this.platformSelect.value = this.platform;
    }
    this.renderDropped(this.pageNotes, read.dropped, "this page", read.notes);
    if (filled.includes("email")) {
      this.exists = null;
      clear(this.form.slot("email"));
      this.refreshSave();
      this.scheduleEmailCheck(0);
    }
    this.scheduleDraft();

    // The attached CV is the primary source. Resdex lazy loads it, so if it is not there yet,
    // look again a few times while the recruiter stays on this candidate.
    if (this.pdf) return;
    // The original file first, once per page. The generated CV is the fallback.
    // A second read while the first is still fetching waits for that fetch, not a new one.
    let tried = this.originalTried.get(urlKey(forUrl));
    if (!tried) {
      this.renderPageBox(this.pageMsg, "original");
      tried = this.originalCvNow(tabId, gen, { frameId: read.frameId, auto: true });
      this.originalTried.set(urlKey(forUrl), tried);
    }
    const got = await tried;
    if (got || this.pdf || this.disposed || gen !== this.readGen) return;
    if (read.cvText) return this.useResdexCv(read.cvText, read.values);
    if (auto) void this.waitForCv(tabId, gen);
  }

  private async waitForCv(tabId: number, gen: number): Promise<void> {
    for (let i = 0; i < CV_RETRIES; i++) {
      await sleep(CV_RETRY_MS);
      if (this.disposed || gen !== this.readGen || this.pdf || this.busy) return;
      if (await this.cvFromPage(tabId, gen, true)) return;
    }
    if (gen === this.readGen && !this.pdf) {
      this.renderCv({ text: "The attached CV has not loaded on Resdex yet. Scroll down to the CV there, then click Get attached CV." });
    }
  }

  /** Reads the CV text from the page now. True when a CV was found and attached. */
  private async cvFromPage(tabId: number, gen: number, quiet: boolean): Promise<boolean> {
    const frames = await this.captureFrames(tabId);
    if (this.disposed || gen !== this.readGen) return false;
    const read = readProfileFrames(frames, new Date());
    if (!read.ok || !read.cvText) {
      if (!quiet) this.renderPageBox({ text: "The attached CV has not loaded on Resdex yet. Scroll down to the CV there, then try again.", bad: true });
      return false;
    }
    if (!sameCandidate(this.formIdentity, candidateIdentity(read.values))) {
      if (!quiet) this.showOtherCandidate(candidateIdentity(read.values));
      return false;
    }
    await this.useResdexCv(read.cvText, read.values);
    return true;
  }

  /** "Get attached CV": Chrome only asks for permission inside the click, so it starts here. */
  private getCv(): void {
    const origin = readableOrigin(this.profileUrl);
    const tabId = this.tabId;
    if (!origin || this.busy || tabId === undefined) return;
    if (urlKey(this.tabUrl) !== urlKey(this.profileUrl)) return this.readPage();
    const gen = this.readGen;
    chrome.permissions.request({ origins: [origin] }).then(
      async (granted) => {
        if (!granted) return this.renderPageBox({ text: "Uhire Capture needs your permission to read Naukri pages.", bad: true });
        this.renderPageBox(undefined, "cv");
        if (!(await this.cvFromPage(tabId, gen, false))) return;
        this.renderPageBox(this.pageMsg);
      },
      () => this.renderPageBox({ text: "Chrome did not allow reading this page.", bad: true }));
  }

  /** Pages where the original CV was already tried on its own, so it is not clicked again. */
  private originalTried = new Map<string, Promise<boolean>>();

  private pdfIsGenerated(): boolean {
    return !!this.pdf?.name.endsWith(GENERATED_SUFFIX);
  }

  /**
   * "Get original CV": clicks Resdex's own Download CV button and catches the file in the page
   * (see download.ts), then attaches it in place of the generated one. Only on the recruiter's
   * click: a download on Resdex may count against the account's CV download limit.
   */
  private getOriginalCv(): void {
    const origin = readableOrigin(this.profileUrl);
    const tabId = this.tabId;
    if (!origin || this.busy || tabId === undefined) return;
    if (urlKey(this.tabUrl) !== urlKey(this.profileUrl)) return this.readPage();
    const gen = this.readGen;
    chrome.permissions.request({ origins: [origin] }).then(
      async (granted) => {
        if (!granted) return this.renderPageBox({ text: "Uhire Capture needs your permission to read Naukri pages.", bad: true });
        this.renderPageBox({ text: "Getting the original CV from Resdex. If Resdex asks you to confirm the download, confirm it." }, "original");
        await this.originalCvNow(tabId, gen, { auto: false });
      },
      () => this.renderPageBox({ text: "Chrome did not allow reading this page.", bad: true }));
  }

  /**
   * Catches the original file (see download.ts). On its own after a page read (`auto`), failures
   * stay quiet: the reason goes under "What the panel saw" and the generated CV is used instead.
   * True when an original PDF was attached.
   */
  private async originalCvNow(tabId: number, gen: number, opts: { frameId?: number; auto: boolean }): Promise<boolean> {
    let frameId = opts.frameId;
    if (frameId === undefined) {
      // The file must be for the candidate in this form: check the page first, in the profile frame.
      const read = readProfileFrames(await this.captureFrames(tabId), new Date());
      if (this.disposed || gen !== this.readGen) return false;
      if (!read.ok) { this.renderPageBox({ text: read.message, bad: true }); return false; }
      if (!sameCandidate(this.formIdentity, candidateIdentity(read.values))) { this.showOtherCandidate(candidateIdentity(read.values)); return false; }
      frameId = read.frameId;
    }
    const fail = (text: string, details: string[] = []) => {
      if (opts.auto) {
        const base = this.pageMsg ?? { text: "" };
        this.renderPageBox({ ...base, details: [...(base.details ?? []), `Original CV: ${text}`, ...details] });
      } else {
        const kept = this.pdfIsGenerated() ? " The generated CV is kept." : "";
        this.renderPageBox({ text: `${text}${kept}`, bad: true, details });
      }
      return false;
    };
    let res: GrabResult | undefined;
    try {
      const [out] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] }, world: "MAIN", func: grabOriginalCv,
        args: opts.auto ? [ORIGINAL_CV_AUTO_WAIT_MS, ORIGINAL_CV_QUIET_MS] : [ORIGINAL_CV_WAIT_MS, ORIGINAL_CV_WAIT_MS],
      });
      res = out?.result as GrabResult | undefined;
    } catch (e) {
      if (this.disposed || gen !== this.readGen) return false;
      return fail(`Could not run on this page: ${(e as Error).message}`);
    }
    if (this.disposed || gen !== this.readGen) return false;
    if (!res) return fail("The page gave no answer. Reload Resdex and try again.");
    if (!res.ok) return fail(res.reason, res.seen);
    if (res.kind !== "pdf") {
      return fail(`Resdex gave the original CV as a ${res.kind === "rtf" ? "RTF" : "Word"} file (${res.name}). `
        + "Uhire takes PDF CVs only for now, so it cannot be saved with the candidate.");
    }
    const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
    const name = /\.pdf$/i.test(res.name) ? res.name : `${res.name.replace(/\.[a-z0-9]+$/i, "")}.pdf`;
    const base = opts.auto && this.pageMsg ? `${this.pageMsg.text} ` : "";
    this.renderPageBox({ text: `${base}Original CV from Resdex attached (${name}).` });
    await this.attach(new File([bytes], name, { type: "application/pdf" }));
    return !!this.pdf && this.pdf.name === name.slice(0, 150);
  }

  /**
   * Resdex shows the attached CV as text, not a file, and Uhire reads PDF CVs only: the text goes
   * into a plain PDF, which is then attached and read like any CV. Nothing is fetched from Naukri.
   */
  private async useResdexCv(cvText: string, pageValues: FormValues): Promise<void> {
    const name = [pageValues.firstName, pageValues.lastName].map((v) => String(v ?? "").trim()).filter(Boolean).join(" ");
    const slug = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "candidate";
    const pdf = textToPdf(cvText, `${GENERATED_LABEL}${name ? ` - ${name}` : ""}`, name);
    await this.attach(new File([pdf], `${slug}${GENERATED_SUFFIX}`, { type: "application/pdf" }));
  }

  /** This page shows someone other than the candidate in this form. */
  private showOtherCandidate(who: Identity | null): void {
    const name = who?.name ? ` (${who.name.replace(/\b\w/g, (c) => c.toUpperCase())})` : "";
    fill(this.pageBox,
      h("div", { class: "error", role: "alert" }, `This page now shows a different candidate${name} from the one in this form. Nothing was filled.`),
      h("button", { type: "button", class: "btn secondary small", onclick: () => void this.startOver() }, "Start a new capture for this candidate"));
  }

  /** Clears this page's form (and its draft) so the candidate now on screen can be captured. */
  private async startOver(): Promise<void> {
    if (this.busy) return;
    this.form.setValues(emptyValues());
    this.sources = {};
    this.pdf = null;
    this.parsed = null;
    await deleteDraft(urlKey(this.profileUrl));
    this.autoReadKey = "";
    await this.loadPage(this.profileUrl);
  }

  private downloadMarkdown(): void {
    const { filename, markdown } = profileToMarkdown({
      values: this.form.getValues(), platform: this.platform, profileUrl: this.profileUrl,
      notes: this.pageNotesList,
      dropped: this.pageDropped.map((d) => ({ label: d.label, value: d.value, reason: d.reason })),
    });
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown" }));
    const a = h("a", { href: url, download: filename, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /** Values a source offered that the form could not take, so the recruiter can fill them by hand. */
  private renderDropped(box: HTMLElement, dropped: Dropped[], from: string, notes: string[] = []): void {
    clear(box);
    for (const note of notes) box.append(h("div", { class: "notice warn" }, note));
    if (!dropped.length) return;
    box.append(h("details", { class: "notice warn" },
      h("summary", {}, `${dropped.length} value${dropped.length === 1 ? "" : "s"} from ${from} not used. Fill by hand if needed.`),
      h("ul", {}, ...dropped.map((d) => h("li", {}, h("strong", {}, `${d.label}: `), `"${d.value}" (${d.reason})`)))));
  }

  // ---- CV (API 4) -----------------------------------------------------------------------

  private async attach(file: File): Promise<void> {
    const res = await readPdf(file);
    if ("error" in res) return this.renderCv({ text: res.error, bad: true });
    this.pdf = res.pdf;
    this.parsed = null;
    clear(this.cvNotes);
    this.renderCv();
    this.renderPageBox(this.pageMsg);
    this.scheduleDraft();
    // The CV is the primary source, so it is read as soon as it is attached.
    await this.parse();
  }

  private removePdf(): void {
    this.pdf = null;
    this.parsed = null;
    clear(this.cvNotes);
    this.renderCv();
    this.renderPageBox(this.pageMsg);
    this.scheduleDraft();
  }

  private async parse(): Promise<void> {
    if (!this.pdf) return;
    const pdf = this.pdf;
    const forUrl = urlKey(this.profileUrl);
    this.renderCv(undefined, "Reading CV…");
    const res = await api.parseCv(this.token, pdf.base64, pdf.name);
    // The recruiter may have moved to another candidate while the CV was read: drop the result.
    if (this.disposed || this.pdf !== pdf || urlKey(this.profileUrl) !== forUrl) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      return this.renderCv({ text: res.message, bad: true });
    }
    this.parsed = res.data.parsed ?? {};
    const { values: incoming, dropped, emailSuggestion, remarksSuggestion } = normalizeParsedCv(this.parsed);
    const applied = applyCvPrimary(this.form.getValues(), incoming, this.sources);
    this.sources = applied.sources;
    this.form.setValues(applied.values);
    this.form.setSources(this.sources);
    const changed = [...applied.filled, ...applied.replaced.map((c) => c.key)];
    this.form.clearErrors(changed);
    this.topError.hidden = true;
    const shown = applied.filled.filter((k) => k !== "resumeText").length;
    const parts = [
      shown ? `Filled ${shown} field${shown === 1 ? "" : "s"} from the CV.` : "",
      applied.replaced.length ? `The CV replaced ${applied.replaced.length} value${applied.replaced.length === 1 ? "" : "s"} read from the page.` : "",
    ].filter(Boolean);
    this.renderCv({ text: parts.length ? `${parts.join(" ")} Check them before saving.` : "Nothing new to fill from this CV." });
    this.renderCvNotes(dropped, emailSuggestion);
    this.renderReplaced(applied.replaced);
    this.renderKept(applied.kept);
    const checks = [
      applied.kept.some((c) => c.key === "totalExperienceMonths") ? null
        : experienceMismatchNote(this.sources.totalExperienceMonths === "page" ? applied.values.totalExperienceMonths : null, incoming.totalExperienceMonths),
      careerGapNote(applied.values),
    ].filter((n): n is string => !!n);
    for (const n of checks) this.cvNotes.append(h("div", { class: "notice warn" }, n));
    if (remarksSuggestion) this.renderRemarksSuggestion(remarksSuggestion);
    // A note asking for the phone no longer applies once the CV gave one.
    if (String(applied.values.primaryMobile ?? "").trim()) {
      const notes = this.pageNotesList.filter((n) => !/^(Phone not revealed|No phone number)/.test(n));
      if (notes.length !== this.pageNotesList.length) {
        this.pageNotesList = notes;
        this.renderDropped(this.pageNotes, this.pageDropped, "this page", notes);
      }
    }
    this.scheduleDraft();
  }

  /** Page values the CV replaced (the CV is the primary source). The recruiter can put each one back. */
  private renderReplaced(replaced: Conflict[]): void {
    if (!replaced.length) return;

    const list = h("ul", { class: "conflicts" });
    for (const c of replaced) {
      const row = h("li", {});
      const usePage = () => {
        const res = restoreReplaced(this.form.getValues(), this.sources, c);
        if (!res.applied) return fill(row, h("span", { class: "muted" }, `${c.label}: changed since, left as it is.`));
        this.form.setValue(c.key, res.values[c.key]!);
        this.sources = res.sources;
        this.form.setSources(this.sources);
        this.scheduleDraft();
        fill(row, h("span", { class: "muted" }, `${c.label}: page value put back.`));
      };
      fill(row, h("strong", {}, `${c.label}: `), `now "${showValue(c.key, c.incoming)}" from the CV, the page said "${showValue(c.key, c.current)}" `,
        h("button", { type: "button", class: "btn link", onclick: usePage }, "Use page value"));
      list.append(row);
    }
    // A different name or date of birth usually means the CV is someone else's.
    const identity = replaced.filter((c) => ["firstName", "lastName", "dob"].includes(c.key)).map((c) => c.label.toLowerCase());
    if (identity.length) this.cvNotes.append(h("div", { class: "notice bad", role: "alert" },
      `The CV and the page give a different ${identity.join(" and ")}. Check this is the right candidate's CV before saving.`));
    this.cvNotes.append(h("details", { class: "notice warn conflict-box", open: true },
      h("summary", {}, `The CV and the page disagree on ${replaced.length} field${replaced.length === 1 ? "" : "s"}. The CV was used.`), list));
  }

  /** Page facts kept over a differing CV value (see PAGE_WINS). The recruiter can take the CV's. */
  private renderKept(kept: Conflict[]): void {
    if (!kept.length) return;

    const list = h("ul", { class: "conflicts" });
    for (const c of kept) {
      const row = h("li", {});
      const useCv = () => {
        const res = useCvValue(this.form.getValues(), this.sources, c);
        if (!res.applied) return fill(row, h("span", { class: "muted" }, `${c.label}: changed since, left as it is.`));
        this.form.setValue(c.key, res.values[c.key]!);
        this.sources = res.sources;
        this.form.setSources(this.sources);
        this.scheduleDraft();
        fill(row, h("span", { class: "muted" }, `${c.label}: CV value used.`));
      };
      fill(row, h("strong", {}, `${c.label}: `), `kept "${showValue(c.key, c.current)}" from the page, the CV reader said "${showValue(c.key, c.incoming)}" `,
        h("button", { type: "button", class: "btn link", onclick: useCv }, "Use CV value"));
      list.append(row);
    }
    this.cvNotes.append(h("details", { class: "notice warn conflict-box", open: true },
      h("summary", {}, `The page's own value was kept for ${kept.length} field${kept.length === 1 ? "" : "s"} the CV reader read differently.`), list));
  }

  /** The CV reader's summary is its own words, so it is offered, not filled. */
  private renderRemarksSuggestion(text: string): void {
    const box = h("details", { class: "notice suggestion" });
    const use = () => {
      const cur = String(this.form.getValues().remarks ?? "").trim();
      const next = cur ? `${cur}\n\n${text}` : text;
      this.form.setValue("remarks", next.slice(0, 2000));
      this.onFieldInput("remarks");
      fill(box, h("span", { class: "muted" }, "Added to Remarks. Check it against the CV before saving."));
    };
    fill(box, h("summary", {}, "Suggested remarks from the CV reader (not filled)"),
      h("p", { class: "wrap" }, text),
      h("button", { type: "button", class: "btn link", onclick: use }, "Add to Remarks"));
    this.cvNotes.append(box);
  }

  private renderCvNotes(dropped: Dropped[], emailSuggestion: string | null): void {
    this.renderDropped(this.cvNotes, dropped, "the CV");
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
      profileUrl: stableProfileUrl(this.profileUrl),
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

const SETTLE_MS = 600;
const STALE_RETRY_MS = 1500;
const CV_RETRIES = 4;
const CV_RETRY_MS = 1500;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function openPortal(path: string): void {
  // Only ever open a path on the Uhire portal, whatever the server sends back.
  if (!path.startsWith("/") || path.startsWith("//")) return;
  void chrome.tabs.create({ url: PORTAL_BASE + path });
}

/** A form value as a recruiter reads it: durations in years and months, lists comma separated. */
function showValue(key: string, v: unknown): string {
  if (Array.isArray(v)) return v.join(", ");
  if (FIELD_BY_KEY.get(key)?.kind === "duration" && String(v).trim() !== "" && Number.isFinite(Number(v))) return formatMonths(Number(v));
  return String(v);
}
