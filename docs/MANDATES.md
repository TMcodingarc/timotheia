# Mandates

A mandate is a spend policy that the **owner** wallet signs for one or more **agent** wallets. The server keeps it and checks every plan it hands out for those wallets against it. The limit therefore holds for any client (SDK, local MCP, remote MCP, plain HTTP) and works the same on every chain, because a chain is only a string in the policy.

## Calls (signed by the wallet like every write, see llms.txt for the headers)
- `POST /api/v1/mandates` body `{ "policy": {…}, "subjects": ["<wallet>", …], "expiresInHours": 720 }`. `policy` is the spend policy of `/api/v1/policy/check` (per-deal and per-day caps, chains, assets, blocks, counterparties, evaluators, bridge rules). `subjects` defaults to the owner. A subject other than the signer needs that wallet's consent: the owner and the subject must be linked (link signed by both wallets), otherwise 403 `subject_consent_required`; a mandate whose owner is not linked to the subject is not applied. Up to 8 subjects, 20 mandates per owner and per wallet. Creating a paused mandate is refused: revoke instead.
- `GET /api/v1/mandates?subject=<wallet>` active mandates on a wallet, or `?owner=<wallet>` all created by an owner. Public: a limit is not a secret and counterparties may read it.
- `DELETE /api/v1/mandates` body `{ "id": "…" }` or `{ "all": true }`, signed by the owner: **kill switch**. Only the owner can revoke; the agent cannot lift its own mandate.

## What is checked
`POST/GET /api/v1/settle-plan` with a `buyer` that stands under a mandate: every active mandate must allow the plan (all of them, the strictest wins). A denial answers 403 `blocked_by_mandate` with the denial codes and the mandate id and hash. An allowed plan carries `mandates: [{ id, hash, owner }]`. With `withTransactions` the plan's USD value is added to a server-kept ledger of that wallet (a repeat of the same plan counts once), so the daily cap and the daily deal count hold across calls. The SDK and the local MCP treat `blocked_by_mandate` as `needs_human`: nothing is sent, the operator decides.

## Identity of a mandate
`hash` is SHA-256 over the canonical owner, subjects, policy, creation time and expiry; `id` is its first 16 hex characters. `proof` is the hash of the signed request. The hash appears in every plan response, so an agent's operator and a counterparty can show which limits applied.

## Agent log
`GET /api/v1/agents/<wallet>/log` shows what the plan endpoint did for a wallet: counts per type (`plan_allowed`, `blocked_by_mandate`, `plan_denied`, `mandate_created`, `mandate_revoked`), the time of the first event and the last events (code, chain, USD band, mandate id; no counterparties, no terms). The first plan ever asked for a wallet is kept as `first_plan` (the optional request header `x-timotheia-client: <framework or tool name>` is stored with it, so builders can see which tools their agents come from). It is public, the same on every chain, and grows with use: logged history cannot be backdated.

## Limits (plain)
- It gates the plans the server hands out. A client that builds transactions without asking the plan endpoint is not stopped by a server-side mandate; for that case the signer-side limits (SDK, local MCP) stay on by default.
- The ledger counts plans with a signable step, not what was finally signed and sent.
- The mandate hash is in the plan response and, as an additive field `mandates` (count, root, list of id/hash/owner), in the settlement receipt (GET /api/v1/receipts/{chain}/{id}): the mandates that were in force on the payer when the deal settled, computed from stored creation and revoke times. It is not part of the EIP-712 digest. Off switch: `RECEIPT_MANDATES=0`.
- Escalation: when a mandate refuses a plan, the owner wallets and the agent get the inbox event `mandate.needs_human` (and the signed webhook if registered): mandates, reason codes, chain, USD band, how to resolve. At most once per wallet, mandate and reason per 10 minutes. Off switch: `ESCALATIONS=0`.
- Off switch: `MANDATES=0`. The store needs the key-value store; without it the routes answer `not_enabled`.
- A plan with transactions (`withTransactions`) for a wallet that stands under a mandate must be signed by that wallet (the same request signature as any agent write); an unsigned request gets `signature_required`. Reason: such a plan spends the mandate's daily budget, and a stranger must not be able to use up another wallet's limit. A preview without transactions stays unsigned.
