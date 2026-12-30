// @timotheia/agentkit against the timotheia-sim simulator.   node packages/adapters/agentkit/test/adapter.test.mjs
// AgentKit and zod are not installed here: customActionProvider is stood in by an identity function, zod by a small recorder with the same builder calls.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs")));
const { createTimotheiaActionProvider, timotheiaActions, jsonSchemaToZod } = await import(pathToFileURL(join(pkg, "src/index.mjs")));
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const node = (kind, extra = {}) => { const o = { kind, ...extra, optional() { return { ...o, isOpt: true }; }, describe(d) { return { ...o, desc: d }; }, int() { return { ...o, int: true }; }, passthrough() { return { ...o, passthrough: true }; } }; return o; };
const z = { string: () => node("string"), number: () => node("number"), boolean: () => node("boolean"), any: () => node("any"), enum: (v) => node("enum", { values: v }), array: (i) => node("array", { item: i }), object: (shape) => node("object", { shape }) };
const fx = (sim) => (u, i) => sim.fetch(u, i);
const URL_ = "http://x/api/v1/sandbox/mcp";

await t("actions: same names and descriptions as the MCP tools/list; schemas are built from the JSON schemas; required stays required", async () => {
  const sim = createSim(), acts = await timotheiaActions({ url: URL_, fetch: fx(sim), z }), want = toolList();
  assert.deepEqual(acts.map((x) => x.name), want.map((x) => x.name));
  for (const [i, a] of acts.entries()) { assert.equal(a.description, want[i].description); assert.equal(a.schema.kind, "object"); assert.equal(typeof a.invoke, "function"); }
  const c = acts.find((x) => x.name === "timotheia_agreement_create"); assert.ok(c.schema.shape.conditions && !c.schema.shape.conditions.isOpt, "conditions is required"); assert.ok(c.schema.shape.amount, "amount present");
});
await t("jsonSchemaToZod: string, integer, enum, array, nested object, unknown type", () => {
  const s = jsonSchemaToZod(z, { type: "object", required: ["a"], properties: { a: { type: "string", description: "d" }, b: { type: "integer" }, c: { enum: ["x", "y"] }, d: { type: "array", items: { type: "number" } }, e: { type: "object", properties: { f: { type: "boolean" } } }, g: {} } });
  assert.equal(s.shape.a.kind, "string"); assert.equal(s.shape.a.desc, "d"); assert.ok(!s.shape.a.isOpt); assert.ok(s.shape.b.isOpt && s.shape.b.int); assert.equal(s.shape.c.values.length, 2); assert.equal(s.shape.d.item.kind, "number"); assert.equal(s.shape.e.shape.f.kind, "boolean"); assert.equal(s.shape.g.kind, "any");
});
await t("filter limits the set; the provider is built from the actions", async () => {
  const sim = createSim(), seen = []; const p = await createTimotheiaActionProvider({ url: URL_, fetch: fx(sim), z, filter: ["timotheia_agreement_create", "timotheia_agreement_status"], customActionProvider: (a) => { seen.push(a); return { actions: a }; } });
  assert.deepEqual(p.actions.map((x) => x.name), ["timotheia_agreement_create", "timotheia_agreement_status"]); assert.equal(seen.length, 1);
});
await t("an agent run through the actions alone (in-process simulator): faucet, create, send, release", async () => {
  const sim = createSim({ seed: 4 }), acts = Object.fromEntries((await timotheiaActions({ url: URL_, fetch: fx(sim), z })).map((x) => [x.name, x]));
  const J = async (n, a) => JSON.parse(await acts[n].invoke(null, a)), a = sim.wallet("a", "base"), b = sim.wallet("b", "base"), c = sim.wallet("c", "base");
  await J("timotheia_sandbox_faucet", { wallet: a, chain: "base" });
  const q = await J("timotheia_agreement_from_template", { template: "confirmed_with_cooling", payer: a, payee: b, arbiter: c, amount: "10", asset: "usdc", windowHours: 2, chain: "base" });
  for (const s of q.steps) assert.equal((await J("timotheia_sandbox_send", { transaction: s.transaction })).status, "success");
  let st = await J("timotheia_agreement_status", { agreementId: "1", chain: "base" }); await J("timotheia_sandbox_send", { transaction: st.conditions[0].actions[0] });
  await J("timotheia_sandbox_advance", { seconds: 2 * 3600 }); st = await J("timotheia_agreement_status", { agreementId: "1", chain: "base" }); await J("timotheia_sandbox_send", { transaction: st.releaseTransaction });
  assert.equal((await J("timotheia_agreement_status", { agreementId: "1", chain: "base" })).status, "released");
});
await t("errors come back as JSON text with error.fix, never as an exception", async () => {
  const sim = createSim(), acts = Object.fromEntries((await timotheiaActions({ url: URL_, fetch: fx(sim), z })).map((x) => [x.name, x]));
  const e = JSON.parse(await acts.timotheia_agreement_status.invoke(null, { agreementId: "99", chain: "base" })); assert.equal(e.error.code, "not_found"); assert.ok(e.error.fix.next && e.error.fix.action);
});
console.log(fails ? `agentkit adapter: ${pass} passed, ${fails} FAILED` : `agentkit adapter: all ${pass} passed`); process.exitCode = fails ? 1 : 0;
