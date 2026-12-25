/** The five-field cron parser and its next-occurrence walk, in UTC and across daylight saving. */
import { describe, expect, test } from "bun:test";
import { CronError, assertTimeZone, nextAfter, parseCron } from "../src/engine/cron";

const at = (iso: string) => Date.parse(iso);
const next = (expr: string, after: string, tz = "UTC") => {
  const t = nextAfter(parseCron(expr), at(after), tz);
  return t === null ? null : new Date(t).toISOString();
};

describe("parseCron", () => {
  test("refuses malformed expressions", () => {
    for (const bad of [
      "* * * *",
      "60 * * * *",
      "* 24 * * *",
      "* * 0 * *",
      "* * * 13 *",
      "a * * * *",
      "*/0 * * * *",
      "5-1 * * * *",
    ]) {
      expect(() => parseCron(bad)).toThrow(CronError);
    }
  });

  test("reads Sunday as 0 and 7", () => {
    expect([...parseCron("0 0 * * 7").dow]).toEqual([0]);
  });
});

describe("nextAfter", () => {
  test("steps and lists", () => {
    expect(next("*/15 * * * *", "2026-12-26T10:07:30Z")).toBe("2026-12-26T10:15:00.000Z");
    expect(next("0,30 9 * * *", "2026-12-26T09:00:00Z")).toBe("2026-12-26T09:30:00.000Z");
    expect(next("5 4 * * *", "2026-12-26T04:05:00Z")).toBe("2026-12-27T04:05:00.000Z");
  });

  test("strictly after: a time that matches is not its own next", () => {
    expect(next("* * * * *", "2026-12-26T10:00:00Z")).toBe("2026-12-26T10:01:00.000Z");
  });

  test("weekdays only", () => {
    // 2026-12-26 is a Saturday.
    expect(next("0 9 * * 1-5", "2026-12-26T00:00:00Z")).toBe("2026-12-28T09:00:00.000Z");
  });

  test("a restricted day of month OR a restricted day of week", () => {
    // The 1st, or any Friday. 2027-01-01 is a Friday, so take 2026-12-26 forward: next Friday is 01-01.
    expect(next("0 0 1 * 5", "2026-12-26T00:00:00Z")).toBe("2027-01-01T00:00:00.000Z");
    expect(next("0 0 15 * 1", "2026-12-26T00:00:00Z")).toBe("2026-12-28T00:00:00.000Z");
  });

  test("reads the fields in the time zone", () => {
    // 09:00 in Berlin is 08:00 UTC in winter and 07:00 UTC in summer.
    expect(next("0 9 * * *", "2026-12-26T00:00:00Z", "Europe/Berlin")).toBe(
      "2026-12-26T08:00:00.000Z",
    );
    expect(next("0 9 * * *", "2026-07-01T00:00:00Z", "Europe/Berlin")).toBe(
      "2026-07-01T07:00:00.000Z",
    );
    expect(next("30 9 * * *", "2026-12-26T00:00:00Z", "Asia/Kolkata")).toBe(
      "2026-12-26T04:00:00.000Z",
    );
  });

  test("a wall time that daylight saving skips does not fire that day", () => {
    // Berlin skips 02:00-03:00 on 2026-03-29.
    expect(next("30 2 * * *", "2026-03-28T12:00:00Z", "Europe/Berlin")).toBe(
      "2026-03-30T00:30:00.000Z",
    );
  });

  test("a wall time that daylight saving repeats fires once", () => {
    // Berlin repeats 02:00-03:00 on 2026-10-25. The first 02:30 is 00:30 UTC.
    const first = next("30 2 * * *", "2026-10-24T12:00:00Z", "Europe/Berlin");
    expect(first).toBe("2026-10-25T00:30:00.000Z");
    expect(next("30 2 * * *", first!, "Europe/Berlin")).toBe("2026-10-26T01:30:00.000Z");
  });

  test("a date that never comes is null", () => {
    expect(next("0 0 30 2 *", "2026-12-26T00:00:00Z")).toBeNull();
  });

  test("a leap day is found", () => {
    expect(next("0 0 29 2 *", "2026-12-26T00:00:00Z")).toBe("2028-02-29T00:00:00.000Z");
  });
});

test("assertTimeZone refuses an unknown zone", () => {
  expect(() => assertTimeZone("Mars/Olympus")).toThrow(CronError);
  expect(() => assertTimeZone("America/New_York")).not.toThrow();
});
