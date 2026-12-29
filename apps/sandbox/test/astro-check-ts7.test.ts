import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SANDBOX_DIR = join(REPO_ROOT, "apps/sandbox");
const require = createRequire(import.meta.url);

interface PackageManifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

function findTypescriptManifests(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      findTypescriptManifests(fullPath, acc);
    } else if (entry.isFile() && entry.name === "package.json") {
      const pkg = readJson<PackageManifest>(fullPath);
      const spec = pkg.devDependencies?.typescript ?? pkg.dependencies?.typescript;
      if (spec) {
        acc.push(fullPath);
      }
    }
  }
  return acc;
}

function resolveOptionalModule(envKey: string, moduleId: string): string | null {
  const override = process.env[envKey];
  if (override && existsSync(override)) {
    return override;
  }
  try {
    return require.resolve(moduleId, { paths: [SANDBOX_DIR, REPO_ROOT] });
  } catch {
    return null;
  }
}

test("apps/sandbox runs astro-check.ts with isolated typescript-ts6 while keeping typescript ^7", () => {
  const pkg = readJson<PackageManifest>(join(SANDBOX_DIR, "package.json"));
  assert.match(pkg.scripts?.typecheck ?? "", /\bscripts\/astro-check\.ts\b/);
  assert.equal(pkg.devDependencies?.typescript, "^7");
  assert.equal(pkg.devDependencies?.["typescript-ts6"], "npm:typescript@6.0.3");
});

test("workspace manifests declaring typescript are all bumped to ^7", () => {
  const manifests = findTypescriptManifests(REPO_ROOT);
  assert.ok(manifests.length >= 20, `expected >= 20 manifests, found ${manifests.length}`);

  for (const manifestPath of manifests) {
    const pkg = readJson<PackageManifest>(manifestPath);
    const spec = pkg.devDependencies?.typescript ?? pkg.dependencies?.typescript ?? "";
    assert.equal(spec, "^7", `${manifestPath} should declare typescript ^7 (found ${spec})`);
  }
});

test("AstroCheck passes with isolated TS 6.0.3 and still rejects TS 7.x", async () => {
  const lsCheckPath = resolveOptionalModule(
    "ASTRO_LS_CHECK_PATH",
    "@astrojs/language-server/dist/check.js",
  );
  const ts6Path = resolveOptionalModule("TS6_PATH", "typescript-ts6/lib/typescript.js");
  assert.ok(lsCheckPath, "expected @astrojs/language-server/dist/check.js to be installed");
  assert.ok(ts6Path, "expected typescript-ts6/lib/typescript.js to be installed");

  // Redirect `require("typescript")` for @volar/kit the same way scripts/astro-check.ts does.
  const nodeModule = require("node:module") as {
    _resolveFilename: (
      request: string,
      parent: unknown,
      isMain: boolean,
      options: unknown,
    ) => string;
  };
  const originalResolveFilename = nodeModule._resolveFilename;
  let checker: unknown;
  try {
    nodeModule._resolveFilename = function (request, parent, isMain, options) {
      if (request === "typescript") {
        return ts6Path;
      }
      return originalResolveFilename.call(this, request, parent, isMain, options);
    };
    // Bust cache for @volar/kit and @astrojs/language-server so they bind to TS 6 cleanly.
    for (const key of Object.keys(require.cache)) {
      if (key.includes("@volar") || key.includes("@astrojs/language-server")) {
        delete require.cache[key];
      }
    }
    const { AstroCheck } = require(lsCheckPath) as {
      AstroCheck: new (
        workspacePath: string,
        typescriptPath?: string,
        tsconfigPath?: string,
      ) => unknown;
    };
    checker = new AstroCheck(SANDBOX_DIR, ts6Path);
  } finally {
    nodeModule._resolveFilename = originalResolveFilename;
  }
  assert.ok(checker);

  // Confirm the upstream TS 7 incompatibility still exists without the typescript-ts6 redirect.
  const tempDir = mkdtempSync(join(tmpdir(), "alineo-ts7-test-"));
  try {
    let resolvedTs7Path = resolveOptionalModule("TS7_PATH", "typescript");
    if (!resolvedTs7Path || !existsSync(resolvedTs7Path)) {
      mkdirSync(tempDir, { recursive: true });
      resolvedTs7Path = join(tempDir, "version.cjs");
      writeFileSync(
        resolvedTs7Path,
        'exports.version = "7.0.2";\nexports.versionMajorMinor = "7.0";\n',
        "utf8",
      );
    }

    const { AstroCheck } = require(lsCheckPath) as {
      AstroCheck: new (
        workspacePath: string,
        typescriptPath?: string,
        tsconfigPath?: string,
      ) => unknown;
    };
    assert.throws(
      () => new AstroCheck(SANDBOX_DIR, resolvedTs7Path),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        return (
          /does not expose the programmatic API/i.test(err.message) ||
          /Cannot read properties of undefined \(reading 'fileExists'\)/.test(err.message)
        );
      },
    );
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});
