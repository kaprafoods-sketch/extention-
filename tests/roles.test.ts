import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/shared/api";
import { chosenOf, endpointMissing, parseChosen, parseRole, parseRoleList, roleLine } from "../src/shared/roles";

const ROW = { id: "r1", jobCode: "PO-7F3K2M", title: "Credit Risk Analyst", clientName: "EXL", bandLevel: "B2, C1 · 4-9 yrs", locations: ["Gurgaon"], today: false };

describe("role list", () => {
  it("puts today's roles first and keeps the server's order otherwise", () => {
    const rows = parseRoleList({ jobRoles: [
      { ...ROW, id: "a", title: "A" }, { ...ROW, id: "b", title: "B", today: true },
      { ...ROW, id: "c", title: "C" }, { ...ROW, id: "d", title: "D", today: true },
    ] });
    expect(rows.map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("leaves out rows without an id or title, repeats, and anything that is not a role", () => {
    const rows = parseRoleList({ jobRoles: [ROW, ROW, { id: "x" }, { title: "No id" }, null, "role", { ...ROW, id: 7 }] });
    expect(rows).toEqual([ROW]);
    expect(parseRoleList({})).toEqual([]);
    expect(parseRoleList(null)).toEqual([]);
    expect(parseRoleList({ jobRoles: "nope" })).toEqual([]);
  });

  it("only true is today", () => {
    expect(parseRoleList({ jobRoles: [{ ...ROW, today: "true" }] })[0]!.today).toBe(false);
  });
});

describe("one role", () => {
  const FULL = {
    ...ROW, mustHaveSkills: ["SAS", "SQL", ""], greenSignals: ["Basel"], naukriSearchString: "(credit risk) AND SAS",
    description: "Builds scorecards\n- SAS",
  };

  it("reads the agreed shape", () => {
    expect(parseRole(FULL)).toEqual({
      id: "r1", jobCode: "PO-7F3K2M", title: "Credit Risk Analyst", clientName: "EXL", bandLevel: "B2, C1 · 4-9 yrs",
      locations: ["Gurgaon"], mustHaveSkills: ["SAS", "SQL"], greenSignals: ["Basel"], naukriSearchString: "(credit risk) AND SAS",
      description: "Builds scorecards\n- SAS",
    });
  });

  it("a missing or blank search string is null, missing lists are empty", () => {
    expect(parseRole({ ...FULL, naukriSearchString: null })!.naukriSearchString).toBeNull();
    expect(parseRole({ ...FULL, naukriSearchString: "   " })!.naukriSearchString).toBeNull();
    expect(parseRole(ROW)).toMatchObject({ mustHaveSkills: [], greenSignals: [], naukriSearchString: null, description: "" });
  });

  it("is null without an id or a title", () => {
    expect(parseRole({ ...FULL, id: "" })).toBeNull();
    expect(parseRole({ ...FULL, title: undefined })).toBeNull();
  });
});

describe("the stored role", () => {
  it("keeps only id, title and job code", () => {
    expect(chosenOf(ROW)).toEqual({ id: "r1", title: "Credit Risk Analyst", jobCode: "PO-7F3K2M" });
    expect(parseChosen({ id: "r1", title: "T", jobCode: "J", extra: 1 })).toEqual({ id: "r1", title: "T", jobCode: "J" });
    expect(parseChosen({ id: "r1" })).toBeNull();
    expect(parseChosen("r1")).toBeNull();
  });

  it("reads as one line", () => {
    expect(roleLine(ROW)).toBe("Credit Risk Analyst · EXL · PO-7F3K2M");
    expect(roleLine({ title: "T", jobCode: "" })).toBe("T");
  });
});

describe("role API calls", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (status: number, body: unknown) =>
    vi.stubGlobal("fetch", vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })));

  it("asks for the assigned roles with the token", async () => {
    stub(200, { success: true, data: { jobRoles: [ROW] } });
    const res = await api.listJobRoles("tok");
    const [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/job-roles?limit=100");
    expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(res.ok && parseRoleList(res.data)).toEqual([ROW]);
  });

  it("asks for one role by its id, escaped", async () => {
    stub(404, { success: false, message: "Job role not found" });
    const res = await api.getJobRole("tok", "a/b");
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe("https://api.uhire.in/api/v1/ext/job-roles/a%2Fb");
    expect(res).toMatchObject({ ok: false, status: 404, message: "Job role not found", noEnvelope: false });
    // The endpoint answered: the role is gone, the server is fine.
    expect(endpointMissing(res)).toBe(false);
  });

  it("the live server's answer for an unknown address means the endpoint is missing", async () => {
    // As api.uhire.in answered on 30 Dec 2026.
    stub(404, { statusCode: 404, success: false, message: "Endpoint 'GET /api/v1/ext/job-roles' not found", data: { path: "/api/v1/ext/job-roles", method: "GET" } });
    const res = await api.listJobRoles("tok");
    expect(res).toMatchObject({ ok: false, status: 404, noEnvelope: false });
    expect(endpointMissing(res)).toBe(true);
  });

  it("a 404 without the envelope means the server has no v2 yet", async () => {
    stub(404, "<!DOCTYPE html><pre>Cannot GET /api/v1/ext/job-roles</pre>");
    const res = await api.listJobRoles("tok");
    expect(res).toMatchObject({ ok: false, status: 404, noEnvelope: true });
    expect(endpointMissing(res)).toBe(true);
  });

  it("429 carries retryAfter in whole seconds and shows its message as it is", async () => {
    stub(429, { success: false, message: "Too many screenings this hour. Try again in 2 minutes.", data: { retryAfter: 119.2 } });
    expect(await api.listJobRoles("tok")).toMatchObject({ ok: false, status: 429, retryAfter: 120, message: "Too many screenings this hour. Try again in 2 minutes." });
    stub(429, { success: false, message: "Slow down", data: {} });
    expect(await api.listJobRoles("tok")).not.toHaveProperty("retryAfter");
  });

  it("401 still unpairs", async () => {
    stub(401, { success: false, message: "Pairing revoked" });
    expect(await api.getJobRole("tok", "r1")).toMatchObject({ unpaired: true });
  });
});
