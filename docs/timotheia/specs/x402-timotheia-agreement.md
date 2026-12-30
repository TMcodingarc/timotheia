# x402 scheme `timotheia-agreement`: as implemented, against the x402 spec, and the Bazaar gap

Status: DRAFT for owner review. Not public. No code changed by this document. Licence of this text: CC0-1.0 (owner decision 2026-12-15). Position (owner rule 2026-12-15): an add-on to x402, never a rival standard.
Legend: V = read on the cited page, I = our inference, unknown = not established. The x402 pages were read through a fetch tool that returns a summary of a stored copy, not the raw page. Stored-copy dates the tool reported: x402 core spec v2 2026-10-08, x402 CONTRIBUTING 2026-10-17, CDP get-discovered 2026-10-27, CDP Bazaar 2026-10-28; docs.x402.org pages reported no date. Newer revisions are unknown.

## 1. The scheme as implemented

Code: `lib/x402.ts` (verify, release, scheme constants), `lib/x402chains.ts` (one adapter per listed EVM chain from the chain registry), `app/api/x402/{supported,verify,settle,prepare}/route.ts`, seller and buyer examples `public/examples/x402-seller.mjs` and `x402-buyer.mjs`, text in `public/llms.txt` and `public/spec.md` section 6, interop notes `docs/X402-INTEROP.md`, spec conformance test `tests/x402-spec-conformance.cjs` (213 checks, "all 213 passed" on 2026-12-18; offline, no official client or facilitator run).

Name: `timotheia-agreement`. The earlier name `bull-agreement` stays accepted everywhere and behaves identically (`SCHEMES` in `lib/x402.ts`; `paymentRequirements.scheme` and `paymentPayload.accepted.scheme` must be the same name). x402 version 2 only.

Flow (what the code does):
1. The seller puts one `accepts[]` entry in its own 402. Our API does not create that 402 (section 2).
2. The buyer calls `POST /api/x402/prepare {payer, paymentRequirements}`. It returns the approve and `createAgreement` transactions on the chain named by `network`, and a `paymentPayloadTemplate`. The buyer locks the asset in a Timotheia agreement: payee = `payTo`, exactly one condition of kind Unless (objection window) whose `target` is the arbiter, `termsHash` = keccak256 of `x402|<payTo lowercase>|<nonce>|<extra.resource, first 200 chars>`, expiry at least 24 hours after the window ends. The window starts one hour after the quote (`QUOTE_SLACK`) so the buyer has time to send the transactions.
3. The buyer retries with `PAYMENT-SIGNATURE: base64({x402Version: 2, accepted: <the entry>, payload: {agreementId}})`.
4. The seller calls `POST /api/x402/verify`. It reads the chain, never the client: payee, asset, amount, termsHash bound to the nonce (and resource), arbiter is a third wallet and holds the only condition, window not longer than offered, expiry leaves room to be paid, arbiter has not objected, nonce not used for another agreement. Valid means locked and bound to this request, not paid out. The seller serves.
5. `POST /api/x402/settle` with `extra.step` `lock` (default) re-checks and broadcasts nothing (`transaction: ""`). With `release` it pays the seller if the window is over and nobody objected; the keeper does the same without a call. If the arbiter objects the buyer is refunded after expiry.
6. `GET /api/x402/supported` lists one kind per chain and per scheme name: `{x402Version: 2, scheme, network: "eip155:<chainId>", extra: {chain, agreement, escrow, asset, assetSymbol, assetDecimals, maxWindowSeconds, flow: "escrow", requires: ["nonce","arbiter"]}}`, `extensions: []`, `signers: {}`. Chains: every listed EVM chain with Timotheia contracts; the asset is the chain's own stablecoin (Base: `eip155:8453`, USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`).

Fields of the `accepts[]` entry: `scheme`, `network`, `amount` (atomic string), `asset`, `payTo`, `maxTimeoutSeconds`, `extra: {nonce (8 to 64 of A-Z a-z 0-9 _ -, new per request, single use), arbiter, windowSeconds? (default 3600, minimum 120), maxWindowSeconds? (at most 7 days), resource?}`. `extra.step` is read by `/settle` only. The reserved keys `paymentFlow` and `assetTransferMethod` are never set.

Limits stated in the code and `llms.txt`: not for micro-payments (that is `exact`); a vanilla x402 client cannot pay this scheme, because the payment is a buyer transaction creating an agreement, not a signed authorization; the arbiter is chosen by the seller (the buyer can pass `trustedArbiters` to `/prepare`, and the server can enforce `X402_ARBITER_ALLOWLIST`).

## 2. The 402 response

### 2.1 For `timotheia-agreement`: our API returns none
The 402 is written by the seller's server. What exists in the repo is the reference seller (`public/examples/x402-seller.mjs`) and the recipe `dispute-window-x402` (`lib/recipes.ts`). The reference seller answers:

