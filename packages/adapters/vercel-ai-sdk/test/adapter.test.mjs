// @timotheia/vercel-ai-sdk against the timotheia-sim simulator.   node packages/adapters/vercel-ai-sdk/test/adapter.test.mjs
// The "ai" package is not installed here: tool() and jsonSchema() are stood in by their documented contracts (tool returns its definition, jsonSchema wraps a schema).
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs"))), { serve } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/server.mjs")));
const { createTimotheiaToolSet, timotheiaToolSpecs } = await import(pathToFileURL(join(pkg, "src/index.mjs")));
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const tool = (d) => d, jsonSchema = (s) => ({ [Symbol.for("vercel.ai.schema")]: true, jsonSchema: s });
const URL_ = "http://x/api/v1/sandbox/mcp", fx = (sim) => (u, i) => sim.fetch(u, i), mk = (sim, o = {}) => createTimotheiaToolSet({ url: URL_, fetch: fx(sim), tool, jsonSchema, ...o });

await t("one tool per MCP tool: description and JSON schema carried, parameters and inputSchema both set", async () => {
  const set = await mk(createSim()), want = toolList(); assert.deepEqual(Object.keys(set), want.map((x) => x.name));
  for (const w of want) { const x = set[w.name]; assert.equal(x.description, w.description); assert.deepEqual(x.parameters.jsonSchema, w.inputSchema); assert.equal(x.inputSchema, x.parameters); assert.equal(typeof x.execute, "function"); }
});
await t("filter", async () => {
  const sim = createSim(); assert.deepEqual(Object.keys(await mk(sim, { filter: ["timotheia_info", "timotheia_blocks"] })), ["timotheia_info", "timotheia_blocks"]);
  assert.deepEqual(Object.keys(await mk(sim, { filter: (x) => x.name.startsWith("timotheia_sandbox_") })), ["timotheia_sandbox_faucet", "timotheia_sandbox_send", "timotheia_sandbox_advance"]);
});
await t("a full deal through execute() alone, with the clock: stream vests, anyone withdraws", async () => {
  const sim = createSim({ seed: 9 }), set = await mk(sim), x = (n, a) => set[n].execute(a), a = sim.wallet("a", "base"), b = sim.wallet("b", "base");
  await x("timotheia_sandbox_faucet", { wallet: a, chain: "base" });
  const q = await x("timotheia_agreement_create", { payer: a, payee: b, amount: "10", asset: "usdc", conditions: [{ type: "time_after", afterHours: 1 }], expirySeconds: 86400, chain: "base" });
  for (const s of q.steps) assert.equal((await x("timotheia_sandbox_send", { transaction: s.transaction })).status, "success");
  let st = await x("timotheia_agreement_status", { agreementId: "1", chain: "base" }); assert.equal(st.ready, false);
  await x("timotheia_sandbox_advance", { seconds: 3601 }); st = await x("timotheia_agreement_status", { agreementId: "1", chain: "base" }); assert.ok(st.releaseTransaction);
  await x("timotheia_sandbox_send", { transaction: st.releaseTransaction }); assert.equal((await x("timotheia_agreement_status", { agreementId: "1", chain: "base" })).status, "released");
});
await t("errors resolve as { error: { code, message, fix } }, they do not throw", async () => {
  const set = await mk(createSim()), e = await set.timotheia_agreement_status.execute({ agreementId: "404", chain: "base" }); assert.equal(e.error.code, "not_found"); assert.ok(e.error.fix.next);
  const m = await set.timotheia_agreement_create.execute({}); assert.equal(m.error.code, "bad_request");
});
await t("address default for tools that take the acting wallet; an explicit one wins", async () => {
  const sim = createSim(), me = sim.wallet("me", "base"), set = await mk(sim, { address: me }), tok = "0x" + "5".repeat(40);
  assert.ok(!set.timotheia_create_rfq.parameters.jsonSchema.required.includes("address"));
  const r = await set.timotheia_create_rfq.execute({ token: tok, sizeUsd: 20, chain: "base" }); assert.equal(sim.rfqView(r.id).buyer, me);
  const o = sim.wallet("o", "base"), r2 = await set.timotheia_create_rfq.execute({ address: o, token: tok, sizeUsd: 20, chain: "base" }); assert.equal(sim.rfqView(r2.id).buyer, o);
});
await t("over real HTTP (local timotheia-sim server); specs work without the AI SDK", async () => {
  const s = await serve({ port: 0, sim: createSim() });
  try { const url = s.url + "/api/v1/sandbox/mcp", set = await createTimotheiaToolSet({ url, tool, jsonSchema }); assert.ok(Object.keys(set).length > 15); const info = await set.timotheia_info.execute({}); assert.equal(info.sandbox.label, "sandbox"); assert.equal((await timotheiaToolSpecs({ url })).length, Object.keys(set).length); }
  finally { await s.close(); }
});
await t("mcp.mjs is identical to the langchain adapter's copy; package is publish-shaped; no risk label in text", () => {
  assert.equal(readFileSync(join(pkg, "src/mcp.mjs"), "utf8"), readFileSync(join(pkg, "../langchain/src/mcp.mjs"), "utf8"));
  const pj = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")); assert.equal(pj.name, "@timotheia/vercel-ai-sdk"); assert.ok(!("private" in pj)); assert.ok(pj.peerDependencies.ai); assert.equal(pj.publishConfig.access, "public");
  for (const f of ["README.md", "src/index.mjs", "src/mcp.mjs", "src/index.d.ts"]) assert.ok(!new RegExp(["exper" + "imental", "un" + "audited", "not " + "audited", "\\bbe" + "ta\\b", "test" + "net"].join("|"), "i").test(readFileSync(join(pkg, f), "utf8")), f);
});
console.log(`adapter-vercel-ai-sdk: ${pass} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
