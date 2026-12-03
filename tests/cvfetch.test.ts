import { afterEach, describe, expect, it, vi } from "vitest";
import { PDF_MAX_BYTES, PDF_MIN_BYTES } from "../src/shared/config";
import {
  CV_FETCH_ARGS, cvErrorMessage, findAttachedCv, pickCvUrl, readCvFetchResult,
  type CvFetchError, type CvUrlCandidates,
} from "../src/shared/cvfetch";

const NONE: CvUrlCandidates = { downloadLinks: [], cvFrame: null, viewers: [], mainLinks: [] };
const DL = "https://resdex.example.test/cv/download?id=fake1";
const FRAME = "https://resdex.example.test/cv/view?id=fake1";
const EMBED = "https://files.example.test/fake-cv.pdf";
const MAIN = "https://resdex.example.test/attachments/fake-cv.pdf?x=1";

describe("pickCvUrl", () => {
  it("returns null when the page offers nothing", () => {
    expect(pickCvUrl(NONE)).toBeNull();
  });

  it("prefers Naukri's own Download CV link over everything else", () => {
    expect(pickCvUrl({ downloadLinks: [DL], cvFrame: FRAME, viewers: [{ url: EMBED, type: "application/pdf" }], mainLinks: [MAIN] })).toBe(DL);
  });

  it("falls back to the CV viewer frame, then an embed/object showing a PDF", () => {
    expect(pickCvUrl({ ...NONE, cvFrame: FRAME, viewers: [{ url: EMBED, type: "" }], mainLinks: [MAIN] })).toBe(FRAME);
    expect(pickCvUrl({ ...NONE, viewers: [{ url: EMBED, type: "" }], mainLinks: [MAIN] })).toBe(EMBED);
  });

  it("only takes an embed or object that shows a PDF (by type or by .pdf URL)", () => {
    const flash = { url: "https://ads.example.test/banner.swf", type: "application/x-shockwave-flash" };
    expect(pickCvUrl({ ...NONE, viewers: [flash] })).toBeNull();
    expect(pickCvUrl({ ...NONE, viewers: [flash, { url: "https://files.example.test/view?id=2", type: "application/pdf" }] }))
      .toBe("https://files.example.test/view?id=2");
  });

  it("last, takes a .pdf link inside the profile", () => {
    expect(pickCvUrl({ ...NONE, mainLinks: ["https://resdex.example.test/help", MAIN, "https://x.example.test/b.pdf"] })).toBe(MAIN);
    expect(pickCvUrl({ ...NONE, mainLinks: ["https://x.example.test/b.PDF#page=2"] })).toBe("https://x.example.test/b.PDF#page=2");
    expect(pickCvUrl({ ...NONE, mainLinks: ["https://x.example.test/pdf-guide.html"] })).toBeNull();
  });

  it("skips javascript:, empty and other non-fetchable URLs and moves on", () => {
    expect(pickCvUrl({ ...NONE, downloadLinks: ["javascript:void(0)", ""], cvFrame: "about:blank", mainLinks: [MAIN] })).toBe(MAIN);
    expect(pickCvUrl({ ...NONE, downloadLinks: ["javascript:void(0)", DL] })).toBe(DL);
    expect(pickCvUrl({ ...NONE, cvFrame: "blob:https://resdex.example.test/1234" })).toBe("blob:https://resdex.example.test/1234");
  });
});

describe("cvErrorMessage", () => {
  const errors: CvFetchError[] = ["no-cv-link", "fetch-failed", "not-pdf", "too-large", "too-small"];

  it("has a distinct short sentence for every error", () => {
    const messages = errors.map(cvErrorMessage);
    expect(new Set(messages).size).toBe(errors.length);
    for (const m of messages) {
      expect(m.length).toBeGreaterThan(20);
      expect(m.length).toBeLessThan(140);
      expect(m.endsWith(".")).toBe(true);
    }
  });

  it("tells the recruiter where to find the CV, and the size limit", () => {
    expect(cvErrorMessage("no-cv-link")).toBe("No attached CV found on this page. Open the Attached CV tab on Resdex, then try again.");
    expect(cvErrorMessage("too-large")).toContain("6.5 MB");
  });
});

describe("readCvFetchResult", () => {
  it("passes a good result and known errors through", () => {
    const good = { base64: "JVBERi0=", filename: "cv.pdf", bytes: 1000, url: DL };
    expect(readCvFetchResult(good)).toEqual(good);
    expect(readCvFetchResult({ error: "not-pdf" })).toEqual({ error: "not-pdf" });
  });

  it("treats anything malformed as a failed fetch", () => {
    for (const bad of [null, undefined, "x", 3, {}, { error: "boom" }, { base64: "", filename: "a", bytes: 900, url: DL }]) {
      expect(readCvFetchResult(bad)).toEqual({ error: "fetch-failed" });
    }
    expect(readCvFetchResult({ base64: "x", filename: "a", bytes: PDF_MAX_BYTES + 1, url: DL })).toEqual({ error: "too-large" });
  });
});

