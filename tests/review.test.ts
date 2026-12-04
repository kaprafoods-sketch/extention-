import { describe, expect, it } from "vitest";
import { emptyValues } from "../src/shared/fields";
import {
  CALL_LIST_HEADING, askOnCallItems, remarksOnSave, averageSeconds, formatSeconds, remarksWithCallList, sectionCounts,
  sectionSummary, splitNotes, todayOnly,
} from "../src/shared/review";

const RESDEX_NOTES = [
  "Phone not revealed yet. Click View phone number on Resdex, then read again.",
  "Current CTC is Naukri's total. Confirm the fixed and variable split.",
  "Serving notice, but no last working day is shown. Ask for it on the call.",
  'Resdex folded 3 key skills behind "+3 more". Open them on the page, then read it again.',
  "Resdex shows a single name. Last name is required, so confirm it on the call.",
];

describe("splitNotes", () => {
  it("puts page actions before the capture and questions on the call list", () => {
    const { beforeCapture, askOnCall } = splitNotes(RESDEX_NOTES);
    expect(beforeCapture).toEqual([RESDEX_NOTES[0], RESDEX_NOTES[3]]);
    expect(askOnCall).toEqual([RESDEX_NOTES[1], RESDEX_NOTES[2], RESDEX_NOTES[4]]);
  });
});

describe("askOnCallItems", () => {
  it("adds the gaps only the candidate can fill, without repeating a page note", () => {
    const v = { ...emptyValues(), firstName: "Meera", noticePeriodServing: "true" };
    const items = askOnCallItems(v, splitNotes(RESDEX_NOTES).askOnCall);
    expect(items.filter((i) => /last name/i.test(i))).toHaveLength(1);
    expect(items.filter((i) => /last working day/i.test(i))).toHaveLength(1);
    expect(items.some((i) => /^Phone number/.test(i))).toBe(true);
  });
  it("asks nothing extra when the form has it", () => {
    const v = { ...emptyValues(), firstName: "A", lastName: "B", primaryMobile: "9812345678", noticePeriodServing: "true", lastWorkingDay: "2026-12-31" };
    expect(askOnCallItems(v, [])).toEqual([]);
  });
});

describe("remarksWithCallList", () => {
  it("appends the list after the recruiter's remarks and replaces it on a second save", () => {
    const once = remarksWithCallList("Strong SAS.", ["Last working day", "CTC split"]);
    expect(once).toBe(`Strong SAS.\n\n${CALL_LIST_HEADING}\n- Last working day\n- CTC split`);
    expect(remarksWithCallList(once, ["CTC split"])).toBe(`Strong SAS.\n\n${CALL_LIST_HEADING}\n- CTC split`);
    expect(remarksWithCallList(once, [])).toBe("Strong SAS.");
    expect(remarksWithCallList("", ["X"])).toBe(`${CALL_LIST_HEADING}\n- X`);
  });
  it("never cuts the recruiter's own text to fit", () => {
    const own = "a".repeat(1995);
    expect(remarksWithCallList(own, ["Something long to ask"])).toBe(own);
    const out = remarksWithCallList("a".repeat(1900), ["x".repeat(300)]);
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out.startsWith("a".repeat(1900))).toBe(true);
  });
});

describe("sectionCounts", () => {
  it("counts visible filled fields and flags per section", () => {
    const v = { ...emptyValues(), firstName: "A", lastName: "B", currentCompany: "X" };
    const counts = sectionCounts(v, new Set(["currentCompany"]));
    const personal = counts.find((c) => c.id === "personal")!;
    const work = counts.find((c) => c.id === "work")!;
    expect(personal.filled).toBe(2);
    expect(work).toMatchObject({ filled: 1, toCheck: 1 });
    expect(sectionSummary(work)).toBe("1 filled · 1 to check");
    expect(sectionSummary(personal)).toBe("2 filled");
  });
  it("leaves out fields that are hidden (last working day without serving notice)", () => {
    const salary = (v: Record<string, unknown>) => sectionCounts({ ...emptyValues(), ...v } as never, new Set()).find((c) => c.id === "salary")!;
    const total = (c: { filled: number; empty: number }) => c.filled + c.empty;
    expect(total(salary({ noticePeriodServing: "true" }))).toBe(total(salary({})) + 1);
  });
});

describe("today's log", () => {
  it("keeps today only, newest first, and averages the timed ones", () => {
    const now = new Date(2026, 11, 4, 15, 0);
    const at = (h: number, d = 4) => new Date(2026, 11, d, h, 0).getTime();
    const list = todayOnly([
      { name: "A", at: at(10), seconds: 90, cv: true },
      { name: "Old", at: at(10, 3), seconds: 30, cv: true },
      { name: "B", at: at(12), seconds: 150, cv: false },
    ], now);
    expect(list.map((e) => e.name)).toEqual(["B", "A"]);
    expect(averageSeconds(list)).toBe(120);
    expect(formatSeconds(125)).toBe("2m 05s");
    expect(formatSeconds(42)).toBe("42s");
  });
});

describe("remarksOnSave", () => {
  it("puts the recruiter's own text first, then what the page offered, then the call list", () => {
    expect(remarksOnSave("Good fit.", ["Naukri recruiter notes:\nCalled once"], ["CTC split"]))
      .toBe(`Good fit.\n\nNaukri recruiter notes:\nCalled once\n\n${CALL_LIST_HEADING}\n- CTC split`);
    expect(remarksOnSave("", [], [])).toBe("");
    expect(remarksOnSave("  Mine  ", [], [])).toBe("Mine");
  });
  it("never cuts the recruiter's own text to fit", () => {
    const own = "a".repeat(1990);
    expect(remarksOnSave(own, ["b".repeat(500)], ["c"])).toBe(own);
  });
});
