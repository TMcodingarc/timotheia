# Parity matrix (generated)

Do not edit by hand: `node scripts/gen-parity-matrix.mjs` (tests/parity-matrix.cjs fails when this file is stale). Rule: Timotheia is ONE chain-agnostic layer; a difference between chains is a bug unless the chain physically cannot do it (then it is documented in docs/<CHAIN>-PARITY.md).

Legend: **yes** = works (code cited), **missing** = not built yet (a gap to close), **impossible** = physically cannot (reason in the parity doc), **n/a** = the surface carries Timotheia deal chains and NEAR has no deal contracts yet.

## 1. Registry features (lib/chainreg.ts)

| feature | robinhood | base | arc | ink | elysium | solana | near |
| --- | --- | --- | --- | --- | --- | --- | --- |
| agents | yes | yes | yes | yes | yes | yes | yes |
| trust | yes | yes | yes | yes | yes | yes | yes |
| receipts | yes | yes | yes | yes | yes | yes | **missing** |
| stats | yes | yes | yes | yes | yes | yes | **missing** |
| settlePlan | yes | yes | yes | yes | yes | yes | **missing** |
| agreements | yes | yes | yes | yes | yes | yes | **missing** |
| streams | yes | yes | yes | yes | yes | yes | **missing** |
| vesting | yes | yes | yes | yes | yes | yes | **missing** |
| jobs | yes | yes | yes | yes | yes | yes | **missing** |
| templates | yes | yes | yes | yes | yes | yes | **missing** |
| quotes | yes | **missing** | **missing** | **missing** | **missing** | yes | **missing** |
| rfqs | yes | **missing** | **missing** | **missing** | **missing** | yes | **missing** |
| bridge | yes | yes | yes | yes | yes | yes | yes |

Notes: `vesting` is listed for every chain that has a BullVesting address configured (V5_VESTING_<chainId> or V5_DEPLOYED in lib/v5.ts; the registry adds the feature by itself, no hand-kept list); an EVM chain without an address answers 503 on the vesting route. `quotes` and `rfqs` (RFQ marketplace) run on Robinhood Chain and Solana only (RFQ_MARKET_CHAINS in lib/connectivity.ts): Base has no RFQ market contract. The `bridge` feature is a registry flag; the real pair state is in section 3. NEAR (public since 2026-12-02): the registry carries agents, trust and bridge only; the deal features join when the NEAR contracts exist, so every deal row below is missing.

## 2. Blocks (templates, lib/templates.ts) per chain

| block | robinhood | base | arc | ink | elysium | solana | near |
| --- | --- | --- | --- | --- | --- | --- | --- |
| delivery_vs_payment | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| arbiter_escrow | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| milestones | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| recurring_payment | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| split_payment | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| optimistic | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| panel | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| after_deal | yes | yes | yes | yes | yes | **missing** (program change: docs/SOLANA-PRICE-TRIGGER.md) | missing (no contracts) |
| two_of_three | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| scheduled_payment | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| confirmed_with_cooling | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| balance_trigger | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| price_trigger | yes | yes | yes | yes | yes | **missing** (program change: docs/SOLANA-PRICE-TRIGGER.md) | missing (no contracts) |
| performance_bond | yes | yes | yes | yes | yes | yes | missing (no contracts) |
| token_price_trigger | yes | yes | **missing** (no verified price source) | yes | **missing** (no verified price source) | **missing** (program change: docs/SOLANA-PRICE-TRIGGER.md) | missing (no contracts) |
| held conditions (kinds 7 PriceGteHeld / 8 PriceLteHeld) | yes (lib/agreement.ts, lib/agrhold.ts) | yes (lib/agreement.ts, lib/agrhold.ts) | **missing** (no verified Uniswap v4 StateView) | yes (lib/agreement.ts, lib/agrhold.ts) | **missing** (no verified Uniswap v4 StateView) | **missing** (kinds reserved, program rejects them: docs/SOLANA-PRICE-TRIGGER.md) | missing (no contracts) |
| condition deal_settled (kind 6) | yes | yes | yes | yes | yes | **missing** (program rejects it: no cross-program deal read yet) | missing (no contracts) |

## 3. Settlement, streams, receipts, identity

