import { compileFixtures } from "./rsi-fresh.ts";
type Row = Parameters<typeof compileFixtures>[0][number];
// Four disjoint batches. Rotate which implementations are clean in each half.
export function batch(index: number) {
  if (!Number.isInteger(index) || index < 0 || index > 3) throw Error("Unknown batch");
  const rows: Row[] = [];
  const add = (name: string, contract: string, correct: string, fault: string, ref: Row[3]) => {
    const buggy = (rows.length + index) % 4 !== 0;
    rows.push([name + "_" + index, contract, buggy ? fault : correct, ref, buggy]);
  };
  const k = [4, 11, 13, 17][index],
    lo = k + 2,
    hi = k + 28;
  add("gap", `Distance from x to ${k}.`, `abs(${k}-x)`, `abs(x)-${k}`, (x) =>
    x < k ? k - x : x - k,
  );
  add(
    "movement",
    `Absolute change from a starting value of -${lo}.`,
    `abs(x+${lo})`,
    `abs(x-${lo})`,
    (x) => (x < -lo ? -lo - x : x + lo),
  );
  add(
    "teams",
    `Number of full rows of ${k} from the magnitude of x participants.`,
    `abs(x)//${k}`,
    `abs(x//${k})`,
    (x) => Math.trunc(Math.abs(x) / k),
  );
  add(
    "surcharge",
    `Units above the free allowance of ${hi}, never negative.`,
    `max(0,x-${hi})`,
    `max(0,x-${hi - 1})`,
    (x) => (x <= hi ? 0 : x - hi),
  );
  add(
    "storage",
    `Return 1 for a locker number from ${lo} to ${hi} inclusive, else 0.`,
    `int(${lo}<=x<=${hi})`,
    `int(${lo}<x<=${hi})`,
    (x) => Number(x >= lo && x <= hi),
  );
  add(
    "pivot",
    `Median of x, ${lo} and ${hi}.`,
    `sorted([x,${lo},${hi}])[1]`,
    `min(${hi},max(${lo},abs(x)))`,
    (x) => [x, lo, hi].sort((a, b) => a - b)[1],
  );
  add(
    "coating",
    `Cans needed for x square meters at ${k} per can, zero for nonpositive area.`,
    `max(0,(x+${k - 1})//${k})`,
    `max(0,(x+${k - 2})//${k})`,
    (x) => (x <= 0 ? 0 : 1 + Math.floor((x - 1) / k)),
  );
  add(
    "freight",
    `Minimum number of boxes holding ${lo} items each for positive x, zero otherwise.`,
    `max(0,-(-x//${lo}))`,
    `0 if x<=0 else x//${lo}+1`,
    (x) => (x < 1 ? 0 : Math.ceil(x / lo)),
  );
  add(
    "interval",
    `Clamp x to [-${k}, ${hi}] inclusive.`,
    `min(${hi},max(x,-${k}))`,
    `min(${hi},max(x,-${k - 1}))`,
    (x) => (x < -k ? -k : x > hi ? hi : x),
  );
  add(
    "shifted",
    `Return the square of x plus a fixed fee of ${k}.`,
    `x*x+${k}`,
    `(x+${k})**2`,
    (x) => x * x + k,
  );
  add(
    "bus",
    `Wait in minutes until the next bus at or after time x. A bus arrives every ${k} minutes including time zero in both directions.`,
    `(-x)%${k}`,
    `${k} - x%${k}`,
    (x) => Math.ceil(x / k) * k - x,
  );
  add(
    "cap",
    `Maximum whole ${lo}-unit vouchers redeemable with a balance of x. A debt earns none.`,
    `max(0,x//${lo})`,
    `abs(x)//${lo}`,
    (x) => (x < 0 ? 0 : Math.floor(x / lo)),
  );
  add(
    "timer",
    `Number of seconds since the previous tick, zero at a tick. Ticks at all multiples of ${k}.`,
    `x%${k}`,
    `abs(x)%${k}`,
    (x) => x - k * Math.floor(x / k),
  );
  add(
    "quota",
    `Return the smaller of ${hi} and twice the magnitude of x.`,
    `min(${hi},2*abs(x))`,
    `2*min(${hi},abs(x))`,
    (x) => Math.min(hi, 2 * Math.abs(x)),
  );
  add(
    "cycle",
    `Return 1 if x is an exact multiple of ${lo} including zero, otherwise 0.`,
    `int(x%${lo}==0)`,
    `int(x!=0 and x%${lo}==0)`,
    (x) => Number(x % lo === 0),
  );
  add(
    "level",
    `Add ${k} to strictly negative x; keep all other inputs unchanged.`,
    `x+${k} if x<0 else x`,
    `x+${k} if x<=0 else x`,
    (x) => (x < 0 ? x + k : x),
  );
  return compileFixtures(rows);
}
