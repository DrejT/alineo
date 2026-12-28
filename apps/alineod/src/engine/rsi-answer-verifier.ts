import { spawn } from "node:child_process";

// The command is constant. Model output and expected answers travel as data on stdin.
const compare =
  'IFS= read -r actual && IFS= read -r expected && if [ "$actual" = "$expected" ]; then printf match; else printf mismatch; fi';

export function containerAnswerVerifier(image: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:[a-f0-9]{64}$/.test(image)) {
    throw Error("ALINEOD_RSI_VERIFIER_IMAGE must reference a digest-pinned image");
  }
  return (actual: string, expected: string): Promise<boolean> => {
    const name = "alineo-rsi-" + crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const process = spawn(
        "docker",
        [
          "run",
          "--rm",
          "--name",
          name,
          "--pull=never",
          "--network=none",
          "--read-only",
          "--cap-drop=ALL",
          "--security-opt=no-new-privileges",
          "--user=65534:65534",
          "--memory=32m",
          "--cpus=0.25",
          "--pids-limit=8",
          "--interactive",
          "--entrypoint=/bin/sh",
          image,
          "-c",
          compare,
        ],
        { stdio: ["pipe", "pipe", "ignore"] },
      );
      const timer = setTimeout(() => {
        process.kill();
        const cleanup = spawn("docker", ["rm", "-f", name], { stdio: "ignore" });
        cleanup.on("error", () => {});
        reject(Error("Isolated answer verification timed out"));
      }, 10_000);
      let output = "";
      process.stdout.on("data", (chunk: Buffer) => {
        output = (output + chunk.toString("utf8")).slice(0, 32);
      });
      process.stdin.on("error", () => {});
      process.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      process.once("close", (code) => {
        clearTimeout(timer);
        if (code !== 0 || (output !== "match" && output !== "mismatch")) {
          reject(Error("Isolated answer verification failed"));
          return;
        }
        resolve(output === "match");
      });
      process.stdin.end(
        Buffer.from(actual).toString("base64") +
          "\n" +
          Buffer.from(expected).toString("base64") +
          "\n",
      );
    });
  };
}
