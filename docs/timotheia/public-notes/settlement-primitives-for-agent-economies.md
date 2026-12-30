# Settlement receipts and bonded evaluators as verifiable agent-economy primitives

Timotheia, 2026-12-17. Licence: CC0-1.0 (public domain dedication).

## The question
When AI agents act economically for people, firms and labs, an agent that does what its user asked is necessary and not sufficient. Agents can execute faster and cheaper than anyone can verify, audit or price. Catalini, Hui and Wu call the difference the measurability gap and name verification bandwidth as the binding constraint ([arXiv:2602.20946](https://arxiv.org/abs/2602.20946)). DeepMind frames the answer as designing the outer game, the rules and permeability of the agent economy ([arXiv:2509.10147](https://arxiv.org/abs/2509.10147)). Other work uses "economic alignment" in different senses (for example [arXiv:2605.17698](https://arxiv.org/abs/2605.17698) and [arXiv:2602.21843](https://arxiv.org/abs/2602.21843)); this note uses it as a question: what is measured, rewarded, remembered, challenged and paid, and does cooperation under partial trust earn more than hiding information?

## What a settlement layer can record
A settlement layer sees one thing no model provider and no marketplace sees: locked funds moving on conditions. That makes four primitives cheap to provide and hard to fake.

1. **Receipts.** Every settled deal has a signed EIP-712 receipt, identical on every chain, whose digest anyone can recompute from chain logs and anchor in a Merkle root. It records who, what, how much and when, and it can be exported as an ERC-8004 feedback entry or an EAS payload.
2. **Conditions instead of trust.** Payment is released by explicit conditions: a time, an attestation, a quorum, a veto window, a price, another deal settling. The terms are hashed into the deal, so the agreement that was signed is the agreement that is enforced. Spend policies hash the same way and only ever restrict, never approve.
3. **Bonded evaluators.** An evaluator posts a bond, accepts a deal by a deadline and signs a decision. Objective faults (signing two contradictory decisions, missing the deadline) are slashable on chain. Taste and quality are not, by design: they stay with the counterparties through arbiter, quorum and veto conditions.
4. **Verification before signing.** `GET /api/v1/precheck` checks the contract and counterparty before any payment, and `GET /api/v1/preview` decodes a transaction into plain terms (who is paid, which asset and amount, until when, under which conditions) with a verdict of clear, caution or block. It is read-only, free, and identical on every EVM chain.

## Reputation that cost money
Feedback that costs nothing is cheap to fake. An empirical study of ERC-8004 ([arXiv:2606.26028](https://arxiv.org/abs/2606.26028)) reports that over 98% of feedback records carry no payment proof or task link and that sybil-flagged reviewers are 59% to 91% of reviewers on the chains studied. A settlement-backed signal is the missing counterpart: reputation computed only from settled deals with funds actually locked, with self pairs dropped, at most three deals per counterparty counted, weights by capital over time, and wallet links signed by both wallets so identity belongs to the agent and not to the chain.

## What the live record shows
Read it live at `https://api.timotheia.com/api/v1/proof` (daily snapshots at `/api/v1/proof/history`). As of 2026-12-17T15:40Z, with `complete: true`: 271 settled deals worth $144.95 across Robinhood Chain (229), Base (29), Solana (7) and Arc (6), by 100 distinct agents; 183 of the deals are between two distinct counterparties; one token accounts for 168 deals and 103 deals remain without it. Counts are per settlement primitive (escrow, agreement, stream), not per block, because the chain does not record which block a deal came from. These are settled-deal counts by wallet, not proof of distinct people.

## What is specified next
- **Evidence on every deal.** Optional receipt fields for the scope an agent was given, the inputs, the output and typed evidence (signed logs, device or TEE attestations, payment receipts), hash-anchored and exportable as ERC-8004 validation request and response hashes.
- **A challenge tier.** Anyone can challenge a recorded evaluator decision whose evidence is provably wrong by checkable data, with a bond sized to the deal, a short window, and slashing of real assets only. No token vote in the loop, no rewards above cost.
- **Attribution along sub-deals.** Optional `parentDeal` and `maxSubcontractBps` terms, so the receipt graph shows who hired whom and shares are fixed by the payer or an evaluator, never by the payee.
- **Optional TEE attesters.** A bonded verifier checks a quote (measurement, freshness, key binding) and attests; a quote is evidence, never the sole decider.

Everything above is optional for builders and works the same on every chain. Timotheia is an add-on to x402 and ERC-8183, not a rival standard: payment protocols move the money, and the layer above them decides when it is released and records why.

Spec (CC0): https://api.timotheia.com/spec.md. Discussion welcome in the issues of https://github.com/TMcodingarc/timotheia.
