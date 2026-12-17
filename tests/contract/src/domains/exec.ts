import { describe, expect, test } from "bun:test";
import { CommandError } from "@alineo-labs/core";
import { errorCodeOf } from "@alineo-labs/errors";
import type { ProviderBinding } from "../binding";
import { withSandbox } from "../helpers";

export function execDomain(binding: ProviderBinding): void {
  describe(`${binding.name}: exec`, () => {
    test("returns stdout, stderr, and the exit code", async () => {
      await withSandbox(binding, "exec-basic", async (sb) => {
        const r = await sb.exec("echo out; echo err 1>&2; exit 3", { strict: false });
        expect(r.stdout.trim()).toBe("out");
        expect(r.stderr.trim()).toBe("err");
        expect(r.exitCode).toBe(3);
      });
    });

    test("a non-zero exit throws CommandError with COMMAND_FAILED by default", async () => {
      await withSandbox(binding, "exec-strict", async (sb) => {
        const err = await Promise.resolve(sb.exec("exit 7")).catch((e: unknown) => e);
        expect(err).toBeInstanceOf(CommandError);
        expect((err as CommandError).exitCode).toBe(7);
        expect(errorCodeOf(err)).toBe("COMMAND_FAILED");
      });
    });

    test("honours cwd and env", async () => {
      await withSandbox(binding, "exec-cwd-env", async (sb) => {
        await sb.exec("mkdir -p /tmp/contract-cwd");
        const r = await sb.exec('pwd; echo "$GREETING"', {
          cwd: "/tmp/contract-cwd",
          env: { GREETING: "hello" },
        });
        expect(r.stdout.trim().split("\n")).toEqual(["/tmp/contract-cwd", "hello"]);
      });
    });

    test("streams output in order", async () => {
      await withSandbox(binding, "exec-stream", async (sb) => {
        const chunks: string[] = [];
        for await (const chunk of sb.exec("for i in 1 2 3; do echo line$i; done").stdout()) {
          chunks.push(chunk);
        }
        expect(chunks.join("")).toBe("line1\nline2\nline3\n");
      });
    });

    test("an abort stops its own command and no other", async () => {
      await withSandbox(binding, "exec-abort", async (sb) => {
        const controller = new AbortController();
        const aborted = Promise.resolve(
          sb.exec("sleep 3; touch /tmp/aborted", { signal: controller.signal }),
        ).catch((e: unknown) => e);
        const other = sb.exec("sleep 3; touch /tmp/other");
        await Bun.sleep(1000);
        controller.abort();

        expect(((await aborted) as Error).name).toBe("AbortError");
        await other;
        await Bun.sleep(1000);
        const left = await sb.exec("ls /tmp/aborted /tmp/other 2>/dev/null", { strict: false });
        expect(left.stdout.trim()).toBe("/tmp/other");
      });
    });

    test("an abort right after the start still stops the command", async () => {
      await withSandbox(binding, "exec-abort-early", async (sb) => {
        await sb.exec("true");
        for (const delay of [0, 2, 5, 10, 20]) {
          const controller = new AbortController();
          setTimeout(() => controller.abort(), delay);
          await Promise.resolve(
            sb.exec(`sleep 2; touch /tmp/early-${delay}`, { signal: controller.signal }),
          ).catch(() => {});
        }
        await Bun.sleep(3000);
        const left = await sb.exec("ls /tmp | grep early || true");
        expect(left.stdout.trim()).toBe("");
      });
    });

    test("a started command is followed by id, over another connection", async () => {
      await withSandbox(binding, "command-follow", async (sb) => {
        const id = await sb.startCommand(
          `echo "it's $GREETING"; echo err 1>&2; sleep 2; pwd; printf 'é'; exit 3`,
          { cwd: "/workspace", env: { GREETING: "hello" } },
        );
        expect(await sb.commandStatus(id)).toEqual({ running: true });

        sb.clearExecClient();
        const decoder = new TextDecoder();
        let text = "";
        let cursor = 0;
        let status = await sb.commandStatus(id);
        for (let last = false; ;) {
          const page = await sb.commandOutput(id, { cursor });
          text += decoder.decode(page.bytes, { stream: true });
          cursor = page.cursor;
          if (last && page.bytes.length === 0) break;
          if (page.bytes.length > 0) continue;
          await Bun.sleep(200);
          status = await sb.commandStatus(id);
          last = status?.running === false;
        }
        expect(text).toBe("it's hello\nerr\n/workspace\né");
        expect(status?.exitCode).toBe(3);
        expect(await sb.commandStatus("0123456789abcdef")).toBeUndefined();
      });
    });

    test("stopCommand ends a started command and its children, and no other", async () => {
      await withSandbox(binding, "command-stop", async (sb) => {
        const id = await sb.startCommand("(sleep 3; touch /tmp/child) & wait");
        const other = await sb.startCommand("sleep 3; touch /tmp/other");
        await sb.stopCommand(id);
        await Bun.sleep(4000);
        expect((await sb.commandStatus(id))?.running).toBe(false);
        expect(await sb.commandStatus(other)).toEqual({ running: false, exitCode: 0 });
        expect((await sb.exec("ls /tmp")).stdout).not.toContain("child");
      });
    });

    test("a started command is killed at its timeout", async () => {
      await withSandbox(binding, "command-timeout", async (sb) => {
        const id = await sb.startCommand("sleep 30", { timeoutMs: 1000 });
        await Bun.sleep(2500);
        const status = await sb.commandStatus(id);
        expect(status?.running).toBe(false);
        expect(status?.exitCode).not.toBe(0);
      });
    });

    test("a command that cannot start is refused", async () => {
      await withSandbox(binding, "command-refused", async (sb) => {
        await expect(sb.startCommand("true", { cwd: "/no/such/dir" })).rejects.toThrow();
      });
    });

    test("a multi-line script runs every line", async () => {
      await withSandbox(binding, "exec-multiline", async (sb) => {
        const r = await sb.exec("echo one\necho two\necho three");
        expect(r.stdout.trim().split("\n")).toEqual(["one", "two", "three"]);
      });
    });

    // The core hands the command to `sh` through a pipe, so `sh` reads its script from stdin. A
    // command that reads stdin may then consume the rest of the script. If this fails, the
    // second line below is printed as text ("echo after") instead of being run ("after").
    test("a command that reads stdin does not swallow the rest of the script", async () => {
      await withSandbox(binding, "exec-stdin", async (sb) => {
        const r = await sb.exec("cat\necho after", { strict: false });
        expect(r.stdout.trim()).toBe("after");
      });
    });

    test("a long-running command is stopped by timeoutMs", async () => {
      await withSandbox(binding, "exec-timeout", async (sb) => {
        const started = Date.now();
        const r = await sb.exec("sleep 30", { timeoutMs: 2000, strict: false });
        expect(Date.now() - started).toBeLessThan(20_000);
        // A timed-out command did not succeed. The provider may report 124, 137, or -1.
        expect(r.exitCode).not.toBe(0);
        expect(r.killed).toBe(true);
        expect(r.timedOut).toBe(true);
        expect(r.durationMs).toBeGreaterThanOrEqual(1500);
      });
    });

    test("a command that kills itself is not reported as a timeout", async () => {
      await withSandbox(binding, "exec-self-kill", async (sb) => {
        const r = await sb.exec("kill -9 $$", { timeoutMs: 60_000, strict: false });
        // The wrapper's inner shell dies, so execd sees exit status 137 (128 + 9), not a signal.
        // Either way it did not run out its limit.
        expect(r.exitCode).not.toBe(0);
        expect(r.timedOut).not.toBe(true);
      });
    });

    test("an AbortSignal ends the call, and the command is interrupted", async () => {
      await withSandbox(binding, "exec-abort", async (sb) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 1000);

        const started = Date.now();
        const err = await Promise.resolve(
          sb.exec("sleep 60", { signal: controller.signal, strict: false }),
        ).catch((e: unknown) => e);

        expect(err).toBeInstanceOf(Error);
        expect((err as Error).name).toBe("AbortError");
        expect(Date.now() - started).toBeLessThan(15_000);

        // The sandbox is still usable, and the sleep is gone.
        const after = await sb.exec("pgrep -f 'sleep 60' >/dev/null && echo running || echo gone", {
          strict: false,
        });
        expect(after.stdout.trim()).toBe("gone");
      });
    });

    test("an already-aborted signal rejects before anything runs", async () => {
      await withSandbox(binding, "exec-pre-aborted", async (sb) => {
        const controller = new AbortController();
        controller.abort();
        const err = await Promise.resolve(
          sb.exec("echo should-not-run", { signal: controller.signal }),
        ).catch((e: unknown) => e);
        expect((err as Error).name).toBe("AbortError");
      });
    });
  });
}
