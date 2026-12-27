import { CLEAN_FILE } from "./review-suite.ts";

// Each row holds a contract, implementation, repair and executable counterexample.
// Only the contract and original implementation enter the review request.
export const cases = [
  [
    "fare",
    "cents, rate",
    "Apply a whole-number percentage surcharge to integer cents.",
    "cents + cents * rate",
    "cents + cents * rate / 100",
    "fare(500, 10) == 550",
  ],
  [
    "pages",
    "count, size",
    "Pages needed for nonnegative count and positive page size.",
    "count // size",
    "(count + size - 1) // size",
    "pages(11, 5) == 3",
  ],
  [
    "slug",
    "title",
    "Join whitespace-separated words with one dash.",
    '"-".join(title.split(" "))',
    '"-".join(title.split())',
    'slug(" a  b ") == "a-b"',
  ],
  [
    "window",
    "values, width",
    "Last width items, including an empty list for zero width.",
    "values[-width:]",
    "values[-width:] if width else []",
    "window([1], 0) == []",
  ],
  [
    "credit",
    "balance, refund",
    "Refund positive units without exceeding a balance of 100.",
    "max(100, balance + refund)",
    "min(100, balance + refund)",
    "credit(20, 15) == 35",
  ],
  [
    "ratio",
    "hits, attempts",
    "Return a fraction or zero if no attempts were made.",
    "hits / attempts",
    "hits / attempts if attempts else 0",
    "ratio(0, 0) == 0",
  ],
  [
    "label",
    "text, limit",
    "Shorten long strings to at most limit characters including '..'. Limit is at least two.",
    'text if len(text) <= limit else text[:limit] + ".."',
    'text if len(text) <= limit else text[:limit-2] + ".."',
    'label("abcde", 4) == "ab.."',
  ],
  [
    "unique",
    "items",
    "Remove repeated integers preserving first occurrence order.",
    "sorted(set(items))",
    "list(dict.fromkeys(items))",
    "unique([2,1,2]) == [2,1]",
  ],
] as const;

export function heldOut() {
  const files: Record<string, string> = {
    [CLEAN_FILE.file]:
      'def percent(n, p):\n    """Return p percent of n."""\n    return n * p / 100\n\ndef tokens(s):\n    """Split on arbitrary whitespace."""\n    return s.split()\n',
  };
  const bugs = cases.map(([name, args, contract, body]) => {
    const file = name + ".py";
    files[file] = `def ${name}(${args}):\n    """${contract}"""\n    return ${body}\n`;
    return { file, line: 3 };
  });
  return { files, bugs };
}
