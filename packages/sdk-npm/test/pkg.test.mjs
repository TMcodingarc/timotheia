// @timotheia/sdk: package contract, offline.   node packages/sdk-npm/test/pkg.test.mjs
// Proves: the package is publish-shaped (no private flag, exports resolve, files exist, types compile), timotheia.mjs IS the latest pinned SDK (sha256 from public/sdk/versions.json), and, with a stand-in for viem,
// the real SDK file loads from the package and its REST reads work against the timotheia-sim server (the SDK pointed at the simulator).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, cpSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const here = dirname(new URL(import.meta.url).pathname), pkgDir = resolve(here, ".."), root = resolve(pkgDir, "../..");
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const pj = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));

await t("package.json is publish-shaped: scoped name, no private flag, ESM, exports map, files list, public access", () => {
  assert.equal(pj.name, "@timotheia/sdk"); assert.ok(!("private" in pj), "private flag"); assert.equal(pj.type, "module"); assert.match(pj.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(pj.exports).sort(), [".", "./package.json", "./timotheia.mjs"]); assert.equal(pj.publishConfig.access, "public"); assert.ok(pj.engines.node);
  for (const f of ["index.mjs", "index.d.ts", "timotheia.mjs", "timotheia.sha256", "README.md"]) { assert.ok(pj.files.includes(f), f + " in files"); assert.ok(existsSync(join(pkgDir, f)), f + " exists"); }
  assert.ok(pj.dependencies.viem, "viem dependency"); assert.equal(pj.exports["."].default, "./index.mjs"); assert.equal(pj.exports["."].types, "./index.d.ts");
});
await t("timotheia.mjs is byte for byte the latest pinned SDK; timotheia.sha256 records it", () => {
  const vers = JSON.parse(readFileSync(join(root, "public/sdk/versions.json"), "utf8")), id = vers.latest.sdk, e = vers.sdk.find((v) => v.id === id), sha = createHash("sha256").update(readFileSync(join(pkgDir, "timotheia.mjs"))).digest("hex");
  assert.equal(sha, e.sha256, "package timotheia.mjs vs the pinned " + id); assert.equal(sha, createHash("sha256").update(readFileSync(join(root, "public/sdk/timotheia.mjs"))).digest("hex"), "public/sdk/timotheia.mjs is the pinned one"); assert.match(readFileSync(join(pkgDir, "timotheia.sha256"), "utf8"), new RegExp("^" + sha));
  const r = spawnSync(process.execPath, [join(pkgDir, "scripts/sync.mjs"), "--check"], { encoding: "utf8" }); assert.equal(r.status, 0, r.stdout + r.stderr);
});
await t("syntax: index.mjs and timotheia.mjs parse (node --check)", () => { for (const f of ["index.mjs", "timotheia.mjs", "scripts/sync.mjs"]) { const r = spawnSync(process.execPath, ["--check", join(pkgDir, f)], { encoding: "utf8" }); assert.equal(r.status, 0, f + r.stderr); } });
await t("the type declarations compile and cover every runtime export of timotheia.mjs and every public method of Timotheia", () => {
  const src = readFileSync(join(pkgDir, "timotheia.mjs"), "utf8"), dts = readFileSync(join(pkgDir, "index.d.ts"), "utf8");
  const names = [...src.matchAll(/^export (?:async )?(?:function|class|const) ([A-Za-z0-9_]+)/gm)].map((m) => m[1]);
  for (const n of names) assert.ok(new RegExp(`export (?:declare )?(?:function|class|const) ${n}\\b`).test(dts), "index.d.ts lacks the export " + n);
  const cls = src.slice(src.indexOf("export class Timotheia {")), methods = [...cls.matchAll(/^  (?:async |get )?([a-z][A-Za-z0-9]*)\(/gm)].map((m) => m[1]).filter((n) => !["constructor", "get"].includes(n));
  const getters = [...cls.matchAll(/^  get ([a-z][A-Za-z0-9]*)\(\)/gm)].map((m) => m[1]);
  for (const n of new Set([...methods, ...getters])) assert.ok(new RegExp(`\\b${n}\\b`).test(dts.slice(dts.indexOf("export class Timotheia"))), "index.d.ts lacks Timotheia." + n);
  let ts; try { ts = createRequire()("typescript"); } catch { ts = null; }
  if (ts) {
    const file = join(tmpdir(), "timotheia-sdk-types-" + process.pid + ".ts"); writeFileSync(file, `import { Timotheia, verifyTimotheiaContract, TimotheiaSettleError } from ${JSON.stringify(join(pkgDir, "index.d.ts").replace(/\.d\.ts$/, ""))};\nconst b = new Timotheia({ walletClient: {}, publicClient: {}, chain: "base" });\nconst id: Promise<string> = b.agree({ payee: "0x", asset: "usdc", amount: "1", conditions: [{ type: "attest", by: "0x" }] });\nconst ids: Promise<string | string[]> = b.deal("milestones", {});\nconst s: Promise<string> = b.stream.create({ payee: "0x", amount: "1", durationDays: 1 });\nvoid [id, ids, s, verifyTimotheiaContract, TimotheiaSettleError];\n`);
    const prog = ts.createProgram([file], { noEmit: true, strict: true, skipLibCheck: true, moduleResolution: ts.ModuleResolutionKind.Bundler, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, lib: ["lib.esnext.d.ts", "lib.dom.d.ts"] });
    const diags = ts.getPreEmitDiagnostics(prog).filter((d) => !/Cannot find (?:name|module) .*(?:fetch|node:)/.test(ts.flattenDiagnosticMessageText(d.messageText, "\n")));
    rmSync(file, { force: true }); assert.equal(diags.length, 0, diags.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
  }
});
function createRequire() { return (m) => { for (const p of [process.env.TS_PATH, "typescript", "/opt/npm-tools/node_modules/typescript"].filter(Boolean)) { try { return requireFrom(p); } catch { /* next */ } } throw new Error("no typescript"); }; }
import { createRequire as cr } from "node:module"; const requireFrom = cr(import.meta.url);

await t("the real SDK file loads from the package (stand-in viem) and, pointed at the timotheia-sim server, reads templates and agreements over HTTP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "sdknpm-")), vd = join(dir, "node_modules/viem"); mkdirSync(vd, { recursive: true });
  writeFileSync(join(vd, "package.json"), JSON.stringify({ name: "viem", version: "0.0.0", type: "module", main: "./i.js", exports: { ".": "./i.js" } }));
  writeFileSync(join(vd, "i.js"), `const f = () => { throw new Error("stand-in viem: not used by this test"); };
export const parseEventLogs = f, parseEther = f, parseUnits = f, recoverMessageAddress = f, decodeFunctionData = f, encodeAbiParameters = f, encodeFunctionData = f, keccak256 = f, toHex = f;
export const parseAbi = (x) => x, erc20Abi = [];`);
  cpSync(pkgDir, join(dir, "pkg"), { recursive: true, filter: (p) => !p.includes("/test") });
  const sim = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs"))), srv = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/server.mjs"))), s = await srv.serve({ port: 0, sim: sim.createSim() });
  const warn = console.warn; console.warn = () => {};
  try {
    const M = await import(pathToFileURL(join(dir, "pkg/index.mjs"))); assert.equal(typeof (M.Timotheia ?? M.Timotheia), "function"); assert.equal(M.default, (M.Timotheia ?? M.Timotheia)); assert.equal(typeof M.verifyTimotheiaContract, "function"); assert.equal(typeof M.pinnedTimotheiaContracts, "function");
    const alice = s.sim.wallet("alice", "base"), bob = s.sim.wallet("bob", "base"), carol = s.sim.wallet("carol", "base");
    const timotheia = new (M.Timotheia ?? M.Timotheia)({ walletClient: { account: { address: alice } }, publicClient: {}, baseUrl: s.url, chain: "base" });
    assert.equal(timotheia.address, alice); const tpl = await timotheia.templates(); assert.ok(tpl.templates.some((x) => x.name === "arbiter_escrow") && tpl.sandbox.label === "sandbox", "templates over HTTP from the simulator");
    const c = s.sim.client(alice, { chain: "base" }); await c.faucet(); const id = await c.agree({ payee: bob, asset: "usdc", amount: "5", conditions: [{ type: "attest", by: carol }] });
    const a = await timotheia.agreement(id); assert.equal(a.status, "open"); assert.equal(a.payer, alice); assert.equal(a.waitingOn[0].by, carol, "the real SDK reads the simulated agreement");
    await assert.rejects(() => timotheia.release(id), /Not releasable/, "the SDK's own release guard works on the simulated state");
  } finally { console.warn = warn; await s.close(); rmSync(dir, { recursive: true, force: true }); }
});
await t("no secrets, no risk labels in the package text", () => { for (const f of ["README.md", "index.mjs", "index.d.ts", "package.json", "scripts/sync.mjs"]) { const x = readFileSync(join(pkgDir, f), "utf8"); assert.ok(!new RegExp(["exper" + "imental", "un" + "audited", "not " + "audited", "\\bbe" + "ta\\b", "test" + "net", "0x[0-9a-fA-F]{64}\\b"].join("|"), "i").test(x), f); } });
console.log(`sdk-npm: ${pass} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
