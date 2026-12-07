import { api, type PairedUser } from "../shared/api";
import { clearAuth, getAuth, getTodayLog, setAuth, type Auth } from "../shared/storage";
import { todayOnly } from "../shared/review";
import { CaptureView } from "./capture";
import { fill, h } from "./dom";
import { renderPair } from "./pair";
import { RoleBar } from "./roles";

const header = document.getElementById("who")!;
const main = document.getElementById("main")!;
const roleSlot = document.getElementById("rolebar")!;
let view: CaptureView | null = null;
let roles: RoleBar | null = null;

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
  await clearAuth();
  void showHeader(null);
  renderPair(main, (auth) => void showCapture(auth), message);
}

async function showCapture(auth: Auth, offline = false): Promise<void> {
  void showHeader(auth.user, offline);
  view?.dispose();
  roles?.dispose();
  // The role bar works on its own; capture never waits for it (an older server has no roles).
  roles = new RoleBar(auth.token, (message) => void unpair(message));
  roleSlot.replaceChildren(roles.el);
  void roles.start();
  view = new CaptureView(main, auth.token, (message) => void unpair(message),
    () => { if (shown) void showHeader(shown.user, shown.offline); }, roles);
  await view.start();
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
