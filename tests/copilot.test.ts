import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/shared/api";
import { COPILOT_MESSAGE_MAX, emptyValues } from "../src/shared/fields";
import { copilotBody, parseCopilotReply, prepareMessage, usageLine } from "../src/shared/copilot";

describe("Copilot reply", () => {
  it("reads the reply and the usage", () => {
    expect(parseCopilotReply({ reply: "Probe SAS depth.\r\nAsk about Basel.", usage: { used: 4, limit: 40, resetsAt: "2026-12-08T11:00:00.000Z" } }))
      .toEqual({ reply: "Probe SAS depth.\nAsk about Basel.", usage: { used: 4, limit: 40, resetsAt: "2026-12-08T11:00:00.000Z" } });
  });

  it("keeps a reply without usage, refuses one without text", () => {
    expect(parseCopilotReply({ reply: "Yes", usage: { used: "4" } })).toEqual({ reply: "Yes", usage: null });
    expect(parseCopilotReply({ reply: "  " })).toBeNull();
    expect(parseCopilotReply({ reply: 5 })).toBeNull();
    expect(parseCopilotReply(null)).toBeNull();
  });

  it("is kept as text: markup stays as characters for the panel to show, never HTML", () => {
    expect(parseCopilotReply({ reply: "<img src=x onerror=alert(1)> <b>bold</b>" })!.reply).toBe("<img src=x onerror=alert(1)> <b>bold</b>");
  });

  it("usage reads as N of M this hour", () => {
    expect(usageLine({ used: 4, limit: 40, resetsAt: "" })).toBe("4 of 40 this hour");
  });
});

describe("Copilot message", () => {
  const values = { ...emptyValues(), firstName: "Ananya", lastName: "Kulkarni", email: "ananya.k@example.com", dob: "1997-03-14" };

  it("leaves out the candidate's personal details and says so", () => {
    const r = prepareMessage("Is Ananya Kulkarni (ananya.k@example.com, 98123 45678) a fit for the SAS must-have?", values);
    expect(r.message).toBe("Is [name] [name] ([email], [phone]) a fit for the SAS must-have?");
    expect(r.changed).toBe(true);
  });

  it("sends an ordinary question as typed, trimmed and capped", () => {
    expect(prepareMessage("  What should I probe on the call?  ", values)).toEqual({ message: "What should I probe on the call?", changed: false });
    expect(prepareMessage("a".repeat(COPILOT_MESSAGE_MAX + 50), values).message.length).toBe(COPILOT_MESSAGE_MAX);
  });

  it("carries the screening only when one is attached", () => {
    expect(copilotBody("r1", "hi", "s1")).toEqual({ jobRoleId: "r1", screeningId: "s1", message: "hi" });
    expect(copilotBody("r1", "hi", null)).toEqual({ jobRoleId: "r1", message: "hi" });
  });
});

describe("Copilot API calls", () => {
  afterEach(() => vi.unstubAllGlobals());
  const stub = (status: number, body: unknown) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status })));

  it("posts a message and clears a conversation by role", async () => {
    stub(200, { success: true, data: { reply: "ok", usage: { used: 1, limit: 40, resetsAt: "" } } });
    await api.copilotChat("tok", { jobRoleId: "r1", message: "hi" });
    let [url, init] = vi.mocked(fetch).mock.calls[0]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/copilot/chat");
    expect(init!.method).toBe("POST");
    expect(JSON.parse(String(init!.body))).toEqual({ jobRoleId: "r1", message: "hi" });
    await api.copilotClear("tok", "r 1");
    [url, init] = vi.mocked(fetch).mock.calls[1]!;
    expect(url).toBe("https://api.uhire.in/api/v1/ext/copilot/chat?jobRoleId=r%201");
    expect(init!.method).toBe("DELETE");
    expect(init!.body).toBeUndefined();
  });

  it("429, 502 and 400 messages are shown as they are", async () => {
    stub(429, { success: false, message: "40 messages an hour.", data: { retryAfter: 30 } });
    expect(await api.copilotChat("t", { jobRoleId: "r", message: "x" })).toMatchObject({ status: 429, retryAfter: 30, message: "40 messages an hour." });
    stub(502, { success: false, message: "Copilot is busy." });
    expect((await api.copilotChat("t", { jobRoleId: "r", message: "x" })).message).toBe("Copilot is busy.");
    stub(400, { success: false, message: "Message is too long." });
    expect((await api.copilotClear("t", "r")).message).toBe("Message is too long.");
  });
});
