import { createRequire } from "node:module";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);

// @astrojs/language-server and its internal @volar/kit dependency require TypeScript's JS
// programmatic API (ts.sys, ts.findConfigFile), which TypeScript 7's native compiler does not
// ship yet. Because @volar/kit calls `require("typescript")` directly without honoring
// AstroCheck's `typescriptPath` parameter, redirect `"typescript"` to the isolated TS 6.0.3
// package for this check process while keeping the workspace on TypeScript 7.
const ts6Entry = require.resolve("typescript-ts6/lib/typescript.js");
const nodeModule = require("node:module") as {
  _resolveFilename: (request: string, parent: unknown, isMain: boolean, options: unknown) => string;
};
const originalResolveFilename = nodeModule._resolveFilename;
nodeModule._resolveFilename = function (request, parent, isMain, options) {
  if (request === "typescript") {
    return ts6Entry;
  }
  return originalResolveFilename.call(this, request, parent, isMain, options);
};

const { AstroCheck } = await import("@astrojs/language-server");
const checker = new AstroCheck(root, ts6Entry);
const result = await checker.lint({ logErrors: { level: "hint" } });

process.stdout.write(
  `Result (${result.fileChecked} files): ${result.errors} errors, ${result.warnings} warnings, ${result.hints} hints\n`,
);

if (result.errors > 0) {
  process.exit(1);
}
