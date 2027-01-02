/** The capture screen: page reading, CV attach, the form, duplicate check and saving. */
import { afterCvSend, sendCv, api, type CaptureBody } from "../shared/api";
import { BODY_MAX_BYTES, EMAIL_CHECK_DEBOUNCE_MS, PORTAL_BASE } from "../shared/config";
import { fieldsForMessage, mapErrorList } from "../shared/errors";
import { FIELD_BY_KEY, PLATFORMS, emptyValues, labelOf, type FormValues, type Platform } from "../shared/fields";
import { mergeIntoEmpty, normalizeParsedCv, type Dropped, type ParsedCv } from "../shared/normalize";
import { applyCvPrimary, restoreReplaced, useCvValue, type Conflict } from "../shared/conflicts";
import { careerGapNote, experienceMismatchNote, formatMonths } from "../shared/checks";
import { candidateIdentity, sameCandidate, type Identity } from "../shared/identity";
import { GENERATED_LABEL, textToPdf } from "../shared/textpdf";
import { profileToMarkdown } from "../shared/export/markdown";
import { captureFrame, readableOrigin, readProfileFrames, type FrameCapture } from "../shared/pageread";
import { isWordFile, readPdf, wordToPdfFile, type PdfFile } from "../shared/pdf";
import { cvDownload, fromNaukri, readLocalFile } from "../shared/downloads";
import { wordKind } from "../shared/word";
import { askOnCallItems, averageSeconds, formatSeconds, remarksOnSave, sectionCounts, splitNotes, todayOnly } from "../shared/review";