- Status 402, header `payment-required: base64(body)`, content type JSON, body:
  `{ "x402Version": 2, "error": "payment required", "resource": { "url": "<absolute url>" }, "accepts": [ { "scheme": "timotheia-agreement", "network": "eip155:8453", "asset": "<USDC>", "amount": "50000", "payTo": "<seller>", "maxTimeoutSeconds": 3600, "extra": { "nonce": "<new>", "arbiter": "<third wallet>", "windowSeconds": 3600, "maxWindowSeconds": 86400, "resource": "/report" } } ] }`
- No `extensions`. `resource` has `url` only (no `description`, no `mimeType`).

### 2.2 The only 402 our API emits: `GET /api/x402/precheck` (scheme `exact`)
`lib/x402pay.ts`, an internal note. Off unless `X402_PRECHECK_ENABLED=1`, `X402_PAYTO` and `FACILITATOR_URL` are set. Body and `PAYMENT-REQUIRED` header: `x402Version: 2`, `error`, `resource {url, description, mimeType}`, `accepts[]` (`exact`, atomic USDC amount, `maxTimeoutSeconds: 60`, `extra {name, version}`), and `extensions.bazaar {info {input {type: "http", method: "GET", queryParams}, output {type: "json", example}}, schema {JSON Schema 2020-12 for input and output}}`. Verify and settle go to an external standard facilitator, because our own facilitator does not run `exact`. This endpoint therefore already carries a Bazaar declaration; whether a catalog accepts it is unknown: the repo ran it against a mocked facilitator only (an internal note).

## 3. Comparison with the x402 spec

