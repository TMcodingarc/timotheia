# Usage-Attest

An agreement where an arbiter attests a measured value (tokens delivered, latency, success rate ...) and the payee is paid only if the measurement meets a spec both sides committed to. It is a composition of existing blocks: no contract change, no new endpoint, no new onchain function.

State: built, **off** (`USAGE_ATTEST` unset) and **unlisted** (see "Public surfaces at go-live").

## What it is made of

| Part | Existing block |
|---|---|
| Escrow of the payment | `arbiter_escrow` template: an agreement with one `attest` condition by the arbiter |
| Commitment to the measurement | the agreement's `termsHash` (terms text hashed: keccak256 on EVM chains, sha256 on Solana, the rule of every template) |
| Verdict onchain | the arbiter's existing `attest` transaction; then anyone releases to the payee |
| Refund | the existing `refund` after expiry (anyone can send it) |
| Chains | the request is rewritten to `arbiter_escrow` and goes through the same code as on every chain (EVM routes, `lib/soltemplates.ts`) |

Code: `lib/usageattest.ts` (pure: spec, hashing, terms, evidence checks), glue in `app/api/v1/templates/route.ts` (one wrapper around the POST handler). Tests: `tests/usage-attest.cjs`, hooked into `tests/drift.cjs`.

## Gate

`USAGE_ATTEST=1` turns it on. Anything else (unset, `0`, `true`, empty) is off. While off, `POST /api/v1/templates` with `template: "usage_attest"` is answered exactly like any unknown template name (same 400, same list of valid names, which does not contain it). The wrapper reads nothing in that state: the original handler runs on the original request.

## Request

`POST /api/v1/templates`, the same route as every template, on any chain (`chain` as for other templates):

```json
{
  "template": "usage_attest",
  "chain": "base",
  "payer": "0x...", "payee": "0x...", "arbiter": "0x...",
  "asset": "usdc", "amount": "50",
  "terms": "Deliver 1M tokens in 30 days",
  "metric": "tokens_delivered", "aggregation": "sum",
  "comparator": "gte", "threshold": "1000000", "unit": "tokens",
  "windowStart": 1800000000, "windowEnd": 1802592000,
  "source": "gateway access log of provider X",
  "expiryHours": 768, "ref": "partner-code"
}
```

Required: `payer`, `payee`, `arbiter`, `amount`, `metric`, `comparator`, `threshold`, `unit`, `windowStart`, `windowEnd`. Optional: `aggregation` (default `last`), `source` (default empty), `terms`, `asset`, `expiryHours`, `ref`, `chain`.

Validation (nothing is coerced; a bad value is a 400 naming the field):

- `metric`, `unit`: lower-case letters, digits and `. _ : -`, metric 1 to 64 characters, unit 1 to 24.
- `aggregation`: `sum mean min max p50 p90 p95 p99 count rate last`.
- `comparator`: `gte` (measured value at least the threshold) or `lte` (at most).
- `threshold`: plain decimal string (`"1000000"`, `"0.995"`), no sign, exponent or hex, up to 18 digits each side.
- `windowStart`, `windowEnd`: unix seconds, required and explicit (the window is part of the commitment, never derived from the clock). `windowEnd` after `windowStart`, at most 366 days long, at least one hour from now.
- `source`: plain text, at most 200 characters. `terms`: at most 500 characters.
- `expiryHours`: default = hours until `windowEnd` + 72. A given value must be at least hours until `windowEnd` + 24 (the arbiter needs time to attest after the window closes); 0 is refused, not replaced; the total may not exceed 8760.
- The other checks are those of `arbiter_escrow`: the arbiter is a third wallet (not payer, not payee), wallet formats per chain, amount and asset rules.

## What is committed

The spec object:

```json
{"version":"bull-usage-spec/1","metric":"...","aggregation":"...","comparator":"gte|lte","threshold":"...","unit":"...","window":{"start":0,"end":0},"source":"..."}
```

- `canonicalJson`: keys sorted at every level, no whitespace. Same value, same bytes, whoever writes it.
- `specHash = sha256(canonicalJson(spec))` (hex, chain-neutral).
- The agreement `terms` text is `"<your terms> | bull-usage-attest/1 spec=<canonical spec> specHash=<specHash>"` (without the `"<your terms> | "` part when no terms are given). That text is what the agreement hashes: `termsHash = keccak256(UTF-8 of terms)` on EVM chains, `sha256(UTF-8 of terms)` on Solana. Changing any spec field, the window included, changes the terms and so the `termsHash` the agreement stores.
- The agreement stores only the hash. The response carries `usageAttest.terms`; both sides must keep that text. `readTerms(text)` recovers the spec and rejects a text whose spec does not match its `specHash`.

The response is the normal `arbiter_escrow` response (steps to send, `termsHash`, `expiryHours`, ...) with `template: "usage_attest"` and a `usageAttest` object: `spec`, `canonicalSpec`, `specHash`, `terms`, `termsHashRule`, `arbiter`, `outcomes`, `evidence`.

## Outcomes

| Measured | Arbiter | Result |
|---|---|---|
| Meets the spec | signs evidence with verdict `met`, sends `attest` | anyone releases to the payee |
| Does not meet it | signs evidence with verdict `not_met` (optional), sends nothing | after expiry anyone refunds the payer |
| No evidence | nothing | the same: refund after expiry |

