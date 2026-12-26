// This trusted scanner runs as the container entrypoint. Registry packages supply
// rule IDs, never executable code. The input contains paths relative to /repo.
export const scanner = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { paths, rules } = JSON.parse(fs.readFileSync(0, "utf8"));
const patterns = {
  "private-key": /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/,
  "plain-http": /\bhttp:\/\/(?!(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|\s|["']|$))/i,
};
const matches = [];
let scanned = 0;
for (const name of paths) {
  const file = path.resolve("/repo", name);
  if (!file.startsWith("/repo/")) throw new Error("Path leaves repository");
  try {
    if (fs.realpathSync(file) !== file) continue;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 512 * 1024) continue;
      const buffer = Buffer.alloc(stat.size + 1);
      const size = fs.readSync(fd, buffer);
      if (size !== stat.size || buffer.subarray(0, size).includes(0)) continue;
      scanned++;
      for (const [index, line] of buffer.toString("utf8", 0, size).split(/\r?\n/).entries()) {
        for (const rule of rules) {
          if (patterns[rule].test(line)) matches.push({ name, line: index + 1, rule });
        }
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    if (!["ENOENT", "ELOOP", "ENOTDIR"].includes(error.code)) throw error;
  }
}
console.log(JSON.stringify({ scanned, matches }));
`;
