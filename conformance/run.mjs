// Runs the conformance vectors against an adapter.   node conformance/run.mjs [adapter.mjs] [--strict] [--group=<name>] [--verbose]
// Default adapter: conformance/adapter.reference.mjs. Offline: no network, no installs, Node 18 or newer. CC0-1.0.
// Exit code 0 when no vector failed (and, with --strict, none was skipped); 1 otherwise.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** True when `got` contains `want`: objects must hold every key of `want` (extra keys are fine), arrays must be equal in length and element by element, scalars must be strictly equal. */
export function subset(want, got) {
  if (want === null || typeof want !== "object") return want === got;
  if (got === null || typeof got !== "object") return false;
  if (Array.isArray(want)) return Array.isArray(got) && want.length === got.length && want.every((w, i) => subset(w, got[i]));
  if (Array.isArray(got)) return false;
  return Object.keys(want).every((k) => subset(want[k], got[k]));
}
/** Exact: the same keys and values (key order does not matter). */
export function exact(a, b) {
  if (a === null || typeof a !== "object" || b === null || typeof b !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && exact(a[k], b[k]));
}
export const loadGroups = (dir = path.join(HERE, "vectors")) => fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));

/** Runs every vector. Returns { passed, failed, skipped, results[] }. */
export async function runSuite(adapter, { strict = false, group = null, verbose = false, log = console.log } = {}) {
  let passed = 0, failed = 0, skipped = 0; const results = [];
  for (const g of loadGroups()) {
    if (group && g.group !== group) continue;
    const fn = adapter[g.fn];
    if (typeof fn !== "function") { skipped += g.vectors.length; log(`SKIP  ${g.group}: adapter has no ${g.fn}() (${g.vectors.length} vectors${strict ? ", counted as failed with --strict" : ""})`); if (strict) failed += g.vectors.length; continue; }
    let gp = 0, gf = 0;
    for (const v of g.vectors) {
      let ok = false, why = "";
      try { const got = await fn(structuredClone(v.input)); ok = (g.compare === "subset" ? subset : exact)(v.expected, got); if (!ok) why = `expected ${JSON.stringify(v.expected)} got ${JSON.stringify(got)}`; }
      catch (e) { why = "threw: " + (e && e.message); }
      results.push({ group: g.group, id: v.id, ok });
      if (ok) { passed++; gp++; if (verbose) log(`PASS  ${g.group}/${v.id}`); } else { failed++; gf++; log(`FAIL  ${g.group}/${v.id}: ${v.description}\n        ${why}`); }
    }
    log(`${gf ? "FAIL" : "ok  "}  ${g.group}: ${gp} passed, ${gf} failed`);
  }
  return { passed, failed, skipped, results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), file = args.find((a) => !a.startsWith("--")) || path.join(HERE, "adapter.reference.mjs");
  const adapter = (await import(pathToFileURL(path.resolve(file)).href)).default;
  const group = (args.find((a) => a.startsWith("--group=")) || "").slice(8) || null;
  console.log(`adapter: ${adapter.name || file}`);
  const r = await runSuite(adapter, { strict: args.includes("--strict"), group, verbose: args.includes("--verbose") });
  if (r.skipped) console.log(`skipped: ${r.skipped} vectors (the adapter does not implement the function)`);
  console.log(`conformance: ${r.passed} passed, ${r.failed} failed`);
  process.exit(r.failed ? 1 : 0);
}
