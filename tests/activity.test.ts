import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityLog, BATCH_MAX, KEEP_MS, QUEUE_MAX, clearActivity, newProfileKey, hasAgreed, pageProfileKey, setAgreed, type ProfileView } from "../src/shared/activity";
import { api, type ApiResult } from "../src/shared/api";
import { emptyValues } from "../src/shared/fields";

let store: Record<string, unknown>;
beforeEach(() => {
  store = {};
  vi.stubGlobal("chrome", { storage: { local: {
    get: async (k: string) => ({ [k]: structuredClone(store[k]) }),
    set: async (o: object) => { Object.assign(store, structuredClone(o)); },
    remove: async (ks: string | string[]) => { for (const k of [ks].flat()) delete store[k]; },
  } } });
});

const OK: ApiResult<unknown> = { ok: true, status: 200, message: "", data: {} };
const fail = (status: number, message = "x"): ApiResult<unknown> => ({ ok: false, status, message, data: {}, unpaired: status === 401, noEnvelope: false });
const view = (n: number, age = 0): ProfileView => ({ profileKey: `k${n}`, jobRoleId: "r1", openedAt: new Date(Date.now() - age - n).toISOString() });
const waiting = () => (store.profileViews as ProfileView[]).length;

describe("profile keys", () => {
  const page = { ...emptyValues(), firstName: "Ananya", lastName: "Kulkarni", currentCompany: "Northwind", currentDesignation: "Analyst", totalExperienceMonths: "54" };

  it("is the same each time the profile is opened, also once the email shows", async () => {
    const key = await pageProfileKey(page);
    expect(key).toMatch(/^[a-f0-9]{64}$/);
    expect(await pageProfileKey({ ...page, firstName: " ananya ", email: "a@example.com", primaryMobile: "9812345678" })).toBe(key);
  });

  it("differs for another person with the same name, and is null without a name", async () => {
    expect(await pageProfileKey({ ...page, currentCompany: "Acme" })).not.toBe(await pageProfileKey(page));
    expect(await pageProfileKey(emptyValues())).toBeNull();
  });

  it("is random where no profile page names it", () => {
    expect(newProfileKey()).toMatch(/^[a-f0-9]{64}$/);
    expect(newProfileKey()).not.toBe(newProfileKey());
  });
});

describe("ActivityLog", () => {
  it("sends a view and forgets it", async () => {
    const send = vi.fn(async () => OK);
    const v = view(1);
    await new ActivityLog("tok", send).record(v);
    expect(send).toHaveBeenCalledExactlyOnceWith("tok", [v]);
    expect(waiting()).toBe(0);
  });

  it("keeps views through a failure and a closed panel, and sends them later", async () => {
    await new ActivityLog("tok", async () => fail(0)).record(view(1));
    await new ActivityLog("tok", async () => { throw new Error("gone"); }).record(view(2));
    expect(waiting()).toBe(2);
    const send = vi.fn(async (_t: string, _v: ProfileView[]) => OK);
    await new ActivityLog("tok", send).record();
    expect(send.mock.calls[0]![1].map((v) => v.profileKey)).toEqual(["k1", "k2"]);
    expect(waiting()).toBe(0);
  });

  it("asks a server without the endpoint only once per panel, and keeps the views", async () => {
    const send = vi.fn(async () => fail(404, "Endpoint 'POST /api/v1/ext/profile-views' not found"));
    const log = new ActivityLog("tok", send);
    await log.record(view(1));
    await log.record(view(2));
    expect(send).toHaveBeenCalledTimes(1);
    expect(waiting()).toBe(2);
  });

  it("drops a refused batch, so it cannot block the rest", async () => {
    await new ActivityLog("tok", async () => fail(400)).record(view(1));
    expect(waiting()).toBe(0);
  });

  it("sends a long queue in batches, and drops what is too old or too much", async () => {
    store.profileViews = [view(9999, KEEP_MS), ...Array.from({ length: QUEUE_MAX + 20 }, (_, i) => view(i))];
    const send = vi.fn(async (_t: string, _v: ProfileView[]) => OK);
    await new ActivityLog("tok", send).record();
    expect(send.mock.calls.map((c) => c[1].length)).toEqual(Array(QUEUE_MAX / BATCH_MAX).fill(BATCH_MAX));
    expect(send.mock.calls.flatMap((c) => c[1]).some((v) => v.profileKey === "k9999")).toBe(false);
  });

  it("loses none of several views at once", async () => {
    const got: string[] = [];
    const log = new ActivityLog("tok", async (_t, v) => { got.push(...v.map((x) => x.profileKey)); return OK; });
    await Promise.all([1, 2, 3, 4].map((n) => log.record(view(n))));
    expect(got.sort()).toEqual(["k1", "k2", "k3", "k4"]);
  });
});

describe("the notice", () => {
  it("is asked again, and nothing is sent for the last recruiter, after unpairing", async () => {
    await setAgreed();
    expect(await hasAgreed()).toBe(true);
    store.profileViews = [view(1)];
    await clearActivity();
    expect(await hasAgreed()).toBe(false);
    expect(store.profileViews).toBeUndefined();
  });
});

describe("the email check", () => {
  it("carries the tags only when there are any", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: true, data: { exists: false } }))));
    await api.candidateExists("t", "a+b@example.com");
    await api.candidateExists("t", "a+b@example.com", undefined, { profileKey: "k", jobRoleId: "r1" });
    const urls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
    expect(urls[0]).toBe("https://api.uhire.in/api/v1/ext/candidate-exists?email=a%2Bb%40example.com");
    expect(urls[1]).toBe("https://api.uhire.in/api/v1/ext/candidate-exists?email=a%2Bb%40example.com&profileKey=k&jobRoleId=r1");
  });
});
