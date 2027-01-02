import { api, type PairedUser } from "../shared/api";
import { ACTIVITY_NOTICE, ActivityLog, clearActivity, hasAgreed, setAgreed } from "../shared/activity";
import { COPILOT_ENABLED } from "../shared/config";
import { clearAuth, getAuth, getTodayLog, setAuth, type Auth } from "../shared/storage";
import { todayOnly } from "../shared/review";
import { CaptureView } from "./capture";
import { fill, h } from "./dom";
import { renderPair } from "./pair";
import { RoleBar } from "./roles";
import { CopilotView } from "./copilot";

const header = document.getElementById("who")!;
const main = document.getElementById("main")!;
const roleSlot = document.getElementById("rolebar")!;
const noticeSlot = document.getElementById("notice")!;
const tabs = document.getElementById("tabs")!;
const copilotSlot = document.getElementById("copilot")!;
let view: CaptureView | null = null;
let roles: RoleBar | null = null;
let copilot: CopilotView | null = null;
let tab: "capture" | "copilot" = "capture";

/**
 * Capture and Copilot. Switching only hides one and shows the other, so the form, its draft and
 * anything typed stay exactly as they were. There are no tabs while Copilot is off (config.ts) or
 * on a server without job roles.
 */
function showTab(next: "capture" | "copilot"): void {
  tab = COPILOT_ENABLED && roles?.support === "yes" ? next : "capture";
  main.hidden = tab !== "capture";
  copilotSlot.hidden = tab !== "copilot";
  renderTabs();
  if (tab === "copilot") copilot?.shown();
}

function renderTabs(): void {
  tabs.hidden = !COPILOT_ENABLED || !roles || roles.support !== "yes";
  if (tabs.hidden) {
    if (tab !== "capture") showTab("capture");
    return tabs.replaceChildren();
  }
  const button = (id: "capture" | "copilot", label: string) => h("button", {
    type: "button", role: "tab", class: `tab${tab === id ? " active" : ""}`, "aria-selected": String(tab === id),
    onclick: () => showTab(id),
  }, label);
  fill(tabs, button("capture", "Capture"), button("copilot", "Copilot"));
}

// Alt+Shift+C is about capturing: it brings the Capture tab back.
chrome.runtime.onMessage.addListener((m: unknown) => { if ((m as { type?: string })?.type === "capture-shortcut") showTab("capture"); });
document.addEventListener("keydown", (e) => { if (e.altKey && e.shiftKey && e.code === "KeyC" && tab !== "capture") showTab("capture"); });

let shown: { user: PairedUser; offline: boolean } | null = null;

async function showHeader(user: PairedUser | null, offline = false): Promise<void> {
  shown = user ? { user, offline } : null;
  if (!user) return header.replaceChildren();
  const today = todayOnly(await getTodayLog(), new Date()).length;
  if (shown?.user !== user) return;
  fill(header,
    h("span", { class: "who-name", title: user.email }, `Paired as ${user.fullName || user.email}`),
    today ? h("span", { class: "who-count", title: "Candidates saved from this browser today" }, `· ${today} saved today`) : null,
    offline ? h("span", { class: "who-off" }, "offline") : null,
    h("button", { type: "button", class: "btn link", title: "Remove the pairing from this browser", onclick: () => void unpair() }, "Unpair"),
  );
}

async function unpair(message?: string): Promise<void> {
  view?.dispose();
  view = null;
  roles?.dispose();
  roles = null;
  copilot?.dispose();
  copilot = null;
  copilotSlot.replaceChildren();
  showTab("capture");
  noticeSlot.replaceChildren();
  await Promise.all([clearAuth(), clearActivity()]);
  void showHeader(null);
  renderPair(main, (auth) => void showCapture(auth), message);
}

async function showCapture(auth: Auth, offline = false): Promise<void> {
  const agreed = await hasAgreed();
  void showHeader(auth.user, offline);
  view?.dispose();
  roles?.dispose();
  copilot?.dispose();
  // The role bar works on its own; capture never waits for it (an older server has no roles).
  const bar = (roles = new RoleBar(auth.token, (message) => void unpair(message)));
  roleSlot.replaceChildren(bar.el);
  bar.subscribe(renderTabs);
  void bar.start();
  const log = new ActivityLog(auth.token);
  const capture = (view = new CaptureView(main, auth.token, (message) => void unpair(message),
    () => { if (shown) void showHeader(shown.user, shown.offline); }, bar, agreed ? log : null));
  if (agreed) void log.record(); // Sends what an earlier panel could not.
  else fill(noticeSlot, h("div", { class: "activity-notice", role: "status" }, h("span", {}, ACTIVITY_NOTICE),
    h("button", { type: "button", class: "btn secondary small", onclick: () => {
      noticeSlot.replaceChildren();
      void setAgreed();
      capture.startActivity(log);
    } }, "I agree")));
  if (COPILOT_ENABLED) {
    copilot = new CopilotView({
      token: auth.token,
      onUnpaired: (message) => void unpair(message),
      // Quick screen saves nothing on the server, so there is no screening for Copilot to refer to.
      screening: () => null,
      values: () => capture.formValues(),
    }, bar);
    copilotSlot.replaceChildren(copilot.el);
  }
  showTab("capture");
  await capture.start();
}

async function boot(): Promise<void> {
  const auth = await getAuth();
  if (!auth) return void unpair();
  const me = await api.me(auth.token);
  if (me.ok) {
    const fresh = { token: auth.token, user: me.data };
    await setAuth(fresh);
    return showCapture(fresh);
  }
  if (me.unpaired) return void unpair(me.message);
  // Server unreachable: keep working from the stored pairing, saving will report its own errors.
  return showCapture(auth, true);
}

void boot();
