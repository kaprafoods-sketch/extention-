/** The one-time Chrome settings the panel needs, with where each one stands. */
import { READABLE_ORIGINS } from "../shared/pageread/hosts";
import { fill, h } from "./dom";

export function setupChecklist(): HTMLElement {
  const box = h("div", { class: "setup", role: "group", "aria-label": "One-time setup" });
  const render = async () => {
    const naukri = await chrome.permissions.contains({ origins: [...READABLE_ORIGINS] }).catch(() => false);
    const files = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
    const row = (done: boolean, title: string, why: string, action?: HTMLElement | null) =>
      h("li", { class: done ? "done" : "" }, h("span", { class: "check", "aria-hidden": "true" }, done ? "✓" : ""),
        h("div", {}, h("strong", {}, title), h("div", { class: "muted" }, done ? "Done" : why), done ? null : action));
    fill(box,
      h("h2", {}, "One-time setup"),
      h("ul", {},
        row(naukri, "Read Naukri pages", "So the panel can read the profile you have open. Chrome asks once.",
          h("button", { type: "button", class: "btn link", onclick: () => {
            void chrome.permissions.request({ origins: [...READABLE_ORIGINS] }).then(render, render);
          } }, "Allow")),
        // The downloads permission comes with the extension: nothing to switch on.
        row(true, "Pick up CVs I download", ""),
        row(files, "Allow access to file URLs", "So a CV you download is attached by itself. Switch it on for Uhire Capture.",
          h("button", { type: "button", class: "btn link", onclick: () => void chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }) }, "Open the setting"))),
      h("p", { class: "muted" }, "Shortcut: Alt+Shift+C captures the profile on screen. Change it at chrome://extensions/shortcuts."));
  };
  void render();
  // Coming back from Chrome's settings page: show the new state.
  window.addEventListener("focus", () => { if (box.isConnected) void render(); });
  return box;
}