// ---- findAttachedCv against a minimal fake page (no DOM library is available) ----------------

interface FakeEl {
  tagName: string;
  childElementCount: number;
  textContent: string;
  href?: string;
  src?: string;
  data?: string;
  getAttribute(name: string): string | null;
  querySelectorAll(sel: string): FakeEl[];
}

function el(tagName: string, props: Partial<FakeEl> & { attrs?: Record<string, string>; children?: FakeEl[] } = {}): FakeEl {
  const children = props.children ?? [];
  return {
    tagName: tagName.toUpperCase(),
    childElementCount: children.length,
    textContent: props.textContent ?? children.map((c) => c.textContent).join(""),
    href: props.href, src: props.src, data: props.data,
    getAttribute: (n) => props.attrs?.[n] ?? null,
    querySelectorAll: () => children.flatMap((c) => [c, ...c.querySelectorAll("*")]),
  };
}

interface FakePage {
  /** Anchors anywhere on the page, each with the text of its leaf spans. */
  anchors?: { href: string; leaves: string[] }[];
  frame?: string;
  viewers?: { tag: "embed" | "object"; url: string; type?: string }[];
  mainLinks?: string[];
}

function installPage(p: FakePage): void {
  const anchors = (p.anchors ?? []).map((a) => el("a", { href: a.href, children: a.leaves.map((t) => el("span", { textContent: t })) }));
  const main = (p.mainLinks ?? []).map((href) => el("a", { href, textContent: "file" }));
  const viewers = (p.viewers ?? []).map((v) =>
    el(v.tag, { [v.tag === "object" ? "data" : "src"]: v.url, attrs: v.type ? { type: v.type } : {} }));
  const frame = p.frame !== undefined ? el("iframe", { src: p.frame }) : null;
  const all: Record<string, FakeEl[]> = {
    "a[href]": [...anchors, ...main],
    "embed[src], object[data]": viewers,
    "main#cv-main-content a[href]": main,
  };
  vi.stubGlobal("document", {
    querySelectorAll: (sel: string) => {
      if (!(sel in all)) throw new Error(`unexpected selector ${sel}`);
      return all[sel]!;
    },
    querySelector: (sel: string) => {
      if (sel !== "iframe#cv-iframe") throw new Error(`unexpected selector ${sel}`);
      return frame;
    },
  });
}

/** Same page, as the pure picker sees it. */
function candidatesOf(p: FakePage): CvUrlCandidates {
  return {
    downloadLinks: (p.anchors ?? []).filter((a) => a.leaves.some((t) => t.trim().toLowerCase() === "download cv")).map((a) => a.href),
    cvFrame: p.frame ?? null,
    viewers: (p.viewers ?? []).map((v) => ({ url: v.url, type: v.type ?? "" })),
    mainLinks: p.mainLinks ?? [],
  };
}

function pdfBytes(n: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(new ArrayBuffer(n)).fill(0x20);
  b.set([0x25, 0x50, 0x44, 0x46, 0x2d]);    // %PDF-
  return b;
}

