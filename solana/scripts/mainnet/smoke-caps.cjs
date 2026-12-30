// HARD CAPS of the mainnet smoke test (08-smoke.mjs). Constants on purpose: no environment variable can RAISE them (env may only lower the USDC amount).
// CommonJS so both the .mjs launcher and the TypeScript implementation read the same numbers; tests/solana-mainnet-kit.cjs pins them.
"use strict";
const caps = Object.freeze({
  /** Real USDC (6 decimals) the smoke test may ever take out of the deployer wallet: 2 USDC (about 2 USD). */
  USDC_BASE_MAX: 2_000_000n,
  /** Each flow (escrow pay leg, agreement, stream) locks this much USDC. 3 flows x 0.5 USDC = 1.5 USDC, always below USDC_BASE_MAX. */
  USDC_PER_FLOW: 500_000n,
  /** SOL moved from the deployer to the two throw-away wallets (gross; what is left comes back at the end). */
  FUND_A_LAMPORTS: 60_000_000n,
  FUND_B_LAMPORTS: 15_000_000n,
  /** Net SOL the smoke test may LOSE (fees, non-refundable rent, the worthless test mint, the two native fees). Estimated need is about 0.008 SOL. */
  SOL_NET_LOSS_MAX: 20_000_000n,
  /** Native fee quoted in the agreement and stream tests (lamports): 0.001 SOL each, always <= the Config max fee (checked at run time). */
  NATIVE_FEE_LAMPORTS: 1_000_000n,
  /** Escrow fee on the 0.5 USDC pay leg: 100 bps = 0.005 USDC to the treasury. */
  ESCROW_FEE_BPS: 100,
  /** Priority fee ceiling for the smoke transactions (micro-lamports per compute unit). */
  PRIORITY_MICROLAMPORTS_MAX: 20_000,
});
/** Amount of USDC per flow actually used: the cap, or less when SMOKE_USDC_PER_FLOW (base units) asks for less. Never more. */
function usdcPerFlow(env) {
  const raw = env && env.SMOKE_USDC_PER_FLOW;
  if (raw === undefined || raw === "") return caps.USDC_PER_FLOW;
  if (!/^\d+$/.test(raw)) throw new Error("SMOKE_USDC_PER_FLOW must be a whole number of USDC base units (6 decimals)");
  const n = BigInt(raw);
  if (n < 10_000n) throw new Error("SMOKE_USDC_PER_FLOW below 0.01 USDC is too small for a meaningful test");
  return n > caps.USDC_PER_FLOW ? caps.USDC_PER_FLOW : n;   // lowered only, never raised
}
/** Total USDC the plan will take from the deployer (3 flows). Always <= USDC_BASE_MAX. */
function usdcTotal(env) { return usdcPerFlow(env) * 3n; }
module.exports = { caps, usdcPerFlow, usdcTotal };
