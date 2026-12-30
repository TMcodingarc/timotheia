# Spend policy for agents (testnet scope item 5)

Status: built, gated. The REST route and the settle-plan field answer 503 `not_enabled` unless `TIM_LAYERS_LIVE=1`. SDK and MCP additions are designed below and NOT shipped: no public surface, generator output, SDK pin or wording changes until the owner approves going live.

## What it is
One reusable policy object, evaluated BEFORE any signing or plan execution, by a pure deterministic function (`lib/spendpolicy.ts`). It only restricts: it can deny a payment, never create or approve one. Bull holds no funds and stores no policy or ledger: the signer (SDK, local MCP) keeps the ledger and is the enforcement point; the server answers the same question with the same code. The on-chain account module is the mainnet phase (IA1 5.5) and is out of scope.

Chain-agnostic: a chain is only a string key resolved through the chain registry (`resolveRegistryChain`, aliases and ids included, extraChains added by the caller's normaliser). Behaviour is identical on every registry chain, Timotheia devnet/testnet included once registered; `tests/spendpolicy-srv.cjs` runs the same check on every enabled registry chain and compares decisions. NEAR (no deal contracts) does not resolve as a settlement chain, as in every other deal route.

## Policy object (version 1, all fields optional, absent = not constrained)
| field | meaning |
|---|---|
| `id`, `version` | label, must be 1 |
| `paused` | deny everything |
| `notBefore`, `expiresAt` | epoch seconds or ISO; expired exactly at `expiresAt` |
| `perDealMaxUsd`, `perDayMaxUsd` | decimal strings (numbers accepted), at most 6 decimals, 0 < x <= 1e9; per-day looks back over the window set by `dayWindow` |
| `maxDealsPerDay` | integer, same window as `perDayMaxUsd` |
| `dayWindow` | `rolling_24h` (default: spend and deals of the last 24 hours) or `utc_day` (the UTC calendar day; a payer can spend the full cap just before and again just after 00:00 UTC, so up to 2x the cap within a few seconds) |
| `allowedChains`, `deniedChains` | registry chain keys; also bind a bridge origin |
| `allowedAssets`, `deniedAssets` | kinds (`stable`, `eth`) or symbols, case-insensitive |
| `allowedBlocks`, `deniedBlocks` | template names; `escrow` = plain escrow without a template |
| `allowedCounterparties`, `deniedCounterparties` | wallets; EVM case-insensitive, other families case-sensitive. Applied to the counterparty AND every final payee (a split cannot hide one). Deny wins |
| `requireEvaluator`, `allowedEvaluators` | an arbiter/evaluator must be named, and may be limited to a list. `allowedEvaluators` alone also requires one to be named: a request that names none is denied `evaluator_required` |
| `minCounterpartyReputation` | `minSettledDeals`, `minDistinctCounterparties`, `minCompletionRatePct`, `minScore`; checked for every counterparty and payee |
| `bridge` | `allow`, `maxUsd`, `maxFeeBps`, `allowedOrigins` |
| `requireDryRun` | request must carry `dryRunDone: true` |

Unknown fields are refused (`bad_policy`), never dropped. `policyHash` = sha256 of the canonical JSON of the normalised policy (key order and 5 vs "5" do not matter). `fromSettlePolicy()` maps today's settle-plan policy (`maxUsd`, `allowedChains`, `allowedAssets`, `allowBridge`, `requireDryRun`, `maxBridgeFeeBps`) so the legacy object keeps working.

## Request
`{ requestId?, chain, asset, amountUsd | amount | (amountAtomic + decimals), payments?, block?, counterparty, payees?, evaluators?, bridge?: { fromChain, usd, feeBps }, dryRunDone? }`. In settle-plan it is built from the RESOLVED plan (`requestFromPlan`): chain, asset, USD, seller, payee and bridge come from the plan, not from the caller. The role fields the caller stated are read from the top level AND `templateParams`: every `payees` entry (split_payment) is a payee, `arbiter` and every `arbiters` entry (panel, two_of_three, milestones, ...) is an evaluator, and `payments` multiplies a `recurring_payment`. A role value that is not a wallet address, a list that is not a list, an unknown template, or a template field that is neither a known role field nor a known non-role field (`ROLE_FIELDS`, `NON_ROLE_FIELDS`, `KNOWN_TEMPLATES` in `lib/spendpolicy.ts`; a test compares them with `TEMPLATE_PARAMS`) is denied `request_unevaluable`: an input the policy cannot read is never a pass.

## Decision
`{ allow, denials: [{ code, field, message, fix, limit?, actual? }], policyHash, version, evaluatedAt, usage: { dayKey, requestUsd, spentTodayUsd, remainingTodayUsd, dealsToday } }`. Every denial is reported (not only the first) in a fixed order. Codes: `policy_paused policy_not_yet_valid policy_expired replay chain_required chain_not_allowed asset_required asset_not_allowed block_required block_not_allowed counterparty_required counterparty_denied counterparty_not_allowed evaluator_required evaluator_not_allowed reputation_unavailable reputation_too_low price_unavailable per_deal_cap per_day_cap daily_deal_count bridge_not_allowed bridge_origin_not_allowed bridge_usd_unknown bridge_cap bridge_fee_unknown bridge_fee_too_high dry_run_required request_unevaluable`.

## Rules that matter
- Exact money: micro-USD integers (BigInt), rounded UP; amount equal to a cap is allowed, one micro above is denied. Both `amountUsd` and `amount` given: the larger counts. `recurring_payment` counts amount x payments (all locked up front, as in settle-plan): the cap applies to the TOTAL, and so to every single payment; missing or invalid `payments` cannot be priced and is denied. A price of 0 (or above 1e9 USD per unit) is never accepted. Numbers are read as their exact decimal text; a number below 1e-6 (exponent form) is refused, never rounded to 0; a decimal string with more than 6 decimals is rounded UP to the next micro-USD.
- Fail closed: a payment whose USD value cannot be determined (unknown asset, no price, junk) is denied when any USD cap exists; missing reputation, bridge fee or bridge USD is a denial, not a pass; a damaged ledger throws `bad_ledger`, it is never read as empty.
- Window: default `rolling_24h`: an entry counts while `at > now - 86400` (it leaves exactly 24 h after it was recorded), so there is no burst across midnight. `dayWindow: "utc_day"`: day rollover at 00:00:00 UTC, an entry at 23:59:59 counts for the old day, at 00:00:00 for the new one (2x burst possible across midnight). Entries dated in the future always count (clock skew never frees budget).
- Replay: a `requestId` already in the ledger (7 day retention) is denied `replay` (a requestId is forgotten after the 7 day retention, so the same id can be used again after 7 days; the signer keeps unique ids); `commitSpend` refuses duplicates and denied decisions; denied requests are never recorded.
- Stable assets are priced 1 USD; every other asset needs a price in the context (`prices`), from the signer's own price source.
- Reputation is a read-only INPUT (`reputation` snapshot keyed by wallet). Stub: `repFactsOf()` maps the facts shape of `lib/feetiers.ts` / `lib/repscore.ts`; until the reputation registry (item 1) exists the snapshot comes from the caller. The score never outputs a money limit (D5): it only gates a counterparty.

## Server answers are advisory
The server is stateless and every input that matters is caller-supplied: `ledger` (an empty ledger resets the daily cap), `reputation`, `prices` and, on `/policy/check`, the `request` itself (amount, counterparty). A server `allow: true` therefore only says "this input passes this policy". Both responses carry `enforcement: "advisory_inputs_by_caller"`. In settle-plan chain, asset, USD, seller, payee and bridge are derived from the resolved plan; ledger and reputation stay the caller's. The enforcement point is the signer, which keeps its own ledger and price source and must serialise evaluate+commit (two parallel checks against the same ledger both allow).

## REST (gated)
- `POST /api/v1/policy/check` body `{ policy, request, ledger?, reputation?, prices? }`. The server clock is used; `now` cannot be passed. Stateless, 64 KB body, rate limited.
- `POST /api/v1/settle-plan` with `spendPolicy` (+ optional `spendContext: { ledger, reputation, requestId, dryRunDone }`): evaluated after planning on every path (same-family, cross-family, Solana). Denied: 403 `spend_policy_denied` with `details.denials`. Allowed: the plan gains `spendPolicy: <decision>`. Gate off: `spendPolicy` / `spendContext` are treated like any unknown field (the plain plan is returned, nothing reveals the layer); `/api/v1/policy/check` and `/api/v1/tim-layers/*` answer the framework 404 of an unknown route (`timGate`). The old flat fields (`maxUsd`, `allowedChains`, ...) stay refused with 400, and the legacy `policy` object is unchanged.

## SDK and MCP (designed, not shipped)
- JS SDK: `new Bull({ ..., spendPolicy, spendLedger })`; every signing path (`settle`, `plan.execute`, bridge legs, template creation) calls `evaluateAndCommit` first and throws a `PolicyDenied` error carrying the denials; `bull.policy.check(request)` dry-evaluates; ledger persistence is a caller-supplied store (default memory). Works with `extraChains` because the chain normaliser is built from the registered chains. Python SDK: same module ported from this file with the same test vectors (`tests/spendpolicy.cjs` cases are the vector source).
- Local MCP signer: the policy is loaded from a local file/env, checked before every signing tool, ledger in a local file; tool `bull_policy_check`. Remote MCP: the same read-only tool calling the route (it cannot sign, so it only advises).
- Generators (`lib/mcp.ts`, openapi, llms.txt, sdk pins) are untouched until go-live; `tests/drift.cjs` fails if any public surface mentions the layer while the gate is off.

## Not verified / limits
- Not run against a live deployment or a real Timotheia chain; run offline only. Prices for non-stable assets are the caller's input. The server cannot enforce a day cap by itself (stateless): the ledger is the signer's. A signer that skips the check is not stopped; the on-chain module (mainnet phase) closes that.

### Second review fixes
- Addresses are family aware: EVM `0x` + 40 hex (any case, lower-cased), Solana base58 32 to 44 characters, NEAR account id rules; anything else (including a `0x` value that is not a valid EVM address) is unevaluable and denied or refused in a policy.
- settle-plan `conditions` (the no-template path) hide roles in free-form entries: when the policy has a counterparty list, an evaluator list, `requireEvaluator` or a reputation floor, a request carrying non-empty `conditions` is unevaluable and denied (fail closed); with only caps it passes.
