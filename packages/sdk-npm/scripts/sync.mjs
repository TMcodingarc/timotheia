// Copies the pinned SDK (public/sdk/v/<latest>/timotheia.mjs, content-addressed in public/sdk/versions.json) into this package and records its SHA-256.
//   node packages/sdk-npm/scripts/sync.mjs           write      node packages/sdk-npm/scripts/sync.mjs --check   exit 1 when the package copy is not the latest pinned SDK
// After the SDK changes: pin it first (node scripts/pin-sdk.mjs), then sync, then bump "version" in package.json.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../..");
const vers = JSON.parse(readFileSync(resolve(root, "public/sdk/versions.json"), "utf8")), id = vers.latest.sdk, entry = vers.sdk.find((v) => v.id === id);
if (!entry) { console.error("versions.json has no pinned SDK " + id); process.exit(1); }
const src = resolve(root, "public" + entry.url), buf = readFileSync(src), sha = createHash("sha256").update(buf).digest("hex");
if (sha !== entry.sha256) { console.error(`the pinned file ${entry.url} does not match its recorded sha256 (${sha} != ${entry.sha256})`); process.exit(1); }
const dst = resolve(pkg, "timotheia.mjs"), line = `${sha}  timotheia.mjs  (${entry.url}, pinned ${entry.date})\n`;
if (process.argv.includes("--check")) {
  const cur = existsSync(dst) ? createHash("sha256").update(readFileSync(dst)).digest("hex") : "";
  const rec = existsSync(resolve(pkg, "timotheia.sha256")) ? readFileSync(resolve(pkg, "timotheia.sha256"), "utf8") : "";
  if (cur !== sha || rec !== line) { console.log(`@timotheia/sdk is stale: the package has ${cur.slice(0, 8) || "no timotheia.mjs"}, the latest pinned SDK is ${id}. Run: node packages/sdk-npm/scripts/sync.mjs`); process.exit(1); }
  console.log("sdk-npm: timotheia.mjs is the latest pinned SDK (" + id + ")"); process.exit(0);
}
writeFileSync(dst, buf); writeFileSync(resolve(pkg, "timotheia.sha256"), line); console.log("sdk-npm: copied " + entry.url + "\n" + line.trim());
