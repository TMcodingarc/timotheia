# x402 scheme `timotheia-agreement`: what a foreign client or facilitator must do

Test: `tests/x402-spec-conformance.cjs` (field-by-field check against the x402 v2 core spec: PaymentRequired, PaymentRequirements, PaymentPayload, `/supported`, `/verify`, `/settle`; offline). Code: the server source, `app/api/x402/*`, seller example `public/examples/x402-seller.mjs`, buyer example `x402-buyer.mjs`.

## Shape (matches the core spec)
- 402: `x402Version: 2`, `resource.url` (absolute URL), `accepts[]`; also base64 in the `PAYMENT-REQUIRED` header.
- Each `accepts[]` entry: `scheme: "timotheia-agreement"` (the legacy name `bull-agreement` is accepted identically, see the end of this file), `network` (CAIP-2, `eip155:<chainId>` of a listed EVM chain), `amount` (atomic units, string), `asset` (that chain's stablecoin), `payTo`, `maxTimeoutSeconds`, `extra`.
- `extra` is scheme-specific: `nonce` (required, one-time per request, 8 to 64 chars A-Z a-z 0-9 _ -), `arbiter` (required, a third wallet), `windowSeconds`, `maxWindowSeconds`, `resource` (optional; when set it is part of the hash the agreement commits to). `extra.step` selects the `/settle` step. The reserved keys `paymentFlow` and `assetTransferMethod` are never used.
- Client sends `PAYMENT-SIGNATURE: base64(JSON)` of `{x402Version: 2, accepted: <the chosen accepts entry, unchanged>, payload: {agreementId}}`.
- Facilitator `https://api.timotheia.com/api/x402`: `GET /supported` (`kinds`, `extensions`, `signers`), `POST /verify` and `POST /settle` with `{x402Version, paymentPayload, paymentRequirements}`. `/verify` answers `{isValid, invalidReason?, invalidMessage?, payer?, extra?}`, `/settle` answers `{success, transaction, network, payer?, errorReason?, extra?}`. Scheme data (`agreementId`, `releasableAt`, `released`) is under `extra`.

## What a foreign client has to do (it cannot pay this scheme with an unchanged `exact` client)
1. Recognise the scheme `timotheia-agreement` (or the legacy alias `bull-agreement`) and pick the `accepts` entry with it.
2. Call `POST /api/x402/prepare {payer, paymentRequirements}`: it returns the approve and createAgreement transactions on the chain of `network`. The client signs and sends them from the payer wallet (the payer needs the chain's gas coin for the protocol fee, minimum $0.05, plus gas).
3. Read the agreement id from the `AgreementCreated` event, put it in `payload.agreementId`, send the base64 header.
4. A client that cannot do 2 and 3 does not pay this scheme. No signer of Timotheia is involved: the payment is a transaction of the buyer, not an EIP-3009 authorization.

## What a foreign resource server / facilitator client has to do
1. Put the scheme in `accepts[]` with a fresh `extra.nonce` per request and a third-wallet `extra.arbiter`; keep its own copy of the offer by nonce (examples/x402-seller.mjs does this).
2. Call `POST /verify` with the stored offer as `paymentRequirements`; serve when `isValid` is true. Valid means: locked in a Timotheia agreement bound to this nonce (and `extra.resource` when given), paying `payTo` the asset and amount, one condition only (a window only the arbiter can use), the arbiter has not objected.
3. `POST /settle` (default `step: "lock"`) re-checks and answers `success: true` with `transaction: ""`: nothing is broadcast and no money moves. The seller is paid when the window is over and nobody objected: the keeper does it, or anyone calls `/settle` with `paymentRequirements.extra.step: "release"` (then `transaction` is the release hash).
4. `extra.resource` is separate from the 402's `resource.url`: the hash commits to `extra.resource`, so set it if the seller wants the payment tied to one URL.

## Deviations from the spec text, kept on purpose
| Point | Spec | Timotheia | Effect |
|---|---|---|---|
| Two-step settle | a scheme with several `/settle` calls must tell them apart from the payload (paymentFlow `escrow`) | the step is `paymentRequirements.extra.step`, a field of the resource server's requirements; `paymentFlow` is not declared | a server that follows the default flow (verify, serve, settle once) works: that settle is the lock step. A generic `escrow`-flow server would not know the release step |
| `/supported` kind extra | `extra` is scheme-specific | `flow: "escrow"` (Timotheia's own key, not `paymentFlow`) | none; the spec's reserved key is left alone |
| `signers` | map of CAIP-2 patterns to signer addresses | `{}` | Timotheia signs nothing for the buyer |
| `maxTimeoutSeconds` | required in a requirement | optional for the verifier (missing = 0), always set in Timotheia's examples | none |
| `invalidReason` codes | the spec lists common codes | its codes are used where they exist (`unsupported_scheme`, `invalid_network`, `invalid_x402_version`); scheme-specific ones are prefixed `invalid_bull_*` | none |
| `PAYMENT-RESPONSE` | server returns the settlement response after settling | the seller example serves after `/verify` and does not call `/settle` | none for the buyer: the payout is automatic |
| Facilitator HTTP status | transport spec maps failed payment to 402 and malformed input to 400 for the resource server | facilitator answers 200 with `isValid: false` / `success: false`; `/prepare` answers 400 for a foreign network | the resource server maps it to its own 402 |

## Scheme name (2026-12-15)
The scheme is called `timotheia-agreement`. The name used before the rename, `bull-agreement` (a wire string of the published scheme, see docs/COMPATIBILITY.md), stays accepted everywhere and behaves identically, so no existing seller or buyer breaks:
- `/api/x402/verify`, `/settle` and `/prepare` accept either name. `paymentRequirements.scheme` and `paymentPayload.accepted.scheme` must be the same name.
- `/api/x402/supported` lists one kind per chain for each name (new name first).
- Examples: the seller example sends `timotheia-agreement`, the buyer example matches either.
- The legacy MPP route `/api/mpp/bull/prepare` keeps answering with the legacy name; `/api/mpp/timotheia/prepare` answers with the new one.
- Machine-readable error codes (`invalid_bull_*`, `bull_window_not_over_or_objected`) are part of the client contract and keep their names.

