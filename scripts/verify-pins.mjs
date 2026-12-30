// Verifies the content addressed pins of the generated SDK files.
//   node scripts/verify-pins.mjs
// 1. every sha256 in public/sdk/versions.json is checked against the file in this repository (a file that is not in the repository is skipped and counted)
// 2. latest.sdk must be a pinned SDK entry and must equal the sha256 recorded in packages/sdk-npm/timotheia.sha256, and packages/sdk-npm/timotheia.mjs must hash to it
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
const root = resolve(import.meta.dirname, "..");
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");
const vers = JSON.parse(readFileSync(resolve(root, "public/sdk/versions.json"), "utf8"));
const errors = []; let checked = 0, missing = 0;
for (const [kind, list] of Object.entries(vers)) {
  if (!Array.isArray(list)) continue;
  for (const e of list) {
    if (!e || !e.sha256 || !e.url) continue;
    const file = resolve(root, "public" + e.url);
    if (!file.startsWith(resolve(root, "public") + "/")) { errors.push(`${kind} ${e.id}: url leaves public/`); continue; }
    if (!existsSync(file)) { missing++; continue; }
    checked++;
    const got = sha(file);
    if (got !== e.sha256) errors.push(`${kind} ${e.id}: ${e.url} hashes to ${got}, versions.json says ${e.sha256}`);
  }
}
const latest = vers.latest && vers.latest.sdk;
const entry = (vers.sdk || []).find((v) => v.id === latest);
if (!entry) errors.push(`latest.sdk (${latest}) is not a pinned SDK entry`);
else {
  const recFile = resolve(root, "packages/sdk-npm/timotheia.sha256");
  const rec = existsSync(recFile) ? (readFileSync(recFile, "utf8").match(/^[0-9a-f]{64}/) || [""])[0] : "";
  if (rec !== entry.sha256) errors.push(`packages/sdk-npm/timotheia.sha256 records ${rec || "nothing"}, latest.sdk ${latest} is ${entry.sha256}`);
  const pkg = resolve(root, "packages/sdk-npm/timotheia.mjs");
  if (!existsSync(pkg)) errors.push("packages/sdk-npm/timotheia.mjs is missing");
  else if (sha(pkg) !== entry.sha256) errors.push(`packages/sdk-npm/timotheia.mjs does not hash to latest.sdk ${latest}`);
}
if (errors.length) { console.error("pin verification failed:\n" + errors.join("\n")); process.exit(1); }
console.log(`pins: ${checked} files verified, ${missing} not in this repository, latest.sdk ${latest} matches the package`);
