// Trading toolkit end to end, offline (no wallet, no network): a seller commits to a batch of signals, the buyer later checks a reveal,
// an evaluator recomputes a return from a performance statement, and a bot sets its own loss cap.
//   curl -O https://api.timotheia.com/sdk/timotheia-trading.mjs -O https://api.timotheia.com/examples/trading-signals.mjs && node trading-signals.mjs
// For the paid part (milestones, a bond, the arbiter) use the recipes: GET https://api.timotheia.com/api/v1/recipes?id=signal-subscription
import { randomUUID } from "node:crypto";
import { commitSignals, verifyMerkleProof, leafHash, recomputeReturn, feeLadder, checkFill, createDrawdownGuard } from "./timotheia-trading.mjs";

// 1. Seller: commit BEFORE the outcome window. Put termsText into the agreement terms; the root is then fixed by the agreement's termsHash.
const signals = [0, 1, 2].map((i) => ({ instrument: "ETH-USD", side: i % 2 ? "sell" : "buy", entryBy: "2026-12-30T00:00:00Z", horizon: "24h", size: "1", invalidation: "1900", nonce: randomUUID() }));
const c = await commitSignals(signals);
console.log("commitment:", c.termsText);

// 2. Buyer: after the window the seller reveals signal 1 with its proof.
const ok = await verifyMerkleProof(c.root, await leafHash(signals[1]), c.proofs[1]);
console.log("reveal belongs to the committed root:", ok);

// 3. Evaluator: recompute the return from the signed statement; attest only if it meets the agreed rule.
const r = recomputeReturn({ navStart: "1000", navEnd: "1125", periodStart: "2026-12-01T00:00:00Z", periodEnd: "2026-12-31T00:00:00Z", flows: [{ t: "2026-12-16T00:00:00Z", amount: "100" }] });
console.log("return (bps):", r.returnBps);
console.log("fee tiers:", feeLadder({ maxFeeUsd: "100", thresholdsBps: [100, 200, 500] }, r.returnBps).tiers.map((t) => `${t.thresholdBps}bps:${t.reached ? "reached" : "no"}`).join(" "));
console.log("fill ok:", checkFill({ side: "buy", qty: "1", px: "2000", ts: "2026-12-30T00:00:00Z" }, { side: "buy", maxPx: "2001", maxQty: "2" }).ok);

// 4. Your own bot: stop signing after a realised loss of 100 USD.
const guard = createDrawdownGuard({ maxLossUsd: "100", onTrip: (e) => console.log("stopped:", e.reason) });
await guard.preflight();
await guard.record({ kind: "bond_slashed", usd: "100" });
try { await guard.preflight(); } catch (e) { console.log(e.code, "needsHuman:", e.needsHuman); }