| capability | robinhood | base | arc | ink | elysium | solana | near |
| --- | --- | --- | --- | --- | --- | --- | --- |
| settle (instant escrow, delivery vs payment) | yes (lib/settle*, app/api/v1/settle) | yes (lib/settle*, app/api/v1/settle) | yes (lib/settle*, app/api/v1/settle) | yes (lib/settle*, app/api/v1/settle) | yes (lib/settle*, app/api/v1/settle) | yes (lib/solcreate.ts, solRoute) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| agreements + templates | yes | yes | yes | yes | yes | yes (lib/soltemplates.ts) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| streams | yes (stream contract) | yes (stream contract) | yes (stream contract) | yes (stream contract) | yes (stream contract) | yes (lib/solclient.ts createStream) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| vesting | yes (BullVesting) | yes (BullVesting) | yes (BullVesting) | yes (BullVesting) | yes (BullVesting) | yes | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| receipts | yes (app/api/v1/receipts) | yes (app/api/v1/receipts) | yes (app/api/v1/receipts) | yes (app/api/v1/receipts) | yes (app/api/v1/receipts) | yes (solRoute receipt) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| trust / reputation record | yes (lib/reputation.ts) | yes (lib/reputation.ts) | yes (lib/reputation.ts) | yes (lib/reputation.ts) | yes (lib/reputation.ts) | yes (lib/solapi.ts, merged by wallet link) | yes (lib/agentrep.ts: linked group merged, an unlinked account gets its own empty record via nearAgentRoute; no deals to count until the contracts exist) |
| wallet links (server) | yes (lib/agentlink.ts) | yes (lib/agentlink.ts) | yes (lib/agentlink.ts) | yes (lib/agentlink.ts) | yes (lib/agentlink.ts) | yes | yes (key bound to the account, fail closed) |
| signed payout preferences | yes (EIP-191) | yes (EIP-191) | yes (EIP-191) | yes (EIP-191) | yes (EIP-191) | yes (ed25519, lib/solpayoutprefs.ts) | **missing** (no NEAR signed text) |
| RFQ marketplace | yes | **missing** (market contract only on Robinhood) | **missing** (market contract only on Robinhood) | **missing** (market contract only on Robinhood) | **missing** (market contract only on Robinhood) | yes | **missing** |
| cluster dedupe of the reputation score (funding ancestors, 2 hops; off until CLUSTER_DEDUPE=1) | yes (lib/funding-adapters.ts evm adapter: stable-transfer logs + historical balance bisection; gas payer not derivable from plain RPC) | yes (lib/funding-adapters.ts evm adapter: stable-transfer logs + historical balance bisection; gas payer not derivable from plain RPC) | yes (lib/funding-adapters.ts evm adapter: stable-transfer logs + historical balance bisection; gas payer not derivable from plain RPC) | yes (lib/funding-adapters.ts evm adapter: stable-transfer logs + historical balance bisection; gas payer not derivable from plain RPC) | yes (lib/funding-adapters.ts evm adapter: stable-transfer logs + historical balance bisection; gas payer not derivable from plain RPC) | yes (lib/funding-adapters.ts solana adapter: oldest transaction, funder and fee payer) | n/a (no deal contracts, nothing to cluster; adapter registered with that reason, cluster.computed false) |
| reputation fee tiers in the signed fee quote (off until FEE_TIERS_ENABLED=1, docs/FEE-TIERS.md) | yes (agreements, streams, vesting routes) | yes (agreements, streams, vesting routes) | yes (agreements, streams, vesting routes) | yes (agreements, streams, vesting routes) | yes (agreements, streams, vesting routes) | yes (lib/solquoteapi.ts feeTier hook) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| partner attribution feed + signed receipt (off until PARTNER_ATTRIBUTION=1, docs/PARTNER.md) | yes (lib/partner-attr.ts, agreements and streams responses) | yes (lib/partner-attr.ts, agreements and streams responses) | yes (lib/partner-attr.ts, agreements and streams responses) | yes (lib/partner-attr.ts, agreements and streams responses) | yes (lib/partner-attr.ts, agreements and streams responses) | yes (receipt on the raw /api/v1/solana/quote body; the feed lists every Solana record) | missing (NEAR contracts not built: docs/NEAR-CONTRACTS.md) |
| jobs / agent directory entries | yes | yes | yes | yes | yes | yes | **missing** (directory accepts NEAR accounts once NEAR is on, no deals to count) |

## 4. Bridge: every ordered pair (server planner + quote validators)

Server: lib/bridge.ts (parseBridgeRequest, buildBridgeQuote, assertNearRoute), lib/crosschain.ts (buildCrossChainPlan), lib/oneclick.ts, lib/bridgechains.ts. tests/pairs-all.cjs runs parse and plan for every ordered pair of enabled chains. Between EVM chains: Relay. Solana <-> EVM: Relay. Every pair with NEAR: NEAR Intents (1Click), stablecoin only; a chain whose stablecoin the 1Click token list does not carry (Arc, Elysium, HyperEVM) is refused with not_supported in the quote and the plan.

