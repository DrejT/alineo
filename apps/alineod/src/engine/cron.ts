/**
 * Five-field cron (`minute hour day-of-month month day-of-week`), read in an IANA time zone.
 *
 * Supported in each field: `*`, a number, a range `a-b`, a step `*\/n` or `a-b/n`, and lists of
 * these joined by `,`. Day-of-week is 0-6 with 0 and 7 both Sunday. Month and day names are not
 * supported. When both day fields are restricted, a day matches if either matches, as in every
 * classic cron.
 *
 * `nextAfter` walks the clock forward in UTC and reads the wall time in the zone at each step, so
 * a daylight-saving change needs no special case: a wall time that does not exist (spring forward)
 * is never seen, and one that exists twice (fall back) fires at the first.
 */

export interface Cron {
  minute: ReadonlySet<number>;
  hour: ReadonlySet<number>;
  dom: ReadonlySet<number>;
  month: ReadonlySet<number>;
  dow: ReadonlySet<number>;
  domAny: boolean;
  dowAny: boolean;
}

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day-of-week", min: 0, max: 7 },
] as const;

export class CronError extends Error {}

function int(text: string, field: string): number {
  if (!/^\d+$/.test(text)) throw new CronError(`${field}: "${text}" is not a number`);
  return Number(text);
}

function parseField(
  text: string,
  f: (typeof FIELDS)[number],
): { values: Set<number>; any: boolean } {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range = "", stepText] = part.split("/");
    const step = stepText === undefined ? 1 : int(stepText, f.name);
    if (step < 1) throw new CronError(`${f.name}: step must be at least 1`);
    let lo: number;
    let hi: number;
    if (range === "*") {
      lo = f.min;
      hi = f.max;
    } else if (range.includes("-")) {
      const [a = "", b = ""] = range.split("-");
      lo = int(a, f.name);
      hi = int(b, f.name);
    } else {
      lo = int(range, f.name);
      hi = stepText === undefined ? lo : f.max;
    }
    if (lo < f.min || hi > f.max || lo > hi) {
      throw new CronError(`${f.name}: "${part}" is outside ${f.min}-${f.max}`);
    }
    for (let v = lo; v <= hi; v += step) values.add(v);
  }
  return { values, any: text === "*" || text === "*/1" };
}

export function parseCron(expression: string): Cron {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== 5) {
    throw new CronError(`a cron expression has 5 fields, this one has ${parts.length}`);
  }
  const [minute, hour, dom, month, dow] = parts.map((p, i) => parseField(p, FIELDS[i]!));
  const days = new Set([...dow!.values].map((d) => (d === 7 ? 0 : d)));
  return {
    minute: minute!.values,
    hour: hour!.values,
    dom: dom!.values,
    month: month!.values,
    dow: days,
    domAny: dom!.any,
    dowAny: dow!.any,
  };
}

/** Throws a `CronError` for a zone `Intl` does not know. */
export function assertTimeZone(timeZone: string): void {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
  } catch {
    throw new CronError(`unknown time zone "${timeZone}"`);
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(ms: number, timeZone: string) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      weekday: "short",
    });
    formatters.set(timeZone, fmt);
  }
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(ms)) p[part.type] = part.value;
  const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  return {
    minute: Number(p.minute),
    hour: Number(p.hour) % 24,
    day: Number(p.day),
    month: Number(p.month),
    weekday: weekdays.indexOf(p.weekday ?? ""),
  };
}

function sameWall(a: ReturnType<typeof wallClock>, b: ReturnType<typeof wallClock>): boolean {
  return a.minute === b.minute && a.hour === b.hour && a.day === b.day && a.month === b.month;
}

function dayMatches(cron: Cron, w: ReturnType<typeof wallClock>): boolean {
  if (!cron.month.has(w.month)) return false;
  const dom = cron.dom.has(w.day);
  const dow = cron.dow.has(w.weekday);
  if (cron.domAny && cron.dowAny) return true;
  if (cron.domAny) return dow;
  if (cron.dowAny) return dom;
  return dom || dow;
}

const MINUTE = 60_000;
/** Far enough for `0 0 29 2 *` (a leap day) and then some. */
const HORIZON = 8 * 366 * 24 * 60 * MINUTE;

/** The first matching minute strictly after `afterMs`, or `null` if none comes within 8 years. */
export function nextAfter(cron: Cron, afterMs: number, timeZone: string): number | null {
  let t = Math.floor(afterMs / MINUTE) * MINUTE + MINUTE;
  const end = afterMs + HORIZON;
  while (t <= end) {
    const w = wallClock(t, timeZone);
    if (!dayMatches(cron, w) || !cron.hour.has(w.hour)) {
      // Jump to the next wall-clock hour. Zones with a 30 or 45 minute offset still land on :00.
      t += (60 - w.minute) * MINUTE;
      continue;
    }
    // In a repeated hour (fall back) the same wall time comes twice. The second is not a new one.
    if (cron.minute.has(w.minute) && !sameWall(w, wallClock(t - 60 * MINUTE, timeZone))) return t;
    t += MINUTE;
  }
  return null;
}
