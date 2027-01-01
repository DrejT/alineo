/**
 * `GET /health` reports alineod's version and the commit its image was built from, so a client can
 * tell which alineod it talks to. The route stays open with authentication on (see auth.test.ts).
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { HealthResponse } from "../src/schema";
import { createApp } from "../src/app";
import { readBuildInfo } from "../src/build-info";
import pkg from "../package.json" with { type: "json" };

const dir = mkdtempSync(join(tmpdir(), "alineod-build-info-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function buildFile(content: string) {
  const file = join(dir, `${crypto.randomUUID()}.json`);
  writeFileSync(file, content);
  return pathToFileURL(file);
}

describe("GET /health", () => {
  test("answers ok, the package version and the commit, in the documented shape", async () => {
    const res = await createApp().handle(new Request("http://alineod.test/health"));
    expect(res.status).toBe(200);
    const body = HealthResponse.parse(await res.json());
    expect(body.version).toBe(pkg.version);
  });
});

describe("readBuildInfo", () => {
  test("reads the commit the image build wrote", () => {
    const sha = "46c10676c8d2a1f0e5b4a3c2d1e0f9a8b7c6d5e4";
    expect(readBuildInfo(buildFile(JSON.stringify({ commit: sha })))).toEqual({
      version: pkg.version,
      commit: sha,
    });
  });

  test("has no commit when run from source, with no build.json", () => {
    expect(readBuildInfo(pathToFileURL(join(dir, "missing.json"))).commit).toBeNull();
  });

  test("has no commit when the build passed none, or something that is not a commit", () => {
    expect(readBuildInfo(buildFile('{"commit":""}')).commit).toBeNull();
    expect(readBuildInfo(buildFile('{"commit":"<script>"}')).commit).toBeNull();
    expect(readBuildInfo(buildFile("not json")).commit).toBeNull();
  });
});