Core v2 (https://github.com/x402-foundation/x402/blob/main/specs/x402-specification-v2.md, V via summary):
- `PaymentRequired`: `x402Version` (2), `resource` required; `accepts` required; `error` and `extensions` optional. `PaymentRequirements`: `scheme`, `network` (CAIP-2), `amount`, `asset`, `payTo`, `maxTimeoutSeconds` required; `extra` optional with the reserved keys `assetTransferMethod` and `paymentFlow`.
- Extensions: an object keyed by extension id; each value has `info` and `schema` (both required, V). The client must echo the received info into `PaymentPayload` and may not delete or overwrite it (V).
- `GET /supported`: `kinds`, `extensions`, `signers` all required (V).
- Flows: `authorization` (default), `upfront`, `escrow` (settle, resource, settle, respond). If the flow is not `authorization`, `accepts[].extra.paymentFlow` MUST be present (V).
- HTTP transport (V, docs.x402.org/core-concepts/http-402): 402 with a base64 `PAYMENT-REQUIRED` header; client sends base64 `PAYMENT-SIGNATURE`; server returns base64 `PAYMENT-RESPONSE`. The page did not say whether a JSON body is sent.

Match: every required `PaymentRequirements` field is present (`tests/x402-spec-conformance.cjs`); network is CAIP-2; the header and the JSON body are both sent by the reference seller; `/supported` has all three keys.

Differences (kept on purpose, `docs/X402-INTEROP.md`):
1. Our flow resembles `escrow` (lock, serve, release) but does not declare `paymentFlow: "escrow"`; the step is `extra.step`, a scheme key. I: a generic resource server that follows the default flow still works (its single settle call is the lock step); one that follows the `escrow` rule would not know the release step. Whether the spec's escrow flow could describe our two steps is unknown; the five scheme specs were not read.
2. `signers: {}`: we sign nothing for the buyer.
3. The facilitator answers HTTP 200 with `isValid: false` or `success: false` for a failed payment; the transport mapping to 402 and 400 belongs to the resource server (I).
4. `/settle` with `lock` returns `transaction: ""`: no value moves in that call.
5. Reference seller omits `resource.description` and `mimeType`; `ResourceInfo` fields beyond `url` were shown on the overview page as `description`, `mimeType` (V); whether they are required is unknown.

## 4. What the 402 lacks to be Bazaar-discoverable

Rules read (V unless noted): docs.x402.org/extensions/bazaar and CDP docs (docs.cdp.coinbase.com/x402/bazaar, .../seller/get-discovered.md).
- The declaration is `extensions.bazaar`. HTTP resources: `info.input {type, method, queryParams}`, `info.output {type, example, schema}`, plus the schema; `type` required; `resource.url` absolute; `accepts` entries need `asset` as a string and `amount` atomic. Optional service metadata: `serviceName`, `tags`, `iconUrl` (CDP: JPG, JPEG, PNG, WebP or GIF, no SVG; description 500 characters or fewer).
- Cataloging happens when a facilitator processes a settled `PaymentPayload` that includes the echoed `bazaar` extension; CDP also wants `paymentPayload.resource` set. "A server declaration alone catalogs nothing" (V). The endpoint must be a public HTTPS URL that returns 402 (V, CDP). Indexing may take up to 15 minutes; a resource without a settlement for 30 days is removed (V, CDP). Curation requires live mainnet payments (V, CDP).
- Discovery endpoint `GET {facilitator}/discovery/resources` is optional and facilitator-defined ("any facilitator can implement their own discovery layer", V).
- Neither page restricts listings to `exact` (V); the examples use `exact`. Whether a facilitator indexes an unknown scheme is not stated (unknown).

Gaps of the `timotheia-agreement` 402, exactly:
1. No `extensions.bazaar` in the reference seller body or in the recipe. (Missing: `info.input`, `info.output`, `schema`.)
2. `resource` lacks `description` and `mimeType`, and optional `serviceName`, `tags`, `iconUrl`.
3. The reference seller serves `http://<host>` (a local example); a catalog needs a public HTTPS URL.
4. The buyer payload template (`/prepare` output) is `{x402Version, accepted, payload: {agreementId}}`: no `resource` and no echoed `extensions`. The spec says the client echoes them, and cataloging reads them.
5. Our facilitator does not catalog: no `/discovery/resources` route exists (`app/api/x402/` has precheck, prepare, settle, supported, verify), `/supported` returns `extensions: []` (no `bazaar` identifier), `/verify` and `/settle` ignore `extensions` and `resource`, and no `EXTENSION-RESPONSES` header is sent (optional).
6. The CDP route is closed to this scheme in practice (I): a catalog entry needs a payment settled through that facilitator, and our scheme settles through our own facilitator (an internal note says the same: listing happens through a paid call settled by the CDP facilitator; our scheme does not go through it). Whether the CDP facilitator's `/supported` lists any non-`exact` scheme was not read (unknown).
7. A vanilla client cannot make the first paid call (no custom scheme support), so no settled call through any third-party facilitator can occur for this scheme (I).

Possible routes, not decided, not built: (a) our own discovery layer on the facilitator (items 4 and 5 above, plus `bazaar` in `extensions`); (b) a companion `exact` endpoint with a Bazaar declaration that points to the escrow variant, as `/api/x402/precheck` already does for another product (I); (c) a scheme spec PR to the x402 Foundation (section 5) so third-party facilitators can add the scheme.

## 5. Scheme registration and extension process

- docs.x402.org/schemes/overview (V): lists `exact`, `upto`, `batch-settlement`, `auth-capture`, `clearing`; says servers register scheme implementations for the networks they advertise and clients register implementations for networks they can pay on; the SDK picks an `accepts` entry whose `scheme` and `network` match a registered implementation. The page "doesn't describe a process for adding a new scheme". It describes `paymentFlows` per scheme keyed by `assetTransferMethod`, and the flows `authorization`, `upfront`, `escrow`.
- Core spec (V): it does not define how custom or unregistered schemes are named or registered; it points to `specs/schemes/`. Clients MUST NOT construct a payment for a flow they do not recognise and SHOULD skip such entries (so a foreign client skips ours safely).
- x402 Foundation CONTRIBUTING (V, https://github.com/x402-foundation/x402/blob/main/CONTRIBUTING.md): a new scheme is proposed with a PR containing a spec in `specs/schemes/`, path `specs/schemes/<scheme>/scheme_<scheme>_<chain>.md` (reference: `specs/schemes/exact/scheme_exact_evm.md`); the spec must include payload structure, verification logic and settlement logic; "New schemes require thorough review by the x402 Foundation team"; discuss in the PR, implement after merge; writing guidelines in `specs/CONTRIBUTING.md` (not read). Larger features: discuss in Slack (http://slack.x402.org/) or open an issue first. New chain families use a separate three-PR path (spec, reference implementation in one SDK, other SDKs). Not mentioned on the page: a scheme registry, a separate extension process or a proposal template.
- Not established: the repository path used earlier in our tests (`coinbase/x402`) versus the one fetched (`x402-foundation/x402`) (unknown whether one redirects to the other); the content of `auth-capture`, `clearing` and `batch-settlement` specs and any overlap with an escrow scheme; whether a scheme without a reference SDK implementation is accepted for review.

## 6. Unverified points
1. All x402 and CDP statements come from summaries of stored copies (dates above), not the raw pages.
2. Bazaar acceptance of an unknown scheme, and the CDP facilitator's scheme list: unknown.
3. Whether `resource.description` and `mimeType` are required by the spec: unknown.
4. Whether our two-step flow can be expressed as `paymentFlow: "escrow"` without changing `/settle`: unknown.
5. The `/api/x402/precheck` Bazaar declaration was tested against a mocked facilitator only.
6. Contents of `specs/CONTRIBUTING.md` and of the other scheme specs: not read.
7. Public wording about this scheme and any submission to the x402 Foundation need the owner's OK.
