# Reference arbiter (built, gated OFF, unlisted)

Status: code in `lib/arbiter.ts`, `lib/arbiter-srv.ts`, `app/api/arbiter/{status,decide,log,record}`. Everything answers 404 unless `REFERENCE_ARBITER=1`. Not in blocks, llms.txt, MCP, openapi or the home page.

## What it is
A public arbiter Bull operates, so a seller or buyer does not have to find a third wallet. It is a NORMAL WALLET: an agreement names its address as the attester (`attest`), `unless` or `veto` wallet. The contract defines what that wallet can do: attest (release) or object (refund after expiry). It cannot move, redirect or freeze funds, and there is no admin key over user funds anywhere in this design. This code holds no key, sends no transaction and never asks for one.

## Who acts on chain
The service only DECIDES and publishes the decision plus the unsigned call (`action`: `attest(id,index)` or `object(id,index)`). Somebody must hold the arbiter wallet and send that call. That runner is deliberately NOT built here (it needs a key). With an `unless` window the default is silence = the seller is paid, so a non-running arbiter never blocks a payment; with an `attest` condition a non-running arbiter means nothing is released until expiry, then the buyer is refunded.

## Published decision rules (version 1)
Deals opt in by starting the committed terms text with the line `bull-arbiter/1`, followed by `key: value` lines. The text must hash (keccak256 of its UTF-8 bytes on EVM) to the agreement's `termsHash`.

| Rule | Terms keys | Check |
|---|---|---|
| R1 delivery hash | `delivery-sha256` | The presented bytes (or a bare sha256) equal the committed hash. A WRONG upload never causes an objection (otherwise anyone could grief a deal); it just stays pending. |
| R2 deadline | `deadline`, optional `grace` (max 7 days); needs R1 | A matching delivery was first seen by the arbiter on or before deadline + grace. The time is the arbiter's own clock; the first sighting is stored (needs Redis). Nothing matching by deadline + grace: object. |
| R3 signed metric | `metric`, `min`, `evidence-signer` | A message signed by the named signer: `bull-arbiter/1\|<chain>\|<agreementId>\|<metric>\|<value>`. The arbiter measures nothing itself: the signer is trusted for the number. Value below min: object. This is the "measurable evidence" idea; there is no separate usage-attest feature in this repo, so R3 is a plain signed number. |

Outcomes: `release` (every rule passed), `object` (a rule failed definitively), `refuse` (anything else: pending, malformed, unverifiable, terms not opted in, agreement does not name the arbiter, above cap, asset not the chain stablecoin, agreement not open). `refuse` means the arbiter neither attests nor objects. It never judges quality.

## Routes (identical on every chain)
- `GET /api/arbiter/status`: rules, custody statement, per chain `{chain, family, arbiter, capUsd, ready, missing[]}`.
- `POST /api/arbiter/decide` body `{chain?, agreementId, terms, deliveryBase64? | deliverySha256?, metricValue?, metricSignature?}`: reads the agreement from the chain, applies the rules, logs, answers outcome + rule + checks + `action`.
- `GET /api/arbiter/log?limit=`: decision log, newest first (stores chain, id, outcome, rule, reason, termsHash; never the evidence). Lives in the key-value store: empty without Redis.

## Env (all set later by the owner; none is a secret)
- `REFERENCE_ARBITER=1` gate.
- `REFERENCE_ARBITER_<CHAINKEY>` (e.g. `_BASE`, `_ROBINHOOD`, `_SOLANA`) or `REFERENCE_ARBITER_EVM` (one wallet for every EVM chain): the arbiter wallet address. Missing: 503 on that chain.
- `REFERENCE_ARBITER_MAX_USD` (and `_MAX_USD_<CHAINKEY>`): per-deal cap in stablecoin units. Unset or 0 = no deals (never unlimited). Above the cap: `refuse`.

## Chains
Chain list and families come from the chain registry (`lib/chainreg.ts`); one adapter per family. EVM adapter: done, same code for every EVM chain. Solana: NOT built (answers 501 `family_not_supported_yet`, shown as not ready in status). Reason is missing work, not a physical limit: it needs a Solana agreement account read and the Solana terms hash. By the parity rule this is a gap to close before going live on Solana. NEAR has no deal features yet.

## Honest limits and what the owner must decide
1. Who holds the arbiter key (one wallet or one per chain), and where. A hot key that signs automatically is an operational risk; a human-in-the-loop runner is slower. Not decided, not built.
2. Caps. Default is none (service takes nothing until set). Suggested start: low, per chain.
3. Fee. Agreements have no arbiter fee field; any fee would be off-protocol. Not implemented.
4. SLA: uptime, response time before an `unless` window closes (the window is chosen by the seller; the arbiter should be told early). Not defined.
5. Liability: the arbiter can wrongly object (refund the buyer, seller loses a sale) or wrongly stay silent. Published rules and the log limit the room for discretion, but R3 trusts a named signer and R2 trusts the arbiter's clock and Redis. Legal exposure (acting as a dispute resolver) has not been assessed.
6. Public wording: nothing is listed; any announcement needs the owner's OK.

## Not verified
Real chain reads (tests mock the agreement), real signature recovery (`recoverMessageAddress` is injected in tests), any on-chain attest/object. Tests: `node tests/arbiter.cjs`.
