/**
 * Gets the candidate's original CV file from Resdex the way a recruiter does: by clicking Resdex's
 * own "Download CV" button. Run with chrome.scripting.executeScript in the page's MAIN world (the
 * page's own scripts must see the hooks), in the frame that holds the profile, only when the
 * recruiter clicks "Get original CV".
 *
 * Resdex's button is a script button, so the file can arrive in several ways. Every way a page
 * usually hands over a download is watched for the length of one click:
 *  - a fetch or XHR whose response is a file (PDF, Word, octet-stream or an attachment);
 *  - a blob made with URL.createObjectURL, then saved through a link (the blob is kept, so it
 *    survives the page revoking its URL straight after);
 *  - a link click (in the page or detached) to a blob, a data URL, a download link or another
 *    address;
 *  - window.open or a form submit to a download address: that address is fetched with the
 *    recruiter's own session, as the browser would have.
 * The browser's own save is stopped, so nothing lands in the Downloads folder. Every hook is put
 * back when the click is over.
 *
 * When nothing arrives, the result lists the requests seen after the click (address paths only,
 * no query strings, so no candidate ids), which is what is needed to support another way.
 *
 * Must stay self-contained: executeScript sends the function's source, not its imports.
 */

export type GrabResult =
  | { ok: true; name: string; type: string; kind: "pdf" | "docx" | "doc" | "rtf"; bytes: number; base64: string; via: string }
  | { ok: false; reason: string; seen: string[] };

