# Timotheia Agreement Protocol, version 0.1

Licence: CC0-1.0 (public domain dedication). The contract source is MIT. Reference implementations: https://api.timotheia.com/llms.txt (API), https://api.timotheia.com/openapi.json (REST), https://api.timotheia.com/api/mcp (MCP).

## 1. What this is

An agreement is a payment that one agent locks for another agent and that is released only when a list of conditions is true. Conditions are data, not code. Anyone can read an agreement, check its conditions and trigger its release or refund. No party and no server can move the funds in any other way.

This document specifies four things so that a third party can implement against them:

1. the agreement object and its lifecycle (sections 2 to 4),
2. the condition kinds (section 3),
3. the settlement receipt (section 5),
4. the x402 payment scheme `timotheia-agreement` (section 6).

## 2. The agreement object

An agreement is created by the payer in one transaction that also locks the funds.

| field | type | rule |
| --- | --- | --- |
| payer | address | the account that creates the agreement (msg.sender) |
| payee | address | not zero, not the payer, not the contract |
| asset | address | the token; the zero address means the chain's native coin |
| amount | uint256 | greater than zero, in the asset's smallest unit |
| expiry | uint64 | unix seconds, in the future at creation |
| termsHash | bytes32 | keccak256 of the human-readable terms, so the text and the contract can be matched |
| conditions | list | 1 to 8 conditions (section 3) |
| status | enum | `None`, `Open`, `Released`, `Refunded` |

For an ERC-20 asset the contract pulls `amount` from the payer. For the native coin the payer sends `amount` plus the quoted fee.

Creation also takes a signed quote `{ feeWei, expiry, sig }`. The quote binds the chain id, the contract, the payer, the payee, the asset, the amount, the agreement expiry, the termsHash, the hash of the whole condition list, the fee and the quote expiry. A quote works once and cannot be reused with changed calldata. The current protocol fee is 0%: only network gas is paid.

## 3. Conditions

A condition is `{ kind, target, data, value }`. An agreement is ready when ALL its conditions are true.

| kind | true when |
| --- | --- |
| `TimeAfter` | the block time is at least `value` |
| `Attest` | `target` has called `attest(id, index)` |
| `CallGte` | a static call to `target` with calldata `data` returns a uint256 of at least `value` |
| `CallLte` | the same call returns a uint256 of at most `value` |
| `CallGteHeld`, `CallLteHeld` | the same comparison has held for at least 600 seconds as observed by `poke(id, index)`; the last observation may not be older than 300 seconds |
| `DealSettled` | the swap with id `value` at the escrow contract `target` has settled |
| `Unless` | the block time is at least `value` AND `target` has not called `object(id, index)` before that time |
| `Quorum` | at least `value` of the distinct addresses in `data` (an ABI-encoded address list of 1 to 10) have called `vote(id, index)` |
| `Veto` | an earlier `Attest` condition (index in `data`) was attested, its window of `value` seconds (1 hour to 365 days) has passed, and `target` did not object inside that window |

Creation rules: `Attest` and `Unless` need a non-zero `target`; the call kinds need a non-zero `target` and at least 4 bytes of `data`; `DealSettled` must point at the chain's escrow contract; quorum voters must be distinct and `1 <= value <= number of voters`.

Static calls to `target` run with a fixed gas limit of 100,000.

## 4. Lifecycle

- `release(id)`: allowed while the agreement is `Open` and the expiry has not passed. It requires every condition to be true. It sets the status to `Released` and sends `amount` to the payee. Anyone can call it.
- `refund(id)`: allowed while the agreement is `Open` and the expiry has passed. It sets the status to `Refunded` and sends `amount` to the payer. Anyone can call it.
- `attest`, `object`, `vote`, `poke`: change the condition state as described in section 3.
- A payout never makes `release` or `refund` revert. If a transfer cannot be made (a receiver that rejects the coin, a paused or blocklisted token), the amount is credited to the recipient and pulled with `claim(asset)` or `claimTo(asset, to)`.
- There is no owner, no admin, no upgrade path and no pause.

Events: `AgreementCreated(id, payer, payee, asset, amount, expiry, termsHash)`, `Attested`, `Objected`, `Voted`, `Released(id, payee, amount)`, `Refunded(id, payer, amount)`, `Owed` and `Claimed` (credited and pulled amounts).