| from \ to | base | robinhood | solana | near |
| --- | --- | --- | --- | --- |
| base | - | works (Relay); plan + quote both ways: tests/pairs-all.cjs | works (Relay); plan + quote both ways: tests/pairs-all.cjs | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs |
| robinhood | works (Relay); plan + quote both ways: tests/pairs-all.cjs | - | works (Relay); plan + quote both ways: tests/pairs-all.cjs | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs |
| solana | works (Relay); plan + quote both ways: tests/pairs-all.cjs | works (Relay); plan + quote both ways: tests/pairs-all.cjs | - | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs |
| near | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs | works (NEAR Intents); plan + quote both ways: tests/pairs-all.cjs | - |

Sending side (the SDK that signs the deposit on the origin chain), with the checks it runs before signing:

| origin | SDK send path |
| --- | --- |
| robinhood | works: to every EVM chain, Solana and NEAR (public/sdk/timotheia.mjs bridge.send, Relay / NEAR Intents) |
| base | works: same as Robinhood (public/sdk/timotheia.mjs) |
| solana | works: to EVM chains (Relay steps, pins.bridgePrograms) and to NEAR (SPL transfer, NEAR Intents; public/sdk/timotheia-solana.mjs) |
| near | works: to Base, Robinhood, Solana (NEAR Intents ft_transfer; public/sdk/timotheia-near.mjs) |

Quote validators (refuse rules before anything is signed) per SDK and destination: tests/bridge-near-sdk.cjs (EVM -> NEAR), tests/bridge-near-solsdk.cjs (Solana -> NEAR), tests/near-sdk.cjs + tests/near-sdk-link.cjs (NEAR -> anywhere), tests/sol-dest.cjs (EVM -> Solana), tests/bridge-solana.cjs (server, Solana steps). Status ids: Relay `0x...` hash, Solana signature, `oneclick:<deposit address>` (accepted by all three SDKs).

## 5. SDK method surface (public/sdk/timotheia.mjs vs timotheia-solana.mjs vs timotheia-near.mjs)

| method | EVM (Base, Robinhood, ...) | Solana | NEAR |
| --- | --- | --- | --- |
| quote | yes | yes | **missing** (no contracts) |
| consent | yes | yes | **missing** (no contracts) |
| open | yes | yes | **missing** (no contracts) |
| fund | yes | yes | **missing** (no contracts) |
| settle | yes | yes | **missing** (no contracts) |
| waitSettled | yes | yes | **missing** (no contracts) |
| receipt | yes | yes | **missing** (no contracts) |
| agree | yes | yes | **missing** (no contracts) |
| attest | yes | yes | **missing** (no contracts) |
| release | yes | yes | **missing** (no contracts) |
| refund | yes | yes | **missing** (no contracts) |
| deal | yes | yes | **missing** (no contracts) |
| stream | yes | yes | **missing** (no contracts) |
| lock | yes | yes | **missing** (no contracts) |
| lockStatus | yes | yes | **missing** (no contracts) |
| claim | yes | yes | **missing** (no contracts) |
| object | yes | yes | **missing** (no contracts) |
| status | yes | yes | **missing** (no contracts) |
| agreement | yes | yes | **missing** (no contracts) |
| bridge | yes | yes | yes |
| crossChainSettle | yes | yes | **missing** (no contracts) |
| settleCrossChain | yes | yes | **missing** (no contracts) |
| payoutPrefs | yes | yes | **missing** (no contracts) |
| feedback | yes | yes | yes |
| linkText | yes | yes | yes |
| signLink | yes | yes | yes |
| link | yes | yes | yes |
| unlink | yes | yes | yes |
| linkedWallets | yes | yes | yes |
| agent | yes | yes | yes |
| address | yes | yes | yes |

Methods only on Solana: buildEscrowCreate, buildAgreementCreate, buildStreamCreate, create, verifyCreate, call, verifySteps, preflight, ensureLinked (low-level builders of the Solana programs: a different chain model, not a parity gap). Methods only on NEAR: balances, register.

## 6. Public surfaces (Solana and NEAR are listed; NEAR as bridge and agent identity)