export async function grabOriginalCv(timeoutMs = 20000, quietMs = timeoutMs): Promise<GrabResult> {
  const seen: string[] = [];
  const path = (u: unknown): string => {
    try {
      const x = new URL(String(u), location.href);
      if (x.protocol === "blob:" || x.protocol === "data:") return x.protocol;
      return (x.origin === location.origin ? "" : x.host) + x.pathname;
    } catch { return "?"; }
  };
  const label = (el: Element) => `${el.textContent ?? ""} ${el.getAttribute("title") ?? ""} ${el.getAttribute("aria-label") ?? ""}`;
  const buttons = [...document.querySelectorAll("button, a, [role=button]")]
    .filter((el) => /download\s*(cv|resume)/i.test(label(el)) && !(el as HTMLButtonElement).disabled);
  const inMain = buttons.filter((el) => el.closest("main#cv-main-content, main"));
  const button = (inMain[0] ?? buttons[0]) as HTMLElement | undefined;
  if (!button) return { ok: false, reason: "No Download CV button on this page.", seen };

  const win = window as unknown as Record<string, unknown>;
  const origFetch = window.fetch;
  const origCreate = URL.createObjectURL;
  const origOpen = window.open;
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  const origSubmit = HTMLFormElement.prototype.submit;
  const origXhrOpen = XMLHttpRequest.prototype.open;
  const origXhrSend = XMLHttpRequest.prototype.send;
  const blobs = new Map<string, Blob>();
  let finish!: (r: GrabResult) => void;
  const done = new Promise<GrabResult>((r) => { finish = r; });
  let settled = false;

  const FILE_TYPE = /pdf|msword|officedocument|rtf|octet-stream|binary/i;
  const nameFrom = (cd: string | null) => {
    const m = /filename\*=(?:UTF-8'')?([^;]+)|filename="?([^";]+)"?/i.exec(cd ?? "");
    const raw = (m?.[1] ?? m?.[2] ?? "").trim();
    try { return decodeURIComponent(raw); } catch { return raw; }
  };
  const kindOf = (b: Uint8Array): "pdf" | "docx" | "doc" | "rtf" | null => {
    const s = String.fromCharCode(...b.slice(0, 8));
    if (s.startsWith("%PDF-")) return "pdf";
    if (s.startsWith("PK\u0003\u0004")) return "docx";
    if (b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0) return "doc";
    if (s.startsWith("{\\rtf")) return "rtf";
    return null;
  };
  const toBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => { const s = String(r.result); resolve(s.slice(s.indexOf(",") + 1)); };
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
  /** A candidate file arrived: keep it if it really is a CV file. */
  const offer = async (blob: Blob, name: string, via: string) => {
    if (settled) return;
    const head = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
    const kind = kindOf(head);
    if (!kind) { seen.push(`${via}: not a CV file (${blob.type || "no type"}, ${blob.size} bytes)`); return; }
    if (settled) return;
    settled = true;
    finish({ ok: true, name: name || `cv.${kind}`, type: blob.type, kind, bytes: blob.size, base64: await toBase64(blob), via });
  };
  /** Fetches an address the page tried to open or save, with the recruiter's own session. */
  const fetchFile = async (href: string, name: string, via: string, init?: RequestInit) => {
    if (blobs.has(href)) return offer(blobs.get(href)!, name, via);
    try {
      const res = await origFetch.call(window, href, { credentials: "include", ...init });
      if (!res.ok) { seen.push(`${via} ${path(href)}: HTTP ${res.status}`); return; }
      await offer(await res.blob(), name || nameFrom(res.headers.get("content-disposition")), via);
    } catch (e) {
      seen.push(`${via} ${path(href)}: ${(e as Error).message || "failed"}`);
    }
  };
  const fileish = (a: HTMLAnchorElement) => {
    const href = a.getAttribute("href") ?? "";
    if (!href || href.startsWith("#") || /^javascript:/i.test(href)) return false;
    if (/^(blob|data):/i.test(href) || a.hasAttribute("download")) return true;
    try { const u = new URL(a.href); return u.pathname !== location.pathname || u.origin !== location.origin; } catch { return false; }
  };
  const takeLink = (a: HTMLAnchorElement) => { seen.push(`link ${path(a.href)}`); void fetchFile(a.href, a.getAttribute("download") ?? "", "link"); };
  // The recruiter's own clicks (isTrusted) are never touched, even while the hooks are on.
  const onClick = (e: Event) => {
    if (e.isTrusted) return;
    const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!a || !fileish(a)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    takeLink(a);
  };
  const onSubmit = (e: Event) => {
    if (e.isTrusted) return;
    const f = e.target as HTMLFormElement;
    e.preventDefault();
    sendForm(f);
  };
  const sendForm = (f: HTMLFormElement) => {
    const method = (f.method || "get").toUpperCase();
    seen.push(`form ${method} ${path(f.action)}`);
    const data = new FormData(f);
    if (method === "GET") {
      const u = new URL(f.action || location.href);
      for (const [k, v] of data) u.searchParams.append(k, String(v));
      void fetchFile(u.href, "", "form");
    } else void fetchFile(f.action || location.href, "", "form", { method, body: new URLSearchParams([...data].map(([k, v]) => [k, String(v)])) });
  };

  try {
    URL.createObjectURL = function (obj: Blob | MediaSource) {
      const u = origCreate.call(URL, obj);
      if (obj instanceof Blob) { blobs.set(u, obj); seen.push(`blob made (${obj.type || "no type"}, ${obj.size} bytes)`); }
      return u;
    };
    window.fetch = async function (input: RequestInfo | URL, init?: RequestInit) {
      const url = input instanceof Request ? input.url : String(input);
      seen.push(`fetch ${path(url)}`);
      const res = await origFetch.call(window, input, init);
      const ct = res.headers.get("content-type") ?? "";
      const cd = res.headers.get("content-disposition");
      if (res.ok && (FILE_TYPE.test(ct) || /attachment/i.test(cd ?? ""))) {
        void res.clone().blob().then((b) => offer(b, nameFrom(cd), "fetch"), () => {});
      }
      return res;
    } as typeof fetch;
    XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
      seen.push(`xhr ${method.toUpperCase()} ${path(url)}`);
      return (origXhrOpen as (...a: unknown[]) => void).call(this, method, url, ...rest);
    } as typeof XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.send = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
      this.addEventListener("load", () => {
        const ct = this.getResponseHeader("content-type") ?? "";
        const cd = this.getResponseHeader("content-disposition");
        if (this.status >= 400 || !(FILE_TYPE.test(ct) || /attachment/i.test(cd ?? ""))) return;
        const r: unknown = this.response;
        const blob = r instanceof Blob ? r : r instanceof ArrayBuffer ? new Blob([r], { type: ct }) : null;
        if (blob) void offer(blob, nameFrom(cd), "xhr");
      });
      return origXhrSend.call(this, body);
    };
    window.open = function (url?: string | URL) {
      if (url) { seen.push(`window.open ${path(url)}`); void fetchFile(new URL(String(url), location.href).href, "", "window.open"); }
      return null;
    } as typeof window.open;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      if (fileish(this)) return takeLink(this);
      return origAnchorClick.call(this);
    };
    HTMLFormElement.prototype.submit = function (this: HTMLFormElement) { sendForm(this); };
    document.addEventListener("click", onClick, true);
    document.addEventListener("submit", onSubmit, true);
    win.__uhireGrabbing = true;

    button.click();
    // Nothing at all happening after the click: no point waiting the full time.
    const quiet = new Promise<GrabResult>((r) => setTimeout(() => {
      if (!seen.length) r({ ok: false, reason: "Clicking Download CV made no request. This profile may have no CV file.", seen });
    }, quietMs));
    const timer = new Promise<GrabResult>((r) => setTimeout(() => r({
      ok: false,
      reason: seen.length ? "Resdex did not hand over a CV file." : "Clicking Download CV made no request. Resdex may be asking you to confirm, or the CV may need a credit.",
      seen,
    }), timeoutMs));
    return await Promise.race([done, timer, quiet]);
  } finally {
    settled = true;
    URL.createObjectURL = origCreate;
    window.fetch = origFetch;
    window.open = origOpen;
    XMLHttpRequest.prototype.open = origXhrOpen;
    XMLHttpRequest.prototype.send = origXhrSend;
    HTMLAnchorElement.prototype.click = origAnchorClick;
    HTMLFormElement.prototype.submit = origSubmit;
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("submit", onSubmit, true);
    delete win.__uhireGrabbing;
  }
}
