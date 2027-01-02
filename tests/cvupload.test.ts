import { afterEach, describe, expect, it, vi } from "vitest";
import { afterCvSend, sendCv } from "../src/shared/api";
import type { PdfFile } from "../src/shared/pdf";

const newPdf = (): PdfFile => ({ name: "cv.pdf", bytes: 4, base64: btoa("%PDF") });
const ok = (data: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify({ success: true, message: "", data }) });
const LINK = ok({ uploadUrl: "https://storage.example/put", fileId: "f1" });
const stub = (...replies: unknown[]) => {
  const f = vi.fn();
  for (const r of replies) r instanceof Error ? f.mockRejectedValueOnce(r) : f.mockResolvedValueOnce(r);
  vi.stubGlobal("fetch", f);
  return f;
};
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("sendCv", () => {
  it("uploads once, never sends the token to storage, and uses the id again", async () => {
    const f = stub(LINK, { ok: true });
    const pdf = newPdf();
    expect(await sendCv("tok", pdf)).toEqual({ resumeFileId: "f1" });
    expect(JSON.parse(f.mock.calls[0]![1].body)).toEqual({ filename: "cv.pdf", size: 4 });
    const [url, init] = f.mock.calls[1]!;
    expect(url).toBe("https://storage.example/put");
    expect(init.method).toBe("PUT");
    expect(new TextDecoder().decode(init.body)).toBe("%PDF");
    expect(JSON.stringify(init.headers)).not.toContain("tok");
    expect(await sendCv("tok", pdf)).toEqual({ resumeFileId: "f1" });
    expect(f).toHaveBeenCalledTimes(2);
  });

  it("uploads afresh after a day", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const f = stub(LINK, { ok: true }, ok({ uploadUrl: "https://storage.example/put", fileId: "f2" }), { ok: true });
    const pdf = newPdf();
    await sendCv("tok", pdf);
    vi.setSystemTime(Date.now() + 25 * 3600_000);
    expect(await sendCv("tok", pdf)).toEqual({ resumeFileId: "f2" });
    expect(f).toHaveBeenCalledTimes(4);
  });

  it("sends the file itself when any step fails", async () => {
    const inline = { resumePdfBase64: btoa("%PDF") };
    for (const replies of [[{ ok: false, status: 404, text: async () => JSON.stringify({ success: false }) }], [ok({})], [LINK, { ok: false }], [LINK, new TypeError("CORS")]]) {
      stub(...replies);
      expect(await sendCv("tok", newPdf())).toEqual(inline);
    }
  });

  it("stops using the upload after a 400, not after other failures", async () => {
    const pdf: PdfFile = { ...newPdf(), upload: { fileId: "f1", at: Date.now() } };
    const fail = (status: number) => ({ ok: false as const, status, message: "", data: {}, unpaired: false, noEnvelope: false });
    afterCvSend(pdf, fail(502));
    expect(await sendCv("tok", pdf)).toEqual({ resumeFileId: "f1" });
    afterCvSend(pdf, fail(400));
    expect(await sendCv("tok", pdf)).toEqual({ resumePdfBase64: btoa("%PDF") });
  });
});
