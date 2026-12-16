// Fee logic mirrored from the real code. tests/sim-parity.cjs loads lib/fees.ts and lib/vesting.ts and fails if any value drifts.
//   lib/fees.ts:    feeBpsFor, feePct, TIMOTHEIA_STEP_USD, TIMOTHEIA_STEP_BPS, discountedBps   (fee on the payment of a delivery-vs-payment, by USD value)
//   lib/vesting.ts: lockFeeUsd                                                         (published schedule for an agreement or a stream: 0.5%, min $0.05, max $250; charged: 0)
export const TIMOTHEIA_STEP_USD = 500;
export const TIMOTHEIA_STEP_BPS = 25;
export function feeBpsFor(usd) {
  if (!(usd > 0)) return 250;
  if (usd >= 100_000) return 150;
  if (usd >= 10_000) return 200;
  return 250;
}
export const feePct = (bps) => `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
export function discountedBps(baseBps, bullUsd) {
  if (!(bullUsd > 0)) return baseBps;
  return Math.max(0, baseBps - Math.floor(bullUsd / TIMOTHEIA_STEP_USD) * TIMOTHEIA_STEP_BPS);
}
export const lockFeeUsd = (valueUsd) => Math.min(250, Math.max(0.05, valueUsd * 0.005));

// What the live API charges: 0 on every chain and route (lib/feeswitch.ts: the schedule above is only the upper bound the SDKs accept; the server signs 0). The sandbox charges exactly what the live API charges.
export const chargedBps = () => 0;
export const chargedLockFeeUsd = () => 0;