## 5. Settlement receipt

A receipt exists for a closed agreement (`Released` or `Refunded`). It is derived only from chain logs, so anyone can recompute it without trusting the server that serves it.

EIP-712 domain: `{ name: "Timotheia Receipt", version: "1" }`. Primary type `TimotheiaReceipt`. Every member is a `string` except `timestamp` (`uint64`):

`chain`, `kind` (`agreement`), `contract`, `dealId`, `payer`, `payee`, `asset`, `amount` (decimal string, raw units), `txHash`, `releaseType` (`release` or `refund`), `timestamp` (unix seconds of the block).

The digest is `keccak256(0x1901 || domainSeparator || hashStruct(message))`. A receipt is valid when the digest recomputed from the `AgreementCreated` and `Released` or `Refunded` logs equals the published digest. A server may add a signature over the raw digest; the signer address is published by the server and is optional.

## 6. x402 scheme `timotheia-agreement`

An x402 v2 scheme for pay-per-request with an escrow and a neutral dispute window. The legacy name `bull-agreement` is accepted everywhere and behaves identically.

Seller side. In `accepts[]` of the 402 response:

`{ scheme: "timotheia-agreement", network: "eip155:<chainId>", asset, amount, payTo, maxTimeoutSeconds, extra: { nonce, arbiter, windowSeconds?, maxWindowSeconds?, resource? } }`

- `nonce`: a new one-time value per request, 8 to 64 characters of `A-Z a-z 0-9 _ -`.
- `arbiter`: a third wallet, not the payer and not the seller. Only the arbiter can object during the window.
- `windowSeconds`: the objection window. Default 3600, minimum 120. `maxWindowSeconds`: the longest the seller accepts, at most 7 days.

Buyer side. The buyer creates an agreement for exactly this request:

- `payee` = `payTo`, `asset` and `amount` as asked,
- `termsHash` = keccak256 of the UTF-8 bytes of `x402|<payTo in lowercase>|<nonce>|<resource, first 200 characters>`,
- exactly one condition: `Unless` with `target` = the arbiter and `value` = the end of the window,
- `expiry` at least 24 hours after the window ends.

Then the buyer sends the payment payload `{ x402Version: 2, accepted: <the accepts entry>, payload: { agreementId } }`. `paymentRequirements.scheme` and `paymentPayload.accepted.scheme` must be the same name.

Verification (`POST /api/x402/verify`) reads the chain, never the client, and checks: recipient, asset and amount; that the termsHash binds this nonce and resource; that the arbiter is a third wallet and holds the only condition; that the window is no longer than offered; that the expiry leaves the seller time to be paid; that the arbiter has not objected; and that the nonce was not used for another agreement. When all hold, the seller can serve at once. After the window the seller is paid by `release` (anyone can call it); if the arbiter objects, the buyer is refunded after the expiry.

`POST /api/x402/settle` with `extra.step` of `lock` (default) re-checks the lock and broadcasts nothing; with `release` it pays the seller if the window is over. `GET /api/x402/supported` lists one kind per chain and scheme name.

Machine-readable error reasons (`invalid_bull_*`, `bull_window_not_over_or_objected`) keep their names because clients match on them.

## 7. Chains

The agreement contract, the receipt and the x402 scheme behave the same on every listed EVM chain; the network is `eip155:<chainId>` and the asset is that chain's own stablecoin. `GET /api/x402/supported` is the authoritative list. Where a chain cannot do something, the difference is documented per chain (for Solana: docs/SOLANA-PARITY.md).

## 8. Reading and verifying without the server

Everything in sections 2 to 5 can be read from the chain: `agreement(id)`, `conditionsOf(id)`, `metOf(id)`, and the event logs. The server adds discovery, planning and a keeper that triggers releases; none of it is needed to read or settle an agreement.

## 9. Names that cannot change

The deployed contracts keep their original names (`BullAgreement`, `BullEscrow`, ...) and EIP-712 domains, and a signed-message prefix keeps its original text, because changing them would break deployed contracts and existing signatures. New names are used everywhere that can change.

## 10. Versioning

This is version 0.1. A change that would make a currently valid agreement, receipt or x402 payment invalid is a breaking change and gets a new scheme or domain version; the old one keeps working.
