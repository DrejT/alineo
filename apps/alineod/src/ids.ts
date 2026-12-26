/** Short, human-scannable identifiers for runs and agents. */

function short(length: number): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}

// Run ids are 16 hex characters (64 bits), so a script cannot guess one. Ids made before this had
// 8, and every route still accepts them. An id is not a credential: tenant checks are what keep
// runs apart. The length only makes guessing hopeless.
export function newRunId(): string {
  return `r_${short(16)}`;
}

export function newAgentId(): string {
  return `a_${short(8)}`;
}

export function newTriggerId(): string {
  return `tr_${short(16)}`;
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * The run a trigger's fire starts, derived from the fire so that claiming the same fire again
 * names the same run. A crash between `trigger.fired` and `run.started` then repeats the start
 * and finds the run there, instead of making a second one. 100 bits of SHA-256.
 */
export function triggerRunId(triggerId: string, fireId: string): string {
  const digest = new Bun.CryptoHasher("sha256").update(`${triggerId}\0${fireId}`).digest();
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 20) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    if (out.length === 20) break;
  }
  return `r_t${out}`;
}