| surface | robinhood | base | ink | solana | near |
| --- | --- | --- | --- | --- | --- |
| llms.txt | listed | listed | listed | listed | listed |
| README | listed | listed | listed | listed | listed |
| openapi.json | listed | listed | listed | listed | listed |
| server.json | **missing** | **missing** | **missing** | **missing** | n/a (no deal contracts) |
| MCP server card | listed | listed | listed | listed | listed |
| agent card | listed | listed | listed | listed | listed |
| developers page | registry-driven | registry-driven | registry-driven | registry-driven | registry-driven |
| connections (JS core) | listed | listed | listed | listed | n/a (no deal contracts) |
| connections (Python core) | listed | listed | listed | listed | n/a (no deal contracts) |
| quickstart builder | registry-driven | registry-driven | registry-driven | registry-driven | registry-driven |
| MCP tools (lib/mcp.ts) | registry-driven | registry-driven | registry-driven | registry-driven | registry-driven |

public/skills/*: autonomy.md, near-agent-market.md (one skill per connection, chain independent). integrations/* carry a per-chain table that tests/integrations.cjs keeps equal to the registry; NEAR is not in those tables because they carry the chain argument of the deal tools; its bridge and identity surface is the registry listing, the bridge routes and public/sdk/timotheia-near.mjs.

## 7. Known gaps (what is missing and why)

| gap | chains | kind | where it is tracked |
| --- | --- | --- | --- |
| deal contracts, routes, SDK deal methods, keeper, indexer | NEAR | missing, build after the owner approves | docs/NEAR-CONTRACTS.md, docs/NEAR-PARITY.md |
| price triggers and held conditions (kinds 7, 8), deal_settled (6), after_deal | Solana | missing (needs a program upgrade, not physically impossible) | docs/SOLANA-PRICE-TRIGGER.md, docs/SOLANA-PARITY.md section 5 |
| token_price_trigger | Arc, Elysium, HyperEVM | missing (no verified Uniswap v4 StateView address) | lib/pricetrigger.ts PRICE_TRIGGER_CHAINS |
| RFQ market | Base and the other EVM chains | missing (market contract only on Robinhood) | lib/connectivity.ts RFQ_MARKET_CHAINS |
| bridge between NEAR and Arc / Elysium / HyperEVM | those chains | provider does not list the stablecoin: not_supported, route through Base, Robinhood or Solana | lib/nearcfg.ts NEAR_INTENTS_CHAINS |
| native-coin and swap routes with Solana or NEAR | Solana, NEAR | impossible as one transfer (different coins); stablecoin only, documented | docs/SOLANA-PARITY.md, docs/NEAR-PARITY.md |
| asynchronous settlement callbacks, storage deposit, deposit-address bridge | NEAR | physical differences of the chain, documented | docs/NEAR-PARITY.md (Physical differences) |
| local MCP server with your own key (public/mcp/timotheia-mcp.mjs) and the Python signer (packages/timotheia-py, TimotheiaWallet): sign and check deals, consents, permits and server transactions on every EVM chain of the registry from ONE generated signing table (scripts/gen-sdk-chains.mjs, tables mcp-chains and py-signer-chains); byte-equal signatures and identical refusals proven by tests/signer-parity.cjs. Solana (timotheia-mcp-solana.mjs) and NEAR go through their own clients | NEAR (no Timotheia contracts) | built 2026-12-13 (offline parity test against a mock server and RPC; the pinned /mcp/v/ copy is still the Robinhood-only 2026-11-30 version until a re-pin) | public/mcp/timotheia-mcp.mjs, packages/timotheia-py/timotheia/signer.py |
| x402 scheme timotheia-agreement | Solana | missing (not physically impossible): every listed EVM chain is an x402 network (eip155:<chainId>, lib/x402chains.ts, GET /api/x402/supported lists them); the Solana facilitator would read the Solana agreement account and use a Solana network id. Until then a Solana buyer uses /bridge/plan first | lib/x402chains.ts, docs/SOLANA-PARITY.md |
| x402 scheme timotheia-agreement | NEAR | physically cannot: there are no Timotheia contracts on NEAR to hold the escrow | docs/NEAR-PARITY.md |
| paid precheck (x402 exact, USDC) | every chain except those whose stablecoin is not USDC (Robinhood Chain settles in USDG) | the exact scheme moves USDC by EIP-3009 authorization; the endpoint is off until X402_PRECHECK_ENABLED=1, and a chain with an unread USDC EIP-712 domain stays off until the domain is set. The free GET /api/v1/precheck answers on every chain with the same body | docs/CIRCLE-LISTING.md |
| signed payout preferences | NEAR | missing until NEAR has deal contracts (a NEAR seller cannot be paid by a deal yet; there is nothing to route) | docs/NEAR-PARITY.md |
