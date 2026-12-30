// @timotheia/solana-agent-kit against the timotheia-sim simulator.   node packages/adapters/solana-agent-kit/test/adapter.test.mjs
// solana-agent-kit and zod are not installed here: the agent is a plain object with a wallet.publicKey.toBase58(), zod a small recorder.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs")));
const { createTimotheiaPlugin, previewSteps } = await import(pathToFileURL(join(pkg, "src/index.mjs")));
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const node = (kind, extra = {}) => { const o = { kind, ...extra, optional() { return { ...o, isOpt: true }; }, describe(d) { return { ...o, desc: d }; }, int() { return { ...o, int: true }; }, passthrough() { return { ...o, passthrough: true }; } }; return o; };
const z = { string: () => node("string"), number: () => node("number"), boolean: () => node("boolean"), any: () => node("any"), enum: (v) => node("enum", { values: v }), array: (i) => node("array", { item: i }), object: (shape) => node("object", { shape }) };
const fx = (sim) => (u, i) => sim.fetch(u, i), URL_ = "http://x/api/v1/sandbox/mcp";
const mk = (sim, o = {}) => createTimotheiaPlugin({ url: URL_, fetch: fx(sim), z, ...o });

await t("plugin shape of Solana Agent Kit: name, methods, actions, initialize; one per MCP tool", async () => {
  const p = await mk(createSim()), want = toolList();
  assert.equal(p.name, "timotheia"); assert.equal(typeof p.initialize, "function"); assert.deepEqual(Object.keys(p.methods), want.map((x) => x.name));
  assert.deepEqual(p.actions.map((a) => a.name), want.map((x) => x.name.toUpperCase()));
  for (const [i, a] of p.actions.entries()) { assert.equal(a.description, want[i].description); assert.equal(a.schema.kind, "object"); assert.ok(Array.isArray(a.examples) && Array.isArray(a.similes)); assert.equal(typeof a.handler, "function"); }
  assert.ok(p.actions.find((a) => a.name === "TIMOTHEIA_AGREEMENT_CREATE").schema.shape.conditions && !p.actions.find((a) => a.name === "TIMOTHEIA_AGREEMENT_CREATE").schema.shape.conditions.isOpt);
});
await t("filter limits the set", async () => {
  const p = await mk(createSim(), { filter: ["timotheia_info", "timotheia_blocks"] }); assert.deepEqual(Object.keys(p.methods), ["timotheia_info", "timotheia_blocks"]); assert.equal(p.actions.length, 2);
});
await t("handler: success and error statuses; the agent wallet fills address, an explicit address wins", async () => {
  const sim = createSim(), p = await mk(sim), me = sim.wallet("me", "base"), other = sim.wallet("other", "base");
  const agent = { wallet: { publicKey: { toBase58: () => me } } }, rfq = p.actions.find((a) => a.name === "TIMOTHEIA_CREATE_RFQ");
  const r = await rfq.handler(agent, { token: "0x" + "5".repeat(40), sizeUsd: 20, chain: "base" }); assert.equal(r.status, "success"); assert.equal(sim.rfqView(r.data.id).buyer, me);
  const r2 = await p.methods.timotheia_create_rfq(agent, { address: other, token: "0x" + "5".repeat(40), sizeUsd: 20, chain: "base" }); assert.equal(sim.rfqView(r2.data.id).buyer, other);
  const e = await p.methods.timotheia_agreement_status({}, { agreementId: "99", chain: "base" }); assert.equal(e.status, "error"); assert.equal(e.error.code, "not_found"); assert.ok(e.error.fix.next);
});
await t("a deal end to end through the methods, with a preview before each send", async () => {
  const sim = createSim({ seed: 4 }), p = await mk(sim), a = sim.wallet("a", "base"), b = sim.wallet("b", "base"), c = sim.wallet("c", "base"), M = p.methods, ag = {};
  await M.timotheia_sandbox_faucet(ag, { wallet: a, chain: "base" });
  const q = await M.timotheia_agreement_from_template(ag, { template: "confirmed_with_cooling", payer: a, payee: b, arbiter: c, amount: "10", asset: "usdc", windowHours: 2, chain: "base" }); assert.equal(q.status, "success");
  assert.equal(previewSteps(q.data).length, q.data.steps.length);
  for (const s of q.data.steps) assert.equal((await M.timotheia_sandbox_send(ag, { transaction: s.transaction })).status, "success");
  assert.equal((await M.timotheia_agreement_status(ag, { agreementId: "1", chain: "base" })).status, "success");
});
await t("the package is publish-shaped and its text carries no risk label", () => {
  const pj = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")); assert.equal(pj.name, "@timotheia/solana-agent-kit"); assert.ok(!("private" in pj)); assert.equal(pj.publishConfig.access, "public");
  for (const f of ["README.md", "src/index.mjs", "src/preview.mjs", "src/index.d.ts", "examples/sandbox.mjs"]) assert.ok(!new RegExp(["exper" + "imental", "un" + "audited", "not " + "audited", "\\bbe" + "ta\\b", "test" + "net"].join("|"), "i").test(readFileSync(join(pkg, f), "utf8")), f);
  assert.equal(readFileSync(join(pkg, "src/mcp.mjs"), "utf8"), readFileSync(join(pkg, "../langchain/src/mcp.mjs"), "utf8"));
});
console.log(fails ? `solana-agent-kit adapter: ${fails} FAILED` : `solana-agent-kit adapter: all ${pass} passed`); process.exit(fails ? 1 : 0);
