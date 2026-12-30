// @timotheia/elizaos against the timotheia-sim simulator.   node packages/adapters/elizaos/test/adapter.test.mjs
// ElizaOS itself is not installed here: the runtime is stood in by calling validate and handler the way the runtime does (runtime, message, state, options, callback).
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs")));
const mod = await import(pathToFileURL(join(pkg, "src/index.mjs"))), { createTimotheiaPlugin } = mod;
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const fx = (sim) => (u, i) => sim.fetch(u, i), URL_ = "http://x/api/v1/sandbox/mcp";
const run = async (plugin, name, parameters) => { const a = plugin.actions.find((x) => x.name === name), sent = []; assert.equal(await a.validate({}, {}), true); const r = await a.handler({}, {}, {}, { parameters }, async (m) => { sent.push(m); }); return { r, sent, body: JSON.parse(r.text) }; };

await t("one action per MCP tool: upper-case name, same description, JSON schema as parameters, similes carry the tool name", async () => {
  const sim = createSim(), p = await createTimotheiaPlugin({ url: URL_, fetch: fx(sim) }), want = toolList();
  assert.equal(p.name, "timotheia"); assert.deepEqual(p.actions.map((x) => x.name), want.map((x) => x.name.toUpperCase()));
  for (const [i, a] of p.actions.entries()) { assert.equal(a.description, want[i].description); assert.deepEqual(a.parameters, want[i].inputSchema); assert.ok(a.similes.includes(want[i].name)); assert.ok(Array.isArray(a.examples)); }
  assert.ok(Array.isArray(p.providers) && Array.isArray(p.evaluators) && Array.isArray(p.services));
});
await t("filter limits the set of actions", async () => {
  const sim = createSim(), p = await createTimotheiaPlugin({ url: URL_, fetch: fx(sim), filter: ["timotheia_agreement_create"] });
  assert.deepEqual(p.actions.map((x) => x.name), ["TIMOTHEIA_AGREEMENT_CREATE"]);
});
await t("an agent run through the actions alone (in-process simulator): faucet, create, send, release; the callback gets the text", async () => {
  const sim = createSim({ seed: 4 }), p = await createTimotheiaPlugin({ url: URL_, fetch: fx(sim) }), a = sim.wallet("a", "base"), b = sim.wallet("b", "base"), c = sim.wallet("c", "base");
  const f = await run(p, "TIMOTHEIA_SANDBOX_FAUCET", { wallet: a, chain: "base" }); assert.equal(f.r.success, true); assert.equal(f.sent.length, 1); assert.equal(f.sent[0].text, f.r.text);
  const q = (await run(p, "TIMOTHEIA_AGREEMENT_FROM_TEMPLATE", { template: "confirmed_with_cooling", payer: a, payee: b, arbiter: c, amount: "10", asset: "usdc", windowHours: 2, chain: "base" })).body;
  for (const s of q.steps) assert.equal((await run(p, "TIMOTHEIA_SANDBOX_SEND", { transaction: s.transaction })).body.status, "success");
  let st = (await run(p, "TIMOTHEIA_AGREEMENT_STATUS", { agreementId: "1", chain: "base" })).body; await run(p, "TIMOTHEIA_SANDBOX_SEND", { transaction: st.conditions[0].actions[0] });
  await run(p, "TIMOTHEIA_SANDBOX_ADVANCE", { seconds: 2 * 3600 }); st = (await run(p, "TIMOTHEIA_AGREEMENT_STATUS", { agreementId: "1", chain: "base" })).body; await run(p, "TIMOTHEIA_SANDBOX_SEND", { transaction: st.releaseTransaction });
  assert.equal((await run(p, "TIMOTHEIA_AGREEMENT_STATUS", { agreementId: "1", chain: "base" })).body.status, "released");
});
await t("errors come back as JSON text with error.fix and success false, never as an exception; options without .parameters also work", async () => {
  const sim = createSim(), p = await createTimotheiaPlugin({ url: URL_, fetch: fx(sim) }), a = p.actions.find((x) => x.name === "TIMOTHEIA_AGREEMENT_STATUS");
  const e = await run(p, "TIMOTHEIA_AGREEMENT_STATUS", { agreementId: "99", chain: "base" }); assert.equal(e.r.success, false); assert.equal(e.body.error.code, "not_found"); assert.ok(e.body.error.fix.next);
  const r = await a.handler({}, {}, {}, { agreementId: "99", chain: "base" }); assert.equal(JSON.parse(r.text).error.code, "not_found");
});
console.log(fails ? `elizaos adapter: ${pass} passed, ${fails} FAILED` : `elizaos adapter: all ${pass} passed`); process.exitCode = fails ? 1 : 0;
