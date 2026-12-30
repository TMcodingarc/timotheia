// Timotheia tools for the Vercel AI SDK (npm i ai zod viem; AI SDK v5/v6: `inputSchema`, v4: use `parameters`). One tool set for every chain: the model passes `chain`.
//   import { timotheiaTools } from "./timotheia-tools.mjs"; const tools = await timotheiaTools({ chain: "base" });   // default chain: TIMOTHEIA_CHAIN or robinhood
//   await generateText({ model, tools, prompt: "Pay agent 0x... 5 USDC for the report, with 0x... as arbiter" })
// Solana: timotheiaTools({ perChain: { solana: { signer, sendTransaction, pins } } }).
import { tool } from "ai";
import { z } from "zod";
import { makeToolset, runTool, BLOCKS, CHAIN_KEYS } from "../js/timotheia-core.mjs";

export async function timotheiaTools(opts) {
  const ctx = makeToolset(opts);
  const run = (name) => async (args) => runTool(ctx, name, args);
  const chain = z.enum(CHAIN_KEYS).optional();
  return {
    timotheia_settle: tool({
      description: "Use when you must pay another agent you do not trust and the payment depends on conditions: locks the chain's stablecoin in a non-custodial Timotheia agreement (arbiter escrow, veto window, milestones, quorum...). Same call on every chain. Returns the agreement id.",
      inputSchema: z.object({ chain, block: z.enum(BLOCKS).default("arbiter_escrow"), payee: z.string(), amount: z.string(), arbiter: z.string().optional(), terms: z.string().optional(), windowHours: z.number().optional(), milestones: z.number().optional(), expiryHours: z.number().optional() }),
      execute: run("timotheia_settle"),
    }),
    timotheia_confirm: tool({
      description: "As arbiter, payer or voter of a Timotheia agreement: confirm, object, release or refund.",
      inputSchema: z.object({ chain, agreementId: z.string(), action: z.enum(["confirm", "object", "release", "refund"]).default("confirm") }),
      execute: run("timotheia_confirm"),
    }),
    timotheia_status: tool({ description: "Status of a Timotheia agreement and what it waits on (read from the chain).", inputSchema: z.object({ chain, agreementId: z.string() }), execute: run("timotheia_status") }),
    timotheia_check_agent: tool({ description: "Use BEFORE funding or serving an unknown agent: its Timotheia track record (one record across chains).", inputSchema: z.object({ wallet: z.string() }), execute: run("timotheia_check_agent") }),
    timotheia_chains: tool({ description: "The chains Timotheia settles on right now and what each cannot run.", inputSchema: z.object({}), execute: run("timotheia_chains") }),
  };
}
export { timotheiaTools as bullTools };