There is no early refund: the contracts (EVM `BullAgreement`, Solana `bull_agreement`) have no path that refunds before expiry or lets an arbiter refund. A `not_met` verdict is evidence for the parties, not an onchain action. The arbiter must attest before expiry; after expiry release is impossible.

## Evidence schema `bull-usage-evidence/1`

The arbiter signs this document for its verdict. The agreement does not store it; the parties keep it (or an `evidenceUri`).

```json
{
  "version": "bull-usage-evidence/1",
  "chain": "base",
  "agreementId": "7",
  "arbiter": "0x...",
  "specHash": "<hex sha256 of the committed spec>",
  "termsHash": "0x... (optional: the termsHash the agreement stores)",
  "measurement": {
    "metric": "tokens_delivered", "aggregation": "sum", "unit": "tokens",
    "value": "1200000",
    "window": { "start": 1800000000, "end": 1802592000 },
    "sampleCount": 4812,
    "observedAt": 1802592600
  },
  "verdict": "met",
  "evidenceUri": "https://... or ipfs://... (optional)",
  "evidenceHash": "<32-byte hex of the raw evidence (optional)>"
}
```

Signed text: `"Bull usage evidence v1\n" + canonicalJson(evidence)`.

- EVM chains: EIP-191 `personal_sign` by the arbiter wallet (`evmEvidenceVerifier`, uses viem `recoverMessageAddress`).
- Solana: ed25519 over the UTF-8 bytes of the text, base58 signature, `arbiter` is the base58 public key (`solanaEvidenceVerifier`, node:crypto).

`verifyUsageEvidence(spec, signed, { now, verify, agreement })` returns `{ valid, problems, verdict }` and refuses when: the version is wrong; `specHash` is not the hash of the committed spec; metric, aggregation, unit or window differ from the spec; `observedAt` is before the window end or in the future; `value` is not a plain decimal; the verdict does not follow from `value` against the comparator and threshold (exact decimal comparison, no floats); `evidenceUri` is not `https://` or `ipfs://`; `evidenceHash` is not 32 bytes; chain, agreement id, `termsHash` or arbiter differ from the agreement (when `agreement` is given); the signature is not the arbiter's for exactly this text. It never throws.

## Chain parity

One rewrite, one code path per chain family, no per-chain branch. The usage request becomes the `arbiter_escrow` request, so it is available on every chain where `arbiter_escrow` is (every chain in `lib/chainreg.ts`; `UNSUPPORTED_TEMPLATES` lists none for `arbiter_escrow`). Differences that are physical: the termsHash function (keccak256 on EVM, sha256 on Solana, the same as every template), the wallet and signature format of the arbiter (EVM address and personal_sign, Solana public key and ed25519), and the fee (native coin on EVM, lamports on Solana). Tests compare the request each chain receives, and on Solana compare the full answer of `usage_attest` with the `arbiter_escrow` answer for the same terms.

## Public surfaces at go-live

None of these mention Usage-Attest today (`tests/usage-attest.cjs` asserts the name and the flag appear in no public file). To go live, set `USAGE_ATTEST=1` in production and update, in the same push:

1. `lib/templates.ts`: add the template entry (its fields as above) so `GET /api/v1/templates` and the per-chain `?chain=` view list it; then `lib/soltemplates.ts` (Solana accepts it through the same entry) and drop the rewrite-only special case in the route if the entry is used directly.
2. `lib/blocks.ts`: a block (status live, template `usage_attest`, id `usage_attest`, worked example); this feeds the home page, `/api/v1/blocks`, `llms-full.txt`, openapi `x-blocks`, the A2A card extensions and the MCP server card (`scripts/gen-discovery.mjs`).
3. `public/llms.txt`: the live-block count, the block name, the template in the `Names:` list and the "N templates in all" count; then `public/llms-full.txt`.
4. `scripts/gen-openapi.mjs` then `public/openapi.json` (the `/templates` description lists every template name).
5. `lib/mcp.ts`: the `template` description of `bull_agreement_from_template` and its input schema (the new fields), `lib/recipes.ts` (a recipe), and the `public/.well-known` cards and `server.json` that carry the counts (`scripts/gen-chains.mjs`, `scripts/gen-discovery.mjs`).
6. SDKs: `public/sdk/bull.mjs` (a helper that builds and signs evidence, and `verifyUsageEvidence`), `public/sdk/bull-solana.mjs`, the Python SDK, then `node scripts/pin-sdk.mjs` and the hash in `llms.txt`.
7. `app/developers/page.tsx` and the quickstarts under `public/examples`.
8. `tests/usage-attest.cjs`: the "unlisted" block must be inverted (surfaces required instead of forbidden) in the same change; `tests/drift.cjs` then enforces the lists.
9. `README.md` and the wording of the public copy: only with the owner's explicit OK.

An evidence endpoint (a `POST` that checks signed evidence) is not part of this build: it would be a new route and so a new public surface (openapi, llms.txt, MCP). `verifyUsageEvidence` is the library function any such endpoint or SDK helper would call.
