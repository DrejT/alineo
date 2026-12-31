import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { alineodConfigMountArgs } from "../src/init.js";

describe("alineodConfigMountArgs", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "alineo-init-mount-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("returns [] when the file does not exist", () => {
    expect(alineodConfigMountArgs(join(dir, "config.json"))).toEqual([]);
  });

  test("returns [] when the path is a directory", () => {
    const configDir = join(dir, "config.json");
    mkdirSync(configDir);
    expect(alineodConfigMountArgs(configDir)).toEqual([]);
  });

  test("mounts an existing regular file read-only at /etc/alineo/config.json", () => {
    const filePath = join(dir, "config.json");
    writeFileSync(filePath, "{}");
    expect(alineodConfigMountArgs(filePath)).toEqual([
      "-v",
      `${filePath}:/etc/alineo/config.json:ro`,
    ]);
  });

  test("mounts a symlink pointing to an existing regular file", () => {
    const targetPath = join(dir, "real-config.json");
    const linkPath = join(dir, "config.json");
    writeFileSync(targetPath, "{}");
    symlinkSync(targetPath, linkPath);
    expect(alineodConfigMountArgs(linkPath)).toEqual([
      "-v",
      `${linkPath}:/etc/alineo/config.json:ro`,
    ]);
  });

  test("returns [] for a broken symlink", () => {
    const missingTarget = join(dir, "missing-config.json");
    const linkPath = join(dir, "config.json");
    symlinkSync(missingTarget, linkPath);
    expect(alineodConfigMountArgs(linkPath)).toEqual([]);
  });

  test("returns [] for a symlink pointing to a directory", () => {
    const targetDir = join(dir, "config-dir");
    const linkPath = join(dir, "config.json");
    mkdirSync(targetDir);
    symlinkSync(targetDir, linkPath);
    expect(alineodConfigMountArgs(linkPath)).toEqual([]);
  });

  test("returns [] on ENOTDIR", () => {
    const regularFile = join(dir, "not-a-dir");
    writeFileSync(regularFile, "{}");
    expect(alineodConfigMountArgs(join(regularFile, "child"))).toEqual([]);
  });

  test("rethrows ELOOP for a symlink loop", () => {
    const linkA = join(dir, "a.json");
    const linkB = join(dir, "b.json");
    symlinkSync(linkB, linkA);
    symlinkSync(linkA, linkB);

    let thrown: unknown;
    try {
      alineodConfigMountArgs(linkA);
    } catch (err) {
      thrown = err;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { code?: unknown }).code).toBe("ELOOP");
  });
});
