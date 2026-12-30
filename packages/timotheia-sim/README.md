# timotheia-sim

The Timotheia layer as a deterministic, in-memory simulator. Same REST and MCP surface for the core flows, no chain, no real funds, runs offline.

Everything the simulator returns is labelled `sandbox` (`"sandbox": { "simulation": true, "label": "sandbox", ... }` in every JSON body and the `x-timotheia-sandbox: simulation` header).

## Use it in a test

```js
import { createSim } from "timotheia-sim";

const sim = createSim({ seed: 1 });                       // same seed, same ids, same addresses, every run
const alice = sim.client("alice", { chain: "base" });     // an SDK-shaped client (REST only)
const bob = sim.wallet("bob", "base");
const carol = sim.agent("carol", { behavior: "accept" });  // a seeded counterparty: "accept" | "dispute" | "timeout"

await alice.faucet();                                      // simulated USDC and gas for alice
const id = await alice.agree({ payee: bob, amount: "25", conditions: [{ type: "attest", by: carol.wallet("base") }] });
await alice.release(id);                                   // carol already confirmed; bob is paid

sim.clock.advance(3 * 86400);                              // windows, milestones, vesting, expiry
```

## Use it over HTTP

```
npx timotheia-sim                    # http://127.0.0.1:8787/api/v1
npx timotheia-sim --seed 7 --keeper  # --keeper pays out ready agreements and refunds expired ones on its own
```

Point any HTTP client (or the quickstart `sandbox.mjs`) at it. `sim.fetch` is a fetch-compatible function: `createSim().fetch("/api/v1/blocks")`.
The hosted sandbox serves the same routes at `https://api.timotheia.com/api/v1/sandbox/**`.

## What it models

- One fake chain per registry chain key (robinhood, base, hyperevm, arc, ink, elysium, solana), generated from the real chain registry (`data/registry.mjs`).
- `faucet`: simulated stablecoin and gas coin for any wallet. Transactions cost no gas in the simulator.
- Clock: `advance(seconds)`. Nothing moves with real time.
- Agreements: `time_after`, `attest`, `unless` (optimistic window), `veto` (confirmed + veto window), `quorum` (panel, two of three), `deal_settled`; create, fund, attest, object, vote, release, refund, with the contract rules of `BullAgreement.sol`.
- Templates (blocks): the real catalog and fields; `milestones`, `recurring_payment` and `split_payment` open several agreements.
- Streams: create, vested, withdraw, cancel, pause, resume (`BullStream.sol` rules).
- Delivery vs payment: both sides deposit, the swap settles at once, fee tiers and BULL holder discount as in the server source.
- RFQ basics: post a request, quote it, accept (opens the deal) or reject.
- Fees: none. Timotheia charges no protocol fee (0%) on any chain or route, the sandbox included; network gas is not simulated. The published tier schedule (up to 2.5% on instant swaps, 0.5% on agreements) is only the upper bound the SDKs accept. A parity test fails when the constants drift from the real code.
- Seeded agents act on their own: `accept` confirms, votes, releases when it is the payee, deposits into deals and quotes requests; `dispute` objects and vetoes and never confirms; `timeout` does nothing.

## What it does not model

Live reads (`token_balance_gte`, `call_gte`, `call_lte`, price triggers) answer `not_supported_in_sandbox`; run them on the real chain. Bridges, wallet signatures and gas are not simulated. Prices of the gas coins are fixed sandbox constants (`SANDBOX_PRICES`).