const GENERATED_SUFFIX = "-generated-from-resdex-profile.pdf";
const MAKING_PDF = "Making a PDF from the page text…";
/** A finished download older than this is not offered (it is probably someone else's CV). */
const DOWNLOAD_FRESH_MS = 5 * 60 * 1000;
import { detectPlatform, shortUrl, stableProfileUrl, urlKey } from "../shared/platform";
import { newProfileKey, pageProfileKey, type ActivityLog, type ActivityTags } from "../shared/activity";
import { addTodayEntry, deleteDraft, getDraft, getTodayLog, saveDraft, type FieldSource } from "../shared/storage";
import { formatBytes, isValidEmail } from "../shared/util";
import { validateForm, type FieldErrors } from "../shared/validate";
import { clear, fill, h } from "./dom";
import { FormView } from "./form";
import type { RoleBar } from "./roles";
import { ScreenView } from "./screen";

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
  /** Fields where the page and the CV differ: the only fields that carry a badge. */
  private flags = new Set<string>();
  /** The panel's own checks on the CV (experience mismatch, career gap, someone else's CV). */
  private checkNotes: string[] = [];
  /** Text a page offered for Remarks. Kept out of the Remarks box, added only on save. */
  private pageRemarks: string[] = [];
  /** The recruiter chose to go on without a CV for now. */
  private skipCv = false;
  /** Whether the call list is saved into Remarks (on by default, the recruiter can untick it). */
  private callListToRemarks = true;
  /** Where the duplicate check stands, for the banner at the top. */
  private dup: "none" | "checking" | "new" | "exists" | "failed" = "none";
  /** When this form was started, to time the capture. */
  private startedAt = Date.now();
  private overviewTimer = 0;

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
  private stepsNav = h("nav", { class: "steps", "aria-label": "Capture steps" });
  private readyBox = h("div", { class: "ready" });
  private reviewBox = h("div", { class: "review" });
  private draftNote = h("div", { class: "draft-note" });
  private fileInput = h("input", { type: "file", accept: "application/pdf,.pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document", hidden: true, onchange: () => {
    const f = this.fileInput.files?.[0];
    this.fileInput.value = "";
    if (f) void this.attach(f);
  } });

  private tabListeners: (() => void)[] = [];

  /** The CV being read by Uhire right now, if any. */
  private readingPdf: { base64: string; name: string } | null = null;

  /** Quick screen against the chosen job role. Hidden on a server without the job role endpoints. */
  private screen: ScreenView;

  constructor(private root: HTMLElement, private token: string, private onUnpaired: (message: string) => void,
    private onSaved: () => void = () => {}, private roles: RoleBar | null = null,
    /** Null until the recruiter agrees to the notice: nothing is counted before that. */
    private activity: ActivityLog | null = null) {
    this.screen = new ScreenView({
      token,
      onUnpaired: (m) => this.onUnpaired(m),
      pageKey: () => urlKey(this.profileUrl),
      values: () => this.form.getValues(),
      pdf: () => this.pdf,
      readingCv: () => !!this.pdf && this.readingPdf === this.pdf,
      profileKey: () => this.tags().profileKey,
      setRemarks: (text) => { this.form.setValue("remarks", text); this.onFieldInput("remarks"); },
      saveDraft: () => this.flushDraft(),
    }, roles);
    // Opened before a role was chosen (or before the stored one loaded): it now counts for that role.
    roles?.subscribe(() => { if (this.viewed && !this.viewed.jobRoleId && roles.chosen) this.recordView(); });
  }

  // ---- team reports (activity.ts) ---------------------------------------------------------

  /** Names this form's profile in the team reports. */
  private profileKey = newProfileKey();
  /** The profile page read into this form, and the role it was counted for. */
  private viewed: { jobRoleId: string | null } | null = null;

  private tags(): ActivityTags {
    if (!this.activity) return {};
    const jobRoleId = this.roles?.chosen?.id;
    return { profileKey: this.profileKey, ...(jobRoleId ? { jobRoleId } : {}) };
  }

  private recordView(): void {
    if (!this.activity) return;
    const jobRoleId = this.roles?.chosen?.id ?? null;
    if (this.viewed && this.viewed.jobRoleId === jobRoleId) return;
    this.viewed = { jobRoleId };
    void this.activity.record({ profileKey: this.profileKey, jobRoleId, openedAt: new Date().toISOString() });
  }

  /** The recruiter has just agreed: the profile already on screen counts too. */
  startActivity(log: ActivityLog): void {
    this.activity = log;
    if (this.wasRead()) this.recordView();
  }

  async start(): Promise<void> {
    this.root.replaceChildren(this.body);
    this.renderForm();
    // Typed work is saved on a short delay. Closing or hiding the panel saves it at once.
    const flush = () => { if (!this.disposed && this.profileUrl) this.flushDraft(); };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", flush);
    this.tabListeners.push(() => window.removeEventListener("pagehide", flush), () => document.removeEventListener("visibilitychange", flush));
    // Keyboard first: Ctrl+Enter (Cmd+Enter) saves, Alt+Shift+C reads the page again.
    const onKey = (e: KeyboardEvent) => {
      // On the Copilot tab the capture screen is hidden: its shortcuts are off.
      if (this.root.hidden) return;
      if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void this.save(); }
      else if (e.altKey && e.shiftKey && e.code === "KeyC") { e.preventDefault(); this.captureShortcut(); }
    };
    document.addEventListener("keydown", onKey);
    this.tabListeners.push(() => document.removeEventListener("keydown", onKey));
    // The same shortcut pressed on the Naukri page itself reaches the panel through the background.
    const onMessage = (m: unknown) => { if ((m as { type?: string })?.type === "capture-shortcut") this.captureShortcut(); };
    chrome.runtime.onMessage.addListener(onMessage);
    this.tabListeners.push(() => chrome.runtime.onMessage.removeListener(onMessage));
    this.fileAccess = await chrome.extension.isAllowedFileSchemeAccess();
    await this.watchTabs();
    this.watchDownloads();
    await this.loadPage(this.tabUrl);
  }

  /** The form's current values (Copilot keeps the candidate's personal details out of messages). */
  formValues(): FormValues {
    return this.form.getValues();
  }

  dispose(): void {
    this.disposed = true;
    this.flushDraft();
    this.screen.dispose();
    this.tabListeners.forEach((off) => off());
    this.emailCheck?.abort();
    clearTimeout(this.emailTimer);
  }

  // ---- layout ---------------------------------------------------------------------------

  private renderForm(): void {
    this.body.replaceChildren(
      this.stepsNav,
      h("div", { class: "source-row" }, h("label", { class: "sr" }, "Source"), this.platformSelect, this.pageLabel),
      this.movedBar,
      // Who this is and whether Uhire has them, then the CV, then only what needs a decision.
      this.readyBox, this.pageBox, this.cvBox, this.pageNotes, this.cvNotes, this.screen.el, this.reviewBox, this.fileInput,
      this.form.el,
      h("div", { class: "footer" }, this.topError, this.saveBtn,
        h("div", { class: "save-hint" }, "Ctrl+Enter saves. Only real blockers stop a save; flags go with the candidate."),
        this.footNote, h("div", { class: "foot-row" }, this.draftNote, this.mdBtn)),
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
            : this.autoReadKey === urlKey(this.profileUrl) ? "Read again" : "Read this page")),
      message ? h("div", { class: message.bad ? "error" : "ok", role: "status" }, message.text) : null,
      message?.details?.length ? h("details", { class: "diag" }, h("summary", {}, "What the panel saw"),
        h("ul", {}, ...message.details.map((d) => h("li", {}, d)))) : null);
  }

  private renderCv(message?: { text: string; bad?: boolean }, working?: string): void {
    clear(this.cvBox);
    const pick = () => this.fileInput.click();
    const naukri = !!readableOrigin(this.profileUrl);
    if (!this.pdf && naukri && this.skipCv) {
      this.cvBox.append(h("div", { class: "cv-skipped" }, "CV skipped for now. ",
        h("button", { type: "button", class: "btn link", onclick: () => { this.skipCv = false; this.renderCv(); this.renderOverview(); } }, "Get the CV after all")));
    } else if (!this.pdf && naukri) this.cvBox.append(this.downloadStep(working));
    if (!this.pdf && !(naukri && this.skipCv)) {
      const drop = h("button", { type: "button", class: naukri ? "dropzone small" : "dropzone", onclick: pick },
        h("strong", {}, naukri ? "Or attach a CV file yourself" : "Attach CV (PDF or Word)"), h("span", {}, "Drop it here or click to choose"));
      drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("over"));
      drop.addEventListener("drop", (e) => {
        e.preventDefault();
        drop.classList.remove("over");
        const f = e.dataTransfer?.files?.[0];
        if (f) void this.attach(f);
      });
      this.cvBox.append(drop);
    } else if (this.pdf) {
      this.cvBox.append(h("div", { class: "cv-file" },
        h("div", { class: "cv-name" }, h("strong", {}, this.pdf.name), h("span", { class: "muted" }, formatBytes(this.pdf.bytes))),
        h("div", { class: "cv-actions" },
          h("button", { type: "button", class: "btn primary small", disabled: !!working || this.busy, onclick: () => void this.parse() },
            working ?? (this.parsed ? "Read CV again" : "Fill form from CV")),
          h("button", { type: "button", class: "btn link", disabled: !!working || this.busy, onclick: () => this.removePdf() }, "Remove"))));
    }
    if (working && !this.pdf && working !== MAKING_PDF) this.cvBox.append(h("div", { class: "ok", role: "status" }, working));
    if (this.pdfIsGenerated()) this.cvBox.append(h("div", { class: "notice warn" },
      "Made from the CV text on the page, not the candidate's file. Click Download CV on Resdex to replace it with the original."));
    if (this.convertedFrom && this.pdf) this.cvBox.append(h("div", { class: "muted" }, "Converted from the Word CV to PDF (text only) for Uhire."));
    const offer = this.downloadRow();
    if (offer) this.cvBox.append(offer);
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
    // On the Saved screen: the next Naukri profile opened starts a new capture by itself. Other
    // tabs (Uhire itself, after Open in Uhire) leave the Saved screen as it is.
    if (!this.body.contains(this.form.el)) {
      if (this.busy || !readableOrigin(this.tabUrl)) return;
      this.renderForm();
      void this.loadPage(this.tabUrl);
      return;
    }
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
    this.download = null;
    this.convertedFrom = null;
    this.parsed = null;
    this.exists = null;
    this.dup = "none";
    this.flags = new Set();
    this.checkNotes = [];
    this.pageRemarks = [];
    this.skipCv = false;
    this.callListToRemarks = true;
    this.startedAt = Date.now();
    this.form.setFlags([]);
    this.form.openAll();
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
    this.profileKey = draft?.profileKey ?? newProfileKey();
    this.viewed = null;
    this.form.setValues(draft?.values ?? emptyValues());
    this.form.setErrors({});
    this.form.setSources(this.sources);
    this.platformSelect.value = this.platform;
    this.pageLabel.textContent = shortUrl(url);
    this.pageLabel.title = url;
    this.renderCv(draft?.hadCv ? { text: "Draft restored. Attach the CV again, it is not kept in drafts." } : undefined);
    this.pageNotesList = [];
    this.pageDropped = [];
    this.screen.pageChanged(draft?.verdicts);
    this.formIdentity = null;
    this.readGen++;
    this.renderPageBox();
    this.refreshSave();
    this.scheduleEmailCheck(0);
    this.renderOverview();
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

  // ---- overview: steps, who this is, what to check, what to ask ---------------------------

  private scheduleOverview(): void {
    clearTimeout(this.overviewTimer);
    this.overviewTimer = window.setTimeout(() => this.renderOverview(), 150);
  }

  /** A field the recruiter has decided on: its flag goes. */
  private decided(key: string): void {
    if (!this.flags.delete(key)) return;
    this.form.setFlags(this.flags);
    this.renderOverview();
  }

  private isProfile(): boolean {
    return !!readableOrigin(this.profileUrl);
  }

  private wasRead(): boolean {
    return this.autoReadKey === urlKey(this.profileUrl) && !!this.profileUrl;
  }

  private callItems(): string[] {
    const { askOnCall } = splitNotes(this.pageNotesList);
    return askOnCallItems(this.form.getValues(), [...askOnCall, ...this.checkNotes]);
  }

  private renderOverview(): void {
    clearTimeout(this.overviewTimer);
    if (this.disposed) return;
    this.renderSteps();
    this.renderReady();
    this.renderReview();
    this.draftNote.textContent = this.profileUrl && this.isDirty() ? "Draft kept for this profile" : "";
    this.screen.render();
  }

  /** Page read, CV, Review, Save: where this capture is. Each step scrolls to its part. */
  private renderSteps(): void {
    const profile = this.isProfile();
    this.stepsNav.hidden = !profile;
    if (!profile) return clear(this.stepsNav);
    const read = this.wasRead();
    const cv = !!this.pdf || this.skipCv;
    const toCheck = this.flags.size;
    const steps: [string, boolean, HTMLElement][] = [
      ["Page read", read, this.pageBox],
      ["CV", cv, this.cvBox],
      [toCheck ? `Review (${toCheck})` : "Review", read && cv && !toCheck, this.reviewBox],
      ["Save", false, this.saveBtn],
    ];
    const current = steps.findIndex(([, done]) => !done);
    fill(this.stepsNav, ...steps.map(([label, done, target], i) =>
      h("button", { type: "button", class: `step${done ? " done" : ""}${i === current ? " current" : ""}`,
        "aria-current": i === current ? "step" : undefined, onclick: () => target.scrollIntoView({ block: "start", behavior: "smooth" }) },
        done ? `✓ ${label}` : label)));
  }

  /** Who this is, whether Uhire has them, and what to do on the page before capturing. */
  private renderReady(): void {
    clear(this.readyBox);
    const v = this.form.getValues();
    const str = (k: string) => String(v[k] ?? "").trim();
    const name = [str("firstName"), str("lastName")].filter(Boolean).join(" ");
    const email = str("email");

    // Duplicate check. The API checks by email only, so the banner says exactly that.
    const banner =
      this.dup === "exists" ? h("div", { class: "dup exists", role: "status" },
        h("strong", {}, "Already in Uhire."), " This email is on a candidate in Uhire, so it will not be saved again. ",
        this.exists?.path ? this.portalLink(this.exists.path, "Open in Uhire") : null)
      : this.dup === "new" ? h("div", { class: "dup new", role: "status" }, h("strong", {}, "✓ New to Uhire."), ` No candidate with ${email}.`)
      : this.dup === "checking" ? h("div", { class: "dup", role: "status" }, "Checking Uhire for this email…")
      : this.dup === "failed" ? h("div", { class: "dup", role: "status" }, "Could not check Uhire right now. Saving still refuses a duplicate.")
      : name ? h("div", { class: "dup", role: "status" }, "No email yet, so Uhire cannot be checked for a duplicate.")
      : null;

    const card = name ? h("div", { class: "summary-card" },
      h("div", { class: "sc-name" }, name),
      str("currentDesignation") || str("currentCompany")
        ? h("div", { class: "sc-role" }, [str("currentDesignation"), str("currentCompany")].filter(Boolean).join(" · ")) : null,
      h("dl", { class: "sc-facts" },
        ...fact("Experience", str("totalExperienceMonths") ? formatMonths(Number(str("totalExperienceMonths"))) : ""),
        ...fact("Location", str("currentLocation")),
        ...fact("Current CTC", str("currentCTC") ? `${str("currentCTC")} LPA` : ""),
        ...fact("Notice", v.noticePeriodServing === "true" ? `Serving${str("noticePeriodDays") ? `, ${str("noticePeriodDays")} days` : ""}`
          : str("noticePeriodDays") ? `${str("noticePeriodDays")} days` : "")),
      skillChips(Array.isArray(v.skills) ? v.skills : [])) : null;

    const { beforeCapture } = this.isProfile() ? splitNotes(this.pageNotesList) : { beforeCapture: [] };
    const before = beforeCapture.length ? h("div", { class: "before" },
      h("h2", {}, "Before you capture"),
      ...beforeCapture.map((n) => h("div", { class: "flag-note" }, n)),
      h("button", { type: "button", class: "btn secondary small", disabled: this.busy, onclick: () => this.readPage() },
        "Done, read the page again"),
      h("span", { class: "muted kbd-hint" }, " or press Alt+Shift+C")) : null;

    if (banner) this.readyBox.append(banner);
    if (card) this.readyBox.append(card);
    if (before) this.readyBox.append(before);
    this.readyBox.hidden = !this.readyBox.childElementCount;
  }

  /** Review by exception: how many decisions are left, and the list to ask on the call. */
  private renderReview(): void {
    clear(this.reviewBox);
    const v = this.form.getValues();
    const anything = this.wasRead() || !!this.parsed;
    if (!anything) { this.reviewBox.hidden = true; return; }
    const counts = sectionCounts(v, this.flags);
    const filled = counts.reduce((a, c) => a + c.filled, 0);
    const toCheck = this.flags.size;
    this.reviewBox.append(h("div", { class: "review-head" },
      h("strong", {}, toCheck ? `${toCheck} to check` : "Nothing to check"),
      h("span", { class: "muted" }, toCheck ? `${filled} fields filled. Fields marked "to check" differ between the page and the CV.`
        : `${filled} fields filled${this.parsed && this.wasRead() ? ", page and CV agree" : ""}.`)));

    const items = this.callItems();
    if (items.length) {
      const copy = h("button", { type: "button", class: "btn secondary small", onclick: () => {
        void navigator.clipboard.writeText(items.map((i) => `- ${i}`).join("\n")).then(() => { copy.textContent = "Copied"; });
      } }, "Copy");
      const keep = h("input", { type: "checkbox", checked: this.callListToRemarks, onchange: () => { this.callListToRemarks = keep.checked; } });
      this.reviewBox.append(h("div", { class: "ask" },
        h("div", { class: "ask-head" }, h("strong", {}, `Ask on call (${items.length})`), copy),
        h("ul", {}, ...items.map((i) => h("li", {}, i))),
        h("label", { class: "ask-keep" }, keep, " Add this list to Remarks when saving (after your own text)")));
    }
    if (this.pageRemarks.length) this.reviewBox.append(h("div", { class: "muted found-remarks" },
      "Notes found on the page (", this.pageRemarks.map((r) => r.split("\n")[0]).join("; "), ") are added to Remarks when saving, after your own text."));
    this.reviewBox.hidden = false;
  }

  /** Alt+Shift+C: capture the profile on screen (read it again, so a revealed phone is picked up). */
  private captureShortcut(): void {
    if (this.busy) return;
    const moved = urlKey(this.tabUrl) !== urlKey(this.profileUrl);
    const origin = readableOrigin(moved ? this.tabUrl : this.profileUrl);
    if (!origin) return;
    // No click here, so Chrome cannot ask: this only works once reading is allowed.
    void chrome.permissions.contains({ origins: [origin] }).then(async (ok) => {
      if (!ok) return this.renderPageBox({ text: "Click Read this page once to allow reading Naukri pages. After that Alt+Shift+C works.", bad: true });
      if (moved) { if (!this.hasTyped()) { this.autoReadKey = ""; await this.loadPage(this.tabUrl); } return; }
      await this.readPageNow(false);
    });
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
    const verdicts = Object.keys(this.screen.verdicts).length ? { verdicts: this.screen.verdicts } : {};
    if (!this.isDirty() && !verdicts.verdicts) { void deleteDraft(key); return; }
    void saveDraft(key, {
      profileUrl: this.profileUrl, platform: this.platform, values: this.form.getValues(),
      sources: this.sources, hadCv: !!this.pdf, updatedAt: Date.now(), profileKey: this.profileKey, ...verdicts,
    });
  }

  // ---- form events ----------------------------------------------------------------------

  private onFieldInput(key: string): void {
    this.sources[key] = "typed";
    this.form.setSources(this.sources);
    this.topError.hidden = true;
    if (this.flags.delete(key)) this.form.setFlags(this.flags);
    this.scheduleOverview();
    if (key === "email") {
      this.exists = null;
      this.dup = "none";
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
    this.dup = "checking";
    this.renderOverview();
    const res = await api.candidateExists(this.token, email, ctrl.signal, this.tags());
    if (ctrl.signal.aborted || this.disposed) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      // Not fatal: saving still refuses a duplicate with a 409.
      slot.replaceChildren(h("span", { class: "muted" }, "Could not check for duplicates right now."));
      this.dup = "failed";
      return this.renderOverview();
    }
    if (res.data.exists) this.showExists({ path: res.data.path });
    else {
      slot.replaceChildren(h("span", { class: "ok" }, "New to Uhire"));
      this.dup = "new";
      this.renderOverview();
    }
  }

  private showExists(exists: { path?: string }): void {
    this.exists = exists;
    this.dup = "exists";
    this.renderOverview();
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
    const pageKey = this.viewed ? null : await pageProfileKey(read.values);
    if (this.disposed || gen !== this.readGen) return;
    if (pageKey) this.profileKey = pageKey;
    this.formIdentity ??= who;
    this.lastRead = { key: urlKey(forUrl), who };
    this.autoReadKey = urlKey(forUrl);
    this.recordView();

    // Remarks are the recruiter's to write: what the page offers for them is added on save only.
    const { remarks: found, ...readValues } = read.values;
    const foundText = typeof found === "string" ? found.trim() : "";
    if (foundText && !this.pageRemarks.includes(foundText)) this.pageRemarks.push(foundText);
    const values = this.form.getValues();
    const filled = mergeIntoEmpty(values, readValues as FormValues);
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
    this.renderDropped(this.pageNotes, read.dropped, "this page");
    this.renderOverview();
    if (filled.includes("email")) {
      this.exists = null;
      clear(this.form.slot("email"));
      this.refreshSave();
      this.scheduleEmailCheck(0);
    }
    this.scheduleDraft();

    // The CV comes from the recruiter's own Download CV (step 1 in the CV box). A PDF made from
    // the page text is only made when they ask for it.
    if (!this.pdf) this.renderCv();
  }

  /** Reads the CV text from the page now. True when a CV was found and attached. */
  private async cvFromPage(tabId: number, gen: number, quiet: boolean): Promise<boolean> {
    const frames = await this.captureFrames(tabId);
    if (this.disposed || gen !== this.readGen) return false;
    const read = readProfileFrames(frames, new Date());
    if (!read.ok || !read.cvText) {
      if (!quiet) this.renderCv({ text: "The CV text has not loaded on Resdex yet. Scroll down to Attached CV there until it shows, then try again.", bad: true });
      return false;
    }
    if (!sameCandidate(this.formIdentity, candidateIdentity(read.values))) {
      if (!quiet) this.showOtherCandidate(candidateIdentity(read.values));
      return false;
    }
    await this.useResdexCv(read.cvText, read.values);
    return true;
  }

  /**
   * The fallback when Resdex has no CV file: a PDF made from the CV text on the page. Chrome only
   * asks for permission inside the click, so it starts here.
   */
  private getCv(): void {
    const origin = readableOrigin(this.profileUrl);
    const tabId = this.tabId;
    if (!origin || this.busy || tabId === undefined) return;
    if (urlKey(this.tabUrl) !== urlKey(this.profileUrl)) return this.readPage();
    const gen = this.readGen;
    chrome.permissions.request({ origins: [origin] }).then(
      async (granted) => {
        if (!granted) return this.renderCv({ text: "Uhire Capture needs your permission to read Naukri pages.", bad: true });
        this.renderCv(undefined, MAKING_PDF);
        await this.cvFromPage(tabId, gen, false);
      },
      () => this.renderPageBox({ text: "Chrome did not allow reading this page.", bad: true }));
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

  /** Whether Chrome lets the extension read downloaded files ("Allow access to file URLs"). */
  private fileAccess: boolean | null = null;

  /** Step 1 on a Naukri profile: the recruiter downloads the CV, the panel takes it from there. */
  private downloadStep(working?: string): HTMLElement {
    const openSetting = () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` });
    return h("div", { class: "cv-step", role: "group", "aria-label": "Step 1: download the CV" },
      h("div", { class: "cv-step-title" }, h("span", { class: "step-no" }, "1"), h("strong", {}, "Download the CV on Resdex")),
      h("p", {}, "Click ", h("strong", {}, "Download CV"), " on this candidate's profile. The file is attached here and read by itself. Word CVs are turned into PDF."),
      this.fileAccess === false
        ? h("div", { class: "notice bad" }, "One-time setup first: switch on ", h("strong", {}, "Allow access to file URLs"),
          " for Uhire Capture, or the panel cannot open the download. ",
          h("button", { type: "button", class: "btn link", onclick: openSetting }, "Open the setting"))
        : h("div", { class: "waiting", role: "status" }, h("span", { class: "dot" }), "Waiting for your download…"),
      h("div", { class: "cv-step-alt" }, "No CV file on Resdex? ",
        h("button", { type: "button", class: "btn link", disabled: !!working || this.busy, onclick: () => this.getCv() },
          working === MAKING_PDF ? MAKING_PDF : "Use the CV text from the page instead"),
        h("span", { class: "muted" }, " (makes a PDF from it, marked as not the original)")),
      h("div", { class: "cv-step-alt" },
        h("button", { type: "button", class: "btn link", onclick: () => { this.skipCv = true; this.renderCv(); this.renderOverview(); } }, "Skip CV for now"),
        h("span", { class: "muted" }, " (save the candidate without one, upload it in Uhire later)")));
  }

  private pdfIsGenerated(): boolean {
    return !!this.pdf?.name.endsWith(GENERATED_SUFFIX);
  }

  // ---- the recruiter's own downloads ------------------------------------------------------

  /** A CV the recruiter downloaded from Naukri, waiting to be attached. */
  private download: { id: number; path: string; name: string } | null = null;
  /** Set when the attached PDF was made from a Word CV. */
  private convertedFrom: string | null = null;

  private watchDownloads(): void {
    if (!chrome.downloads?.onChanged) return;
    const onChanged = (d: chrome.downloads.DownloadDelta) => { if (d.state?.current === "complete") void this.onDownloaded(d.id); };
    chrome.downloads.onChanged.addListener(onChanged);
    this.tabListeners.push(() => chrome.downloads.onChanged.removeListener(onChanged));
  }

  private async onDownloaded(id: number): Promise<void> {
    const [item] = await chrome.downloads.search({ id });
    const cv = item?.filename ? cvDownload(item) : null;
    if (this.disposed || !item || !cv || !fromNaukri(item)) return;
    if (item.endTime && Date.now() - Date.parse(item.endTime) > DOWNLOAD_FRESH_MS) return;
    this.download = { id, path: item.filename, name: cv.name };
    // The CV the recruiter just downloaded replaces the one generated from the page on its own.
    // A CV they attached themselves stays: then it is only offered.
    if (readableOrigin(this.profileUrl) && (!this.pdf || this.pdfIsGenerated())) await this.attachDownload(true);
    else this.renderCv();
  }

  private async attachDownload(auto: boolean): Promise<void> {
    const d = this.download;
    if (!d) return;
    if (!(await chrome.extension.isAllowedFileSchemeAccess())) {
      if (!auto || !this.pdf) this.renderCv();
      return this.renderCv({ text: `You downloaded ${d.name}. To attach downloads by themselves, Chrome needs "Allow access to file URLs" on for Uhire Capture (one time). Until then, drag the file into this box.`, bad: true });
    }
    let bytes: Uint8Array;
    try { bytes = await readLocalFile(d.path); } catch {
      return this.renderCv({ text: `Could not open ${d.name} from your Downloads. Drag it into this box instead.`, bad: true });
    }
    if (this.disposed || this.download !== d) return;
    this.download = null;
    const type = /\.pdf$/i.test(d.name) ? "application/pdf" : "application/msword";
    await this.attach(new File([bytes as Uint8Array<ArrayBuffer>], d.name, { type }));
  }

  /** The pending download, with what can be done with it. */
  private downloadRow(): HTMLElement | null {
    const d = this.download;
    if (!d) return null;
    return h("div", { class: "download-offer" },
      h("span", {}, `Downloaded: ${d.name} `),
      h("button", { type: "button", class: "btn link", onclick: () => void this.attachDownload(false) }, this.pdf ? "Use this instead" : "Attach it"),
      h("button", { type: "button", class: "btn link", onclick: () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }) }, "File access setting"),
      h("button", { type: "button", class: "btn link", onclick: () => chrome.downloads.show(d.id) }, "Show file"));
  }

  private async attach(file: File): Promise<void> {
    // Word CVs are sent as PDF: Uhire stores and reads PDF only.
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (isWordFile(file.name, file.type) || wordKind(head)) {
      this.renderCv(undefined, "Converting Word CV…");
      const name = [this.form.getValues().firstName, this.form.getValues().lastName].map((v) => String(v ?? "").trim()).filter(Boolean).join(" ");
      const conv = await wordToPdfFile(file, name);
      if ("error" in conv) return this.renderCv({ text: conv.error, bad: true });
      file = conv.file;
      this.convertedFrom = file.name.replace(/\.pdf$/, "");
    } else this.convertedFrom = null;
    const res = await readPdf(file);
    if ("error" in res) return this.renderCv({ text: res.error, bad: true });
    this.pdf = res.pdf;
    this.parsed = null;
    clear(this.cvNotes);
    this.renderCv();
    this.renderPageBox(this.pageMsg);
    this.renderOverview();
    this.scheduleDraft();
    // The CV is the primary source, so it is read as soon as it is attached.
    await this.parse();
  }

  private removePdf(): void {
    this.pdf = null;
    this.parsed = null;
    this.checkNotes = [];
    this.flags = new Set();
    this.form.setFlags([]);
    this.renderOverview();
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
    // Quick screen waits for the CV's values: it sends the form along with the CV.
    this.readingPdf = pdf;
    this.screen.render();
    const res = await api.parseCv(this.token, await sendCv(this.token, pdf), pdf.name);
    afterCvSend(pdf, res);
    if (this.readingPdf === pdf) this.readingPdf = null;
    // The recruiter may have moved to another candidate while the CV was read: drop the result.
    if (this.disposed || this.pdf !== pdf || urlKey(this.profileUrl) !== forUrl) return;
    if (!res.ok) {
      if (res.unpaired) return this.onUnpaired(res.message);
      this.screen.render();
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
    // The panel's own checks are questions for the candidate: they go on the call list.
    this.checkNotes = checks;
    if (remarksSuggestion) this.renderRemarksSuggestion(remarksSuggestion);
    // A note asking for the phone no longer applies once the CV gave one.
    if (String(applied.values.primaryMobile ?? "").trim()) {
      const notes = this.pageNotesList.filter((n) => !/^(Phone not revealed|No phone number)/.test(n));
      if (notes.length !== this.pageNotesList.length) this.pageNotesList = notes;
    }
    this.flags = new Set([...applied.replaced, ...applied.kept].map((c) => c.key));
    this.form.setFlags(this.flags);
    this.form.collapseSettled();
    this.renderOverview();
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
        this.decided(c.key);
        fill(row, h("span", { class: "muted" }, `${c.label}: page value put back.`));
      };
      fill(row, h("strong", {}, `${c.label}: `), `now "${showValue(c.key, c.incoming)}" from the CV, the page said "${showValue(c.key, c.current)}" `,
        h("button", { type: "button", class: "btn link", onclick: usePage }, "Use page value"), " ",
        h("button", { type: "button", class: "btn link", onclick: () => { this.decided(c.key); fill(row, h("span", { class: "muted" }, `${c.label}: CV value kept.`)); } }, "Keep CV value"));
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
        this.decided(c.key);
        fill(row, h("span", { class: "muted" }, `${c.label}: CV value used.`));
      };
      fill(row, h("strong", {}, `${c.label}: `), `kept "${showValue(c.key, c.current)}" from the page, the CV reader said "${showValue(c.key, c.incoming)}" `,
        h("button", { type: "button", class: "btn link", onclick: useCv }, "Use CV value"), " ",
        h("button", { type: "button", class: "btn link", onclick: () => { this.decided(c.key); fill(row, h("span", { class: "muted" }, `${c.label}: page value kept.`)); } }, "Keep page value"));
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
      ...this.tags(),
      ...(this.pdf ? { resumePdfBase64: this.pdf.base64, resumeFilename: this.pdf.name } : {}),
      ...(this.pdf && this.parsed ? { resumeParsedData: this.parsed } : {}),
    };
    // The API caps the request at 10 MB. The parsed copy is optional, so it goes first.
    if (JSON.stringify(body).length > BODY_MAX_BYTES) delete body.resumeParsedData;
    if (JSON.stringify(body).length > BODY_MAX_BYTES) return "This CV is too large to send with the candidate. Use a smaller PDF.";
    return body;
  }

  private async save(): Promise<void> {
    // Ctrl+Enter on the Saved screen does nothing: the form is not on screen.
    if (this.busy || this.exists || !this.body.contains(this.form.el)) return;
    const values = this.form.getValues();
    // Flags are not blockers: the call list goes with the candidate, in Remarks, unless unticked.
    const callItems = this.callItems();
    const sentCallItems = this.callListToRemarks && (this.wasRead() || !!this.parsed) ? callItems : [];
    values.remarks = remarksOnSave(String(values.remarks ?? ""), this.pageRemarks, sentCallItems);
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
    const pdf = this.pdf;
    if (pdf) {
      const cv = await sendCv(this.token, pdf);
      if ("resumeFileId" in cv) { delete body.resumePdfBase64; body.resumeFileId = cv.resumeFileId; }
    }
    const res = await api.capture(this.token, body);
    if (pdf) afterCvSend(pdf, res);
    this.busy = false;
    if (this.disposed) return;
    this.refreshSave();

    if (res.ok) {
      clearTimeout(this.draftTimer);
      await deleteDraft(urlKey(this.profileUrl));
      const seconds = Math.round((Date.now() - this.startedAt) / 1000);
      const name = [values.firstName, values.lastName].map((x) => String(x ?? "").trim()).filter(Boolean).join(" ");
      const cv = !!this.pdf && res.data.resumeAttached !== false;
      await addTodayEntry({ name: name || "Candidate", at: Date.now(), seconds, cv });
      this.onSaved();
      return this.renderSaved({ name, path: res.data.path, cvFailed: !!this.pdf && res.data.resumeAttached === false, cv, callItems, sentCallItems: sentCallItems.length });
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

  private renderSaved(r: { name: string; path?: string; cvFailed: boolean; cv: boolean; callItems: string[]; sentCallItems: number }): void {
    this.pdf = null;
    this.parsed = null;
    const again = () => { this.renderForm(); void this.loadPage(this.tabUrl); };
    const copy = r.callItems.length ? h("button", { type: "button", class: "btn secondary", onclick: () => {
      void navigator.clipboard.writeText(r.callItems.map((i) => `- ${i}`).join("\n")).then(() => { copy!.textContent = "Copied"; });
    } }, `Copy call list (${r.callItems.length})`) : null;
    const today = h("div", { class: "today" });
    this.body.replaceChildren(h("div", { class: "saved" },
      h("div", { class: "tick", "aria-hidden": "true" }, "✓"),
      h("h1", {}, "Saved to Uhire"),
      h("p", {}, [r.name || "Candidate", r.cv ? "CV attached" : "no CV",
        r.sentCallItems ? `${r.sentCallItems} call item${r.sentCallItems === 1 ? "" : "s"} saved in Remarks` : ""].filter(Boolean).join(" · ")),
      r.cvFailed ? h("div", { class: "notice warn" }, "The candidate was saved but the CV did not attach. Upload it in the portal.") : null,
      r.path ? this.portalLink(r.path, "Open in Uhire", "btn primary") : null,
      copy,
      h("button", { type: "button", class: "btn secondary", onclick: again }, "Capture another"),
      h("p", { class: "muted" }, "Open the next profile and the panel starts on it by itself."),
      today));
    this.profileUrl = "";
    this.form.setValues(emptyValues());
    void this.renderToday(today);
  }

  /** Today's captures on this browser, with how long each took. Kept on this computer only. */
  private async renderToday(box: HTMLElement): Promise<void> {
    const list = todayOnly(await getTodayLog(), new Date());
    if (!list.length || this.disposed) return;
    const avg = averageSeconds(list);
    const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    fill(box,
      h("h2", {}, `Today (${list.length})`),
      h("ul", {}, ...list.slice(0, 10).map((e) => h("li", {},
        h("span", { class: "t-name" }, e.name), h("span", { class: "muted" }, `${time(e.at)} · ${formatSeconds(e.seconds)}${e.cv ? "" : " · no CV"}`)))),
      avg !== null ? h("p", { class: "muted" }, `Average ${formatSeconds(avg)} per candidate`) : null);
  }
}

const SETTLE_MS = 600;
const STALE_RETRY_MS = 1500;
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

function fact(label: string, value: string): HTMLElement[] {
  return value ? [h("dt", {}, label), h("dd", {}, value)] : [];
}

function skillChips(skills: string[]): HTMLElement | null {
  if (!skills.length) return null;
  const shown = skills.slice(0, 4);
  return h("div", { class: "sc-skills" }, ...shown.map((k) => h("span", { class: "skill" }, k)),
    skills.length > shown.length ? h("span", { class: "muted" }, `+${skills.length - shown.length}`) : null);
}
