// timotheia-sim: the Timotheia layer as a deterministic, in-memory simulator. No network, no chain, no real funds.
//   import { createSim } from "timotheia-sim";
//   const sim = createSim({ seed: 1 });
//   const alice = sim.client("alice", { chain: "base" }); alice.faucet();
//   const id = await alice.agree({ payee: sim.wallet("bob", "base"), amount: "25", conditions: [{ type: "attest", by: sim.wallet("carol", "base") }] });
//   sim.agent("carol", { behavior: "accept" }); await alice.release(id);
import { Sim, START_TIME, SANDBOX_PRICES, chains, chainByKey } from "./sim.mjs";
import { createHandler, SANDBOX_NOTE } from "./handler.mjs";
import { SandboxTimotheia, SandboxError } from "./client.mjs";
import { toolList, handleMcp } from "./mcp.mjs";
import { SimError, isEvm, isSol, familyOfAddress, strictUnits, formatUnits } from "./util.mjs";
import * as fees from "./fees.mjs";
import { toAgreement, milestoneParts, multiBodies } from "./templates.mjs";

const HOST = "http://timotheia-sim.local";
/** createSim({ seed, startTime, agents (default true: seeded agents act on their own), keeper (default false: nothing pays out or refunds unless you send release or refund), state }) */
export function createSim(o = {}) {
  const sim = new Sim(o);
  sim.handler = createHandler(sim);
  sim.baseUrl = HOST + "/api/v1";
  /** fetch-compatible: sim.fetch("/api/v1/blocks"), sim.fetch(url, init). Point the SDK or any HTTP client at it with `fetch: sim.fetch` and baseUrl sim.baseUrl. */
  sim.fetch = (url, init) => sim.handler(new Request(String(url).startsWith("http") ? url : HOST + url, init));
  sim.clock = { now: () => sim.now, advance: (s) => sim.advance(s), set: (t) => sim.setTime(t) };
  /** An SDK-shaped client acting as `wallet` (a name or an address). */
  sim.client = (wallet, c = {}) => new SandboxTimotheia({ baseUrl: sim.baseUrl, fetch: sim.fetch, address: familyOfAddress(wallet) ? wallet : sim.wallet(wallet, c.chain), chain: c.chain || sim.chain().key });
  sim.restore = (state) => { sim.s = JSON.parse(JSON.stringify(state)); return sim; };
  return sim;
}
export { Sim, START_TIME, SANDBOX_PRICES, chains, chainByKey, createHandler, SANDBOX_NOTE, SandboxTimotheia, SandboxError, toolList, handleMcp, SimError, isEvm, isSol, familyOfAddress, strictUnits, formatUnits, fees, toAgreement, milestoneParts, multiBodies };
