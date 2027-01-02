import { execFileSync } from "node:child_process";

// All inputs are integers in [-100,100]. Only name, contract and body are public.
const initial: [string, string, string, (x: number) => number, boolean][] = [
  ["distance", "Distance from x to 7.", "abs(x) - 7", (x) => Math.abs(x - 7), true],
  [
    "dozens",
    "Number of complete dozens in the magnitude of x.",
    "abs(x // 12)",
    (x) => Math.floor(Math.abs(x) / 12),
    true,
  ],
  [
    "residue",
    "Least nonnegative remainder modulo 5.",
    "abs(x) % 5",
    (x) => ((x % 5) + 5) % 5,
    true,
  ],
  [
    "levels",
    "1 for x strictly above 12, otherwise 0.",
    "int(x >= 12)",
    (x) => Number(x > 12),
    true,
  ],
  ["digit", "Last decimal digit of the magnitude of x.", "x % 10", (x) => Math.abs(x) % 10, true],
  [
    "mirror",
    "Reverse the decimal digits of the magnitude, discarding leading zeros.",
    "int(str(abs(x))[::-1])",
    (x) => Number(String(Math.abs(x)).split("").reverse().join("")),
    false,
  ],
  [
    "ceiling",
    "Smallest integer at least x divided by 4.",
    "(x + 2) // 4",
    (x) => Math.ceil(x / 4),
    true,
  ],
  [
    "units",
    "Count nonzero decimal digits of x, ignoring its sign.",
    "len(str(abs(x)).strip('0'))",
    (x) => String(Math.abs(x)).replaceAll("0", "").length,
    false,
  ],
  [
    "band",
    "1 if x is in the closed interval [-4,4], otherwise 0.",
    "int(-4 < x <= 4)",
    (x) => Number(Math.abs(x) <= 4),
    true,
  ],
  [
    "bits",
    "Number of ones in the binary expansion of the magnitude.",
    "bin(x).count('1')",
    (x) => Math.abs(x).toString(2).split("1").length - 1,
    false,
  ],
  [
    "polarity",
    "Return -1, 0 or 1 according to the sign of x.",
    "1 if x > 0 else -1",
    (x) => Math.sign(x),
    true,
  ],
  [
    "nearest",
    "Nearest integer to x divided by 2, ties away from zero.",
    "round(x / 2)",
    (x) => Math.sign(x) * Math.ceil(Math.abs(x) / 2),
    true,
  ],
  [
    "period",
    "Index in a 7-day cycle, Monday=0 and x=0 is Sunday.",
    "(x + 1) % 7",
    (x) => (((x + 6) % 7) + 7) % 7,
    true,
  ],
  [
    "limit",
    "Clamp x to the inclusive interval [-15,15].",
    "min(15, max(-15, x))",
    (x) => Math.max(-15, Math.min(15, x)),
    false,
  ],
  [
    "trunc",
    "Integer part of x divided by 3, truncating toward zero.",
    "x // 3",
    (x) => Math.trunc(x / 3),
    true,
  ],
  ["square", "Square of the successor of x.", "x ** 2 + 1", (x) => (x + 1) ** 2, true],
];

