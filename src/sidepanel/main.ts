import { api, type PairedUser } from "../shared/api";
import { clearAuth, getAuth, setAuth, type Auth } from "../shared/storage";
import { CaptureView } from "./capture";
import { fill, h } from "./dom";
import { renderPair } from "./pair";

const header = document.getElementById("who")!;
const main = document.getElementById("main")!;
let view: CaptureView | null = null;

function showHeader(user: PairedUser | null, offline = false): void {
  if (!user) return header.replaceChildren();
  fill(header,
    h("span", { class: "who-name", title: user.email }, `Paired as ${user.fullName || user.email}`),
    offline ? h("span", { class: "who-off" }, "offline") : null,
    h("button", { type: "button", class: "btn link", title: "Remove the pairing from this browser", onclick: () => void unpair() }, "Unpair"),
  );
}

async function unpair(message?: string): Promise<void> {
  view?.dispose();
  view = null;
  await clearAuth();
  showHeader(null);
  renderPair(main, (auth) => void showCapture(auth), message);
}

async function showCapture(auth: Auth, offline = false): Promise<void> {
  showHeader(auth.user, offline);
  view?.dispose();
  view = new CaptureView(main, auth.token, (message) => void unpair(message));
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
