import { api } from "../shared/api";
import { setAuth, type Auth } from "../shared/storage";
import { h } from "./dom";
import { setupChecklist } from "./setup";

function deviceInfo(): string {
  const uad = (navigator as Navigator & { userAgentData?: { platform?: string; brands?: { brand: string; version: string }[] } }).userAgentData;
  const brand = uad?.brands?.find((b) => /chrome|edge|brave|opera/i.test(b.brand) && !/not/i.test(b.brand));
  if (brand && uad?.platform) return `${brand.brand} ${brand.version} on ${uad.platform}`;
  return navigator.userAgent.slice(0, 300);
}

export function renderPair(root: HTMLElement, onPaired: (auth: Auth) => void, notice?: string): void {
  const input = h("input", {
    class: "code-input", type: "text", maxLength: 12, placeholder: "AB12CD", autocomplete: "off",
    spellcheck: false, "aria-label": "Pairing code",
    oninput: () => {
      input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      error.textContent = "";
      // Pairs by itself on the sixth character: no click needed.
      if (input.value.length === 6 && !button.disabled) form.requestSubmit();
    },
  });
  const error = h("div", { class: "error", role: "alert" });
  const button = h("button", { type: "submit", class: "btn primary" }, "Pair extension");

  const submit = async (e: Event) => {
    e.preventDefault();
    const code = input.value.trim();
    if (code.length !== 6) { error.textContent = "Enter the 6 character code from the portal."; return; }
    button.disabled = true;
    button.textContent = "Pairing…";
    const res = await api.pair(code, deviceInfo());
    if (res.ok && res.data.token) {
      const auth = { token: res.data.token, user: res.data.user };
      await setAuth(auth);
      onPaired(auth);
      return;
    }
    button.disabled = false;
    button.textContent = "Pair extension";
    error.textContent = res.ok ? "Something went wrong, try again" : res.message;
    input.select();
  };

  const form = h("form", { onsubmit: submit, novalidate: true }, input, error, button);
  root.replaceChildren(
    h("div", { class: "pair" },
      h("h1", {}, "Pair with Uhire"),
      notice ? h("div", { class: "notice warn" }, notice) : null,
      h("p", {}, "In the Uhire portal, open the profile menu and choose Pair Extension. Enter the code shown there. It pairs as soon as the sixth character is in."),
      form,
      h("p", { class: "muted" }, "The code works once and expires after 5 minutes."),
      setupChecklist(),
    ),
  );
  input.focus();
}
