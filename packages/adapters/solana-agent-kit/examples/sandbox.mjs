// Runnable example: a hire with milestones against the Timotheia sandbox (a simulation: no wallet, no real funds, no chain).
//   node packages/adapters/solana-agent-kit/examples/sandbox.mjs            # hosted sandbox https://api.timotheia.com/api/v1/sandbox/mcp
//   TIMOTHEIA_MCP_URL=http://127.0.0.1:8787/api/v1/sandbox/mcp node packages/adapters/solana-agent-kit/examples/sandbox.mjs   # the local timotheia-sim server
// It uses the package's framework-free tool specs, the same calls the framework tools make.
import { timotheiaToolSpecs } from "../src/index.mjs";
const url = process.env.TIMOTHEIA_MCP_URL || "https://api.timotheia.com/api/v1/sandbox/mcp";
const tools = Object.fromEntries((await timotheiaToolSpecs({ url })).map((s) => [s.name, s]));
const J = async (name, args) => { const r = await tools[name].call(args); if (r.body?.error) throw new Error(name + ": " + r.body.error.message + " (" + r.body.error.fix?.next + ")"); return r.body; };
const id = "ex" + Math.random().toString(36).slice(2, 10), w = (n) => "0x" + [...(n + id)].map((c) => c.charCodeAt(0).toString(16)).join("").padEnd(40, "0").slice(0, 40);
const [hirer, worker, arbiter] = [w("a"), w("b"), w("c")];
await J("timotheia_sandbox_faucet", { wallet: hirer, chain: "base" });
const plan = await J("timotheia_agreement_from_template", { template: "milestones", payer: hirer, payee: worker, arbiter, amount: "30", asset: "usdc", milestones: 3, chain: "base", terms: "Three deliverables, paid one by one." });
const steps = plan.steps ?? plan.agreements?.flatMap((a) => a.steps) ?? [];
console.log("planned", steps.length, "steps (nothing is signed by the tools):");
for (const s of steps) { const r = await J("timotheia_sandbox_send", { transaction: s.transaction ?? s }); console.log(" sent", s.name, r.status); }
const feed = await J("timotheia_agreement_feed", { payee: worker, status: "all", chain: "base" });
console.log("agreements for the worker:", feed.agreements?.length ?? 0);
