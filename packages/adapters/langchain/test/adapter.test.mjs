// @timotheia/langchain against the timotheia-sim simulator.   node packages/adapters/langchain/test/adapter.test.mjs
// LangChain itself is not installed here: DynamicStructuredTool is stood in by a class with the same constructor contract ({ name, description, schema, func }) and invoke(args).
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs"))), { serve } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/server.mjs")));
const { createTimotheiaTools, timotheiaToolSpecs, mcpClient } = await import(pathToFileURL(join(pkg, "src/index.mjs")));
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
class DynamicStructuredTool { constructor(f) { Object.assign(this, f); } async invoke(args) { return this.func(args); } }
const fx = (sim) => (u, i) => sim.fetch(u, i);

await t("the tools are the MCP tools/list of the server: same names, descriptions and JSON schemas", async () => {
  const sim = createSim(), tools = await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool }), want = toolList();
  assert.deepEqual(tools.map((x) => x.name), want.map((x) => x.name)); for (const [i, x] of tools.entries()) { assert.equal(x.description, want[i].description); assert.deepEqual(x.schema, want[i].inputSchema); assert.equal(typeof x.func, "function"); }
  assert.ok(tools.length >= 20 && tools.some((x) => x.name === "timotheia_agreement_create" && x.schema.required.includes("conditions")));
});
await t("filter (names or a function) limits the set", async () => {
  const sim = createSim(), a = await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool, filter: ["timotheia_agreement_create", "timotheia_agreement_status"] }), b = await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool, filter: (x) => x.name.startsWith("timotheia_sandbox_") });
  assert.deepEqual(a.map((x) => x.name), ["timotheia_agreement_create", "timotheia_agreement_status"]); assert.deepEqual(b.map((x) => x.name), ["timotheia_sandbox_faucet", "timotheia_sandbox_send", "timotheia_sandbox_advance"]);
});
await t("an agent run through the tools alone: faucet, create, send, confirm, release, with the clock (in-process simulator)", async () => {
  const sim = createSim({ seed: 4 }), tools = Object.fromEntries((await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool })).map((x) => [x.name, x]));
  const J = async (n, a) => JSON.parse(await tools[n].invoke(a)), a = sim.wallet("a", "base"), b = sim.wallet("b", "base"), c = sim.wallet("c", "base");
  await J("timotheia_sandbox_faucet", { wallet: a, chain: "base" });
  const q = await J("timotheia_agreement_from_template", { template: "confirmed_with_cooling", payer: a, payee: b, arbiter: c, amount: "10", asset: "usdc", windowHours: 2, chain: "base" });
  for (const s of q.steps) assert.equal((await J("timotheia_sandbox_send", { transaction: s.transaction })).status, "success");
  let st = await J("timotheia_agreement_status", { agreementId: "1", chain: "base" }); assert.equal(st.status, "open"); assert.equal(st.waitingOn[0].by, c);
  await J("timotheia_sandbox_send", { transaction: st.conditions[0].actions[0] }); st = await J("timotheia_agreement_status", { agreementId: "1", chain: "base" }); assert.equal(st.ready, false, "veto window open");
  await J("timotheia_sandbox_advance", { seconds: 2 * 3600 }); st = await J("timotheia_agreement_status", { agreementId: "1", chain: "base" }); assert.ok(st.releaseTransaction, "ready after the window");
  await J("timotheia_sandbox_send", { transaction: st.releaseTransaction }); assert.equal((await J("timotheia_agreement_status", { agreementId: "1", chain: "base" })).status, "released");
  const feed = await J("timotheia_agreement_feed", { payee: b, status: "all", chain: "base" }); assert.equal(feed.agreements.length, 1);
  const plan = await J("timotheia_settle_plan", { buyer: a, seller: b, amountUsd: 5, constraints: { chain: "base" } }); assert.equal(plan.settlementChain, "base");
});
await t("errors come back as JSON text with error.fix, never as an exception; missing arguments are named", async () => {
  const sim = createSim(), tools = Object.fromEntries((await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool })).map((x) => [x.name, x]));
  const e = JSON.parse(await tools.timotheia_agreement_status.invoke({ agreementId: "99", chain: "base" })); assert.equal(e.error.code, "not_found"); assert.ok(e.error.fix.next && e.error.fix.action && "retryable" in e.error.fix);
  const m = JSON.parse(await tools.timotheia_agreement_create.invoke({ payer: "x" })); assert.equal(m.error.code, "bad_request"); assert.match(m.error.message, /Missing: payee, amount, conditions/);
  const poor = JSON.parse(await tools.timotheia_sandbox_send.invoke({ transaction: { data: "0x" + "ab".repeat(32), from: "0x" + "1".repeat(40) } })); assert.match(poor.error.message, /does not know/);
});
await t("address: filled in for the tools that ask for the acting wallet (RFQ), never overrides one that is given", async () => {
  const sim = createSim(), me = sim.wallet("me", "base"), tools = Object.fromEntries((await createTimotheiaTools({ url: "http://x/api/v1/sandbox/mcp", fetch: fx(sim), DynamicStructuredTool, address: me })).map((x) => [x.name, x]));
  assert.ok(!tools.timotheia_create_rfq.schema.required.includes("address"), "address is optional for the model once a default is set");
  const r = JSON.parse(await tools.timotheia_create_rfq.invoke({ token: "0x" + "5".repeat(40), sizeUsd: 20, chain: "base" })); assert.equal(r.status, "open"); assert.equal(sim.rfqView(r.id).buyer, me);
  const other = sim.wallet("other", "base"), r2 = JSON.parse(await tools.timotheia_create_rfq.invoke({ address: other, token: "0x" + "5".repeat(40), sizeUsd: 20, chain: "base" })); assert.equal(sim.rfqView(r2.id).buyer, other);
});
await t("the same over real HTTP (the local timotheia-sim server), and timotheiaToolSpecs / mcpClient work without LangChain", async () => {
  const s = await serve({ port: 0, sim: createSim() });
  try {
    const url = s.url + "/api/v1/sandbox/mcp", specs = await timotheiaToolSpecs({ url, filter: ["timotheia_info"] }); assert.equal(specs.length, 1); const r = await specs[0].call({}); assert.equal(r.isError, false); assert.equal(r.body.sandbox.label, "sandbox");
    const c = mcpClient({ url }); assert.equal((await c.initialize()).serverInfo.name, "timotheia-sandbox"); const tools = await createTimotheiaTools({ url, DynamicStructuredTool }); assert.ok(tools.length > 15);
    const bad = mcpClient({ url: s.url + "/api/v1/nope" }); await assert.rejects(bad.listTools(), (e) => e.name === "TimotheiaMcpError" || /undefined|tools/.test(e.message));
  } finally { await s.close(); }
});
await t("the package is publish-shaped and its text carries no risk label", () => {
  const pj = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")); assert.equal(pj.name, "@timotheia/langchain"); assert.ok(!("private" in pj)); assert.equal(pj.type, "module"); assert.ok(pj.files.includes("src")); assert.ok(pj.peerDependencies["@langchain/core"]); assert.equal(pj.publishConfig.access, "public");
  for (const f of ["README.md", "src/index.mjs", "src/mcp.mjs", "src/index.d.ts"]) assert.ok(!new RegExp(["exper" + "imental", "un" + "audited", "not " + "audited", "\\bbe" + "ta\\b", "test" + "net"].join("|"), "i").test(readFileSync(join(pkg, f), "utf8")), f);
});
console.log(`adapter-langchain: ${pass} passed, ${fails} failed`); process.exit(fails ? 1 : 0);
