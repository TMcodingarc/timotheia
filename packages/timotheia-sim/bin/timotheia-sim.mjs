#!/usr/bin/env node
// npx timotheia-sim [--port 8787] [--host 127.0.0.1] [--seed 1] [--keeper] [--no-agents]
import { createSim } from "../src/index.mjs";
import { serve } from "../src/server.mjs";

const args = process.argv.slice(2), flag = (n) => args.includes("--" + n), val = (n, d) => { const i = args.indexOf("--" + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
if (flag("help") || flag("h")) {
  console.log("timotheia-sim: the Timotheia layer as an offline simulation (no chain, no real funds).\n\nUsage: npx timotheia-sim [--port 8787] [--host 127.0.0.1] [--seed 1] [--keeper] [--no-agents]\n  --keeper     pay out ready agreements and refund expired ones on its own (like the live keeper)\n  --no-agents  seeded counterparty agents do not act on their own");
  process.exit(0);
}
const port = Number(val("port", "8787")), host = val("host", "127.0.0.1");
if (!Number.isInteger(port) || port < 0 || port > 65535) { console.error("--port must be a number from 0 to 65535."); process.exit(1); }
const sim = createSim({ seed: val("seed", "1"), keeper: flag("keeper"), agents: !flag("no-agents") });
const s = await serve({ port, host, sim });
console.log(`timotheia-sim (sandbox simulation, no real funds) on ${s.url}/api/v1`);
console.log(`  chains: ${sim.chain().key} (default) and ${["base", "arc", "elysium", "solana"].join(", ")}`);
console.log(`  try:  curl ${s.url}/api/v1/blocks?chain=base`);
console.log(`        TIMOTHEIA_URL=${s.url} node sandbox.mjs      (https://api.timotheia.com/examples/quickstart/sandbox.mjs)`);
console.log("  clock: POST /api/v1/sandbox/advance {\"seconds\": 3600}   funds: POST /api/v1/sandbox/faucet {\"wallet\",\"chain\"}");
