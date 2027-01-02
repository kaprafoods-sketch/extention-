import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/shared/api";
import { fieldsForMessage, mapErrorList } from "../src/shared/errors";
import { emptyValues } from "../src/shared/fields";
import { pdfProblem } from "../src/shared/pdf";
import { detectPlatform, urlKey } from "../src/shared/platform";

describe("capture error mapping (5.5)", () => {
  it("splits data.errors on the first colon", () => {
    const { fields, other } = mapErrorList([
      "gender: must be one of Male, Female, Transgender, Other, Prefer not to say",
      "lastWorkingDay: is required when noticePeriodServing is true",
      "somethingNew: is wrong",
      "no field here",
    ]);
    expect(fields).toEqual({
      gender: "must be one of Male, Female, Transgender, Other, Prefer not to say",
      lastWorkingDay: "is required when noticePeriodServing is true",
    });
    expect(other).toEqual(["somethingNew: is wrong", "no field here"]);
  });

  it("finds the field for each single message in the document", () => {
    const v = emptyValues();
    const f = (m: string, values = v) => fieldsForMessage(m, values);
    expect(f("Email is required to save a candidate. Fill it in before capturing.")).toEqual(["email"]);
    expect(f("Invalid email format")).toEqual(["email"]);
    expect(f("Last name is required")).toEqual(["lastName"]);
    expect(f("At least 2 skills are required")).toEqual(["skills"]);
    expect(f("Current CTC is required")).toEqual(["currentCTC"]);
    expect(f("Valid UG or PG degree is required")).toEqual(["ugDegree"]);
    expect(f("Institute is required")).toEqual(["pgInstitute"]);
    expect(f("Institute is required", { ...v, ugDegree: "BCA" })).toEqual(["ugInstitute"]);
    expect(f("Year of Passing must be between 1970 and 2027.", { ...v, pgYearOfPassing: "2099" })).toEqual(["pgYearOfPassing"]);
    expect(f("Something unexpected")).toEqual([]);
  });
});

describe("platform", () => {
  it("detects the source from the URL", () => {
    expect(detectPlatform("https://resdex.naukri.com/v3/preview?id=1")).toBe("resdex");
    expect(detectPlatform("https://www.naukri.com/mnjuser/profile")).toBe("naukri-public");
    expect(detectPlatform("https://in.linkedin.com/in/rahul")).toBe("linkedin");
    expect(detectPlatform("https://github.com/torvalds")).toBe("github");
    expect(detectPlatform("https://notlinkedin.com/in/x")).toBe("other");
    expect(detectPlatform("chrome://newtab")).toBe("other");
    expect(detectPlatform(undefined)).toBe("other");
  });
  it("tells Resdex, Naukri public profiles and the rest of Naukri apart", () => {
    expect(detectPlatform("https://resdex.naukri.com/v3/search")).toBe("resdex");
    expect(detectPlatform("https://www.naukri.com/resdex/preview?x=1")).toBe("resdex");
    expect(detectPlatform("https://www.naukri.com/recruit/login")).toBe("resdex");
    expect(detectPlatform("https://recruit.resdex.com/profile/1")).toBe("resdex");
    expect(detectPlatform("https://resdex.com/")).toBe("resdex");
    expect(detectPlatform("https://www.naukri.com/mnjuser/homepage")).toBe("naukri-public");
    expect(detectPlatform("https://www.naukri.com/profile/ananya-k")).toBe("naukri-public");
    expect(detectPlatform("https://www.naukri.com/data-analyst-jobs")).toBe("naukri");
    expect(detectPlatform("https://notnaukri.com/mnjuser")).toBe("other");
    expect(detectPlatform("https://notresdex.com/x")).toBe("other");
  });
  it("only counts github.com/<user> as a GitHub profile", () => {
    expect(detectPlatform("https://github.com/fake-dev-42/")).toBe("github");
    expect(detectPlatform("https://github.com/fake-dev-42?tab=repositories")).toBe("github");
    expect(detectPlatform("https://www.github.com/fakedev")).toBe("github");
    expect(detectPlatform("https://github.com/fake-dev-42/some-repo")).toBe("other");
    expect(detectPlatform("https://github.com/")).toBe("other");
    for (const p of ["orgs", "settings", "notifications", "explore", "marketplace", "pulls", "issues", "search",
      "new", "about", "features", "topics", "trending", "sponsors", "login", "join", "dashboard", "Settings"]) {
      expect(detectPlatform(`https://github.com/${p}`), p).toBe("other");
    }
    expect(detectPlatform("https://github.com/favicon.ico")).toBe("other");
    expect(detectPlatform("https://gist.github.com/fakedev")).toBe("other");
    expect(detectPlatform("https://fakedev.github.io/")).toBe("other");
  });
  it("ignores the fragment for drafts", () => {
    expect(urlKey("https://a.com/p?x=1#top")).toBe("https://a.com/p?x=1");
  });
});