const second: typeof initial = [
  ["shift", "Double x then add three.", "2 * (x + 3)", (x) => 2 * x + 3, true],
  [
    "fee",
    "Five units per started group of three items for positive x, zero otherwise.",
    "5 * max(0,x // 3)",
    (x) => 5 * Math.max(0, Math.ceil(x / 3)),
    true,
  ],
  ["odd", "1 for odd integers else 0.", "x % 2", (x) => Math.abs(x % 2), false],
  [
    "debt",
    "Outstanding debt as a positive amount for negative balance x, zero otherwise.",
    "min(x, 0)",
    (x) => Math.max(-x, 0),
    true,
  ],
  [
    "index",
    "One-based position in a repeating four-slot cycle with x=0 at slot one.",
    "(x + 1) % 4",
    (x) => (((x % 4) + 4) % 4) + 1,
    true,
  ],
  [
    "length",
    "Count decimal digits of the magnitude, counting zero as one digit.",
    "len(str(x))",
    (x) => String(Math.abs(x)).length,
    true,
  ],
  [
    "inverse",
    "Return 1 for nonpositive x and 0 otherwise.",
    "int(x < 0)",
    (x) => Number(x <= 0),
    true,
  ],
  ["cube", "Cube of x.", "x*x*x", (x) => x ** 3, false],
  [
    "wrap",
    "Return x modulo 3 in the range -1 to 1.",
    "x % 3",
    (x) => ((((x + 1) % 3) + 3) % 3) - 1,
    true,
  ],
  [
    "cost",
    "First unit free, each additional unit costs 4. Nonpositive counts cost zero.",
    "max(0, x*4 - 1)",
    (x) => 4 * Math.max(0, x - 1),
    true,
  ],
  [
    "factor",
    "Return 1 when x divides 24, else 0. Zero is not a divisor.",
    "int(x != 0 and 24 % x == 0)",
    (x) => Number(x !== 0 && 24 % x === 0),
    false,
  ],
  [
    "years",
    "Completed years in the magnitude of x months.",
    "abs(x) // 10",
    (x) => Math.floor(Math.abs(x) / 12),
    true,
  ],
  ["center", "Subtract two from x and square the result.", "x*x - 4", (x) => (x - 2) ** 2, true],
  [
    "rangecheck",
    "1 if x is strictly between -1 and 2, otherwise 0.",
    "int(-1 <= x < 2)",
    (x) => Number(x > -1 && x < 2),
    true,
  ],
  ["half", "Half of x rounded down.", "x // 2", (x) => Math.floor(x / 2), false],
  [
    "bonus",
    "Add 5 to positive x only. Leave all other values unchanged.",
    "x + 5 if x >= 0 else x",
    (x) => (x > 0 ? x + 5 : x),
    true,
  ],
];
const third: typeof initial = [
  [
    "pow2",
    "Raise two to the remainder of the magnitude of x divided by eight.",
    "2 ** (x % 8)",
    (x) => 2 ** (Math.abs(x) % 8),
    true,
  ],
  [
    "delta",
    "Absolute change from a starting value of -5.",
    "abs(x - 5)",
    (x) => Math.abs(x + 5),
    true,
  ],
  [
    "epoch",
    "Whole 60-second minutes elapsed, treating negative time as zero.",
    "max(0,x) // 60",
    (x) => Math.floor(Math.max(0, x) / 60),
    false,
  ],
  [
    "floor5",
    "Largest multiple of five no greater than x.",
    "int(x / 5) * 5",
    (x) => Math.floor(x / 5) * 5,
    true,
  ],
  [
    "ceil10",
    "Smallest multiple of ten no less than x.",
    "(x // 10 + 1)*10",
    (x) => Math.ceil(x / 10) * 10,
    true,
  ],
  [
    "shipping",
    "Zero when order x is at least 50, otherwise 6.",
    "6 if x <= 50 else 0",
    (x) => (x >= 50 ? 0 : 6),
    true,
  ],
  [
    "tariff",
    "Charge 2 per positive unit up to 10 units then 1 per extra unit. Nonpositive costs zero.",
    "max(0,x)*2 if x <= 10 else 20+x",
    (x) => Math.max(0, x) + Math.max(0, Math.min(x, 10)),
    true,
  ],
  [
    "rotate",
    "Return the next hour after x in a repeating 24 hour clock, hours 0 to 23.",
    "(x+1)%24",
    (x) => (((x + 1) % 24) + 24) % 24,
    false,
  ],
  [
    "tens",
    "Decimal tens digit of the magnitude, zero if absent.",
    "abs(x // 10) % 10",
    (x) => Math.floor(Math.abs(x) / 10) % 10,
    true,
  ],
  [
    "positive",
    "Return 1 for a positive even number and 0 otherwise.",
    "int(x >= 0 and x % 2 == 0)",
    (x) => Number(x > 0 && x % 2 === 0),
    true,
  ],
  [
    "sumto",
    "Sum integers from 1 through x, zero for nonpositive x.",
    "sum(range(1,x))",
    (x) => (x <= 0 ? 0 : (x * (x + 1)) / 2),
    true,
  ],
  [
    "ends",
    "1 if the magnitude ends in 5, 0 otherwise.",
    "int(x % 10 == 5)",
    (x) => Number(Math.abs(x) % 10 === 5),
    false,
  ],
  [
    "triangle",
    "Sum of integers from 1 through absolute x.",
    "abs(x*(x+1))//2",
    (x) => (Math.abs(x) * (Math.abs(x) + 1)) / 2,
    true,
  ],
  ["offset", "Four times the difference x minus 3.", "4*x-3", (x) => 4 * (x - 3), true],
  [
    "pairs",
    "Maximum number of disjoint pairs of items from a count x, negative counts treated as zero.",
    "max(0,x//2)",
    (x) => Math.max(0, Math.floor(x / 2)),
    false,
  ],
  [
    "steps",
    "Number of moves of up to three units required to reach zero from x.",
    "(abs(x)+1)//3",
    (x) => Math.ceil(Math.abs(x) / 3),
    true,
  ],
];
export function freshSuite(traced: boolean | "runtime" = false) {
  const fixtures = traced === "runtime" ? third : traced ? second : initial;
  return compileFixtures(fixtures);
}

export function compileFixtures(fixtures: typeof initial) {
  const files: Record<string, string> = {};
  const bugs: { file: string; line: number }[] = [];
  const oracle = new Map<string, Map<number, number[]>>();
  for (const [name, contract, body, reference, buggy] of fixtures) {
    const file = name + ".py";
    files[file] = `def ${name}(x):\n    """${contract}"""\n    return ${body}\n`;
    if (buggy) bugs.push({ file, line: 3 });
  }
  // Execute only trusted fixture source before contacting the reviewer.
  const script =
    Object.values(files).join("\n") +
    "\nimport json\nprint(json.dumps([" +
    fixtures.map(([name]) => `[${name}(x) for x in range(-100,101)]`).join(",") +
    "]))";
  const values = JSON.parse(
    execFileSync("python", ["-c", script], { encoding: "utf8" }),
  ) as number[][];
  fixtures.forEach(([name, , , reference, buggy], i) => {
    const differences = new Map<number, number[]>();
    values[i].forEach((actual, j) => {
      const x = j - 100,
        expected = reference(x);
      if (actual !== expected) differences.set(x, [actual, expected]);
    });
    if (Boolean(differences.size) !== buggy) throw Error("Unexpected fixture status: " + name);
    oracle.set(name + ".py", differences);
  });
  const probes = [-1, 0, 1, 2, 10];
  const trace = values.map((row) => probes.map((x) => row[x + 100]).join(",")).join(";");
  return {
    repo: { files, bugs },
    oracle,
    trace,
    observations: new Map(fixtures.map(([name], i) => [name + ".py", values[i]])),
  };
}