function stubFetch(body: Uint8Array<ArrayBuffer> | (() => never), init: ResponseInit = {}) {
  const fn = vi.fn(async (_url: string, _opts?: RequestInit) => {
    if (typeof body === "function") body();
    return new Response(body as Uint8Array<ArrayBuffer>, init);
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}

const run = () => findAttachedCv(...CV_FETCH_ARGS);

afterEach(() => vi.unstubAllGlobals());

describe("findAttachedCv", () => {
  it("takes its limits from config", () => {
    expect(CV_FETCH_ARGS).toEqual([PDF_MAX_BYTES, PDF_MIN_BYTES]);
  });

  it("fetches the one chosen URL once, with the recruiter's session, and returns the PDF", async () => {
    installPage({
      anchors: [{ href: "https://resdex.example.test/help", leaves: ["Help"] }, { href: DL, leaves: ["  Download CV "] }],
      frame: FRAME, mainLinks: [MAIN],
    });
    const fetch = stubFetch(pdfBytes(2000), { headers: { "content-disposition": 'attachment; filename="Fake_Person_CV.pdf"' } });
    const res = await run();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]![0]).toBe(DL);
    expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: "include" });
    expect(res).toMatchObject({ filename: "Fake_Person_CV.pdf", bytes: 2000, url: DL });
    const decoded = atob((res as { base64: string }).base64);
    expect(decoded.length).toBe(2000);
    expect(decoded.slice(0, 5)).toBe("%PDF-");
  });

  it("picks the same URL as pickCvUrl on every kind of page", async () => {
    const pages: FakePage[] = [
      { anchors: [{ href: DL, leaves: ["Download CV"] }], frame: FRAME },
      { anchors: [{ href: "javascript:void(0)", leaves: ["Download CV"] }], frame: FRAME },
      { anchors: [{ href: DL, leaves: ["Download CV now"] }], viewers: [{ tag: "embed", url: EMBED }] },
      { viewers: [{ tag: "embed", url: "https://ads.example.test/x.swf" }, { tag: "object", url: "https://f.example.test/v?id=1", type: "application/pdf" }] },
      { mainLinks: ["https://resdex.example.test/about", MAIN] },
      { frame: "", mainLinks: [MAIN] },
    ];
    for (const page of pages) {
      installPage(page);
      const fetch = stubFetch(pdfBytes(1000));
      await run();
      const expected = pickCvUrl(candidatesOf(page));
      expect(expected).not.toBeNull();
      expect(fetch.mock.calls.map((c) => c[0])).toEqual([expected]);
    }
  });

  it("matches only a leaf reading exactly Download CV", async () => {
    installPage({ anchors: [{ href: DL, leaves: ["Download CV (2 MB)"] }] });
    const fetch = stubFetch(pdfBytes(1000));
    expect(await run()).toEqual({ error: "no-cv-link" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("makes no request when there is no CV link", async () => {
    installPage({ anchors: [{ href: "https://resdex.example.test/help", leaves: ["Help"] }], mainLinks: ["https://resdex.example.test/x"] });
    const fetch = stubFetch(pdfBytes(1000));
    expect(await run()).toEqual({ error: "no-cv-link" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never tries a second URL when the first one fails", async () => {
    installPage({ anchors: [{ href: DL, leaves: ["Download CV"] }], frame: FRAME, mainLinks: [MAIN] });
    const fetch = stubFetch(Uint8Array.from(new TextEncoder().encode("<html>Please sign in</html>".padEnd(800, " "))));
    expect(await run()).toEqual({ error: "not-pdf" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports an HTTP error or a network failure as fetch-failed", async () => {
    installPage({ frame: FRAME });
    stubFetch(pdfBytes(1000), { status: 403 });
    expect(await run()).toEqual({ error: "fetch-failed" });
    stubFetch(() => { throw new TypeError("network down"); });
    expect(await run()).toEqual({ error: "fetch-failed" });
  });

  it("rejects files that are too small or too large", async () => {
    installPage({ frame: FRAME });
    stubFetch(pdfBytes(PDF_MIN_BYTES - 1));
    expect(await run()).toEqual({ error: "too-small" });
    stubFetch(pdfBytes(PDF_MAX_BYTES + 1));
    expect(await run()).toEqual({ error: "too-large" });
    stubFetch(pdfBytes(PDF_MIN_BYTES));
    expect(await run()).toMatchObject({ bytes: PDF_MIN_BYTES });
  });

  it("stops at a declared size over the limit without reading the body", async () => {
    installPage({ frame: FRAME });
    stubFetch(pdfBytes(1000), { headers: { "content-length": String(PDF_MAX_BYTES + 10) } });
    expect(await run()).toEqual({ error: "too-large" });
  });

  it("names the file from content-disposition, else attached-cv.pdf", async () => {
    installPage({ frame: FRAME });
    stubFetch(pdfBytes(1000));
    expect(await run()).toMatchObject({ filename: "attached-cv.pdf" });
    stubFetch(pdfBytes(1000), { headers: { "content-disposition": "attachment; filename*=UTF-8''Fake%20Person%20CV.pdf" } });
    expect(await run()).toMatchObject({ filename: "Fake Person CV.pdf" });
    stubFetch(pdfBytes(1000), { headers: { "content-disposition": 'attachment; filename="../../etc/fake.pdf"' } });
    expect((await run() as { filename: string }).filename).not.toContain("/");
  });

  it("is self-contained, so Chrome can serialise it into the page", async () => {
    const src = findAttachedCv.toString();
    expect(src).not.toMatch(/\bpickCvUrl\b|\bformatBytes\b|PDF_MAX_BYTES|PDF_MIN_BYTES|\bimport\b|\brequire\(/);
    expect(src).not.toMatch(/performance/);
    // Rebuilding it from its source alone (as executeScript does) must still work.
    const rebuilt = new Function(`return (${src})`)() as typeof findAttachedCv;
    installPage({ frame: FRAME });
    stubFetch(pdfBytes(1000));
    expect(await rebuilt(...CV_FETCH_ARGS)).toMatchObject({ url: FRAME, bytes: 1000 });
  });
});