describe("pdf checks", () => {
  const head = (s: string) => new TextEncoder().encode(s);
  it("matches the API rules", () => {
    expect(pdfProblem(5000, head("%PDF-1.4"))).toBeNull();
    expect(pdfProblem(499, head("%PDF-"))).toMatch(/small/);
    expect(pdfProblem(7 * 1024 * 1024, head("%PDF-"))).toMatch(/limit/);
    expect(pdfProblem(5000, head("PK\u0003\u0004x"))).toMatch(/not a PDF/);
  });
});

describe("api client", () => {
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })));

  it("unwraps a success envelope and sends the bearer token", async () => {
    reply(200, { statusCode: 200, success: true, data: { fullName: "Priya Verma", email: "priya@uhire.in" } });
    const res = await api.me("tok");
    expect(res).toMatchObject({ ok: true, data: { fullName: "Priya Verma" } });
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/me");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
  });

  it("cleans the pairing code and sends no token", async () => {
    reply(200, { success: true, data: { token: "t", user: { fullName: "P", email: "p@uhire.in" } } });
    await api.pair(" ab1 2cd ", "Chrome");
    const init = vi.mocked(fetch).mock.calls[0]![1]!;
    expect(JSON.parse(String(init.body))).toEqual({ code: "AB12CD", deviceInfo: "Chrome" });
    expect(init.headers).not.toHaveProperty("Authorization");
  });

  it("flags a 401 as unpaired", async () => {
    reply(401, { success: false, message: "Pairing revoked or invalid. Pair the extension again from the portal.", data: { unpaired: true } });
    expect(await api.me("tok")).toMatchObject({ ok: false, status: 401, unpaired: true, message: expect.stringContaining("revoked") });
  });

  it("keeps 409 data and encodes the email", async () => {
    reply(409, { success: false, message: "exists", data: { exists: true, path: "/candidate/view/1" } });
    const res = await api.capture("tok", { platform: "other", profileUrl: "", captured: {} });
    expect(res).toMatchObject({ ok: false, status: 409, unpaired: false, data: { path: "/candidate/view/1" } });
    reply(200, { success: true, data: { exists: false } });
    await api.candidateExists("tok", "a+b@x.com");
    expect(vi.mocked(fetch).mock.calls[0]![0]).toContain("email=a%2Bb%40x.com");
  });

  it("hides 500 text, keeps the 502 parse message, survives non JSON and network failure", async () => {
    reply(500, { success: false, message: "Internal server error" });
    expect((await api.me("t")).message).toBe("Something went wrong, try again");
    reply(502, { success: false, message: "AI could not read this CV. Fill the fields manually." });
    expect((await api.parseCv("t", { resumePdfBase64: "x" })).message).toMatch(/AI could not read/);
    reply(504, "<html>gateway</html>");
    expect(await api.me("t")).toMatchObject({ ok: false, status: 504, message: "Something went wrong, try again" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
    expect(await api.me("t")).toMatchObject({ ok: false, status: 0, unpaired: false });
  });
});

describe("Word CVs", () => {
  it("are recognised by name or type and get a clear message instead of 'not a PDF'", async () => {
    const { isWordFile, readPdf, WORD_CV_MESSAGE } = await import("../src/shared/pdf");
    expect(isWordFile("Ananya_CV.docx", "")).toBe(true);
    expect(isWordFile("cv.DOC", "")).toBe(true);
    expect(isWordFile("cv", "application/msword")).toBe(true);
    expect(isWordFile("cv.pdf", "application/pdf")).toBe(false);
    const file = new File([new Uint8Array(2000)], "Ananya_CV.docx");
    expect(await readPdf(file)).toEqual({ error: WORD_CV_MESSAGE });
  });
});
