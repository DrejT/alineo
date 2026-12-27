import { execFileSync } from "node:child_process";
import { cases, heldOut } from "./rsi-holdout.ts";

const { files } = heldOut();
for (const [name, , , body, fix, assertion] of cases) {
  const source = files[name + ".py"];
  for (const fixed of [false, true]) {
    const program =
      (fixed ? source.replace(body, fix) : source) +
      "\ntry:\n    passed = " +
      assertion +
      "\nexcept ZeroDivisionError:\n    passed = False\n";
    execFileSync("python", ["-c", program + "assert passed is " + (fixed ? "True" : "False")]);
  }
}
console.log(cases.length, "counterexamples verified");
