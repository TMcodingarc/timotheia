# Preflight, safe retries and one error contract

Timotheia is ONE chain-agnostic layer. The three features below behave identically on every chain (Base, Robinhood Chain, Arc, Elysium, Solana and every chain added to the registry): the wrapper (the server source, the server source) reads the same request fields and the same answer fields on every chain, so there is no per-chain code.

Routes covered: `POST /api/v1/settle`, `/agreements`, `/streams`, `/vesting`, `/templates`, `/settle-plan`, `/bridge/plan`, `/token-trade/plan`, `/project-tokens/plan`, `/defi-positions/plan` and `POST /api/x402/prepare`. The RFQ and quote routes keep their signed `Idempotency-Key` and `dryRun` (same shape, `idempotency_key_reuse` since this release; `legacyCode: "idempotency_conflict"` is kept).

## 1. dryRun

`{"dryRun": true}` in the body, or `?dryRun=1`. The real handler runs: same validation, same fee code, same quote. Only what would be recorded is skipped (partner records, Solana quote records: `isDryRun()` in the server source). Answer: the normal answer plus

```
dryRun: true, valid: true, ready: <transactions to send are included>, sideEffects: "none",
wouldCreate: {
  kind, chain, chainId, contract,
  fee:    { usd, bps, nativeAmountRaw, takenFrom },     // settle: taken from the payment; others: native coin on top
  arbiter,                                              // body.arbiter or the attest / unless condition
  window: { quoteExpiresAt, expiresAt, deadline, validUntil, expiryHours, durationSeconds, start },
  signing,                                              // seller consent payload: eip712 typed data (EVM) or ed25519 digest (Solana)
  transactions: [{ name, transaction }],                // the exact calldata / instructions that would be produced
  simulated,                                            // state after release and after refund where computable, else null
  pending: [],                                          // e.g. seller_consent_required
  failure: null
}
```

- settle without `sellerSig`: the consent payload (what the real flow produces first) and `pending: [seller_consent_required]`, `ready: false`. With `sellerSig`: the createDeal transaction.
- A request that would be refused answers with the SAME HTTP status and error as the real call, plus `valid: false, ready: false, wouldFail: { code, message, retryable, retryAfterMs, fix }`.
- `simulated` for settle: release = buyer (or `buyerReceive`) gets the tokens, seller (or `sellerPayout`) gets payAmount minus the fee, treasury gets the fee (`payAmount * feeBps / 10000`, floored); refund = each funded side gets its deposit back, no fee. Agreement: release pays the payee, refund (after `expiresAt`) pays the payer, the creation fee is not refunded. Stream: accrual per second, full duration, cancel half way. Vesting: schedule, beneficiary, not revocable. Templates: like the route they delegate to, one entry per part for milestones, recurring and split payments.
- With a key (see 2) the dry run adds `idempotency: { key, status: unused | would_replay | would_conflict | in_progress, stored: false }`. A dry run never writes to the key store.
- Same fields on every chain; the only difference is physical: the seller signs EIP-712 typed data on EVM chains and an ed25519 digest on Solana (`signing.scheme`).

## 2. Idempotency-Key

Header `Idempotency-Key` or body `idempotencyKey`, 8-64 characters `[A-Za-z0-9._:-]`.

| Situation | Answer |
|---|---|
| first request | runs; a successful answer is stored (24 h; plan routes 10 min) |
| same key, same body (key order and the `dryRun` / `idempotencyKey` fields do not count) | the stored first answer, `idempotentReplay: true`, header `Idempotent-Replayed: true` |
| same key, different body | 422 `idempotency_key_reuse` |
| same key while the first call runs | 409 `in_progress` (`retryAfterMs` 3000) |
| same key, stored quote already expired | 409 `quote_expired_replay`: check on chain whether the first attempt was sent, then use a new key |
| first attempt was refused (4xx / 5xx) | the key is freed, the corrected request can use it |
| key store unreachable | 503 `unavailable`, the request is NOT executed (never unprotected) |
| bad key format | 400 `bad_idempotency_key` |

The key is scoped to the route path. A retry with the same key therefore returns the same quote (same calldata, same quote expiry), so the same agreement cannot be opened twice from two different quotes. Storage: the existing KV layer (the server source), in memory in local development.

## 3. Error contract

Every JSON error of every `/api/v1` route (and `/api/x402/prepare`):

```
{ error: { code, message, retryable, retryAfterMs, fix: { action, next, endpoint, retryable }, ...fields the route already sent } }
```

- `retryable`: the same request may succeed later. `retryAfterMs`: how long to wait, `null` when repeating it unchanged cannot help. `fix.endpoint` is `{method, path}` or `null`.
- Headers: `Retry-After` (seconds, equal to `retryAfterMs / 1000`) on 429 and on retryable 503; `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, `RateLimit-Policy` on every answer of a request that went through a rate limit (the tightest one is reported).
- Nothing is removed: a route's own `fix` and extra fields stay exactly as sent. A route that always sent `fix` as plain text (settle-plan, read as a string by the SDK) keeps the string and gets the object in `error.fixDetail`. The x402 routes keep `{ error: "text" }` and get `errorDetail` with the same fields.
- Unknown codes get a generic fix from the HTTP status (the server source `fixFor`). An unexpected exception is answered as `internal_error` JSON (retryable), never as an HTML page.
- OpenAPI: `components.schemas.Error`, `components.schemas.DryRunResult`, `components.parameters.IdempotencyKey` / `DryRun`, `components.headers.*`.

## Agents

- MCP: `dryRun` and `idempotencyKey` on `timotheia_settle`, `timotheia_agreement_create`, `timotheia_stream_create`, `timotheia_vesting_lock`, `timotheia_agreement_from_template`, `timotheia_settle_plan`, `timotheia_cross_chain_plan`, `timotheia_token_trade_plan`, `timotheia_project_token_plan`, `timotheia_defi_plan`.
- SDK: `await timotheia.dryRun("/api/v1/agreements", body, { idempotencyKey })`; `timotheia.agree({ ..., idempotencyKey })`.
- Tests: `node tests/preflight.cjs` (mocked storage, no network).
