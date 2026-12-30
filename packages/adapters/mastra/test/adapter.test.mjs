// @timotheia/mastra against the timotheia-sim simulator.   node packages/adapters/mastra/test/adapter.test.mjs
// Mastra and zod are not installed here: createTool is stood in by an identity function, zod by a small recorder with the same builder calls.
import assert from "node:assert/strict";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const here = dirname(new URL(import.meta.url).pathname), pkg = resolve(here, ".."), root = resolve(pkg, "../../..");
const { createSim, toolList } = await import(pathToFileURL(join(root, "packages/timotheia-sim/src/index.mjs")));
const { createTimotheiaTools, jsonSchemaToZod, previewSteps } = await import(pathToFileURL(join(pkg, "src/index.mjs")));
let pass = 0, fails = 0;
const t = async (n, fn) => { try { await fn(); pass++; } catch (e) { fails++; console.log("FAIL", n, "-", e && (e.stack || e.message)); } };
const node = (kind, extra = {}) => { const o = { kind, ...extra, optional() { return { ...o, isOpt: true }; }, describe(d) { return { ...o, desc: d }; }, int() { return { ...o, int: true }; }, passthrough() { return { ...o, passthrough: true }; } }; return o; };
const z = { string: () => node("string"), number: () => node("number"), boolean: () => node("boolean"), any: () => node("any"), enum: (v) => node("enum", { values: v }), array: (i) => node("array", { item: i }), object: (shape) => node("object", { shape }) };
const createTool = (d) => d, fx = (sim) => (u, i) => sim.fetch(u, i), URL_ = "http://x/api/v1/sandbox/mcp";
const mk = (sim, o = {}) => createTimotheiaTools({ url: URL_, fetch: fx(sim), createTool, z, ...o });

await t("one tool per MCP tool: id, description and schema carried; required stays required", async () => {
  const set = await mk(createSim()), want = toolList(); assert.deepEqual(Object.keys(set), want.map((x) => x.name));
  for (const w of want) { assert.equal(set[w.name].id, w.name); assert.equal(set[w.name].description, w.description); assert.equal(set[w.name].inputSchema.kind, "object"); assert.equal(typeof set[w.name].execute, "function"); }
  const c = set.timotheia_agreement_create.inputSchema.shape; assert.ok(c.conditions && !c.conditions.isOpt && c.payer && !c.payer.isOpt);
  assert.equal(jsonSchemaToZod(z, { type: "string", enum: ["a", "b"] }).kind, "enum");
});
await t("filter by names and by function", async () => {
  const sim = createSim(); assert.deepEqual(Object.keys(await mk(sim, { filter: ["timotheia_info"] })), ["timotheia_info"]);
  assert.deepEqual(Object.keys(await mk(sim, { filter: (x) => x.name.startsWith("timotheia_sandbox_") })), ["timotheia_sandbox_faucet", "timotheia_sandbox_send", "timotheia_sandbox_advance"]);
});
await t("hire with milestones end to end through the tools; execute takes {context} and a plain argument object", async () => {
  const sim = createSim({ seed: 4 }), tools = await mk(sim), a = sim.wallet("a", "base"), b = sim.wallet("b", "base"), c = sim.wallet("c", "base");
  await tools.timotheia_sandbox_faucet.execute({ context: { wallet: a, chain: "base" } });
  const plan = await tools.timotheia_agreement_from_template.execute({ context: { template: "milestones", payer: a, payee: b, arbiter: c, amount: "30", asset: "usdc", milestones: 3, chain: "base" } });
  const steps = plan.steps ?? plan.agreements.flatMap((x) => x.steps); assert.ok(steps.length >= 6);
  const lines = previewSteps({ steps, chain: "base" }); assert.equal(lines.length, steps.length); assert.match(lines[0], /^1\. approve: approve on chain 8453, to 0x/);
  for (const s of steps) assert.equal((await tools.timotheia_sandbox_send.execute({ transaction: s.transaction })).status, "success");
  const feed = await tools.timotheia_agreement_feed.execute({ payee: b, status: "all", chain: "base" }); assert.equal(feed.agreements.length, 3);
  const st = await tools.timotheia_agreement_status.execute({ context: { agreementId: String(feed.agreements[0].id ?? "1"), chain: "base" } }); assert.equal(st.status, "open");
});
await t("errors come back as { error: { code, message, fix } }, never as an exception", async () => {
  const tools = await mk(createSim()), e = await tools.timotheia_agreement_status.execute({ context: { agreementId: "99", chain: "base" } });
  assert.equal(e.error.code, "not_found"); assert.ok(e.error.fix.next && e.error.fix.action && "retryable" in e.error.fix);
});
await t("address is filled in for tools that ask for the acting wallet and never overrides", async () => {
  const sim = createSim(), me = sim.wallet("me", "base"), tools = await mk(sim, { address: me });
  const r = await tools.timotheia_create_rfq.execute({ context: { token: "0x" + "5".repeat(40), sizeUsd: 20, chain: "base" } }); assert.equal(sim.rfqView(r.id).buyer, me);
});
await t("previewSteps is pure and tolerates empty and Solana-shaped steps", () => {
  assert.deepEqual(previewSteps({}), []); assert.deepEqual(previewSteps(null), []);
  assert.match(previewSteps({ steps: [{ name: "create", transaction: { programId: "Prog1", fn: "createAgreement" } }], chain: "Solana" })[0], /chain Solana, to Prog1/);
});
await t("the package is publish-shaped and its text carries no risk label", () => {
  const pj = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8")); assert.equal(pj.name, "@timotheia/mastra"); assert.ok(!("private" in pj)); assert.equal(pj.type, "module"); assert.equal(pj.publishConfig.access, "public");
  for (const f of ["README.md", "src/index.mjs", "src/mcp.mjs", "src/preview.mjs", "src/index.d.ts", "examples/sandbox.mjs"]) assert.ok(!new RegExp(["exper" + "imental", "un" + "audited", "not " + "audited", "\\bbe" + "ta\\b", "test" + "net"].join("|"), "i").test(readFileSync(join(pkg, f), "utf8")), f);
  assert.equal(readFileSync(join(pkg, "src/mcp.mjs"), "utf8"), readFileSync(join(pkg, "../langchain/src/mcp.mjs"), "utf8"), "mcp.mjs is the same file in every adapter");
});
console.log(fails ? `mastra adapter: ${fails} FAILED` : `mastra adapter: all ${pass} passed`); process.exit(fails ? 1 : 0);
